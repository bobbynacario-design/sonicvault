// A smart playlist stores predicates only. Resolve against the current
// library for each consumer, including playback and offline downloads.
function matchSmartTracks(list, rules) {
  // Imported tracks typically store the date without a time.
  var today = new Date().toISOString().slice(0, 10);
  var cutoff = rules.days ? Date.parse(today) - (Number(rules.days) - 1) * 86400000 : 0;
  return list.filter(function(t) {
    return (!rules.genre || lower(t.genre) === lower(rules.genre))
      && (!rules.mood || lower(t.mood) === lower(rules.mood))
      && (!rules.source || lower(t.source) === lower(rules.source))
      && (!rules.energy || lower(t.aiEnergy) === lower(rules.energy))
      && (!rules.tag || getTrackTags(t).concat(getTrackAITags(t)).map(lower).includes(lower(rules.tag)))
      && (!rules.query || lower([t.title, t.prompt, t.lyrics, t.fileName].join(' ')).includes(lower(rules.query)))
      && (rules.maxPlays == null || rules.maxPlays === '' || Number(t.plays || 0) <= Number(rules.maxPlays))
      && (!cutoff || trackTimestamp(t) >= cutoff);
  }).sort(compareNewestFirst);
}

function playlistSongIds(pl) {
  return getPlaylistTracks(pl).map(function(t) { return t.id; });
}

function manageOptions() {
  ['genre','mood','source','aiEnergy'].forEach(function(key) {
    document.getElementById('choices-' + key).innerHTML = uniqueStrings(tracks.map(function(t) { return t[key]; }))
      .sort().map(function(value) { return '<option value="' + attr(value) + '"></option>'; }).join('');
  });
}

var _smartEditId = '';
function openSmartEditor(id) {
  var pl = id && getPlaylistById(id);
  if (id && (!pl || !pl.rules)) return;
  _smartEditId = id || '';
  if (pl) closeModal('modal-playlist-detail');
  manageOptions();
  var form = document.getElementById('smart-form');
  form.reset();
  form.elements.namedItem('title').value = pl ? pl.name : '';
  Array.from(form.querySelectorAll('[data-rule]')).forEach(function(input) {
    input.value = pl ? (pl.rules[input.name] ?? '') : '';
  });
  previewSmart();
  openModal('modal-smart');
}

function readSmartRules() {
  var rules = {};
  document.querySelectorAll('#smart-form [data-rule]').forEach(function(input) {
    if (input.value.trim()) rules[input.name] = input.value.trim();
  });
  return rules;
}

function previewSmart() {
  var items = matchSmartTracks(tracks, readSmartRules());
  document.getElementById('smart-preview').textContent = items.length + ' matching tracks'
    + (items.length ? ' · ' + items.slice(0, 3).map(function(t) { return t.title; }).join(', ') : '');
}

function saveSmartPlaylist() {
  var name = document.getElementById('smart-name').value.trim();
  var rules = readSmartRules();
  if (!name || !Object.keys(rules).length) { showToast('Enter a name and at least one rule'); return; }
  var pl = _smartEditId ? playlists.find(function(p) { return p.id === _smartEditId; }) : null;
  if (_smartEditId && (!pl || !pl.rules)) { showToast('Playlist no longer available'); return; }
  if (!pl) {
    pl = { id:'pl-' + Date.now(), trackIds:[], color:'#A794FF', shared:false };
    playlists.unshift(pl);
  }
  pl.name = name;
  pl.rules = rules;
  var labels = { query:'Contains', genre:'Genre', mood:'Mood', source:'Source', energy:'Energy', tag:'Tag', maxPlays:'Max plays', days:'Days since import (including today)' };
  pl.desc = Object.keys(rules).map(function(k) { return labels[k] + ' ' + rules[k]; }).join(' · ');
  persistPlaylists();
  if (typeof scheduleOfflineTopUp === 'function') scheduleOfflineTopUp();
  renderPlaylists();
  closeModal('modal-smart');
  viewPlaylist(pl.id);
}

function openBulkEditor() {
  var items = getFilteredTracks();
  if (!items.length) { showToast('No tracks match your filters'); return; }
  manageOptions();
  document.getElementById('bulk-form').reset();
  document.getElementById('bulk-items').innerHTML = items.map(function(t) {
    return '<label class="manage-row"><input type="checkbox" value="' + attr(t.id) + '"><span><strong>' + esc(t.title || 'Untitled')
      + '</strong><small>' + esc([t.genre, t.mood, t.fileName].filter(Boolean).join(' · ')) + '</small></span></label>';
  }).join('');
  countBulk();
  openModal('modal-bulk');
}

function countBulk(all) {
  var count = 0;
  document.querySelectorAll('#bulk-items input').forEach(function(input) {
    if (typeof all === 'boolean') input.checked = all;
    if (input.checked) count++;
  });
  document.getElementById('bulk-count').textContent = count + ' selected';
  document.getElementById('bulk-save').disabled = !count;
}

function bulkChanges(list, ids, values) {
  var changes = [];
  list.forEach(function(t) {
    if (!ids.has(t.id)) return;
    var patch = {};
    ['genre','mood'].forEach(function(key) {
      var value = String(values[key] || '').trim();
      if (value && value !== t[key]) patch[key] = value;
    });
    if (values.tags && values.tags.trim()) {
      var before = sanitizeMetadataArray(t.aiTags, Infinity);
      var tags = uniqueStrings(before.concat(values.tags.split(',')));
      if (tags.length > before.length) {
        if (tags.length > 12) throw new Error('Too many tags on “' + t.title + '”. Keep up to 12 per song.');
        patch.aiTags = tags;
      }
    }
    if (Object.keys(patch).length) changes.push({ track:t, patch:patch });
  });
  return changes;
}

function saveBulkEdits() {
  var ids = new Set(Array.from(document.querySelectorAll('#bulk-items input:checked'), function(input) { return input.value; }));
  var changes;
  try {
    changes = bulkChanges(tracks, ids, Object.fromEntries(new FormData(document.getElementById('bulk-form'))));
  } catch (e) { showToast(e.message); return; }
  if (!changes.length) { showToast('No changes to apply'); return; }
  if (!confirm('Update metadata for ' + changes.length + ' tracks? Shared tracks may show these changes publicly.')) return;
  changes.forEach(function(change) { Object.assign(change.track, change.patch); });
  persistTracks();
  closeModal('modal-bulk');
  window.refreshAll();
  showToast('Updated ' + changes.length + ' tracks');
}
