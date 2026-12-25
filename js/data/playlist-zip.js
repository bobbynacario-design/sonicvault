// ZIP32, stored (audio is already compressed). Keep blobs as parts so
// only the current song needs an ArrayBuffer for the CRC.
var zipCrcTable = Array.from({ length:256 }, function(_, n) {
  for (var i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});

function playlistCRC(bytes, previous) {
  var crc = (previous || 0) ^ -1;
  for (var i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ zipCrcTable[(crc ^ bytes[i]) & 255];
  return (crc ^ -1) >>> 0;
}

function playlistZipName(track, index, mime) {
  var ext = { 'audio/mpeg':'mp3', 'audio/mp3':'mp3', 'audio/mp4':'m4a', 'audio/x-m4a':'m4a',
    'audio/wav':'wav', 'audio/x-wav':'wav', 'audio/flac':'flac', 'audio/ogg':'ogg',
    'audio/webm':'webm', 'audio/aac':'aac' }[mime];
  var match = /\.(mp3|wav|m4a|flac|ogg|aac|webm|opus|aiff?)$/i.exec(String(track.audioURL).split(/[?#]/)[0])
    || /\.(mp3|wav|m4a|flac|ogg|aac|webm|opus|aiff?)$/i.exec(track.fileName || '');
  return zipSongName(track.title, index) + '.' + (ext || (match && match[1]) || 'audio');
}

function zipSongName(title, index) {
  var clean = Array.from(String(title || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 56).join('');
  return String(index + 1).padStart(3, '0') + ' - ' + (clean || 'Untitled');
}

function coverZipName(file, index, mime) {
  return zipSongName(file.title, index) + '.' + ({ 'image/png':'png', 'image/webp':'webp' }[mime] || 'jpg');
}

async function playlistArchive(items, readAudio, signal) {
  if (!items.length || items.length >= 65535) throw new Error('Choose a non-empty playlist with fewer than 65,535 songs.');
  return storedArchive(items.length, async function(i) {
    var audio = await readAudio(items[i], i);
    return { name:playlistZipName(items[i], i, audio.type.split(';')[0]), blob:audio };
  },signal);
}

async function storedArchive(count, readEntry, signal) {
  if (!count || count >= 65535) throw new Error('ZIP requires fewer than 65,535 files.');
  var parts = [], directory = [], offset = 0, length = 0;
  for (var i = 0; i < count; i++) {
    if (signal) signal.throwIfAborted();
    var entry = await readEntry(i);
    var audio = entry.blob;
    if (!audio.size) throw new Error('Empty file in archive');
    var name = new TextEncoder().encode(entry.name);
    if (offset + length + audio.size + 98 + 2 * name.length >= 0xffffffff) throw new Error('ZIP exceeds 4 GB.');
    var local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x800, true); // UTF-8
    local.setUint16(12, 33, true); // 1 Jan 1980
    local.setUint32(14, playlistCRC(new Uint8Array(await audio.arrayBuffer())), true);
    local.setUint32(18, audio.size, true);
    local.setUint32(22, audio.size, true);
    local.setUint16(26, name.length, true);
    var central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
    central.setUint32(42, offset, true);
    parts.push(local, name, audio);
    directory.push(central, name);
    offset += 30 + name.length + audio.size;
    length += 46 + name.length;
  }
  if (signal) signal.throwIfAborted();
  var end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, count, true);
  end.setUint16(10, count, true);
  end.setUint32(12, length, true);
  end.setUint32(16, offset, true);
  return new Blob(parts.concat(directory, end), { type:'application/zip' });
}
