const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {watcherImporter} = require('../watcher-import');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'sv-import-'));
  const docs = new Map(), uploads = [];
  const collection = {
    doc(id) {
      return {
        get:async()=>({exists:docs.has(id),data:()=>docs.get(id)}),
        async create(track) {
          if (collection.offline) throw Error('offline');
          if (docs.has(id)) throw Object.assign(Error('already exists'),{code:6});
          docs.set(id,track);
        }
      };
    },
    where(field,op,name) {
      assert.equal(field,'fileName');
      assert.equal(op,'==');
      return {get:async()=>({docs:[...docs.values()].filter(d=>d.fileName===name).map(d=>({data:()=>d}))})};
    }
  };
  const upload = async (file,id)=>{
    uploads.push(id);
    return {secure_url:'https://example.org/'+id};
  };
  const importer = watcherImporter(collection,upload);
  function file(name,bytes) {
    const src = path.join(dir,name);
    fs.writeFileSync(src,bytes);
    return (run=importer)=>run({name,size:bytes.length,path:src},async id=>({id,fileName:name,fileSize:bytes.length}));
  }
  t.after(()=>{for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);});
  return {docs,uploads,file,collection,restart:()=>watcherImporter(collection,upload)};
}

test('parallel copies, renames and watcher restarts keep a single recording and preserve edits',async t=>{
  const v=fixture(t);
  const a=v.file('a.mp3','one'), b=v.file('b.mp3','one');
  const results=await Promise.all([a(),b()]);
  assert.equal(results.filter(r=>r.duplicate).length,1);
  results[0].track.title='Edited';
  const again=await b(v.restart());
  assert.equal(again.track.title,'Edited');
  assert.equal(v.uploads.length,1);
  assert.equal(v.docs.size,1);
});

test('legacy and recycled web imports match on name and size without a new upload',async t=>{
  const v=fixture(t);
  v.docs.set('old',{fileName:'a.mp3',fileSize:3,deletedAt:13});
  assert.equal((await v.file('a.mp3','one')()).duplicate,true);
  assert.equal(v.uploads.length,0);
  assert.equal((await v.file('a.mp3','longer')()).duplicate,false);
});

test('retry after failed document creation uses the same asset ID and different bytes stay distinct',async t=>{
  const v=fixture(t);
  const run=v.file('a.mp3','one');
  v.collection.offline=true;
  await assert.rejects(run(),/offline/);
  v.collection.offline=false;
  await run(v.restart());
  assert.equal(v.uploads[0],v.uploads[1]);
  await v.file('a.mp3','two')();
  assert.equal(v.docs.size,2);
});
