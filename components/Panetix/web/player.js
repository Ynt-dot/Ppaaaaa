/* Panetix 1.0.0, shared by standalone and Ppaaaaa. */
(() => {
    "use strict";
    const VERSION = "1.0.0";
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
        function show(index) {
            if (index < 0 || index >= frames.length) return;
            current = index;
            image.src = frames[index];
            image.style.backgroundColor = backgrounds[index] || "#ffffff";
            slider.value = index;
            counter.textContent = (index+1) + " / " + frames.length;
        }
        function pause() {
            clearInterval(interval); interval = null;
            button.textContent = "▶️ Воспроизвести";
        }
        function play() {
            if (interval !== null || !frames.length) return;
            button.textContent = "⏸️ Пауза";
            interval = setInterval(() => show((current+1)%frames.length),1000/fps);
        }
        function release() {
            for (const url of urls) URL.revokeObjectURL(url);
            urls = [];
        }
        function load(data, colors, rate, ownedUrls = []) {
            pause(); release();
            frames=data; backgrounds=colors; fps=rate; urls=ownedUrls;
            slider.max=frames.length-1; button.disabled=false; slider.disabled=false;
            image.hidden=false; show(0); play();
        }
        button.addEventListener("click",()=>interval === null ? play() : pause());
        slider.addEventListener("input",()=>{ pause(); show(Number(slider.value)); });
        if (window.framesData?.length) load(window.framesData,window.frameBackgrounds || [],window.fps || 12);
        else { slider.disabled=true; button.disabled=true; image.hidden=true; }
        input?.addEventListener("change",async()=>{
            const file=input.files[0]; input.value="";
            if(!file) return;
            input.disabled=true; status.textContent="Проверка файла…";
            try {
                const {metadata:m,frames:blobs}=await PpaaaaaFormat.importFile(file,VERSION);
                const next=blobs.map(blob=>URL.createObjectURL(blob));
                load(next,m.frame_backgrounds,m.fps,next);
                title.textContent=m.title;
                description.textContent=m.description;
                status.textContent=m.frame_count+" кадров · "+m.fps+" FPS · "+m.width+" × "+m.height+" · Формат "+m.format_version;
            } catch(error) {
                status.textContent="Ошибка: "+error.message;
            } finally { input.disabled=false; }
        });
        window.addEventListener("pagehide",event=>{pause();if(!event.persisted) release();});
    });
})();
