// Sources shared by the health report and the audio backup. A recording
// may also have a separate instrumental. Repeated URLs count only once.
function vaultAudioSource(track) {
  if (/^https?:\/\//i.test(track.audioURL || '')) return track.audioURL;
  if (/^data:audio\/[^,]+,.+/i.test(track.audioData || '')) return track.audioData;
  return '';
}

function vaultAudioFiles(list) {
  var files = new Map();
  function include(track, role, url, bytes) {
    if (!url) return;
    var entry = files.get(url);
    if (!entry) {
      entry = { url:url, title:track.title || 'Untitled', bytes:0, uses:[] };
      if (role === 'instrumental') entry.title += ' (instrumental)';
      else entry.fileName = track.fileName;
      files.set(url,entry);
    }
    if (Number.isSafeInteger(bytes) && bytes > 0) entry.bytes = Math.max(entry.bytes,bytes);
    entry.uses.push({ id:track.id, role:role });
  }
  list.forEach(function(track) {
    include(track,'recording',vaultAudioSource(track),Number(track.fileSize));
    include(track,'instrumental',track.instrumentalURL,0);
  });
  return Array.from(files.values());
}

function cloudAudioUsage(list) {
  var result = { bytes:0, unknown:0, files:0 };
  vaultAudioFiles(list).forEach(function(file) {
    if (!/^https?:\/\/res\.cloudinary\.com\//i.test(file.url)) return;
    result.files++;
    result.bytes += file.bytes;
    if (!file.bytes) result.unknown++;
  });
  return result;
}

function healthReport(list, hasArt, checks, pairs) {
  var result = { duplicates:[], artwork:[], lyrics:[], metadata:[], unavailable:[], uncertain:[], unchecked:0 };
  (pairs || findDuplicates(list)).forEach(function(pair) {
    result.duplicates.push({ track:pair.drop, note:'Possible copy of “' + (pair.keep.title || 'Untitled') + '”' });
  });
  list.forEach(function(t) {
    if (!hasArt(t)) result.artwork.push({ track:t, note:'No artwork on this device' });
    if (needsLyrics(t) && !t.instrumental) result.lyrics.push({ track:t, note:'No saved lyrics' });
    var missing = ['title','genre','mood','source'].filter(function(key) { return !String(t[key] || '').trim(); });
    if (missing.length) result.metadata.push({ track:t, note:'Missing ' + missing.join(', ') });
    var audio = vaultAudioSource(t);
    if (!audio) result.unavailable.push({ track:t, note:'No recording source' });
    function check(url,label) {
      if (!url || /^data:audio\//i.test(url)) return;
      var status = checks.get(url);
      if (!status) result.unchecked++;
      else if (status !== 'ok') {
        var bucket = status === 'unknown' ? result.uncertain : result.unavailable;
        bucket.push({ track:t, note:label + ' · ' + (status === 'unknown' ? 'could not verify' : status) });
      }
    }
    check(audio,'Recording');
    check(t.instrumentalURL,'Instrumental');
  });
  return result;
}

function audioResponseStatus(response) {
  if ([404,410].includes(response.status)) return 'HTTP ' + response.status;
  if (response.status !== 200 && response.status !== 206) return 'unknown';
  if (response.headers.get('Content-Length') === '0') return 'empty file';
  var type = (response.headers.get('Content-Type') || '').split(';')[0].trim();
  if (/^(audio\/|video\/|application\/(octet-stream|ogg)$)/i.test(type)) return 'ok';
  return type ? 'unexpected file type' : 'unknown';
}

// A normal JSON restore remains possible after extracting the ZIP. The
// separate index ties every stored file back to its track IDs and roles.
async function vaultAudioArchive(snapshot, read, signal) {
  var missing = snapshot.tracks.find(function(t) { return !vaultAudioSource(t); });
  if (missing) throw Error('Missing recording for “' + (missing.title || 'Untitled') + '”.');
  var files = vaultAudioFiles(snapshot.tracks);
  if (!files.length) throw Error('No recordings to back up.');
  var index = [];
  var json = function(data) { return new Blob([JSON.stringify(data,null,2)], {type:'application/json'}); };
  var metadata = json(snapshot);
  var size = files.reduce(function(n,f) { return n + f.bytes; },metadata.size);
  if (size >= 0xffffffff) throw Error('ZIP exceeds 4 GB.');
  return storedArchive(files.length + 2, async function(i) {
    if (i === 0) return { name:'vault.json', blob:metadata };
    if (i > files.length) return { name:'audio-index.json', blob:json(index) };
    var file = files[i-1];
    if (!/^https?:\/\/|^data:audio\//i.test(file.url)) throw Error('Unsupported audio source for “' + file.title + '”.');
    var blob = await read(file,i,files.length);
    var name = 'audio/' + playlistZipName({ title:file.title, audioURL:file.url, fileName:file.fileName },i-1,blob.type.split(';')[0]);
    index.push({ path:name, bytes:blob.size, uses:file.uses });
    return { name:name, blob:blob };
  },signal);
}

// Only read the metadata entry of a SonicVault ZIP. Reading the entire
// archive into one ArrayBuffer can exhaust memory on a phone.
async function readVaultZipMetadata(file) {
  var bad = new Error('Choose an intact SonicVault audio ZIP or a JSON backup.');
  if (file.size < 62) throw bad;
  var tail = new DataView(await file.slice(-22).arrayBuffer());
  var count = tail.getUint16(10,true);
  var start = tail.getUint32(16,true);
  if (tail.getUint32(0,true) !== 0x06054b50 || count < 3 || count !== tail.getUint16(8,true)
      || start + tail.getUint32(12,true) + 22 !== file.size || start + 56 > file.size - 22) throw bad;
  var header = new DataView(await file.slice(0,40).arrayBuffer());
  var central = new DataView(await file.slice(start,start+56).arrayBuffer());
  var size = header.getUint32(22,true);
  var checksum = header.getUint32(14,true);
  var decoder = new TextDecoder();
  if (header.getUint32(0,true) !== 0x04034b50 || header.getUint16(8,true) !== 0
      || header.getUint16(26,true) !== 10 || header.getUint16(28,true) !== 0
      || decoder.decode(new Uint8Array(header.buffer,30)) !== 'vault.json'
      || size !== header.getUint32(18,true) || size + 40 > start
      || central.getUint32(0,true) !== 0x02014b50 || central.getUint32(42,true) !== 0
      || decoder.decode(new Uint8Array(central.buffer,46)) !== 'vault.json'
      || size !== central.getUint32(24,true) || checksum !== central.getUint32(16,true)) throw bad;
  var bytes = new Uint8Array(await file.slice(40,40+size).arrayBuffer());
  if (playlistCRC(bytes) !== checksum) throw bad;
  var data = JSON.parse(decoder.decode(bytes));
  if (!data || data.app !== 'sonicvault' || !Array.isArray(data.tracks) || !data.tracks.length) throw bad;
  return data;
}
