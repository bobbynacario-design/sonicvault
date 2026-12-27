// The upload studio: the pending batch, its per-track editor, and saving
// the batch through Cloudinary into the vault.

var CLOUDINARY_CLOUD_NAME = 'dtw4em0ob';
var CLOUDINARY_UPLOAD_PRESET = 'sonicvault_web';

async function uploadToCloudinary(file, onProgress, signal) {
  var formData = new FormData();
  formData.append('file', file);
  formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
  formData.append('resource_type', 'auto');
  formData.append('folder', 'sonicvault-bob/audio');

  return new Promise(function(resolve, reject) {
    var xhr = new XMLHttpRequest();
    var settled = false;
    function finish(error, url) {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', stop);
      if (error) reject(error);
      else resolve(url);
    }
    function stop() {
      finish(new Error('Upload stopped'));
      xhr.abort();
    }
    xhr.open('POST', 'https://api.cloudinary.com/v1_1/' + CLOUDINARY_CLOUD_NAME + '/auto/upload');
    xhr.timeout = 10 * 60 * 1000;
    xhr.upload.addEventListener('progress', function(e) {
      if (!settled && e.lengthComputable && e.total && onProgress) onProgress(Math.min(100, e.loaded / e.total * 100));
    });
    xhr.addEventListener('load', function() {
      if (xhr.status !== 200) { finish(new Error(importFailure(xhr.status))); return; }
      try {
        var url = JSON.parse(xhr.responseText).secure_url;
        if (typeof url !== 'string' || new URL(url).protocol !== 'https:') throw Error();
        finish(null, url);
      } catch (e) {
        finish(new Error('The host did not return a valid audio link. Retry the upload.'));
      }
    });
    xhr.addEventListener('error', function() { finish(new Error(importFailure(0))); });
    xhr.addEventListener('timeout', function() { finish(new Error('Upload timed out. Check your connection and retry.')); });
    xhr.addEventListener('abort', function() { finish(new Error('Upload stopped')); });
    if (signal && signal.aborted) { stop(); return; }
    if (signal) signal.addEventListener('abort',stop);
    try { xhr.send(formData); } catch (e) { finish(e); }
  });
}

var _pendingUploads = [];
var _uploadFocusId = '';
var _isSavingUploads = false;

function getUploadDraftById(id) {
  return _pendingUploads.find(function(item) { return item.id === id; }) || null;
}

function getFocusedUploadDraft() {
  return getUploadDraftById(_uploadFocusId) || _pendingUploads[0] || null;
}

function setUploadFocus(id) {
  if (!getUploadDraftById(id)) return;
  _uploadFocusId = id;
  renderPendingPreview();
}

function stepUploadFocus(delta) {
  if (!_pendingUploads.length) return;
  var currentIndex = _pendingUploads.findIndex(function(item) { return item.id === _uploadFocusId; });
  if (currentIndex === -1) currentIndex = 0;
  var nextIndex = Math.max(0, Math.min(_pendingUploads.length - 1, currentIndex + delta));
  setUploadFocus(_pendingUploads[nextIndex].id);
}

function getBatchDefaults() {
  return {
    genre: document.getElementById('batch-genre') ? document.getElementById('batch-genre').value : 'Other',
    mood: document.getElementById('batch-mood') ? document.getElementById('batch-mood').value : 'Dreamy',
    source: document.getElementById('batch-source') ? document.getElementById('batch-source').value : 'Suno'
  };
}

function makeUploadDraft(file) {
  var defaults = getBatchDefaults();
  var draft = {
    id: 'up-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
    file: file,
    objectURL: URL.createObjectURL(file),
    title: file.name.replace(/\.[^.]+$/, ''),
    genre: defaults.genre,
    mood: defaults.mood,
    source: defaults.source,
    prompt: '',
    lyrics: '',
    duration: 0,
    progress: 0,
    status: 'pending',
    error: '',
    aiTags: [],
    aiSummary: '',
    aiMood: '',
    aiGenre: '',
    aiTheme: '',
    aiEnergy: '',
    aiVocalStyle: '',
    aiEra: '',
    aiInstruments: [],
    aiExplicit: false,
    aiSource: '',
    aiMetadataVersion: 0,
    aiGeneratedAt: '',
    aiStatus: 'idle',
    aiError: '',
    aiDirty: false,
    genreEdited: false,
    moodEdited: false
  };
  draft.coverStyle = getCoverStyle(draft);
  return draft;
}

