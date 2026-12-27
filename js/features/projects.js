// The workspace is private. The demo uses a separate, memory-only list.
var songProjects = window._syncCacheRetries?.has('projects')
  ? JSON.parse(_syncCacheRetries.get('projects')) : load('projects', []);
if (!validSongProjects(songProjects)) songProjects = [];
var _demoProjects = [];
var _projectId = '';
var _projectEditor = null;

function projectList() {
  return _coverDemoActive ? _demoProjects : songProjects;
}

function activeProject() {
  return projectList().find(function(p) { return p.id === _projectId; });
}

function commitProjects(list) {
  if (!validSongProjects(list)) { showToast('Invalid project. No changes saved.'); return false; }
  if (_coverDemoActive) _demoProjects = list;
  else {
    // Leave headroom for the fields wrapping the JSON in the owner document.
    if (new Blob([JSON.stringify(list)]).size > 950000) {
      showToast('Project storage is full. Export a backup and remove an old project first.');
      return false;
    }
    try { save('projects', list); }
    catch (e) { showToast('Could not save projects on this device'); return false; }
    songProjects = list;
  }
  renderProjects();
  if (window._activeView === 'workspace') renderSongWorkspace();
  if (window._activeView === 'library') renderLibraryHome();
  return true;
}

function updateProject(change) {
  var current = activeProject();
  if (!current) return false;
  var next = JSON.parse(JSON.stringify(current));
  if (!change(next, Date.now())) return false;
  return commitProjects(projectList().map(function(p) { return p.id === next.id ? next : p; }));
}

function selectProject(id) {
  _projectId = id;
  renderProjects();
}

function projectButton(label, action, primary) {
  return '<button type="button" class="sec-action' + (primary ? ' primary' : '') + '" onclick="' + attr(action) + '">' + esc(label) + '</button>';
}

function projectField(name, label, value, rows) {
  return '<label class="form-label">' + label + (rows
    ? '<textarea class="form-input" rows="' + rows + '" name="' + name + '" maxlength="16000">' + esc(value || '') + '</textarea>'
    : '<input class="form-input" required maxlength="120" name="' + name + '" value="' + attr(value || '') + '">') + '</label>';
}

function openProjectEditor(mode, index) {
  var p = activeProject();
  if (mode !== 'new' && (!p || p.published)) return;
  var title = 'New project', html = '';
  _projectEditor = { mode:mode, id:p && p.id, version:JSON.stringify(p), demo:_coverDemoActive };
  if (mode === 'new' || mode === 'edit') {
    if (mode === 'new') p = null;
    else title = 'Edit project';
    html = projectField('title', 'Song title', p && p.title)
      + projectField('idea', 'Idea or original prompt', p && p.idea, 5);
  } else if (mode === 'draft') {
    title = 'Save a new draft';
    var d = p.drafts[index || 0] || {};
    html = projectField('title', 'Draft title', d.title || p.title)
      + projectField('style', 'Style or prompt', d.style || p.idea, 3)
      + projectField('lyrics', 'Lyrics', d.lyrics, 9);
  } else if (mode === 'lab') {
    title = 'Add a Song Lab draft';
    var drafts = songLabDrafts();
    if (!drafts.length || _coverDemoActive) { showToast('Write a draft in Song Lab first'); return; }
    html = '<label class="form-label">Saved draft<select class="form-input" name="draft">' + drafts.map(function(d,i) {
      return '<option value="' + attr(d.id) + '">' + (i + 1) + ' · ' + esc(d.title || 'Untitled') + '</option>';
    }).join('') + '</select></label>';
  } else {
    var comparing = mode === 'compare';
    title = comparing ? 'Choose 2–4 takes' : 'Link recordings';
    var available = comparing ? projectRecordings(p, tracks) : tracks;
    var choices = available.slice();
    if (!comparing) p.takes.forEach(function(id) {
      if (!getVaultTrack(id)) choices.push({ id:id, title:'Unavailable recording · ' + id });
    });
    html = '<p>' + (comparing ? 'Switch takes at the same point in the song.' : 'Unlinking a recording keeps it in your vault.') + '</p>'
      + '<input type="search" class="form-input" placeholder="Find a recording" aria-label="Find a recording" oninput="filterProjectTakes(this.value)">'
      + '<div class="manage-list" id="project-picks">' + choices.map(function(t,i) {
        var checked = comparing ? i < 4 : p.takes.includes(t.id);
        return '<label class="manage-row"><input name="take" type="checkbox" value="' + attr(t.id) + '"' + (checked ? ' checked' : '') + '><span><strong>'
          + esc(t.title || 'Untitled') + '</strong><small>' + esc([t.fileName,t.source,t.created,fmtTime(t.duration || 0)].filter(Boolean).join(' · ')) + '</small></span></label>';
      }).join('') + '</div>';
  }
  document.getElementById('project-editor-title').textContent = title;
  document.getElementById('project-editor-fields').innerHTML = html;
  document.getElementById('project-submit').textContent = mode === 'compare' ? 'Compare' : 'Save';
  openModal('modal-project');
}

