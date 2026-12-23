const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const format = require("../web/ppaaaaa.js");

const source = fs.readFileSync(path.join(__dirname, "../web/player.js"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "../web/index.html"), "utf8");
const png = format.fromDataURL("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");

// Simulates event targets, clock and blob URLs, not rendering or a browser.
function makeTarget() {
    const listeners = new Map();
    return {
        style: {}, value: "", files: [], textContent: "", disabled: false,
        addEventListener(name, fn) { listeners.set(name, fn); },
        async fire(name, event = {}) { return listeners.get(name)?.(event); }
    };
}
async function setup(published, network) {
    const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)]
        .map(([,id])=>[id,makeTarget()]));
    const document = {...makeTarget(), getElementById: id=>elements.get(id) || null};
    const window = {...makeTarget(), ...(published || {})};
    if (published) {
        for (const id of ["panetix-file","panetix-status","panetix-title","panetix-description"]) elements.delete(id);
    }
    const timers = new Map(), urls = new Map();
    let serial = 0;
    const context = {
        document, window, PpaaaaaFormat: format,
        URL: {
            createObjectURL(blob) { const url="blob:test/"+(++serial);urls.set(url,blob);return url; },
            revokeObjectURL(url) { urls.delete(url); }
        },
        setInterval(fn,delay) { const id=++serial;timers.set(id,{fn,delay});return id; },
        clearInterval(id) { timers.delete(id); }
    };
    if (network) {
        document.querySelector = () => network.stage;
        Object.assign(context, {URL, AbortController, setTimeout, clearTimeout,
            location:new URL("https://site.test/"), fetch:network.fetch});
    }
    vm.runInNewContext(source,context);
    await document.fire("DOMContentLoaded");
    const $ = id=>elements.get(id);
    const load = async file=>{ $("panetix-file").files=[file]; await $("panetix-file").fire("change"); };
    const tick = ()=>{ for (const {fn} of timers.values()) fn(); };
    return {$,window,urls,timers,load,tick};
}

test("standalone playback loads both aliases, updates frames and pauses on scrubbing", async()=>{
    const a=await setup();
    const {$,load,tick,timers,urls}=a;
    assert.equal($("frame-display").hidden,true);
    assert.equal($("play-pause-btn").disabled,true);
    const archive=await format.exportFile({
        title:"Проба",description:"Текст",tags:[],fps:20,width:1,height:1,
        frame_backgrounds:["#000000","#ffffff"]
    },[png,png]);
    for (const extension of format.EXTENSIONS) {
        await load(new File([archive],"test"+extension));
        assert.equal($("panetix-title").textContent,"Проба");
        assert.equal($("panetix-description").textContent,"Текст");
        assert.equal($("frame-counter").textContent,"1 / 2");
        assert.equal($("frame-display").hidden,false);
        assert.equal($("frame-display").style.backgroundColor,"#000000");
        assert.equal(timers.size,1);
        assert.equal([...timers.values()][0].delay,50);
        assert.equal(urls.size,2);
        tick();
        assert.equal($("frame-counter").textContent,"2 / 2");
        assert.equal($("frame-display").style.backgroundColor,"#ffffff");
        tick();
        assert.equal($("frame-counter").textContent,"1 / 2");
        $("frame-slider").value="1";
        await $("frame-slider").fire("input");
        assert.equal(timers.size,0);
        assert.equal($("frame-counter").textContent,"2 / 2");
        await $("play-pause-btn").fire("click");
        assert.equal(timers.size,1);
    }
    const before=$("frame-display").src;
    await load(new File(["broken"],"bad.2p5a"));
    assert.match($("panetix-status").textContent,/Ошибка/);
    assert.equal($("frame-display").src,before);
    assert.equal(urls.size,2);
    await a.window.fire("pagehide",{persisted:false});
    assert.equal(urls.size,0);
    assert.equal(timers.size,0);
});

test("published site cartoons play without a local file input or codec interaction", async()=>{
    const data={framesData:["frame-one","frame-two"],frameBackgrounds:["#ffffff","#000000"],fps:10};
    const {$,tick,timers}=await setup(data);
    assert.equal($("frame-display").src,"frame-one");
    assert.equal($("frame-counter").textContent,"1 / 2");
    assert.equal([...timers.values()][0].delay,100);
    tick();
    assert.equal($("frame-display").src,"frame-two");
    assert.equal($("frame-display").style.backgroundColor,"#000000");
    await $("play-pause-btn").fire("click");
    assert.equal(timers.size,0);
});

test("stream cancels stale seeks, retries failures and prefetches individual PNGs", async () => {
    const wheel = {};
    const requests = [];
    const network = {
        stage: {dataset:{url:"/frames/", count:"52", fps:"12", version:"v1"}, querySelector:()=>wheel},
        fetch(url, {signal}) {
            return new Promise(resolve => requests.push({url, signal, resolve}));
        }
    };
    const {$, tick} = await setup({}, network);
    const slider = $("frame-slider");
    assert.equal(requests[0].url.search, "?index=0&version=v1");
    assert.equal(wheel.hidden, false);
    slider.value = 49;
    const seek = slider.fire("input");
    assert.equal(requests[0].signal.aborted, true);
    assert.equal(requests[1].url.searchParams.get("index"), "49");
    requests[0].resolve({ok:false, status:409});
    requests[1].resolve({ok:false, status:503});
    await seek;
    assert.equal($("play-pause-btn").textContent, "Повторить");
    await $("play-pause-btn").fire("click");
    const pngResponse = {
        ok:true, headers:{get:()=>"#000000"},
        blob:async()=>new Blob([png], {type:"image/png"})
    };
    requests[2].resolve(pngResponse);
    await new Promise(setImmediate);
    assert.equal($("frame-counter").textContent, "50 / 52");
    assert.equal(requests[3].url.searchParams.get("index"), "50");
    assert.equal($("frame-display").style.backgroundColor, "#000000");
    tick();
    assert.equal($("frame-counter").textContent, "50 / 52");
    requests[3].resolve(pngResponse);
    await new Promise(setImmediate);
    assert.equal($("frame-counter").textContent, "51 / 52");
    await $("play-pause-btn").fire("click");
    for (const request of requests.slice(4)) request.resolve(pngResponse);
});