function probeUploadDraft(draft) {
  var tempAudio = new Audio();
  tempAudio.src = draft.objectURL;
  tempAudio.addEventListener('loadedmetadata', function() {
    draft.duration = tempAudio.duration || 0;
    if (getUploadDraftById(draft.id)) renderPendingPreview();
  }, { once:true });
  tempAudio.addEventListener('error', function() {
    draft.duration = 0;
    if (getUploadDraftById(draft.id)) renderPendingPreview();
  }, { once:true });
  decodeUploadPeaks(draft);
}

// Read the picked file while it is still in memory -- no Cloudinary
// round-trip needed after saving: the lyric sheet Suno embeds in its tag
// (filled in only when the lyrics box is still empty), Suno's stamp of when
// the song was made, and the waveform.
async function decodeUploadPeaks(draft) {
  if (!draft || !draft.file) return;
  var bufferData;
  try {
    bufferData = await draft.file.arrayBuffer();
  } catch (e) {
    return;
  }
  var stamp = findSunoStamp(new Uint8Array(bufferData));
  if (stamp) {
    draft.madeAt = stamp.made;
    draft.sunoId = stamp.id;
  }
  var embedded = findEmbeddedLyrics(new Uint8Array(bufferData));
  if (embedded && !getTrackLyrics(draft) && getUploadDraftById(draft.id)) {
    draft.lyrics = embedded;
    renderPendingPreview();
  }
  if (!(window.AudioContext || window.webkitAudioContext)) return;
  try {
    if (!_audioContext) _audioContext = new (window.AudioContext || window.webkitAudioContext)();
    var decoded = await _audioContext.decodeAudioData(bufferData);
    draft.loudness = extractWaveformLevels(decoded, 72);
    draft.lufs = measureLoudness(decoded);
  } catch (e) {
    console.warn('Upload waveform decode skipped for', draft && draft.id, e);
  }
}

function renderUploadActions() {
  var summary = document.getElementById('upload-queue-summary');
  var saveBtn = document.getElementById('upload-save-all-btn');
  var clearBtn = document.getElementById('upload-clear-btn');
  if (!summary || !saveBtn || !clearBtn) return;
  var counts = importSummary(_pendingUploads,_importSaved);
  summary.textContent = _pendingUploads.length + ' in queue · ' + counts.ready + ' ready · ' + counts.failed + ' failed';
  saveBtn.textContent = _isSavingUploads ? 'Uploading…' : 'Save ready (' + counts.ready + ')';
  saveBtn.disabled = _isSavingUploads || !counts.ready || navigator.onLine === false;
  clearBtn.disabled = _isSavingUploads;
}

