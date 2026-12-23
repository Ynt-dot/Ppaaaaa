const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname,"../..");
function resolveComponent(name) {
    const pinned=path.join(root,"components",name,"web","ppaaaaa.js");
    const sibling=path.join(root,"..",name,"web","ppaaaaa.js");
    return fs.existsSync(pinned)?pinned:sibling;
}
const editorPath=resolveComponent("AnimateFX");
const playerPath=resolveComponent("Panetix");
test("Animate FX and Panetix use identical codecs for 1.0",()=>{
    assert.deepEqual(fs.readFileSync(editorPath),fs.readFileSync(playerPath));
});
test("Panetix plays the file created by Animate FX", async()=>{
    const editor=require(editorPath),player=require(playerPath);
    const blob=editor.fromDataURL("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
    const source={title:"Мульт",description:"Тест",tags:["a"],fps:15,width:1,height:1,
        frame_backgrounds:["#000000","#ffffff"]};
    const file=await editor.exportFile(source,[blob,blob]);
    const result=await player.importFile(file,"1.0.0");
    assert.equal(result.metadata.format_version,"1.0");
    for(const key of Object.keys(source)) assert.deepEqual(result.metadata[key],source[key]);
    assert.equal(result.frames.length,2);
    assert.deepEqual(Buffer.from(await result.frames[1].arrayBuffer()),Buffer.from(await blob.arrayBuffer()));
});
