const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
require('./helpers/data-scripts').loadDataScripts();

const songs = [
  { title:'Café / Live', audioURL:'https://example.org/a.mp3' },
  { title:'Café / Live', audioURL:'https://example.org/b.wav?v=1' }
];

test('ZIP preserves order, Unicode, repeated titles, formats and original audio bytes', async () => {
  const tracks = [new Blob(['abcd'], { type:'audio/mpeg' }), new Blob([Uint8Array.of(255,0,1)])];
  const archive = await playlistArchive(songs, (_,i) => tracks[i]);
  assert.equal(archive.type, 'application/zip');
  const files = await readZipEntries(archive);
  assert.deepEqual(files.map(f => f.name), ['001 - Café Live.mp3','002 - Café Live.wav']);
  for (const [i,file] of files.entries()) {
    const audio = await file.read();
    assert.deepEqual(await audio.arrayBuffer(), await tracks[i].arrayBuffer());
  }
  assert.equal(playlistCRC(new TextEncoder().encode('123456789')), 0xcbf43926);
  const view = new DataView(await archive.arrayBuffer());
  assert.equal(view.getUint32(14,true), 0xed82cd11);
  assert.equal(view.getUint32(view.getUint32(view.byteLength - 6,true) + 16,true), 0xed82cd11);
});

test('unsafe paths and unsupported extensions never become archive paths', () => {
  const name = playlistZipName({ title:'../../a\\b:*?', fileName:'test.exe' }, 10, 'application/octet-stream');
  assert.doesNotMatch(name, /[\\/:*?]/);
  assert.match(name, /^011 - .*\.audio$/);
  assert.equal(playlistZipName({ title:'X', fileName:'x.mp3' }, 1, 'audio/flac'), '002 - X.flac');
});

test('empty, truncated and oversized archives fail without returning a partial file', async () => {
  await assert.rejects(playlistArchive([], () => {}), /non-empty/);
  await assert.rejects(playlistArchive(songs, () => new Blob()), /Empty/);
  await assert.rejects(playlistArchive(songs, () => ({ type:'audio/mp3', size:0xffffffff })), /4 GB/);
  await assert.rejects(playlistArchive(songs, (_,i) => {
    if (i) throw Error('lost connection');
    return new Blob(['song']);
  }), /lost connection/);
});

function browser() {
  const v = vm.createContext({
    playlistArchive, AbortController, safeFileName, playlists:[{ id:'p', name:'Road Trip' }],
    getPlaylistTracks: () => songs, document:{ getElementById: () => null },
    messages:[], downloads:[], showToast: msg => v.messages.push(msg),
    downloadBlob: (...args) => v.downloads.push(args),
    fetch: async () => new Response('music', { headers:{ 'Content-Type':'audio/mpeg' } })
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/features/playlist-download.js'),'utf8'), v);
  return v;
}

test('a failed audio request releases the download lock and retry saves exactly one ZIP', async () => {
  const v = browser();
  const ok = v.fetch;
  for (const response of [new Response('no', { status:403 }), new Response('login page'), new Response('part',{ status:206 })]) {
    v.fetch = async () => response;
    await v.downloadPlaylistZip('p');
    assert.equal(v.downloads.length,0);
    assert.equal(v._playlistDownload,null);
  }
  v.fetch = ok;
  await v.downloadPlaylistZip('p');
  assert.equal(v.downloads.length,1);
  assert.equal(v.downloads[0][0],'road-trip.zip');
  assert.equal((await readZipEntries(v.downloads[0][2])).length,2);
});

test('cancellation stops the next audio request and prevents simultaneous downloads', async () => {
  const v = browser();
  const ok = v.fetch;
  let calls = 0;
  v.fetch = () => { calls++; return ok(); };
  const running = v.downloadPlaylistZip('p');
  await v.downloadPlaylistZip('p');
  v.cancelPlaylistZip();
  await running;
  assert.equal(calls,1);
  assert.equal(v.downloads.length,0);
  assert.equal(v._playlistDownload,null);
  assert.match(v.messages.at(-1),/cancelled/);
});
