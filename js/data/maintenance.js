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

// The covers chosen for songs and kept online, each once.
function vaultCoverFiles(list) {
  var files = new Map();
  list.forEach(function(track) {
    var url = songCoverURL(track);
    if (!url) return;
    if (!files.has(url)) files.set(url,{ url:url, title:track.title || 'Untitled', cover:true, uses:[] });
    files.get(url).uses.push({ id:track.id, role:'cover' });
  });
  return Array.from(files.values());
}

// The backup index contains recordings and instrumentals. Storage estimates
// also account for the separate audio files of saved karaoke takes.
function cloudAudioFiles(list) {
  var files = new Map();
  function include(url, bytes) {
    if (!/^https?:\/\/res\.cloudinary\.com\//i.test(url)) return;
    files.set(url, Math.max(files.get(url) || 0, bytes));
  }
  vaultAudioFiles(list).forEach(function(file) { include(file.url, file.bytes); });
  list.forEach(function(track) {
    if (Array.isArray(track.takes)) track.takes.forEach(function(take) {
      if (take) include(take.url, 0);
    });
  });
  return files;
}

function cloudAudioUsage(list, exclude) {
  var skip = exclude && cloudAudioFiles(exclude);
  var result = { bytes:0, unknown:0, files:0 };
  cloudAudioFiles(list).forEach(function(bytes, url) {
    if (skip && skip.has(url)) return;
    result.files++;
    result.bytes += bytes;
    if (!bytes) result.unknown++;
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
  var recordings = files.length;
  files = files.concat(vaultCoverFiles(snapshot.tracks));
  var index = [];
  var json = function(data) { return new Blob([JSON.stringify(data,null,2)], {type:'application/json'}); };
  var metadata = json(snapshot);
  var size = files.reduce(function(n,f) { return n + (f.bytes || 0); },metadata.size);
  if (size >= 0xffffffff) throw Error('ZIP exceeds 4 GB.');
  return storedArchive(files.length + 2, async function(i) {
    if (i === 0) return { name:'vault.json', blob:metadata };
    if (i > files.length) return { name:'audio-index.json', blob:json(index) };
    var file = files[i-1];
    if (!/^https?:\/\/|^data:audio\//i.test(file.url)) throw Error('Unsupported audio source for “' + file.title + '”.');
    var blob = await read(file,i,files.length);
    var type = blob.type.split(';')[0];
    var name = file.cover ? 'covers/' + coverZipName(file,i-1-recordings,type)
      : 'audio/' + playlistZipName({ title:file.title, audioURL:file.url, fileName:file.fileName },i-1,type);
    index.push({ path:name, bytes:blob.size, uses:file.uses });
    return { name:name, blob:blob };
  },signal);
}

// The app writes plain ZIP32 entries in directory order. Check both headers
// before trusting their offsets. Read large audio in chunks, one song at a time.
async function readVaultZipMetadata(file, options) {
  var bad = new Error('Choose an intact SonicVault audio ZIP or a JSON backup.');
  if (file.size < 62 || file.size >= 0xffffffff) throw bad;
  var end = new DataView(await file.slice(-22).arrayBuffer());
  var count = end.getUint16(10,true);
  var start = end.getUint32(16,true);
  if (end.getUint32(0,true) !== 0x06054b50 || count < 3 || count !== end.getUint16(8,true)
      || end.getUint32(4,true) || end.getUint16(20,true) || start + end.getUint32(12,true) + 22 !== file.size) throw bad;
  var decoder = new TextDecoder('utf-8',{fatal:true});
  var directory = start, offset = 0;
  function checkStop() { if (options && options.signal) options.signal.throwIfAborted(); }
  async function entry() {
    checkStop();
    if (directory + 46 > file.size - 22 || offset + 30 > start) throw bad;
    var dir = new DataView(await file.slice(directory,directory+46).arrayBuffer());
    var local = new DataView(await file.slice(offset,offset+30).arrayBuffer());
    var size = local.getUint32(22,true);
    var length = local.getUint16(26,true);
    var crc = local.getUint32(14,true);
    if (!size || !length || dir.getUint32(0,true) !== 0x02014b50 || local.getUint32(0,true) !== 0x04034b50
        || dir.getUint32(42,true) !== offset || dir.getUint16(28,true) !== length
        || local.getUint16(28,true) || dir.getUint32(30,true) || dir.getUint16(34,true)
        || local.getUint16(6,true) !== 0x800 || dir.getUint16(8,true) !== 0x800
        || local.getUint16(8,true) || dir.getUint16(10,true)
        || size !== local.getUint32(18,true) || size !== dir.getUint32(20,true) || size !== dir.getUint32(24,true)
        || crc !== dir.getUint32(16,true) || directory + 46 + length > file.size - 22 || offset + 30 + length + size > start) throw bad;
    var name = decoder.decode(await file.slice(offset+30,offset+30+length).arrayBuffer());
    if (name !== decoder.decode(await file.slice(directory+46,directory+46+length).arrayBuffer())) throw bad;
    directory += 46 + length;
    offset += 30 + length;
    var blob = file.slice(offset,offset+size);
    offset += size;
    return {name:name,blob:blob,crc:crc};
  }
  async function json(name) {
    var item = await entry();
    if (item.name !== name) throw bad;
    var bytes = new Uint8Array(await item.blob.arrayBuffer());
    if (playlistCRC(bytes) !== item.crc) throw bad;
    return JSON.parse(decoder.decode(bytes));
  }
  var data = await json('vault.json');
  if (!data || data.app !== 'sonicvault' || !Array.isArray(data.tracks) || !data.tracks.length) throw bad;
  if (!options || !options.verifyAudio) return data;

  var problem = validateBackup(data);
  if (problem) throw Object.assign(Error(problem), {code:'invalid-backup'});
  var files = vaultAudioFiles(data.tracks);
  // ZIPs made by a page from before covers were bundled hold only the audio.
  if (count !== files.length + 2) files = files.concat(vaultCoverFiles(data.tracks));
  if (count !== files.length + 2 || data.tracks.some(function(t) { return !vaultAudioSource(t); })) throw bad;
  var paths = new Set(), entries = [], recordings = [];
  for (var i = 0; i < files.length; i++) {
    var item = await entry();
    if (!(files[i].cover ? /^covers\/[^/\\]+$/ : /^audio\/[^/\\]+$/).test(item.name) || paths.has(item.name)) throw bad;
    paths.add(item.name);
    if (options.progress) options.progress(i + 1,files.length);
    var checksum = 0;
    var chunk = 1024 * 1024;
    for (var pos = 0; pos < item.blob.size; pos += chunk) {
      checkStop();
      var part = new Uint8Array(await item.blob.slice(pos,pos+chunk).arrayBuffer());
      checksum = playlistCRC(part,checksum);
    }
    if (checksum !== item.crc) {
      throw Object.assign(Error('Damaged ' + (files[i].cover ? 'cover' : 'audio file') + ' in the ZIP. Select another backup or extract vault.json to review the original links.'), {code:'invalid-backup'});
    }
    entries.push({path:item.name,bytes:item.blob.size,uses:files[i].uses});
    // Blob slices reference the original ZIP without copying its audio into RAM.
    if (options.onRecordings && !files[i].cover) {
      recordings.push({url:files[i].url, name:item.name.slice(6), blob:item.blob, uses:files[i].uses});
    }
  }
  checkStop();
  var index = await json('audio-index.json');
  if (offset !== start || directory !== file.size - 22 || !sameBackupValue(index,entries)) throw bad;
  checkStop();
  if (options.onRecordings) options.onRecordings(recordings);
  return data;
}
