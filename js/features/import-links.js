// A new import is the only automatic trigger. Replaying a snapshot, editing
// old lyrics or opening a workspace never recreates a removed link.
function canLinkImports() {
  return !_coverDemoActive && _routeState.mode === 'app' && !!window.fbOwnerUser && !window.svBootPending;
}

function importLinkPreview(item) {
  if (!canLinkImports()) return '';
  var choices = importLinkChoices(item,projectList(),songLabDrafts(),tracks);
  if (!choices.length) return '';
  if (choices.length > 1) return 'Multiple possible matches. Choose one in the workspace after import.';
  return 'Will link to ' + importLinkDescription(choices[0],projectList(),songLabDrafts());
}

function importLinkHintHTML(item) {
  var hint = importLinkPreview(item);
  return '<div id="import-link-preview" class="section-sub"' + (hint ? '' : ' hidden') + '>' + esc(hint) + '</div>';
}

// Save the recording before committing the replacement list. Failure to
// store the project must not turn a successful upload into a second upload.
function persistImportedTracks(records) {
  if (!canLinkImports()) { persistTracks(); return; }
  var before = projectList(), next = before, drafts = songLabDrafts();
  var changed = [];
  records.forEach(function(t) {
    var waiting = t.importLink && t.importLink.status === 'waiting';
    var plan = planImportLink(waiting ? Object.assign({},t,{importLink:null}) : t,next,drafts,Date.now(),null,tracks);
    if (!plan && !waiting) return;
    changed.push({track:t, previous:t.importLink});
    if (plan) t.importLink = plan.link;
    else delete t.importLink;
    if (plan && plan.projects) next = plan.projects;
  });
  try { persistTracks(); }
  catch (e) {
    changed.forEach(function(row) {
      if (row.previous) row.track.importLink = row.previous;
      else delete row.track.importLink;
    });
    throw e;
  }
  if (next !== before && !commitProjects(next)) {
    changed.forEach(function(row) {
      if (row.track.importLink && row.track.importLink.projectId) row.track.importLink = {status:'review'};
    });
    persistTracks();
  }
}

// Editing membership in Projects also resolves a pending recommendation.
// Removing a project preserves a separate link to its Song Lab original.
function reconcileImportMembership(previous, next) {
  if (_coverDemoActive) return;
  var before = new Set(previous ? previous.takes : []);
  var after = new Set(next ? next.takes : []);
  var changed = false;
  tracks.concat(deletedTracks).forEach(function(t) {
    var link = t.importLink;
    if (!link) return;
    if (after.has(t.id) && !before.has(t.id) && (link.status === 'review' || link.status === 'waiting')) {
      t.importLink = {status:'dismissed'};
    } else if (before.has(t.id) && !after.has(t.id) && link.projectId === previous.id) {
      t.importLink = link.labId ? Object.assign({},link,{projectId:'',revision:0}) : {status:'dismissed'};
    } else return;
    changed = true;
  });
  if (changed) persistTracks();
}

function importLinkLabel(t) {
  var link = t && t.importLink;
  if (!link || _coverDemoActive) return '';
  if (link.status === 'review') return 'Review matches';
  if (link.status !== 'linked') return '';
  if (link.projectId && !projectList().some(function(p) { return p.id === link.projectId && p.takes.includes(t.id); })) return '';
  var label = importLinkDescription(link,projectList(),songLabDrafts());
  return label ? (link.manual ? 'Linked to ' : 'Auto-linked to ') + label : '';
}

function recordingLinkHTML(t) {
  var label = importLinkLabel(t);
  if (!label) return '';
  var link = t.importLink;
  var p = projectList().find(function(item) { return item.id === link.projectId; });
  var actions = '';
  if (link.status === 'review') {
    var choices = importLinkChoices(t,projectList(),songLabDrafts(),tracks);
    label = choices.length ? 'Choose a match for this recording' : 'No matching drafts remain.';
    var labels = choices.map(function(choice) { return importLinkDescription(choice,projectList(),songLabDrafts()); });
    actions = choices.map(function(choice,i) {
      var name = labels[i];
      if (labels.indexOf(name) !== labels.lastIndexOf(name)) name += ' · ' + (choice.projectId || choice.labId);
      return projectButton(name,
        'resolveRecordingLink(' + JSON.stringify(t.id) + ',' + JSON.stringify(choice) + ')');
    }).join('');
  }
  if (!p || !p.published) {
    actions += projectButton(link.status === 'review' ? 'Keep unlinked' : 'Unlink',
      'resolveRecordingLink(' + JSON.stringify(t.id) + ',null)');
  }
  var reason = {3:'Matching lyrics',2:'Matching lyric lines',1:'Matching title and prompt'}[link.score];
  return '<section class="song-wide"><h3>' + esc(label) + '</h3>'
    + (reason ? '<p>' + esc(reason) + '</p>' : '') + (actions ? '<div class="project-bar">' + actions + '</div>' : '') + '</section>';
}

function resolveRecordingLink(id, choice) {
  if (!canLinkImports() || _activeView !== 'workspace' || _songWorkspace.id !== id) return;
  var t = getVaultTrack(id), link = t && t.importLink;
  if (!link) return;
  var projects = projectList(), now = Date.now();
  if (choice && link.status === 'review') {
    var plan = planImportLink(t,projects,songLabDrafts(),now,choice,tracks);
    if (!plan) { showToast('Matches have changed. Review the latest options.'); renderSongWorkspace(); return; }
    if (plan.projects && !commitProjects(plan.projects)) return;
    t.importLink = plan.link;
    _songWorkspace.projectId = plan.link.projectId;
  } else if (!choice) {
    var p = projects.find(function(item) { return item.id === link.projectId; });
    if (link.status === 'linked' && p && p.takes.includes(id)) {
      if (p.published || (p.master === id && !confirm('Unlink the master and reset release checks?'))) return;
      var next = JSON.parse(JSON.stringify(p));
      projectTakes(next,tracks,p.takes.filter(function(key) { return key !== id; }),now);
      if (!commitProjects(projects.map(function(item) { return item === p ? next : item; }))) return;
    }
    t.importLink = {status:'dismissed'};
  } else return;
  persistTracks();
  renderTracks();
  showToast(choice ? 'Linked recording' : 'Recording kept in the vault without this link');
}