function renderUploadQueue() {
  var el = document.getElementById('upload-queue-list');
  var summary = document.getElementById('upload-queue-summary');
  var saveBtn = document.getElementById('upload-save-all-btn');
  var clearBtn = document.getElementById('upload-clear-btn');
  if (!el || !summary || !saveBtn || !clearBtn) return;

  document.getElementById('upload-form').style.display = _pendingUploads.length ? 'block' : 'none';
  if (!_pendingUploads.length) {
    summary.textContent = 'Add a batch to start editing the queue.';
    saveBtn.textContent = 'Save all';
    saveBtn.disabled = true;
    clearBtn.disabled = true;
    el.innerHTML = '<div class="pending-preview-empty">Your pending releases will appear here. Select one file or a whole export batch to start editing titles and metadata.</div>';
    return;
  }

  renderUploadActions();

  el.innerHTML = _pendingUploads.map(function(item, index) {
    var statusLabel = item.status === 'done' ? 'Saved' : item.status === 'error' ? 'Failed' : item.status === 'uploading' ? 'Uploading' : importBlocker(item) || 'Ready';
    var aiSourceLabel = getAIMetadataSourceLabel(item);
    var aiLabel = item.aiStatus === 'generating' ? 'Generating' : item.aiStatus === 'error' ? 'AI retry' : item.aiGeneratedAt ? ((aiSourceLabel || 'AI') + ' ready') : 'AI pending';
    return ''
      + '<div id="import-row-' + attr(item.id) + '" class="upload-queue-item' + (_uploadFocusId === item.id ? ' active' : '') + (item.status === 'done' ? ' done' : '') + (item.status === 'error' ? ' error' : '') + '" onclick="setUploadFocus(' + jsq(item.id) + ')">'
      +   buildCoverArt(item, 'xs', false)
      +   '<div class="upload-queue-main">'
      +     '<input class="form-input upload-queue-title-input" type="text" value="' + attr(item.title) + '" placeholder="Untitled release" ' + (_isSavingUploads ? 'disabled' : '') + ' onclick="event.stopPropagation()" oninput="updateUploadDraftField(' + jsq(item.id) + ', ' + jsq('title') + ', this.value,true)">'
      +     '<div class="upload-queue-meta">' + esc(item.file.name) + ' / ' + formatFileSize(item.file.size) + ' / ' + (item.duration ? fmtTime(item.duration) : 'Length pending') + (item.error ? ' / ' + esc(item.error) : '') + '</div>'
      +     '<div class="upload-queue-pill-row"><span class="meta-pill highlight">' + esc(item.genre || 'Other') + '</span><span class="meta-pill">' + esc(item.mood || 'Mood') + '</span><span class="meta-pill">' + esc(item.source || 'Suno') + '</span><span class="upload-queue-status">' + statusLabel + '</span><span class="upload-queue-status">' + aiLabel + '</span></div>'
      +     '<div class="upload-queue-alert"' + (hasLyrics(item) ? ' hidden' : '') + '>Lyrics required before this manual upload can be saved.</div>'
      +     '<div class="upload-queue-progress"><div id="import-file-' + attr(item.id) + '" class="upload-queue-progress-fill" style="width:' + Math.round(item.progress || 0) + '%"></div></div>'
      +   '</div>'
      // The row stays clickable for pointers. Keyboard users get an explicit
      // Edit button rather than a focusable row wrapping a text input.
      +   '<div class="upload-queue-actions"><div class="upload-queue-status">#' + (index + 1) + '</div>'
      +     (item.status === 'error' ? '<button class="queue-remove-btn import-retry-one" ' + (_isSavingUploads || navigator.onLine === false ? 'disabled' : '') + ' onclick="event.stopPropagation();retryUploads(' + jsq(item.id) + ')">Retry</button>' : '')
      +     '<button class="queue-remove-btn" aria-pressed="' + (_uploadFocusId === item.id ? 'true' : 'false') + '" onclick="event.stopPropagation();setUploadFocus(' + jsq(item.id) + ')">' + (_uploadFocusId === item.id ? 'Editing' : 'Edit') + '</button>'
      +     '<button class="queue-remove-btn" ' + (_isSavingUploads ? 'disabled' : '') + ' onclick="event.stopPropagation();removePendingUpload(' + jsq(item.id) + ')">Remove</button>'
      +   '</div>'
      + '</div>';
  }).join('');
}