function filterProjectTakes(query) {
  document.querySelectorAll('#project-picks label').forEach(function(row) {
    row.hidden = !lower(row.textContent).includes(lower(query.trim()));
  });
}

function submitProjectEditor(form) {
  var edit = _projectEditor;
  var p = activeProject();
  if (edit && edit.demo === _coverDemoActive && edit.mode === 'add') {
    submitProjectLink(edit, new FormData(form).get('destination'));
    return;
  }
  if (!edit || edit.demo !== _coverDemoActive || (edit.mode !== 'new' && (!p || edit.version !== JSON.stringify(p)))) {
    showToast('This project changed. Reopen the editor to use its latest version.');
    return;
  }
  var fields = new FormData(form);
  var title = String(fields.get('title') || '').trim();
  var idea = String(fields.get('idea') || '').trim();
  if (fields.has('title') && !title) { showToast('Enter a title'); return; }
  var mode = edit.mode, ids = fields.getAll('take');
  if (mode === 'new') {
    var created = newSongProject('project-' + crypto.randomUUID(), title, idea, Date.now());
    if (!commitProjects([created].concat(projectList()))) return;
    selectProject(created.id);
  } else if (mode === 'compare') {
    var group = ids.map(getVaultTrack).filter(Boolean);
    if (group.length < 2 || group.length > 4) { showToast('Choose two to four recordings'); return; }
    closeModal('modal-project');
    openCompareTakes(group[0].id, group, p.id);
    return;
  } else {
    var draft = mode === 'lab' ? getSongLabDraft(fields.get('draft')) : Object.fromEntries(fields);
    var ok = updateProject(function(next, now) {
      if (mode === 'edit') {
        next.title = title;
        next.idea = idea;
        projectEvent(next, 'Updated project details', now);
        return true;
      }
      if (mode === 'takes') {
        if (next.master && !ids.includes(next.master) && !confirm('Unlink the master and reset release checks?')) return false;
        if (!projectTakes(next, tracks, ids, now)) { showToast('No changes to the recordings'); return false; }
        return true;
      }
      if (!draft || !projectDraft(next, draft, now)) { showToast('Enter a new style or lyric revision'); return false; }
      return true;
    });
    if (!ok) return;
    if (mode === 'takes') reconcileImportMembership(p,activeProject());
  }
  closeModal('modal-project');
}

function chooseProjectMaster(id, projectId) {
  var p = activeProject(), track = getVaultTrack(id);
  if (!track || !p || p.id !== projectId || p.published || p.master === id) return;
  if (p.master && !confirm('Change the master and reset the release checklist?')) return;
  if (updateProject(function(next, now) { return projectMaster(next, track, now); })) {
    showToast('Selected project master');
  }
}

function toggleProjectCheck(key, checked) {
  if (!updateProject(function(p, now) {
    if (p.published || !getVaultTrack(p.master)) return false;
    p.checks[key] = checked;
    p.updated = now;
    return true;
  })) renderProjects();
  var field = document.getElementById((window._activeView === 'workspace' ? 'song-' : '') + 'project-check-' + key);
  if (field) field.focus({ preventScroll:true });
}

function toggleProjectPublication() {
  var p = activeProject();
  if (!p) return;
  if (!p.published) {
    var state = projectState(p, tracks);
    if (!state.ready || projectAudit(p, state).status === 'blocked') return;
  }
  if (!confirm(p.published ? 'Reopen this project for changes?' :
    'Record that you have already published this song? This only changes the project status.')) return;
  updateProject(function(next, now) { return projectPublication(next, tracks, now); });
}

function deleteSongProject() {
  var p = activeProject();
  if (!p || !confirm('Delete the project “' + p.title + '” and its draft history permanently? Your tracks and Song Lab originals stay in the vault.')) return;
  if (commitProjects(projectList().filter(function(item) { return item.id !== p.id; }))) reconcileImportMembership(p,null);
}

function useProjectDraft(index) {
  var p = activeProject(), d = p && p.drafts[index];
  if (_coverDemoActive || !d || !confirm('Replace the current Lyria form with this draft?')) return;
  switchView('create', true);
  fillLyriaDraft(d);
}

