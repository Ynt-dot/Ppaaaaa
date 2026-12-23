const test = require("node:test");
const assert = require("node:assert/strict");
const {deflateRawSync} = require("node:zlib");
const f = require("../web/ppaaaaa.js");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
const meta = {format_version:"1.0",editor:{name:"Animate FX",version:"1.0.1"},
    title:"Тест",description:"<script>",tags:["кот"],fps:12,width:1,height:1,
    frame_count:2,frame_backgrounds:["#000000","#ffffff"]};
const input = () => [new Blob([png]),new Blob([png])];
const crc = bytes => {
    let c=0xffffffff;
    for (const byte of bytes) {
        c^=byte;
        for(let i=0;i<8;i++) c=(c>>>1)^((c&1)?0xedb88320:0);
    }
    return (c^0xffffffff)>>>0;
};
// Independent fixture builder; supports deliberately malformed entries.
function zip(entries,method=8) {
    const body=[],dir=[];
    let offset=0;
    for(const [name,value] of entries) {
        const n=Buffer.from(name),raw=Buffer.from(value),data=method===8?deflateRawSync(raw):raw;
        const l=Buffer.alloc(30),c=Buffer.alloc(46),checksum=crc(raw);
        l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(method,8);
        l.writeUInt32LE(checksum,14);l.writeUInt32LE(data.length,18);l.writeUInt32LE(raw.length,22);l.writeUInt16LE(n.length,26);
        c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(method,10);
        c.writeUInt32LE(checksum,16);c.writeUInt32LE(data.length,20);c.writeUInt32LE(raw.length,24);
        c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);
        body.push(l,n,data);dir.push(c,n);offset+=l.length+n.length+data.length;
    }
    const central=Buffer.concat(dir),end=Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);
    end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);
    return Buffer.concat([...body,central,end]);
}
const files = (m=meta) => [["metadata.json",JSON.stringify(m)],["frames/000001.png",png],["frames/000002.png",png]];
test("round trip preserves frames and metadata",async()=>{
    const result=await f.importFile(await f.exportFile(meta,input()));
    assert.deepEqual(result.metadata,meta);
    assert.deepEqual(Buffer.from(await result.frames[0].arrayBuffer()),png);
});
test("both filename extensions identify the same format",async()=>{
    const archive=await f.exportFile(meta,input());
    assert.equal(f.downloadName("Мульт"),"Мульт.ppaaaaa");
    assert.equal(f.downloadName("Мульт",".2p5a"),"Мульт.2p5a");
    assert.throws(()=>f.downloadName("Мульт",".zip"));
    for (const extension of f.EXTENSIONS) {
        const file=new File([archive],f.downloadName("Мульт",extension));
        const result=await f.importFile(file);
        assert.deepEqual(result.metadata,meta);
        assert.deepEqual(Buffer.from(await result.frames[0].arrayBuffer()),png);
        await assert.rejects(f.importFile(new File(["broken"],file.name)));
    }
});
test("deflate ZIP, order comes from names",async()=>{
    const result=await f.importFile(new Blob([zip(files().reverse())]));
    assert.equal(result.frames.length,2);
    assert.deepEqual(result.metadata.frame_backgrounds,meta.frame_backgrounds);
});
test("version matrix",()=>{
    for(const p of ["1.0.0","1.0.99","1.1.0","1.5.3"]) f.checkCompatibility("1.0",p);
    f.checkCompatibility("1.1","1.1.9");
    for(const [m,p] of [["1.1","1.0.9"],["2.0","1.9.0"],["1.9","2.0.0"]])
        assert.throws(()=>f.checkCompatibility(m,p),new RegExp(m.replace(".","\\.")+".*"+p.replaceAll(".","\\.")));
    for(const m of ["1","1.0.0","01.0","1.-1",null]) assert.throws(()=>f.checkCompatibility(m));
});
test("version mismatch rejected before decoding", async()=>{
    await assert.rejects(f.importFile(new Blob([zip(files({...meta,format_version:"1.1",editor:{name:"Animate FX",version:"1.1.0"}}))])),/1\.1.*1\.0\.1/);
});
test("metadata bounds",()=>{
    for(const bad of [{fps:0},{fps:31},{fps:1.5},{width:3001},{height:2001},{frame_count:5001},
        {frame_count:0},{frame_backgrounds:["red","#ffffff"]},{frame_backgrounds:[]},
        {tags:"tag"},{title:""},{editor:{name:"Animate FX",version:"1.1.0"}}])
        assert.throws(()=>f.validateMetadata({...meta,...bad}));
});
test("traversal, duplicate, extra, missing frame",async()=>{
    for(const entries of [
        [...files(),["../escape.png",png]],
        [...files(),["frames/000001.png",png]],
        [...files(),["extra.txt","x"]],
        files().slice(0,2),
        [files()[0],files()[1],["frames/000003.png",png]]
    ]) await assert.rejects(f.importFile(new Blob([zip(entries)])));
});
test("truncated archive and trailing garbage",async()=>{
    const data=zip(files());
    for(const b of [data.subarray(0,data.length-2),Buffer.concat([data,Buffer.from("x")])])
        await assert.rejects(f.importFile(new Blob([b])));
});
test("CRC corruption in stored ZIP",async()=>{
    const data=zip(files(),0);data[45]^=1;
    await assert.rejects(f.importFile(new Blob([data])));
});
test("archive bomb size and inconsistent header",async()=>{
    const data=zip(files());
    const start=data.readUInt32LE(data.length-6);
    data.writeUInt32LE(0x7fffffff,start+24);
    await assert.rejects(f.importFile(new Blob([data])),/лимит/);
    const mismatch=zip(files());mismatch.writeUInt32LE(1,22);
    await assert.rejects(f.importFile(new Blob([mismatch])),/ZIP/);
});
test("reject non-PNG, bad PNG CRC, mismatched dimensions",async()=>{
    const bad=Buffer.from(png);bad[30]^=1;
    for(const b of [Buffer.from("<svg/>"),bad,png.subarray(0,30)]) {
        const entries=files();entries[1][1]=b;
        await assert.rejects(f.importFile(new Blob([zip(entries)])));
    }
    await assert.rejects(f.exportFile({...meta,width:2},input()),/Размер PNG/);
});
test("optional preview validated but not decoded",async()=>{
    const gif=Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7","base64");
    await f.importFile(new Blob([zip([...files(),["preview.gif",gif]])]));
    await assert.rejects(f.importFile(new Blob([zip([...files(),["preview.gif","wrong"]])])),/GIF/);
});
