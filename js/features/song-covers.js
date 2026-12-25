// Song covers, the same everywhere. "Use as song cover" (release-cover.js)
// puts a cover on this device first (storeSongCover, artwork.js); from here
// it goes online, its address is saved with the song, and every other
// device and share page downloads it. songCoverStep (js/data/covers.js)
// decides what each song needs. A cover that cannot go up yet stays on the
// device and is tried again.

var SONG_COVER_RETRY_MS = 5 * 60 * 1000;
var SONG_COVER_TIMEOUT_MS = 60 * 1000;   // a stalled download must not hold up the rest
var _songCovers = { run:null, again:false, first:'', waits:{}, errors:{}, timer:null };

// Writing needs the owner, and the vault as the cloud has it: a song that
// only looks uncovered, because the list is an old copy, must not be sent.
function songCoversWritable() {
  return syncOwnerReady() && !_coverDemoActive && !!window._tracksFromServer;
}

function scheduleSongCovers(delayMs) {
  clearTimeout(_songCovers.timer);
  _songCovers.timer = setTimeout(syncSongCovers, delayMs);
}

// Bring every cover up to date. With `first`, that song goes first and is
// tried even if it failed a moment ago. Resolves when there is nothing left
// to do for now.
function syncSongCovers(first) {
  if (first) {
    _songCovers.first = first;
    delete _songCovers.waits[first];
  }
  _songCovers.again = true;
  if (!_songCovers.run) {
    _songCovers.run = runSongCovers().catch(function(e) {
      console.warn('Song covers not synced:', e);
      _songCovers.again = false;
    }).then(function() {
      _songCovers.run = null;
      if (_songCovers.again) return syncSongCovers();   // asked for as it finished
    });
  }
  return _songCovers.run;
}

async function runSongCovers() {
  var uploaded = 0;
  while (_songCovers.again) {
    _songCovers.again = false;
    var ids = songCoverRecords(tracks, getPublicTrackPool()).map(function(record) { return record.track.id; });
    var first = _songCovers.first;
    _songCovers.first = '';
    if (ids.indexOf(first) !== -1) ids = [first].concat(ids.filter(function(id) { return id !== first; }));
    for (var i = 0; i < ids.length && !_songCovers.first; i++) {
      if (await updateSongCover(ids[i]) && ids[i] !== first) uploaded++;
    }
    // Someone is waiting on one song: start over with it.
    if (_songCovers.first) _songCovers.again = true;
  }
  if (uploaded) showToast(uploaded === 1 ? 'A song cover is now saved online' : uploaded + ' song covers are now saved online');
}

// One song. Everything is read again here, since the pass before it may have
// taken a while. True when a cover went online.
async function updateSongCover(id) {
  if (_coverDemoActive || !('caches' in window) || navigator.onLine === false || _songCovers.waits[id] > Date.now()) return false;
  var record = songCoverRecords(tracks, getPublicTrackPool()).find(function(item) { return item.track.id === id; });
  if (!record) return false;
  var entry = getSongCoverIndex()[id] || null;
  var step = songCoverStep(record.track, entry, record.inVault);
  if (!step || (step !== 'fetch' && !songCoversWritable())) return false;
  try {
    if (step === 'fetch') await fetchSongCover(record.track, entry);
    if (step === 'relink') linkSongCover(id, entry.src, chosenCoverAt(entry));
    if (step === 'upload') {
      if (!await uploadSongCover(id, entry)) return false;
      _songCovers.again = true;   // and swap the full-size file for the copy
    }
    delete _songCovers.waits[id];
    delete _songCovers.errors[id];
    return step === 'upload';
  } catch (e) {
    console.warn('Song cover (' + step + ') failed for', id, e);
    _songCovers.waits[id] = Date.now() + SONG_COVER_RETRY_MS;
    _songCovers.errors[id] = (e && e.message) || 'Try again.';
    scheduleSongCovers(SONG_COVER_RETRY_MS + 1000);
    return false;
  }
}

async function fetchSongCover(track, entry) {
  var url = songCoverURL(track);
  var blob = await downloadSongCover(url);
  await storeSongCover(track.id, blob, { src:url, at:songCoverAt(track) }, function() {
    return (getSongCoverIndex()[track.id] || null) === entry;
  });
}

// The smaller copy, or the original should the host refuse to make one.
async function downloadSongCover(url) {
  var options = { credentials:'omit', signal:AbortSignal.timeout(SONG_COVER_TIMEOUT_MS) };
  var response = await fetch(songCoverCopyURL(url), options);
  if (!response.ok) response = await fetch(url, options);
  return songCoverPicture(response);
}

async function songCoverPicture(response) {
  if (!response.ok) throw new Error('The cover could not be downloaded (HTTP ' + response.status + ').');
  var blob = await response.blob();
  if (!blob.size || !/^image\//.test(blob.type)) throw new Error('The cover’s file is not a picture.');
  return blob;
}

async function uploadSongCover(id, entry) {
  var kept = await (await caches.open(ART_CACHE_NAME)).match(entry.key);
  if (!kept) throw new Error('The cover is no longer on this device.');
  var blob = await kept.blob();
  var url = await uploadToCloudinary(new File([blob], 'cover.jpg', { type:blob.type || 'image/jpeg' }));
  if (!songCoverURL({ coverURL:url })) throw new Error('The picture host sent back an unexpected link.');
  // Another cover was picked meanwhile, or the vault is no longer open: this
  // one is not the song's any more. The next pass sees to whatever is.
  if (getSongCoverIndex()[id] !== entry || !songCoversWritable()) {
    _songCovers.again = true;
    return false;
  }
  // The song's record is all that changes here. With the address in it, the
  // next pass downloads the copy, so a page closed in between, or storage
  // that is full, never sends the same cover twice.
  return linkSongCover(id, url, chosenCoverAt(entry));
}

// Save the address with the song. Shared pages follow (scheduleShareRefresh).
function linkSongCover(id, url, at) {
  var track = getVaultTrack(id);
  if (!track) return false;
  track.coverURL = url;
  track.coverAt = at;
  persistTracks();
  return true;
}

// Vault songs whose chosen cover is only on this device so far.
function songCoversWaiting() {
  var index = getSongCoverIndex();
  return tracks.filter(function(track) {
    return track && index[track.id] && !index[track.id].src && songCoverStep(track, index[track.id], true) === 'upload';
  });
}

window.addEventListener('online', function() {
  _songCovers.waits = {};
  scheduleSongCovers(1000);
});
