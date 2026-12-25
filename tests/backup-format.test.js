"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const g = require("./helpers/data-scripts.js").loadDataScripts();

test("validateBackup names the problem with a file, or returns ''", () => {
  const ok = { app: "sonicvault", format: g.BACKUP_FORMAT, tracks: [], playlists: [] };
  assert.equal(g.validateBackup(ok), "");
  assert.equal(g.validateBackup({ tracks: [], playlists: [] }), "");
  assert.match(g.validateBackup(null), /not a SonicVault backup/);
  assert.match(g.validateBackup([]), /not a SonicVault backup/);
  assert.match(g.validateBackup({ ...ok, app: "pokerhq" }), /different app/);
  assert.match(g.validateBackup({ ...ok, playlists: undefined }), /missing its tracks or playlists/);
  assert.match(g.validateBackup({ ...ok, format: g.BACKUP_FORMAT + 1 }), /newer version/);
});

test("buildM3U writes an extended playlist other players can open", () => {
  const text = g.buildM3U([
    { title: "A\nB", duration: 61.6, audioURL: "https://x/a.mp3" },
    { title: "", duration: 0, audioURL: "https://x/b.mp3" },
  ], "Mix\r\nOne");
  assert.equal(text, [
    "#EXTM3U",
    "#PLAYLIST:Mix One",
    "#EXTINF:62,A B",
    "https://x/a.mp3",
    "#EXTINF:-1,Untitled",
    "https://x/b.mp3",
    "",
  ].join("\n"));
  assert.doesNotMatch(g.buildM3U([], ""), /#PLAYLIST/);
});

test("only streamable http(s) tracks are exported to M3U", () => {
  const list = [{ audioURL: "https://a" }, { audioURL: "HTTP://b" }, { audioURL: "data:audio/mp3;base64,AA" }, {}];
  assert.deepEqual(g.getExportableTracks(list).map((t) => t.audioURL), ["https://a", "HTTP://b"]);
});

test("export file names are slugged and stamped", () => {
  assert.equal(g.safeFileName("  Late Night: Vol. 2! "), "late-night-vol-2");
  assert.equal(g.safeFileName("!!!"), "sonicvault");
  assert.match(g.backupStamp(), /^\d{8}-\d{4}$/);
});

test('backup validation rejects unsafe identities, broken song details and malformed containers', () => {
  const ok = {tracks:[{id:'a'}],playlists:[]};
  for (const patch of [
    {format:'future'}, {format:0}, {format:[1]}, {app:''},
    {settings:[]}, {settings:null}, {projects:[{id:'p'},{id:'p'}]},
    ...['','a/b','__proto__','constructor','..'].map(id=>({tracks:[{id}]})),
    {tracks:[{id:'a',title:{}}]}, {tracks:[{id:'a',audioURL:'javascript:alert(1)'}]},
    {tracks:[{id:'a',audioData:'data:text/html,bad'}]}, {tracks:[{id:'a',instrumentalURL:'http://'}]},
    {tracks:[{id:'a',coverURL:7}]}, {tracks:[{id:'a',coverURL:'https://example.com/a.jpg'}]},
    {playlists:[{id:'p',trackIds:'a'}]}, {playlists:[{id:'p',trackIds:[null]}]},
    {playlists:[{id:'p',tracks:[null]}]}, {playlists:[{id:'p',rules:[]}]}
  ]) assert.ok(g.validateBackup({...ok,...patch}),JSON.stringify(patch));
  assert.equal(g.validateBackup({...ok,tracks:[{id:'legacy',audioData:'data:audio/mp3;base64,YQ=='}]}),'');
  assert.equal(g.validateBackup({...ok,tracks:[{id:'a',coverURL:'https://res.cloudinary.com/x/image/upload/v1/a.jpg',coverAt:5}]}),'');
  assert.equal(g.validateBackup({...ok,playlists:[{id:'smart',rules:{genre:'pop'}}]}),'');
});

test('restore preview compares by ID, ignores field order and distinguishes bin changes', () => {
  const current={tracks:[
    {id:'same',title:'Same',nested:{x:1,y:2}}, {id:'gone'}, {id:'to-bin'}, {id:'from-bin',deletedAt:1}, {id:'edited'}
  ], playlists:[{id:'p',trackIds:['edited']}], projects:[{id:'project',takes:['gone']}], settings:{theme:'dark'}};
  const backup={tracks:[
    {nested:{y:2,x:1},title:'Same',id:'same'}, {id:'to-bin',deletedAt:2}, {id:'from-bin'}, {id:'edited',title:'New'},
    {id:'new',audioURL:'https://example.com/audio.mp3'}
  ],playlists:[{id:'p',trackIds:['new','to-bin','absent']},{id:'mix',rules:{genre:'jazz'}}],
    counts:{tracks:999},settings:{theme:'dark',aiWorker:{token:'ignore'}}};
  const original=JSON.stringify([current,backup]);
  const result=g.backupPreview(current,backup);
  for(const [key,id] of Object.entries({added:'new',updated:'edited',removed:'gone',recycled:'to-bin',restored:'from-bin'})){
    assert.deepEqual(result.tracks[key].map(row=>row.id),[id]);
  }
  assert.equal(result.active.tracks,4);
  assert.equal(result.active.recycled,1);
  assert.equal(result.recycledBefore,1);
  assert.equal(result.playlists.updated.length,1);
  assert.equal(result.playlists.added.length,1);
  assert.equal(result.keepProjects,true);
  assert.equal(result.projects.removed.length,0);
  assert.equal(result.settingsChanged,false);
  assert.deepEqual(result.missing.map(row=>row.count),[2,1]);
  assert.equal(result.noAudio.length,4);
  assert.equal(result.countMismatch,true);
  assert.equal(JSON.stringify([current,backup]),original);
  const replacement=g.backupPreview(current,{...backup,projects:[],settings:{theme:'light'}});
  assert.equal(replacement.projects.removed.length,1);
  assert.equal(replacement.settingsChanged,true);
});
