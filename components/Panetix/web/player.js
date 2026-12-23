/* Panetix 1.0.3, shared by standalone and Ppaaaaa. */
(() => {
    "use strict";
    const VERSION = "1.0.3";
    function createStream(config, count) {
        const cache = new Map();
        const pending = new Map();
        const fps = Number(config.fps) || 12;
        const maxBytes = 32 * 1024 * 1024;
        let bytes = 0, latency = 120;

        function read(index) {
            if (cache.has(index)) {
                const frame = cache.get(index);
                cache.delete(index);
                cache.set(index, frame);
                return Promise.resolve(frame);
            }
            if (pending.has(index)) return pending.get(index).promise;
            const url = new URL(config.url, location.href);
            if (url.origin !== location.origin) throw new Error("Invalid origin");
            url.searchParams.set("index", index);
            url.searchParams.set("version", config.version);
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 20000);
            const started = Date.now();
            const promise = fetch(url, {signal:controller.signal, mode:"same-origin"})
                .then(async response => {
                    if (!response.ok) throw new Error(String(response.status));
                    const blob = await response.blob();
                    if (controller.signal.aborted || blob.type !== "image/png" || !blob.size)
                        throw new Error("Invalid frame");
                    const color = response.headers.get("X-Frame-Background");
                    const frame = [blob, color === "#000000" ? color : "#ffffff"];
                    latency = 0.75 * latency + 0.25 * (Date.now() - started);
                    cache.set(index, frame);
                    bytes += blob.size;
                    while (cache.size > 1 && (cache.size > 48 || bytes > maxBytes)) {
                        const oldest = cache.keys().next().value;
                        bytes -= cache.get(oldest)[0].size;
                        cache.delete(oldest);
                    }
                    return frame;
                })
                .finally(() => {
                    clearTimeout(timeout);
                    if (pending.get(index)?.controller === controller) pending.delete(index);
                });
            pending.set(index, {controller, promise});
            return promise;
        }

        function cancelExcept(index) {
            for (const [key, request] of pending) {
                if (key !== index) {
                    request.controller.abort();
                    pending.delete(key);
                }
            }
        }

        function prefetch(index) {
            const ahead = Math.min(count-1, 24, Math.max(2, Math.ceil(2 * fps * latency / 1000)));
            for (let offset = 1; offset <= ahead && pending.size < 3; offset++) {
                const next = (index + offset) % count;
                if (!cache.has(next) && !pending.has(next)) read(next).catch(() => {});
            }
        }
        return {read, prefetch, cancelExcept};
    }

    document.addEventListener("DOMContentLoaded", () => {
        const image = document.getElementById("frame-display");
        const slider = document.getElementById("frame-slider");
        const button = document.getElementById("play-pause-btn");
        const counter = document.getElementById("frame-counter");
        const input = document.getElementById("panetix-file");
        const status = document.getElementById("panetix-status");
        const title = document.getElementById("panetix-title");
        const description = document.getElementById("panetix-description");
        if (!image || !slider || !button || !counter) return;
        let frames = [], backgrounds = [], fps = 12, current = 0, interval = null, urls = [];
        const stage = document.querySelector?.(".panetix-stage");
        const wheel = stage?.querySelector(".panetix-wheel");
        let visibleUrl = null;
        let count = 0, stream = null, generation = 0, loading = false;
        let seeking = false, seekTimer, failed = false, importing = false;

        function busy() {
            if (wheel) wheel.hidden = !(seeking || importing || loading);
        }

        async function show(index) {
            if (index < 0 || index >= count) return;
            const id = ++generation;
            current = index;
            loading = true;
            const timer = wheel && setTimeout(() => {
                if (id === generation) busy();
            }, 100);
            let nextUrl = null;
            try {
                let src = frames[index], color = backgrounds[index];
                if (stream) {
                    const [blob, background] = await stream.read(index);
                    if (id !== generation) return;
                    if (interval !== null) stream.prefetch(index);
                    nextUrl = URL.createObjectURL(blob);
                    src = nextUrl;
                    color = background;
                }
                if (id !== generation) return;
                if (typeof Image !== "undefined" && Image.prototype.decode) {
                    const frame = new Image();
                    frame.src = src;
                    await frame.decode();
                }
                if (id !== generation) return;
                image.src = src;
                image.hidden = false;
                image.style.backgroundColor = color || "#ffffff";
                slider.value = index;
                counter.textContent = (index+1) + " / " + count;
                if (visibleUrl) URL.revokeObjectURL(visibleUrl);
                visibleUrl = nextUrl;
                nextUrl = null;
            } catch (error) {
                if (id !== generation) return;
                pause();
                failed = true;
                counter.textContent = error.message === "409" ? "Мульт изменился. Обновите страницу." : "Ошибка загрузки";
                button.textContent = "Повторить";
            } finally {
                if (nextUrl) URL.revokeObjectURL(nextUrl);
                if (timer) clearTimeout(timer);
                if (id === generation) {
                    loading = false;
                    busy();
                }
            }
        }

        function pause() {
            clearInterval(interval); interval = null;
            button.textContent = "▶️ Воспроизвести";
        }
        function play() {
            if (interval !== null || !count) return;
            button.textContent = "⏸️ Пауза";
            interval = setInterval(() => {
                if (!loading && count > 1) show((current+1)%count);
            }, 1000/fps);
            if (!loading && !failed && stream && visibleUrl) stream.prefetch(current);
            if (failed) {
                failed = false;
                show(current);
            }
        }
        function release() {
            if (visibleUrl) URL.revokeObjectURL(visibleUrl);
            visibleUrl = null;
            for (const url of urls) URL.revokeObjectURL(url);
            urls = [];
        }
        function load(data, colors, rate, ownedUrls = [], total = data.length) {
            pause(); release();
            frames=data; backgrounds=colors; fps=rate; urls=ownedUrls;
            count=total; failed=false; slider.max=count-1; button.disabled=false; slider.disabled=false;
            play(); show(0); busy();
        }
        button.addEventListener("click",()=>interval === null ? play() : pause());
        slider.addEventListener("input", () => {
            pause();
            failed = false;
            const index = Number(slider.value);
            stream?.cancelExcept(index);
            if (wheel) {
                seeking = true;
                busy();
                clearTimeout(seekTimer);
                seekTimer = setTimeout(() => { seeking = false; busy(); }, 160);
            }
            return show(index);
        });
        if (stage?.dataset.url) {
            const total = Number(stage.dataset.count);
            stream = createStream(stage.dataset, total);
            load([], [], Number(stage.dataset.fps) || 12, [], total);
        } else if (window.framesData?.length) load(window.framesData,window.frameBackgrounds || [],window.fps || 12);
        else { slider.disabled=true; button.disabled=true; image.hidden=true; }
        input?.addEventListener("change",async()=>{
            const file=input.files[0]; input.value="";
            if(!file) return;
            importing=true; busy(); input.disabled=true; status.textContent="Проверка файла…";
            try {
                const {metadata:m,frames:blobs}=await PpaaaaaFormat.importFile(file,VERSION);
                const next=blobs.map(blob=>URL.createObjectURL(blob));
                load(next,m.frame_backgrounds,m.fps,next);
                title.textContent=m.title;
                description.textContent=m.description;
                status.textContent=m.frame_count+" кадров · "+m.fps+" FPS · "+m.width+" × "+m.height+" · Формат "+m.format_version;
            } catch(error) {
                status.textContent="Ошибка: "+error.message;
            } finally { importing=false; busy(); input.disabled=false; }
        });
        window.addEventListener("pagehide",event=>{pause();if(!event.persisted) { ++generation; stream?.cancelExcept(); release(); }});
    });
})();