function projectDraftHTML(p, recording) {
  return '<div class="project-bar"><h3>Draft history</h3>'
    + (p.published ? '' : projectButton(p.drafts.length ? 'New revision' : 'Write draft', "openProjectEditor('draft')")
      + (!_coverDemoActive && songLabDrafts().length ? projectButton('From Song Lab', "openProjectEditor('lab')") : ''))
    + '</div>' + p.drafts.map(function(d,i) {
      var link = recording && recording.importLink;
      var linked = link && link.projectId === p.id && link.revision === p.drafts.length - i;
      return '<details class="project-draft"><summary>' + (linked ? 'Linked · ' : '') + 'Draft ' + (p.drafts.length - i) + ' · ' + esc(d.title) + ' · ' + esc(new Date(d.at).toLocaleDateString()) + '</summary>'
        + '<p>' + esc(d.style) + '</p><div class="project-words">' + esc(d.lyrics) + '</div><div class="project-bar">'
        + (p.published ? '' : projectButton('Revise this draft', 'openProjectEditor("draft",' + i + ')'))
        + (_coverDemoActive || !lyriaOn() ? '' : projectButton('Use with Lyria', 'useProjectDraft(' + i + ')')) + '</div></details>';
    }).join('');
}

function projectTakesHTML(p, state) {
  var missing = p.takes.length - state.takes.length;
  return '<div class="project-bar"><h3>Recordings</h3>'
    + (!p.published && (tracks.length || missing) ? projectButton('Link takes', "openProjectEditor('takes')") : '')
    + (!_coverDemoActive && state.takes.length > 1 ? projectButton('Compare', "openProjectEditor('compare')") : '') + '</div>'
    + (missing ? '<p>' + missing + ' unavailable. Restore deleted tracks from the recycle bin or unlink them.</p>' : '')
    + (!state.takes.length ? '<p>Save a generated take to your vault or import a recording, then link it here.</p>' : '')
    + state.takes.map(function(t,i) {
      var master = t.id === p.master;
      var id = JSON.stringify(t.id);
      return '<div class="manage-row">' + buildCoverArt(t, 'xs', false)
        + '<span><strong>' + (i + 1) + ' · ' + esc(t.title || 'Untitled') + '</strong><small>'
        + esc([fmtTime(t.duration || 0),t.fileName || t.source,t.importLink && t.importLink.projectId === p.id && t.importLink.revision && 'Draft ' + t.importLink.revision].filter(Boolean).join(' · ')) + '</small></span>'
        + projectButton('Workspace', 'openSongWorkspace(' + id + ',"overview",' + JSON.stringify(p.id) + ')')
        + (_coverDemoActive ? '' : projectButton('Play', 'playTrack(' + id + ')'))
        + (master ? '<span class="version-main">Master</span>' : p.published ? '' :
          projectButton('Set master', 'chooseProjectMaster(' + id + ',' + JSON.stringify(p.id) + ')')) + '</div>';
    }).join('');
}

function projectAudit(p, state) {
  var master = state.master;
  return releaseCheck(master, {
    planSince:releasePlanSince(), takes:state.takes, timed:hasUsableLyricTimes(master),
    clashes:releaseTitleClashes(releaseCandidates(tracks, memoVersionKey))[master.id],
    fromDraft:p.drafts.some(function(d) { return d.from && songLabFromDraft(master.lyrics, d); })
  });
}

function projectReleaseHTML(p, state, prefix, selected) {
  var master = state.master;
  var head = '<div class="project-bar"><h3>Release checklist · ' + state.done + '/' + PROJECT_CHECKS.length + '</h3>';
  if (!master) return head + (p.published ? projectButton('Reopen', 'toggleProjectPublication()') : '') + '</div><p>'
    + (p.master ? 'Master unavailable. Restore it or choose another recording.' : 'Choose a master to review your release.') + '</p>';
  var id = JSON.stringify(master.id);
  var checks = state.audit;
  return head + (master !== selected && !p.published && !_coverDemoActive ? projectButton('Edit details', 'openEditTrack(' + id + ')')
    + (checks.status !== 'blocked' ? projectButton('Cover artwork', 'openReleaseCover(' + id + ')') + projectButton('Release page', 'openReleasePage(' + id + ')') : '') : '')
    + '</div><details class="project-draft"' + (checks.status === 'blocked' ? ' open' : '') + '><summary>Vault release checks · ' + esc(checks.status) + '</summary>'
    + '<ul class="release-items">' + checks.items.map(function(row) {
      return '<li class="release-item is-' + attr(row.level) + '">' + esc(RELEASE_LEVEL_LABELS[row.level] + row.text) + '</li>';
    }).join('') + '</ul></details>'
    + PROJECT_CHECKS.map(function(pair) {
      return '<label class="project-check"><input id="' + (prefix || '') + 'project-check-' + pair[0] + '" type="checkbox" onchange="toggleProjectCheck(this.value,this.checked)" value="' + pair[0] + '"'
        + (p.checks[pair[0]] ? ' checked' : '') + (p.published ? ' disabled' : '') + '>' + esc(pair[1]) + '</label>';
    }).join('')
    + (p.published ? projectButton('Reopen project', 'toggleProjectPublication()') :
      checks.status === 'blocked' ? '<p>Resolve the blocking release checks before marking this published.</p>' :
      !master.audioURL && !master.audioData ? '<p>This master has no audio.</p>' :
      state.ready ? projectButton('Mark published', 'toggleProjectPublication()', true) + '<p>Private record only. No files or links will be sent.</p>' : '');
}