function renderUploadEditor() {
  var el = document.getElementById('upload-item-editor');
  if (!el) return;
  var item = getFocusedUploadDraft();
  if (!item) {
    el.innerHTML = '<div class="upload-editor-card"><div class="pending-preview-empty">Select a queued track to edit its title, lyrics, metadata, and AI notes.</div></div>';
    return;
  }

  var aiSourceLabel = getAIMetadataSourceLabel(item);
  var aiState = item.aiStatus === 'generating' ? 'Generating metadata...' : item.aiStatus === 'error' ? ('AI metadata failed: ' + esc(item.aiError || 'Unknown error')) : item.aiGeneratedAt ? ((aiSourceLabel || 'AI') + ' metadata generated ' + esc(new Date(item.aiGeneratedAt).toLocaleString())) : 'Generate metadata from title, prompt, and lyrics when you are ready.';
  var aiFacts = [item.aiTheme, item.aiEnergy, item.aiVocalStyle, item.aiEra].filter(Boolean);

  var lyricsBanner = '<div class="upload-lyrics-banner" role="alert"' + (hasLyrics(item) ? ' hidden' : '') + '>Lyrics required — paste the full lyric sheet below before this track can be saved to the vault.</div>';

  el.innerHTML = ''
    + '<div class="upload-editor-card">'
    +   lyricsBanner
    +   importLinkHintHTML(item)
    +   '<div class="upload-editor-head"><div class="upload-editor-copy"><div class="section-kicker">Focused release</div><div class="section-title">' + esc(item.title || 'Untitled release') + '</div><div class="upload-editor-meta">' + esc(item.file.name) + ' / ' + formatFileSize(item.file.size) + ' / ' + (item.duration ? fmtTime(item.duration) : 'Length pending') + '</div></div><div class="upload-editor-nav"><button class="sec-action" onclick="stepUploadFocus(-1)"' + (_pendingUploads[0] && _pendingUploads[0].id === item.id ? ' disabled' : '') + '>Prev</button><button class="sec-action" onclick="stepUploadFocus(1)"' + (_pendingUploads[_pendingUploads.length - 1] && _pendingUploads[_pendingUploads.length - 1].id === item.id ? ' disabled' : '') + '>Next</button><div class="upload-queue-status">' + esc(item.status === 'done' ? 'Saved to vault' : item.status === 'error' ? 'Needs retry' : item.status === 'uploading' ? 'Uploading now' : importBlocker(item) || 'Ready to save') + '</div></div></div>'
    +   buildCoverArt(item, 'md', true)
    +   '<div class="form-grid">'
    +     '<div class="form-group"><label class="form-label">Title</label><input class="form-input" type="text" value="' + attr(item.title) + '" ' + (_isSavingUploads ? 'disabled' : '') + ' oninput="updateUploadDraftField(' + jsq(item.id) + ', ' + jsq('title') + ', this.value,true)"></div>'
    +     '<div class="form-group"><label class="form-label">Genre</label><select class="form-input" ' + (_isSavingUploads ? 'disabled' : '') + ' onchange="updateUploadDraftField(' + jsq(item.id) + ', ' + jsq('genre') + ', this.value)">' + buildSelectOptions(['Synthwave','Lo-fi','Electronic','Ambient','Hip Hop','Rock','Pop','Folk','Jazz','Classical','R&B','Chiptune','Metal','Country','Other'], item.genre) + '</select></div>'
    +     '<div class="form-group"><label class="form-label">Mood</label><select class="form-input" ' + (_isSavingUploads ? 'disabled' : '') + ' onchange="updateUploadDraftField(' + jsq(item.id) + ', ' + jsq('mood') + ', this.value)">' + buildSelectOptions(['Energetic','Chill','Intense','Dreamy','Warm','Playful','Melancholic','Uplifting','Dark'], item.mood) + '</select></div>'
    +     '<div class="form-group"><label class="form-label">Source</label><select class="form-input" ' + (_isSavingUploads ? 'disabled' : '') + ' onchange="updateUploadDraftField(' + jsq(item.id) + ', ' + jsq('source') + ', this.value)">' + buildSelectOptions(['Suno','Lyria','Udio','Original','Other'], item.source) + '</select></div>'
    +     '<div class="form-group"><label class="form-label">Cover style</label><select class="form-input" ' + (_isSavingUploads ? 'disabled' : '') + ' onchange="updateUploadDraftField(' + jsq(item.id) + ', ' + jsq('coverStyle') + ', this.value)">' + buildCoverStyleOptions(getCoverStyle(item)) + '</select></div>'
    +   '</div>'
    +   '<div class="form-group"><label class="form-label">Prompt / notes</label><textarea class="form-input" rows="6" placeholder="Optional notes for this specific release..." ' + (_isSavingUploads ? 'disabled' : '') + ' oninput="updateUploadDraftField(' + jsq(item.id) + ', ' + jsq('prompt') + ', this.value,true)">' + esc(item.prompt || '') + '</textarea></div>'
    +   '<div class="form-group"><label class="form-label">Lyrics (required for manual uploads)</label><textarea class="form-input upload-lyrics-text" rows="10" placeholder="Paste the full lyric sheet you used before generating this song..." ' + (_isSavingUploads ? 'disabled' : '') + ' oninput="updateUploadDraftField(' + jsq(item.id) + ', ' + jsq('lyrics') + ', this.value,true)">' + esc(item.lyrics || '') + '</textarea>' + '<div class="lyrics-status"' + (hasLyrics(item) ? ' hidden' : '') + '>Lyrics are required before save.</div>' + '</div>'
    +   '<div class="upload-ai-card"><div class="section-kicker" style="margin-bottom:0">Metadata assist</div><div class="upload-ai-copy">' + aiState + '</div>' + (aiSourceLabel ? '<div class="ai-chip-row"><span class="ai-chip">' + esc(aiSourceLabel) + ' source</span></div>' : '') + (item.aiSummary ? '<div class="upload-ai-copy"><strong>Summary</strong> ' + esc(item.aiSummary) + '</div>' : '') + (item.aiTags && item.aiTags.length ? '<div class="ai-chip-row">' + item.aiTags.map(function(tag) { return '<span class="ai-chip">' + esc(tag) + '</span>'; }).join('') + '</div>' : '') + (aiFacts.length || (item.aiInstruments && item.aiInstruments.length) ? '<div class="upload-ai-meta">' + aiFacts.map(function(fact) { return '<span class="ai-chip">' + esc(fact) + '</span>'; }).join('') + (item.aiInstruments || []).map(function(inst) { return '<span class="ai-chip">' + esc(inst) + '</span>'; }).join('') + '</div>' : '') + '<div class="upload-batch-actions"><button class="sec-action" onclick="generateMetadataForUpload(' + jsq(item.id) + ')">' + (item.aiGeneratedAt ? 'Regenerate metadata' : 'Generate AI metadata') + '</button><button class="sec-action" onclick="acceptAIMetadata(' + jsq(item.id) + ')"' + (item.aiGeneratedAt ? '' : ' disabled') + '>Accept suggestions</button><button class="sec-action" onclick="keepManualMetadata(' + jsq(item.id) + ')">Keep my manual values</button></div></div>'
    + '</div>';
}

