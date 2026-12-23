const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const codec = require("../web/ppaaaaa.js");
const source = fs.readFileSync(path.join(__dirname,"../web/drafts.js"),"utf8") + "\n" + fs.readFileSync(path.join(__dirname,"../web/editor.js"),"utf8");
const standalone = fs.readFileSync(path.join(__dirname,"../web/index.html"),"utf8");
const imageData = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const png = codec.fromDataURL(imageData);

// Mock the event targets, modal and 1x1 canvas. The real editor code and
// format codec run unchanged; this does not test actual canvas rendering.
function element() {
    const listeners = new Map(), classes = new Set();
    const e = {
        files:[], value:"", textContent:"", dataset:{}, children:[],
        width:1, height:1, style:{setProperty(){}},
        classList:{
            add(c){classes.add(c);}, remove(c){classes.delete(c);},
            toggle(c,flag){if(flag) classes.add(c);else classes.delete(c);},
            contains(c){return classes.has(c);}
        },
        addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,[]);listeners.get(name).push(fn);},
        async fire(name,event={}){for(const fn of listeners.get(name)||[])await fn(event);},
        appendChild(el){this.children.push(el);}, removeAttribute(){},
        getContext(){return canvasContext;},toDataURL(){return imageData;},
        toBlob(cb){cb(png);}, getBoundingClientRect(){return {width:1,height:1,left:0,top:0};}
    };
    Object.defineProperty(e,"innerHTML",{set(){e.children=[];},get(){return "";}});
    const canvasContext={
        clearRect(){},drawImage(){},fillRect(){},beginPath(){},moveTo(){},
        lineTo(){},stroke(){},closePath(){},putImageData(){},
        getImageData(){return {data:new Uint8ClampedArray(4)};}
    };
    return e;
}
async function setup({published=false,guest=false}={}) {
    const els = new Map([...standalone.matchAll(/\bid="([^"]+)"/g)].map(([,id])=>[id,element()]));
    const $ = id=>els.get(id);
    $("frame-backgrounds-data").textContent='["#000000"]';
    $("file-extension").value=".ppaaaaa";
    if(published) for(const id of ["editor-form","confirm-save","frame-backgrounds-input","title-input","fps-input","tags-input","description-input","frames-input"])
        els.set(id,element());
    if(guest) for(const id of ["cartoon-file","import-file","export-file","file-extension"]) els.delete(id);
    const ink=element();ink.dataset.color="#ffffff";
    const workspace=element(), root=element();
    root.dataset.siteTheme="default";
    const document={
        ...element(), body:element(), documentElement:root, cookie:"csrftoken=dummy",
        getElementById:id=>$(id)||null,
        createElement:()=>element(),
        querySelector:s=>s===".editor-left"?workspace:s===".color-btn.ink-color"?ink:null,
        querySelectorAll:s=>s===".color-btn"?[ink]:[]
    };
    const window={...element(),location:{pathname:"/create/",search:"",href:""}};
    const alerts=[],downloads=[],requests=[];
    let answer=true, confirmations=0, modalOpen=false;
    class Image {
        constructor(){this.naturalWidth=1;this.naturalHeight=1;}
        set src(value){this._src=value;queueMicrotask(()=>this.onload?.());}
    }
    window.publishCartoon = async (form, payload) => {
        requests.push({form, payload});
        return {redirect_url:"/cartoon/1/", verified_frames:requests.length-1};
    };
    const context=vm.createContext({
        document,window,Image,Blob,atob,setTimeout,crypto:require("node:crypto").webcrypto,
        location:Object.assign(window.location,{assign(url){this.href=url;}}),
        bootstrap:{Modal:class{show(){modalOpen=true;}hide(){modalOpen=false;}}},
        alert:msg=>alerts.push(msg),confirm:()=>{confirmations++;return answer;},
        console:{log(){}},setInterval:()=>1,clearInterval(){},
        PpaaaaaFormat:guest?undefined:{
            ...codec,
            toDataURL:async blob=>"data:image/png;base64,"+Buffer.from(await blob.arrayBuffer()).toString("base64"),
            download:(blob,title,ext)=>downloads.push({blob,name:codec.downloadName(title,ext)})
        }
    });
    vm.runInContext(source,context);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(workspace.inert,false,"editor initialized");
    const open=async file=>{$("cartoon-file").files=[file];await $("cartoon-file").fire("change");};
    const state=()=>JSON.parse(vm.runInContext("JSON.stringify({frames,frameBgs,currentFrameIndex})",context));
    return {context,$,window,open,state,alerts,downloads,requests,setConfirm:v=>{answer=v;},
        confirmations:()=>confirmations,modalOpen:()=>modalOpen};
}

test("standalone editor adds frames, changes backgrounds, exports both extensions and imports safely",async()=>{
    const a=await setup();
    const {$,state,open,downloads}=a;
    assert.equal(state().frames.length,1);
    await $("add-frame").fire("click");
    assert.equal(state().frames.length,2);
    await $("bg-toggle").fire("click");
    assert.deepEqual(state().frameBgs,["#000000","#ffffff"]);
    await $("save-btn").fire("click");
    assert.equal(a.modalOpen(),true);
    $("modal-title").value="Тест";
    $("modal-fps").value="15";
    $("modal-description").value="Описание";
    $("modal-tags").value="кот, мультик";
    for (const ext of codec.EXTENSIONS) {
        $("file-extension").value=ext;
        await $("export-file").fire("click");
        assert.equal(downloads.at(-1).name,"Тест"+ext);
        const result=await codec.importFile(downloads.at(-1).blob);
        assert.equal(result.metadata.format_version,"1.0");
        assert.equal(result.metadata.editor.version,"1.0.2");
        assert.equal(result.metadata.fps,15);
        assert.deepEqual(result.metadata.tags,["кот","мультик"]);
        assert.deepEqual(result.metadata.frame_backgrounds,["#000000","#ffffff"]);
    }
    assert.equal(a.requests.length,0);
    await $("delete-frame").fire("click");
    assert.equal(state().frames.length,1);
    await $("add-frame").fire("click");
    const before=state();
    a.setConfirm(false);
    await open(new File([downloads[0].blob],downloads[0].name));
    assert.deepEqual(state(),before);
    assert.equal(a.confirmations(),1);
    a.setConfirm(true);
    await open(new File(["broken"],"broken.2p5a"));
    assert.deepEqual(state(),before);
    for(const d of downloads){
        await open(new File([d.blob],d.name));
        assert.equal(state().frames.length,2);
        assert.equal($("modal-title").value,"Тест");
        assert.deepEqual(state().frameBgs,["#000000","#ffffff"]);
    }
});

test("site editor retains publication flow, including for guests without local file controls",async()=>{
    for(const guest of [true,false]){
        const a=await setup({published:true,guest});
        const {$,requests,window}=a;
        await $("save-btn").fire("click");
        $("modal-title").value="Publication";
        $("modal-fps").value="10";
        await $("confirm-save").fire("click");
        assert.equal(requests.length,1);
        assert.equal(requests[0].form,$("editor-form"));
        assert.equal(JSON.parse(await requests[0].payload.text()).length,1);
        assert.deepEqual(JSON.parse($("frame-backgrounds-input").value),["#000000"]);
        assert.equal(window.location.href,"");
        await $("confirm-save").fire("click");
        assert.equal(window.location.href,"/cartoon/1/");
    }
});

test("binary publication reuses reordered originals and retries only a failed PNG", async () => {
    const {context} = await setup({published:true,guest:true});
    context.framesData = ["old-a", "old-b"];
    const form = {dataset:{revision:"v1"}};
    const a = "data:image/png;base64,AQ==", b = "data:image/png;base64,Ag==";
    const calls = [];
    const transport = {
        begin: async () => ({batch:"batch"}),
        async part(form, batch, part, png, progress) {
            assert.equal(batch,"batch");
            assert.equal(png.type,"image/png");
            calls.push([part,...new Uint8Array(await png.arrayBuffer())]);
            if (calls.length === 2) throw Object.assign(new Error("offline"),{retryable:true});
            progress(100);
            return {part};
        },
        finish: async (form, batch, refs) => Array.from(refs)
    };
    const plan = await context.publishFrames(form, ["old-b",a,"old-a",b,a], transport, ()=>{});
    assert.deepEqual(plan, [1,-1,0,-2,-1]);
    assert.deepEqual(calls, [[0,1],[1,2],[1,2]]);
    assert.deepEqual(await context.publishFrames(form, ["old-a"], transport, ()=>{}), [0]);
    assert.equal(calls.length, 3);
});
