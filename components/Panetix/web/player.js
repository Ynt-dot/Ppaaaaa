/* Panetix 1.0.2, shared by standalone and Ppaaaaa. */
(() => {
    "use strict";
    const VERSION = "1.0.2";
    function createStream(config, count) {
        const size = 24;
        const cache = new Map();
        const pending = new Map();
        let prefetched = null;

        function batch(start) {
            if (cache.has(start)) return Promise.resolve(cache.get(start));
            if (pending.has(start)) return pending.get(start).promise;
            const url = new URL(config.url, location.href);
            if (url.origin !== location.origin) throw new Error("Invalid origin");
            url.searchParams.set("start", start);
            url.searchParams.set("version", config.version);
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 20000);
            const promise = fetch(url, {signal:controller.signal, mode:"same-origin"})
                .then(response => {
                    if (!response.ok) throw new Error(String(response.status));
                    return response.json();
                })
                .then(data => {
                    if (controller.signal.aborted || !Array.isArray(data.frames) || !Array.isArray(data.colors) ||
                        data.frames.length !== Math.min(size, count-start))
                        throw new Error("Invalid batch");
                    cache.set(start, data);
                    if (cache.size > 3) cache.delete(cache.keys().next().value);
                    return data;
                })
                .finally(() => {
                    clearTimeout(timeout);
                    if (pending.get(start)?.controller === controller) pending.delete(start);
                });
            pending.set(start, {controller, promise});
            return promise;
        }

        function cancelExcept(start) {
            prefetched = null;
            for (const [key, request] of pending) {
                if (key !== start) {
                    request.controller.abort();
                    pending.delete(key);
                }
            }
        }

        return {
            cancelExcept,
            async read(index) {
                const start = index - index % size;
                const data = await batch(start);
                const src = data.frames[index-start];
                if (typeof src !== "string" || !src.startsWith("data:image/png;base64,"))
                    throw new Error("Invalid frame");
                return [src, data.colors[index-start]];
            },
            seek(index) { cancelExcept(index - index % size); },
            prefetch(index) {
                const start = index - index % size;
                const next = start + size < count ? start + size : 0;
                if (next !== prefetched && (index - start >= 4 || count - index <= 4)) {
                    prefetched = next;
                    batch(next).catch(() => {});
                }
            }
        };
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
            try {
                let src = frames[index], color = backgrounds[index];
                if (stream) [src, color] = await stream.read(index);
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
                if (interval !== null) stream?.prefetch(index);
            } catch (error) {
                if (id !== generation) return;
                pause();
                failed = true;
                counter.textContent = error.message === "409" ? "Мульт изменился. Обновите страницу." : "Ошибка загрузки";
                button.textContent = "Повторить";
            } finally {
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
            if (failed) {
                failed = false;
                show(current);
            }
        }
        function release() {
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
            stream?.seek(index);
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
