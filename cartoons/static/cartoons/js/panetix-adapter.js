/* Django owns the HTTP contract. PX owns cancellation, caching and decoding. */
(() => {
    "use strict";
    const limit = 32 * 1024 * 1024;
    const failure = code => Object.assign(new Error(code), {code});

    async function readPNG(response, signal) {
        const length = Number(response.headers.get("Content-Length"));
        if (length > limit) {
            await response.body?.cancel();
            throw failure("LIMIT_EXCEEDED");
        }
        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        try {
            while (true) {
                signal.throwIfAborted();
                const {done, value} = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > limit) {
                    await reader.cancel();
                    throw failure("LIMIT_EXCEEDED");
                }
                chunks.push(value);
            }
        } finally {
            reader.releaseLock();
        }
        if (!size) throw failure("FRAME_LOAD_FAILED");
        return new Blob(chunks, {type:"image/png"});
    }

    function serverSource(data) {
        const base = new URL(data.url, location.href);
        if (base.origin !== location.origin || base.username || base.password || !data.version)
            throw failure("INVALID_SOURCE");
        base.searchParams.set("version", data.version);
        const frameCount = Number(data.count);
        return {
            width:Number(data.width), height:Number(data.height), fps:Number(data.fps), frameCount,
            async getFrame(index, signal) {
                if (!Number.isInteger(index) || index < 0 || index >= frameCount) throw new RangeError();
                const url = new URL(base);
                url.searchParams.set("index", String(index));
                signal.throwIfAborted();
                try {
                    const response = await fetch(url, {
                        signal, mode:"same-origin", credentials:"same-origin", redirect:"error"
                    });
                    if (response.status === 409) throw failure("SOURCE_CHANGED");
                    const background = response.headers.get("X-Frame-Background");
                    if (response.status !== 200 || response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "image/png" ||
                        !["#000000","#ffffff"].includes(background) || !response.body) {
                        await response.body?.cancel();
                        throw failure("FRAME_LOAD_FAILED");
                    }
                    return {image:await readPNG(response, signal), background};
                } catch (error) {
                    signal.throwIfAborted();
                    if (["SOURCE_CHANGED","LIMIT_EXCEEDED"].includes(error?.code)) throw error;
                    throw failure("FRAME_LOAD_FAILED");
                }
            }
        };
    }

    for (const player of document.querySelectorAll("panetix-player")) {
        const fallback = player.nextElementSibling;
        function unavailable() {
            if (!fallback?.hasAttribute("data-px-fallback")) return;
            fallback.hidden = false;
            const preview = fallback.querySelector("[data-preview]");
            if (preview && !preview.src) preview.src = preview.dataset.preview;
        }
        if (!player.ready || !/^1\.(0|[1-9]\d*)$/.test(player.apiVersion)) {
            unavailable();
            continue;
        }
        player.loop = true;
        player.autoplay = !matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (!player.hasAttribute("data-url")) continue;
        player.addEventListener("px-error", event => {
            if (event.detail.code === "SOURCE_CHANGED" || !player.frameCount) unavailable();
        });
        player.addEventListener("px-frame", () => {
            if (fallback?.hasAttribute("data-px-fallback")) fallback.hidden = true;
        });
        try {
            player.loadSource(serverSource(player.dataset)).catch(error => {
                if (error.name !== "AbortError") unavailable();
            });
        } catch {
            unavailable();
        }
    }
})();
