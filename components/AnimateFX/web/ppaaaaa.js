/* Ppaaaaa format codec, shared with Panetix. See FORMAT.md. */
(function (root) {
    "use strict";
    const VERSION = "1.0.1";
    const FORMAT = VERSION.split(".").slice(0, 2).join(".");
    const MiB = 1024 * 1024;
    const LIMITS = Object.freeze({archive: 256 * MiB, total: 256 * MiB,
        metadata: 256 * 1024, frame: 32 * MiB, preview: 8 * MiB, count: 5000,
        width: 3000, height: 2000});
    const enc = new TextEncoder();
    const dec = new TextDecoder("utf-8", {fatal: true});
    const fail = message => { throw new Error(message); };
    const assert = (condition, message) => { if (!condition) fail(message); };
    const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const crcTable = Uint32Array.from({length: 256}, (_, n) => {
        for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
        return n >>> 0;
    });
    function crc32(bytes) {
        let c = 0xffffffff;
        for (const byte of bytes) c = (c >>> 8) ^ crcTable[(c ^ byte) & 255];
        return (c ^ 0xffffffff) >>> 0;
    }
    function versionParts(value, count) {
        assert(typeof value === "string" && value.length <= 32 &&
            new RegExp("^(0|[1-9][0-9]*)(\\.(0|[1-9][0-9]*)){" + (count - 1) + "}$").test(value),
            "Некорректная версия: " + String(value));
        const parts = value.split(".").map(Number);
        assert(parts.every(Number.isSafeInteger), "Некорректная версия");
        return parts;
    }
    function checkCompatibility(format, program = VERSION) {
        const [major, minor] = versionParts(format, 2);
        const [pMajor, pMinor] = versionParts(program, 3);
        assert(major === pMajor && minor <= pMinor,
            "Несовместимый формат файла " + format + ". Версия программы: " + program + ".");
    }
    const frameName = i => "frames/" + String(i + 1).padStart(6, "0") + ".png";
    function validateMetadata(m, program = VERSION) {
        assert(m && typeof m === "object" && !Array.isArray(m), "Некорректные метаданные");
        checkCompatibility(m.format_version, program);
        const integer = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
        const string = (v, max) => typeof v === "string" && v.length <= max;
        assert(m.editor && string(m.editor.name, 100) && m.editor.name.trim(), "Нет названия редактора");
        const editorVersion = versionParts(m.editor.version, 3);
        assert(editorVersion.slice(0, 2).join(".") === m.format_version, "Версия редактора не соответствует формату");
        assert(string(m.title, 100) && m.title.trim(), "Некорректное название");
        assert(string(m.description, 1000), "Некорректное описание");
        assert(Array.isArray(m.tags) && m.tags.length <= 20 && m.tags.every(t => string(t, 30) && t.trim()), "Некорректные теги");
        assert(integer(m.fps, 1, 30), "FPS должен быть целым числом от 1 до 30");
        assert(integer(m.width, 1, LIMITS.width) && integer(m.height, 1, LIMITS.height), "Недопустимый размер кадров");
        assert(integer(m.frame_count, 1, LIMITS.count), "Недопустимое количество кадров");
        assert(Array.isArray(m.frame_backgrounds) && m.frame_backgrounds.length === m.frame_count &&
            m.frame_backgrounds.every(c => c === "#000000" || c === "#ffffff"), "Некорректные фоны кадров");
        return m;
    }
    async function inflate(parts, expected, format) {
        assert(typeof DecompressionStream !== "undefined", "Браузер не поддерживает распаковку. Обновите браузер.");
        const reader = new Blob(parts).stream().pipeThrough(new DecompressionStream(format)).getReader();
        const out = new Uint8Array(expected);
        let pos = 0;
        try {
            for (;;) {
                const {done, value} = await reader.read();
                if (done) break;
                assert(value.length <= expected - pos, "Превышен размер распакованных данных");
                out.set(value, pos);
                pos += value.length;
            }
            assert(pos === expected, "Неверный размер распакованных данных");
            return out;
        } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
        }
    }
    async function validatePNG(bytes, width, height) {
        assert(bytes.length >= 45 && bytes.length <= LIMITS.frame, "Недопустимый размер PNG");
        const d = view(bytes);
        assert(d.getUint32(0) === 0x89504e47 && d.getUint32(4) === 0x0d0a1a0a, "Кадр не является PNG");
        let pos = 8, header = false, ended = false, dataEnded = false, palette = false;
        let depth, channels, interlace, color;
        const parts = [];
        while (pos < bytes.length) {
            assert(pos + 12 <= bytes.length, "Обрезанный PNG");
            const len = d.getUint32(pos), end = pos + 12 + len;
            assert(end <= bytes.length, "Обрезанный блок PNG");
            const type = dec.decode(bytes.subarray(pos + 4, pos + 8));
            assert(/^[A-Za-z]{4}$/.test(type) &&
                crc32(bytes.subarray(pos + 4, end - 4)) === d.getUint32(end - 4), "Повреждённый блок PNG");
            const start = pos + 8;
            if (!header) {
                assert(type === "IHDR" && len === 13 && d.getUint32(start) === width &&
                    d.getUint32(start + 4) === height, "Размер PNG не совпадает с метаданными");
                depth = bytes[start + 8]; color = bytes[start + 9]; interlace = bytes[start + 12];
                const depths = {0: [1,2,4,8,16], 2: [8,16], 3: [1,2,4,8], 4: [8,16], 6: [8,16]};
                channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color];
                assert(depths[color]?.includes(depth) && bytes[start + 10] === 0 &&
                    bytes[start + 11] === 0 && interlace <= 1, "Некорректный заголовок PNG");
                header = true;
            } else if (type === "IDAT") {
                assert(!dataEnded, "Непоследовательные блоки IDAT");
                parts.push(bytes.subarray(start, end - 4));
            } else {
                if (parts.length) dataEnded = true;
                if (type === "PLTE") {
                    assert(!palette && !parts.length && len > 0 && len <= 768 && len % 3 === 0, "Некорректная палитра");
                    palette = true;
                } else if (type === "IEND") {
                    assert(len === 0 && end === bytes.length && parts.length, "Некорректный конец PNG");
                    ended = true;
                } else {
                    assert(type !== "IHDR" && /^[a-z]/.test(type) &&
                        !["acTL","fcTL","fdAT","iCCP","zTXt","iTXt"].includes(type),
                        "Неподдерживаемый блок PNG: " + type);
                }
            }
            pos = end;
        }
        assert(ended && (color !== 3 || palette), "Неполный PNG");
        const passes = interlace ? [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]] : [[0,0,1,1]];
        const rows = passes.map(([x,y,dx,dy]) => {
            const w = Math.ceil((width-x)/dx), h = Math.ceil((height-y)/dy);
            return w > 0 && h > 0 ? [Math.ceil(w * channels * depth / 8) + 1, h] : [0,0];
        });
        const raw = await inflate(parts, rows.reduce((s,[r,h]) => s+r*h,0), "deflate");
        let offset = 0;
        for (const [row, height] of rows) for (let y = 0; y < height; y++, offset += row)
            assert(raw[offset] <= 4, "Некорректный фильтр PNG");
        // Browser decoder additionally checks the image as it will be displayed.
        if (typeof createImageBitmap === "function") {
            const bitmap = await createImageBitmap(new Blob([bytes], {type:"image/png"}));
            try { assert(bitmap.width === width && bitmap.height === height, "Неверный размер PNG"); }
            finally { bitmap.close(); }
        }
    }
    function allowedName(name) {
        return name === "metadata.json" || name === "preview.gif" || /^frames\/[0-9]{6}\.png$/.test(name);
    }
    function entryLimit(name) {
        return name === "metadata.json" ? LIMITS.metadata : name === "preview.gif" ? LIMITS.preview : LIMITS.frame;
    }
    // Strict single-disk ZIP32: central directory and local headers must agree.
    async function readZip(file) {
        assert(file.size >= 22 && file.size <= LIMITS.archive, "Недопустимый размер архива");
        const bytes = new Uint8Array(await file.arrayBuffer()), d = view(bytes);
        const end = bytes.length - 22;
        assert(d.getUint32(end,true) === 0x06054b50 && d.getUint16(end+20,true) === 0 &&
            d.getUint16(end+4,true) === 0 && d.getUint16(end+6,true) === 0, "Некорректный или неподдерживаемый ZIP");
        const count = d.getUint16(end+10,true), start = d.getUint32(end+16,true);
        assert(count === d.getUint16(end+8,true) && count >= 2 && count <= LIMITS.count+2 &&
            start + d.getUint32(end+12,true) === end, "Некорректный каталог ZIP");
        const entries = new Map(), ranges = [];
        let pos = start, total = 0;
        for (let i = 0; i < count; i++) {
            assert(pos+46 <= end && d.getUint32(pos,true) === 0x02014b50, "Повреждённый каталог ZIP");
            const flags = d.getUint16(pos+8,true), method = d.getUint16(pos+10,true);
            const crc = d.getUint32(pos+16,true), compressed = d.getUint32(pos+20,true), size = d.getUint32(pos+24,true);
            const n = d.getUint16(pos+28,true), extra = d.getUint16(pos+30,true), comment = d.getUint16(pos+32,true);
            const local = d.getUint32(pos+42,true), next = pos+46+n+extra+comment;
            assert(next <= end && n <= 64 && !(flags & ~0x800) && (method === 0 || method === 8) &&
                d.getUint16(pos+34,true) === 0 && ((d.getUint32(pos+38,true) >>> 16) & 0xf000) !== 0xa000,
                "Неподдерживаемая запись ZIP");
            const name = dec.decode(bytes.subarray(pos+46,pos+46+n));
            assert(allowedName(name) && !entries.has(name), "Недопустимое или повторное имя в архиве: " + name);
            assert(size > 0 && size <= entryLimit(name) && (total += size) <= LIMITS.total, "Превышен лимит распаковки");
            assert(local+30 <= start && d.getUint32(local,true) === 0x04034b50 &&
                d.getUint16(local+6,true) === flags && d.getUint16(local+8,true) === method &&
                d.getUint32(local+14,true) === crc && d.getUint32(local+18,true) === compressed &&
                d.getUint32(local+22,true) === size && d.getUint16(local+26,true) === n, "Заголовки ZIP не совпадают");
            const data = local+30+n+d.getUint16(local+28,true);
            assert(data+compressed <= start && dec.decode(bytes.subarray(local+30,local+30+n)) === name &&
                (method !== 0 || size === compressed), "Повреждённая запись ZIP");
            ranges.push([local,data+compressed]);
            entries.set(name,{data,compressed,size,crc,method});
            pos = next;
        }
        assert(pos === end, "Некорректный каталог ZIP");
        ranges.sort((a,b) => a[0]-b[0]);
        let cursor = 0;
        for (const [a,b] of ranges) { assert(a === cursor, "Перекрытие или скрытые данные ZIP"); cursor = b; }
        assert(cursor === start, "Скрытые данные ZIP");
        return {entries, async get(name) {
            const e = entries.get(name);
            assert(e, "Отсутствует " + name);
            const compressed = bytes.subarray(e.data,e.data+e.compressed);
            const raw = e.method === 0 ? compressed : await inflate([compressed],e.size,"deflate-raw");
            assert(crc32(raw) === e.crc, "Неверная контрольная сумма: " + name);
            return raw;
        }};
    }
    function writeZip(entries) {
        const parts = [], directory = [];
        let offset = 0, dirSize = 0, total = 0;
        for (const [name, raw] of entries) {
            assert(raw.length <= entryLimit(name) && (total += raw.length) <= LIMITS.total, "Мульт слишком большой");
            const n = enc.encode(name), crc = crc32(raw);
            const local = new Uint8Array(30+n.length), l = view(local);
            l.setUint32(0,0x04034b50,true); l.setUint16(4,20,true); l.setUint16(6,0x800,true); l.setUint16(12,33,true);
            l.setUint32(14,crc,true); l.setUint32(18,raw.length,true); l.setUint32(22,raw.length,true); l.setUint16(26,n.length,true);
            local.set(n,30);
            const central = new Uint8Array(46+n.length), c = view(central);
            c.setUint32(0,0x02014b50,true); c.setUint16(4,20,true); c.setUint16(6,20,true);
            c.setUint16(8,0x800,true); c.setUint16(14,33,true); c.setUint32(16,crc,true); c.setUint32(20,raw.length,true);
            c.setUint32(24,raw.length,true); c.setUint16(28,n.length,true); c.setUint32(42,offset,true); central.set(n,46);
            parts.push(local,raw); directory.push(central);
            offset += local.length+raw.length; dirSize += central.length;
        }
        const end = new Uint8Array(22), d = view(end);
        d.setUint32(0,0x06054b50,true); d.setUint16(8,entries.length,true); d.setUint16(10,entries.length,true);
        d.setUint32(12,dirSize,true); d.setUint32(16,offset,true);
        assert(offset+dirSize+22 <= LIMITS.archive, "Мульт слишком большой");
        return new Blob([...parts,...directory,end],{type:"application/zip"});
    }
    async function importFile(file, program = VERSION) {
        const zip = await readZip(file);
        const metadata = validateMetadata(JSON.parse(dec.decode(await zip.get("metadata.json"))),program);
        const expected = metadata.frame_count+1+Number(zip.entries.has("preview.gif"));
        assert(zip.entries.size === expected, "Количество файлов не соответствует метаданным");
        const frames = [];
        for (let i = 0; i < metadata.frame_count; i++) {
            const raw = await zip.get(frameName(i));
            await validatePNG(raw,metadata.width,metadata.height);
            frames.push(new Blob([raw],{type:"image/png"}));
        }
        if (zip.entries.has("preview.gif")) {
            const raw = await zip.get("preview.gif");
            assert(raw.length >= 14 && ["GIF87a","GIF89a"].includes(dec.decode(raw.subarray(0,6))) &&
                raw[raw.length-1] === 0x3b, "Некорректное GIF-превью");
            // Preview is never decoded or displayed by either application.
        }
        return {metadata,frames};
    }
    async function exportFile(metadata, frames) {
        const m = validateMetadata({...metadata,format_version:FORMAT,editor:{name:"Animate FX",version:VERSION},frame_count:frames.length});
        const entries = [["metadata.json",enc.encode(JSON.stringify(m))]];
        let total = entries[0][1].length;
        for (let i = 0; i < frames.length; i++) {
            assert(frames[i].size <= LIMITS.frame && (total += frames[i].size) <= LIMITS.total,"Мульт слишком большой");
            const raw = new Uint8Array(await frames[i].arrayBuffer());
            await validatePNG(raw,m.width,m.height);
            entries.push([frameName(i),raw]);
        }
        return writeZip(entries);
    }
    function fromDataURL(url) {
        assert(typeof url === "string" && url.startsWith("data:image/png;base64,") && url.length <= LIMITS.frame*2,"Некорректный PNG");
        const binary = atob(url.slice(22));
        return new Blob([Uint8Array.from(binary,c=>c.charCodeAt(0))],{type:"image/png"});
    }
    function toDataURL(blob) {
        return new Promise((resolve,reject) => {
            const r = new FileReader(); r.onload=()=>resolve(r.result); r.onerror=()=>reject(r.error); r.readAsDataURL(blob);
        });
    }
    const EXTENSIONS = Object.freeze([".ppaaaaa", ".2p5a"]);
    function downloadName(title, extension = EXTENSIONS[0]) {
        assert(EXTENSIONS.includes(extension), "Неподдерживаемое расширение файла");
        return (title.replace(/[\\/:*?"<>|\x00-\x1f]/g,"_").slice(0,100)||"cartoon")+extension;
    }
    function download(blob,title,extension) {
        const name = downloadName(title,extension);
        const url = URL.createObjectURL(blob), a = document.createElement("a");
        a.href=url; a.download=name;
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),60000);
    }
    const api = Object.freeze({VERSION,FORMAT,LIMITS,checkCompatibility,validateMetadata,importFile,exportFile,fromDataURL,toDataURL,EXTENSIONS,downloadName,download});
    root.PpaaaaaFormat = api;
    if (typeof module !== "undefined") module.exports = api;
})(globalThis);
