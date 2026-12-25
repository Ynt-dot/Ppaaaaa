const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const js = fs.readFileSync(path.join(__dirname, "../static/cartoons/js/panetix-adapter.js"), "utf8");

function mount(fetch, url = "/frames/", apiVersion = "1.0") {
    const player = {
        ready:true, apiVersion,
        dataset:{url, count:"3", version:"v+1", width:"10", height:"20", fps:"12"},
        hasAttribute:() => true, addEventListener() {},
        async loadSource(value) { this.source = value; }
    };
    vm.runInNewContext(js, {
        document:{querySelectorAll:() => [player]}, location:new URL("https://site.test/"),
        matchMedia:() => ({matches:false}), Blob, URL, fetch
    });
    return player.source;
}

test("adapter validates API and origin before opening", () => {
    assert.equal(mount(null, "https://other.test/"), undefined);
    assert.equal(mount(null, "/frames/", "2.0"), undefined);
    assert.ok(mount(null, "/frames/", "1.10"));
});

test("revision and cancellation reach the frame endpoint", async () => {
    const controller = new AbortController();
    const src = mount(async (url, options) => {
        assert.equal(url.searchParams.get("version"), "v+1");
        assert.equal(url.searchParams.get("index"), "1");
        assert.equal(options.signal, controller.signal);
        assert.equal(options.redirect, "error");
        return new Response("frame", {headers:{"Content-Type":"image/png","X-Frame-Background":"#000000"}});
    });
    const result = await src.getFrame(1, controller.signal);
    assert.equal(result.image.type,"image/png");
    assert.equal(result.background,"#000000");
    await assert.rejects(src.getFrame(3, controller.signal), {name:"RangeError"});
    controller.abort();
    await assert.rejects(src.getFrame(0, controller.signal), {name:"AbortError"});
});

test("missing, changed, empty, oversized and invalid responses reject", async () => {
    const headers = {"Content-Type":"image/png","X-Frame-Background":"#ffffff"};
    for (const [response, code] of [
        [new Response("", {status:409}), "SOURCE_CHANGED"],
        [new Response("", {status:404}), "FRAME_LOAD_FAILED"],
        [new Response("", {headers}), "FRAME_LOAD_FAILED"],
        [new Response("x", {headers:{...headers,"Content-Length":"33554433"}}), "LIMIT_EXCEEDED"],
        [new Response("x", {headers:{...headers,"Content-Type":"text/html"}}), "FRAME_LOAD_FAILED"],
        [new Response("x", {headers:{...headers,"X-Frame-Background":"red"}}), "FRAME_LOAD_FAILED"],
        [null, "FRAME_LOAD_FAILED"]
    ]) {
        const src = mount(async () => {
            if (!response) throw new TypeError("network");
            return response;
        });
        await assert.rejects(src.getFrame(1, new AbortController().signal), {code});
    }
});