function renderProjects() {
  var root = document.getElementById('project-workspace');
  if (!root) return;
  var list = projectList();
  var p = activeProject() || list[0];
  _projectId = p ? p.id : '';
  if (!p) {
    root.innerHTML = '<div class="section-sub">Keep your idea, lyric revisions, recordings and release checklist together.</div>';
    return;
  }
  var state = projectState(p, tracks);
  if (state.master) state.audit = projectAudit(p, state);
  if (!p.published && state.ready && state.audit.status !== 'ready') state.stage = 'Review needed';
  root.innerHTML = '<div class="project-bar"><select class="form-input" aria-label="Choose project" onchange="selectProject(this.value)">'
    + list.map(function(item) { return '<option value="' + attr(item.id) + '"' + (item === p ? ' selected' : '') + '>' + esc(item.title) + '</option>'; }).join('')
    + '</select><strong class="project-stage">' + esc(state.stage) + '</strong>'
    + (p.published ? '' : projectButton('Edit idea', "openProjectEditor('edit')")) + '</div>'
    + (p.idea ? '<div class="project-words">' + esc(p.idea) + '</div>' : '')
    + '<div class="project-grid"><section>' + projectDraftHTML(p) + projectTakesHTML(p, state) + '</section><section>'
    + projectReleaseHTML(p, state) + '</section></div>'
    + '<details class="project-draft"><summary>Project history · ' + (p.events.length + 1) + '</summary>'
    + p.events.concat([{at:p.created,text:'Created project'}]).map(function(ev) {
      return '<p>' + esc(new Date(ev.at).toLocaleString()) + ' · ' + esc(ev.text) + '</p>';
    }).join('') + projectButton('Delete project', 'deleteSongProject()') + '</details>';
}

function addToSongProject(kind, id) {
  var source = kind === 'lab' ? getSongLabDraft(id) : getVaultTrack(id);
  if (!source || (kind === 'lab' && _coverDemoActive)) return;
  var choices = projectList().filter(function(p) { return !p.published; });
  _projectEditor = { mode:'add', kind:kind, sourceId:id, demo:_coverDemoActive };
  document.getElementById('project-editor-title').textContent = 'Add to project';
  document.getElementById('project-editor-fields').innerHTML = '<p>' + esc(source.title || 'Untitled') + '</p>'
    + '<label class="form-label">Destination<select class="form-input" name="destination">'
    + choices.map(function(p) { return '<option value="' + attr(p.id) + '"' + (p.id === _projectId ? ' selected' : '') + '>' + esc(p.title) + '</option>'; }).join('')
    + '<option value="">New project from this ' + (kind === 'lab' ? 'draft' : 'track') + '</option></select></label>';
  document.getElementById('project-submit').textContent = 'Add';
  openModal('modal-project');
}

function submitProjectLink(edit, destination) {
  var lab = edit.kind === 'lab';
  var source = lab ? getSongLabDraft(edit.sourceId) : getVaultTrack(edit.sourceId);
  var p = projectList().find(function(item) { return item.id === destination; });
  if (!source || (destination && (!p || p.published))) { showToast('Source or project unavailable'); return; }
  var now = Date.now();
  var next = p ? JSON.parse(JSON.stringify(p)) : newSongProject('project-' + crypto.randomUUID(),
    source.title || 'Untitled', lab ? songLabAsked(source) : (source.prompt || ''), now);
  var changed = lab ? projectDraft(next, source, now) : projectTakes(next, tracks, next.takes.concat(source.id), now);
  if (!changed) { showToast('Already in this project'); return; }
  var others = projectList().filter(function(item) { return item.id !== next.id; });
  if (!commitProjects([next].concat(others))) return;
  if (!lab) reconcileImportMembership(p,next);
  selectProject(next.id);
  if (window._activeView === 'workspace') _songWorkspace.projectId = next.id;
  closeModal('modal-project');
  showToast('Added to ' + next.title + ' in Create → Projects');
}