function buildSelectOptions(list, current) {
  return list.map(function(item) {
    return '<option value="' + attr(item) + '"' + (item === current ? ' selected' : '') + '>' + esc(item) + '</option>';
  }).join('');
}

function renderPendingPreview(previewOnly) {
  if (!previewOnly && _importSaved.length) renderImportResults();
  var el = document.getElementById('upload-preview');
  if (!el) return;
  updateAIConfigStatus();
  var item = getFocusedUploadDraft();
  if (!item) {
    el.innerHTML = '<div class="pending-preview-empty">Select one or more audio files to preview the generated cover identity before uploading. The batch studio adapts the art live from each title, genre, mood, source, prompt, and lyrics.</div>';
    renderUploadQueue();
    renderUploadEditor();
    renderUploadProgress();
    return;
  }

  var savedCount = _importSaved.length;
  el.innerHTML = '<div class="section-kicker">Pending release</div><div class="spotlight-card" style="grid-template-columns:110px minmax(0,1fr);padding:0;background:none;border:none">' + buildCoverArt(item, 'md', true) + '<div class="spotlight-meta"><div class="spotlight-title" style="font-size:26px">' + esc(item.title || 'Untitled release') + '</div><div class="spotlight-sub">' + esc(getTrackSummary(item) || getTrackPromptExcerpt(item, 140)) + '</div><div class="pill-row"><span class="meta-pill highlight">' + esc(item.genre || item.aiGenre || 'Other') + '</span><span class="meta-pill">' + esc(item.mood || item.aiMood || 'Mood') + '</span><span class="meta-pill">' + esc(item.source || 'Suno') + '</span><span class="meta-pill">' + (item.duration ? fmtTime(item.duration) : 'Length pending') + '</span>' + (!hasLyrics(item) ? '<span class="meta-pill" style="color:var(--danger);border-color:rgba(255,124,116,.3)">Lyrics required</span>' : '') + '</div>' + (item.aiTags && item.aiTags.length ? '<div class="ai-chip-row">' + item.aiTags.slice(0, 6).map(function(tag) { return '<span class="ai-chip">' + esc(tag) + '</span>'; }).join('') + '</div>' : '') + '<div class="track-stats"><span>' + _pendingUploads.length + ' in queue / ' + savedCount + ' saved</span><span>' + esc(item.file.name) + '</span></div></div></div>';
  if (previewOnly === true) return;
  renderUploadQueue();
  renderUploadEditor();
  renderUploadProgress();
}

