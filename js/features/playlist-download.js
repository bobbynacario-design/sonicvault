var _playlistDownload = null;

function hasZipAudio(t) {
  return /^https?:\/\//i.test(t.audioURL || '') || /^data:audio\//i.test(t.audioData || '');
}

function renderZipProgress() {
  var root = document.getElementById('playlist-download');
  if (!root) return;
  var job = _playlistDownload;
  root.innerHTML = job ? '<div class="manage-row"><span>Preparing ' + esc(job.name) + ' · ' + job.index + ' of ' + job.total
    + '</span><button class="sec-action" onclick="cancelPlaylistZip()">Cancel ZIP</button></div>' : '';
}

function cancelPlaylistZip() {
  if (_playlistDownload) _playlistDownload.controller.abort();
}

async function downloadPlaylistZip(id) {
  if (_playlistDownload) { showToast('A playlist download is already in progress'); return; }
  var pl = playlists.find(function(item) { return item.id === id; });
  if (!pl) return;
  var list = getPlaylistTracks(pl);
  if (!list.length || (!pl.rules && pl.trackIds && pl.trackIds.length !== list.length) || !list.every(hasZipAudio)) { showToast('Some songs have no audio to download'); return; }
  var job = _playlistDownload = { name:pl.name, controller:new AbortController(), total:list.length, index:0 };
  var signal = job.controller.signal;
  try {
    var blob = await playlistArchive(list, async function(t, i) {
      job.index = i + 1;
      renderZipProgress();
      var response = await fetch(/^https?:\/\//i.test(t.audioURL) ? t.audioURL : t.audioData, { signal:signal });
      if (response.status !== 200 || /^(?:text\/|application\/json)/i.test(response.headers.get('Content-Type') || '')) throw new Error('Audio unavailable');
      return response.blob();
    }, signal);
    downloadBlob(safeFileName(job.name) + '.zip', 'application/zip', blob);
    showToast('ZIP ready · ' + list.length + ' tracks');
  } catch (e) {
    showToast(signal.aborted ? 'ZIP cancelled' : String(e && e.message).startsWith('ZIP exceeds') ? e.message
      : 'Could not download song ' + job.index + '. Check the audio and try again.');
  } finally {
    _playlistDownload = null;
    renderZipProgress();
  }
}
