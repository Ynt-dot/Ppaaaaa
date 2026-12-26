/* The site owns HTTP, permissions, navigation and theme selection. */
(() => {
    "use strict";
    const mount = document.getElementById("afx-mount");
    const selector = document.getElementById("editor-theme");
    const csrf = document.querySelector("#afx-mount [name=csrfmiddlewaretoken], #editor-form [name=csrfmiddlewaretoken]").value;
    const themes = {
        scary: {background:"#000000", tint:"#7fff00", palette:["#ff7518","#6b2d8c","#7fff00","#8a0303"]},
        default: {background:"#ffffff", tint:"#81d9ff", palette:["#81d9ff","#238b57","#f9d487","#be2949"]}
    };
    let editor;

    function sameSite(path) {
        const url = new URL(path, location.href);
        if (!path || url.origin !== location.origin || url.username || url.password)
            throw new Error("Недопустимый адрес сайта.");
        return url;
    }

    function applyTheme(name) {
        const theme = themes[name];
        document.documentElement.dataset.siteTheme = name;
        const winter = document.getElementById("winter-style");
        if (winter) winter.media = name === "scary" ? "not all" : "all";
        if (editor) {
            editor.defaultBackground = theme.background;
            editor.palette = theme.palette;
            editor.onionTint = theme.tint;
        } else if (!mount) {
            // Frozen 1.0.2 has a fixed palette and no component API.
            const buttons = document.querySelectorAll(".color-btn:not(.ink-color):not(.red)");
            buttons.forEach((button, i) => {
                button.dataset.color = button.style.background = button.title = theme.palette[i];
            });
            document.getElementById("confirm-save").textContent =
                name === "scary" ? "Выпустить в ночь" : "Подарить миру";
            if (typeof framesData === "undefined" && !formChanged && !drawing && frames.length === 1) {
                frameBgs[0] = theme.background;
                drawOnionSkin();
                updateFramesUI();
            }
            selectColor(inkBtn.dataset.color);
        }
    }

    if (selector) {
        const status = document.getElementById("theme-status");
        let saved = selector.value;
        selector.addEventListener("change", async () => {
            selector.disabled = true;
            status.textContent = "Сохраняем тему…";
            try {
                const result = await fetch(sameSite(selector.dataset.url), {
                    method:"POST", mode:"same-origin", redirect:"error",
                    headers:{"X-CSRFToken":csrf}, body:new URLSearchParams({theme:selector.value})
                });
                if (!result.ok) throw new Error();
                const {theme} = await result.json();
                if (!Object.hasOwn(themes, theme)) throw new Error();
                applyTheme(theme);
                saved = selector.value;
                status.textContent = "Тема сохранена";
            } catch {
                selector.value = saved;
                status.textContent = "Не удалось изменить тему. Проверьте соединение и доступ.";
            } finally { selector.disabled = false; }
        });
    }

    if (!mount) return;
    const status = document.getElementById("afx-loading");
    const publication = document.getElementById("publication-status");
    const config = JSON.parse(document.getElementById("afx-config").textContent);
    let destination;

    async function post(url, data, signal) {
        const timeout = AbortSignal.timeout(180000);
        let response;
        try {
            response = await fetch(sameSite(url), {
                method:"POST", mode:"same-origin", redirect:"error", body:data,
                signal:AbortSignal.any([signal, timeout]),
                headers:{"X-CSRFToken":csrf, "X-Requested-With":"XMLHttpRequest"}
            });
            const result = await response.json();
            if (response.ok) return result;
            publication.textContent = result.error || "Сайт не подтвердил сохранение.";
        } catch {
            signal.throwIfAborted();
            publication.textContent = "Нет подтверждения от сайта. Перед повторной публикацией проверьте профиль.";
        }
        const error = new Error(publication.textContent);
        error.retryable = !response || [408,500,502,503,504].includes(response.status);
        throw error;
    }

    const transport = {
        begin({signal}) {
            publication.textContent = "";
            destination = null;
            const data = new FormData();
            data.set("action","begin");
            return post(mount.dataset.uploadUrl, data, signal);
        },
        part({batch,index,image,signal}) {
            const data = new FormData();
            data.set("batch",batch);
            data.set("part",String(index));
            data.set("png",image,"frame.png");
            return post(mount.dataset.uploadUrl, data, signal);
        },
        async finish({batch,frames,metadata,signal}) {
            const data = new FormData();
            data.set("batch",batch);
            data.set("frame_plan",JSON.stringify(frames));
            data.set("revision",config.revision);
            data.set("title",metadata.title);
            data.set("description",metadata.description);
            data.set("tags",JSON.stringify(metadata.tags));
            data.set("fps",String(metadata.fps));
            data.set("frame_backgrounds",JSON.stringify(metadata.frameBackgrounds));
            if (config.continuation) data.set("continuation_of",String(config.continuation));
            const reply = await post(location.href, data, signal);
            if (reply.verified_frames !== frames.length || typeof reply.redirect_url !== "string")
                throw new Error("Нет подтверждения записи кадров.");
            destination = sameSite(reply.redirect_url);
            return {verifiedFrames:reply.verified_frames};
        }
    };

    editor = document.createElement("animate-fx");
    if (!/^1\.[1-9]\d*$/.test(editor.apiVersion)) {
        status.textContent = "Для этой страницы требуется AFX API 1.1. Обновите страницу.";
        return;
    }
    editor.appearance = {theme:"dark"};
    editor.features = {importFile:config.owner !== "guest", exportFile:config.owner !== "guest" && !config.continuation};
    editor.draftContext = {owner:config.owner, project:config.project};
    editor.transport = transport;
    applyTheme(document.documentElement.dataset.siteTheme);
    if (config.frames.length) {
        editor.project = {
            width:config.width, height:config.height, frameCount:config.frames.length,
            fps:config.fps, metadata:config.metadata, editableOriginal:!!config.revision,
            async getFrame(index, signal) {
                signal.throwIfAborted();
                if (!Number.isInteger(index) || index < 0 || index >= config.frames.length) throw new RangeError();
                return {image:PpaaaaaFormat.fromDataURL(config.frames[index]), background:config.backgrounds[index]};
            }
        };
        // Never allow a failed edit load to overwrite the original with a blank.
        editor.inert = true;
        editor.addEventListener("afx-change", () => {
            editor.inert = false;
            status.hidden = true;
        }, {once:true});
    }
    editor.addEventListener("afx-ready", () => { if (!editor.inert) status.hidden = true; });
    editor.addEventListener("afx-error", () => {
        if (editor.inert) status.textContent = "Не удалось открыть исходный мульт. Обновите страницу.";
    });
    editor.addEventListener("afx-publish-start", () => { if (selector) selector.disabled = true; });
    editor.addEventListener("afx-error", event => {
        if (selector && event.detail.operation === "publish") selector.disabled = false;
    });
    editor.addEventListener("afx-publish-complete", event => {
        if (selector) selector.disabled = false;
        if (event.detail.dirty || editor.dirty) {
            publication.textContent = "Мульт опубликован. В редакторе остались более свежие изменения.";
        } else if (destination) location.assign(destination.href);
    });
    editor.append(document.getElementById("afx-information"));
    mount.append(editor);
})();