function updateUploadDraftField(id, field, value, typing) {
  var item = getUploadDraftById(id);
  if (!item || _isSavingUploads) return;
  item[field] = field === 'title' ? String(value || '') : value;
  if (field === 'title') item.title = item.title.trimStart();
  if (field === 'error') item.error = value;
  if (field === 'genre') item.genreEdited = true;
  if (field === 'mood') item.moodEdited = true;
  if (field === 'title' || field === 'prompt' || field === 'lyrics') item.aiDirty = true;
  // Capture text before an async probe can refresh this editor. Leave the
  // input mounted while the listener types so focus and selection survive.
  if (typing) {
    refreshImportText(item,field);
    return;
  }
  renderPendingPreview();
}

function applyBatchField(field) {
  if (!_pendingUploads.length) {
    showToast('Add tracks to the queue first');
    return;
  }
  if (_isSavingUploads) return;
  var value = getBatchDefaults()[field];
  _pendingUploads.forEach(function(item) {
    if (item.status !== 'done') {
      item[field] = value;
      if (field === 'genre') item.genreEdited = true;
      if (field === 'mood') item.moodEdited = true;
    }
  });
  renderPendingPreview();
  showToast('Applied ' + field + ' to queued tracks');
}

function removePendingUpload(id) {
  if (_isSavingUploads) return;
  var item = getUploadDraftById(id);
  if (!item) return;
  if (item.objectURL) URL.revokeObjectURL(item.objectURL);
  _pendingUploads = _pendingUploads.filter(function(entry) { return entry.id !== id; });
  _importNotice = '';
  if (_uploadFocusId === id) _uploadFocusId = _pendingUploads[0] ? _pendingUploads[0].id : '';
  renderPendingPreview();
}

function handleFileUpload(files) {
  if (!files || !files.length) return;
  if (!_pendingUploads.length && !_isSavingUploads) _importSaved = [];
  _importSkipped = [];
  _importNotice = '';
  var list = Array.prototype.slice.call(files);
  var existing = {};
  _pendingUploads.forEach(function(item) {
    existing[item.file.name + '|' + item.file.size + '|' + item.file.lastModified] = 1;
  });

  var added = [];
  var skippedAudio = 0;
  var skippedSize = 0;
  var skippedDup = 0;
  var inVault = [];

  list.forEach(function(file) {
    var key = file.name + '|' + file.size + '|' + file.lastModified;
    if (existing[key]) {
      _importSkipped.push({ name:file.name, reason:'Already queued' });
      skippedDup++;
      return;
    }
    var copy = findVaultCopy(tracks, file.name, file.size);
    if (copy) {
      _importSkipped.push({ name:file.name, reason:'Already in vault' });
      inVault.push(copy.title || file.name);
      return;
    }
    if (!file.size || !String(file.type || '').startsWith('audio/')) {
      _importSkipped.push({ name:file.name, reason:file.size ? 'Not audio' : 'Empty file' });
      skippedAudio++;
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      _importSkipped.push({ name:file.name, reason:'Over 100 MB' });
      skippedSize++;
      return;
    }
    existing[key] = 1;
    var draft = makeUploadDraft(file);
    added.push(draft);
    probeUploadDraft(draft);
  });

  if (added.length) {
    _pendingUploads = _pendingUploads.concat(added);
    if (!_uploadFocusId) _uploadFocusId = added[0].id;
    document.getElementById('upload-form').style.display = 'block';
    renderPendingPreview();
  }

  renderImportResults();
  renderUploadProgress();
  var notes = [];
  if (added.length) notes.push(added.length + ' added');
  if (skippedAudio) notes.push(skippedAudio + ' empty or not audio');
  if (skippedSize) notes.push(skippedSize + ' over 100MB');
  if (skippedDup) notes.push(skippedDup + ' duplicate');
  if (inVault.length) notes.push(inVault.length === 1 ? '“' + inVault[0] + '” is already in your vault' : inVault.length + ' already in your vault');
  if (notes.length) showToast(notes.join(' / '));

  var picker = document.getElementById('file-picker');
  if (picker) picker.value = '';
}

function cancelUpload() {
  if (_isSavingUploads) return;
  _pendingUploads.forEach(function(item) {
    if (item.objectURL) URL.revokeObjectURL(item.objectURL);
  });
  _pendingUploads = [];
  _uploadFocusId = '';
  _importNotice = '';
  document.getElementById('upload-form').style.display = 'none';
  document.getElementById('upload-progress').style.display = 'none';
  renderPendingPreview();
}

// The vault track for a draft whose file is now at audioURL. Also used by
// the Create page, whose songs are saved as drafts too. `offset` keeps ids
// apart within one batch.
function trackFromUploadDraft(item, audioURL, offset) {
  var track = {
    id: 't-' + (Date.now() + (offset || 0)),
    title: String(item.title || '').trim(),
    genre: item.genre || 'Other',
    mood: item.mood || 'Dreamy',
    source: item.source || 'Suno',
    coverStyle: getCoverStyle(item),
    prompt: item.prompt || '',
    lyrics: getTrackLyrics(item),
    audioURL: audioURL,
    duration: item.duration || 0,
    waveform: [],
    loudness: Array.isArray(item.loudness) && item.loudness.length ? item.loudness.slice() : [],
    lufs: isMeasuredLoudness(item.lufs) ? item.lufs : null,
    created: new Date().toISOString().split('T')[0],
    plays: 0,
    shared: false,
    fileSize: item.file.size,
    fileName: item.file.name,
    aiTags: sanitizeMetadataArray(item.aiTags, 10),
    aiSummary: item.aiSummary || '',
    aiMood: item.aiMood || '',
    aiGenre: item.aiGenre || '',
    aiTheme: item.aiTheme || '',
    aiEnergy: item.aiEnergy || '',
    aiVocalStyle: item.aiVocalStyle || '',
    aiEra: item.aiEra || '',
    aiInstruments: sanitizeMetadataArray(item.aiInstruments, 6),
    aiExplicit: !!item.aiExplicit,
    aiSource: item.aiSource || '',
    aiMetadataVersion: Number(item.aiMetadataVersion || 0),
    aiGeneratedAt: item.aiGeneratedAt || ''
  };
  if (item.madeAt) track.madeAt = item.madeAt;
  if (item.sunoId) track.sunoId = item.sunoId;
  return track;
}

// New tracks go to the top of the vault, their waveforms (read from the
// file before upload) straight into the cache.
function addTracksToVault(createdTracks) {
  var wfCache = getWaveformCache();
  createdTracks.forEach(function(t) {
    if (Array.isArray(t.loudness) && t.loudness.length) {
      wfCache[t.id] = t.loudness.slice();
      invalidateVisualWaveform(t.id);
    }
  });
  saveWaveformCache();
  tracks = createdTracks.concat(tracks);
  persistImportedTracks(createdTracks);
}

var dropZone = document.getElementById('upload-drop');
if (dropZone) {
  dropZone.addEventListener('dragover', function(e) { e.preventDefault(); dropZone.classList.add('dragover'); });
  dropZone.addEventListener('dragleave', function() { dropZone.classList.remove('dragover'); });
  dropZone.addEventListener('drop', function(e) {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer.files.length) handleFileUpload(e.dataTransfer.files);
  });
}
