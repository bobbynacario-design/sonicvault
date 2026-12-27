// Shared by the browser and the folder watcher. A match is evaluated on
// import, never on a normal sync or restore. Keep Unicode words intact.
function importWords(value) {
  return String(value || '').normalize('NFC').toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu,' ').trim();
}

function importSheet(text) {
  var lines = String(text || '').replace(/\[[^\]\r\n]{1,160}\]/g,'\n')
    .split(/\r\n?|\n/).filter(function(line) {
      return !/^\s*\((?:intro|verse|pre-?chorus|chorus|hook|refrain|bridge|instrumental|outro)\b[^)]*\)\s*$/i.test(line);
    }).map(importWords).filter(Boolean);
  return { words:lines.join(' '), lines:new Set(lines) };
}

function importLyricScore(song, text) {
  if (!song.words || !text) return 0;
  var draft = importSheet(text);
  if (song.words === draft.words && (song.words.length >= 60 || (song.lines.size >= 4 && song.words.length >= 32))) {
    // A repeated hook alone is too little evidence.
    if (song.lines.size > 1 || new Set(song.words.split(' ')).size >= 8) return 3;
  }
  if (song.lines.size < 6 || draft.lines.size < 6) return 0;
  var shared = 0;
  song.lines.forEach(function(line) { if (draft.lines.has(line)) shared++; });
  return shared >= 6 && shared >= .8 * Math.max(song.lines.size,draft.lines.size) ? 2 : 0;
}

function importSongTitle(title) {
  return importWords(String(title || '').replace(/\s*(?:\(\d+\)|\[\d+\]|(?:take|version|v)\s*\d+)$/i,''));
}

// Only same-title projects need a recording lookup. Title alone is never
// enough to link, even when the project has no saved drafts yet.
function importTakeIds(track, projects) {
  var ids = new Set(), title = importSongTitle(track.title);
  projects.forEach(function(p) {
    if (p.published || !title || title !== importSongTitle(p.title)) return;
    p.takes.forEach(function(id) { if (id && !id.includes('/') && id !== track.id) ids.add(id); });
  });
  return ids;
}

function importLinkChoices(track, projects, drafts, library) {
  var sheet = importSheet(track.lyrics);
  var title = importSongTitle(track.title);
  var siblings = new Set();
  var candidates = importTakeIds(track,projects);
  if (candidates.size) (library || []).forEach(function(t) {
    if (!t.deletedAt && candidates.has(t.id) && importLyricScore(sheet,t.lyrics) === 3) siblings.add(t.id);
  });
  var prompt = importWords(track.prompt);
  var matches = [], lab = new Map(), represented = new Set();
  function add(score,p,revision,labId) {
    if (!score) return;
    matches.push({ score:score, projectId:p ? p.id : '', revision:revision, labId:labId || '' });
  }
  function promptScore(name, style) {
    return title && title === importWords(name) && prompt.length >= 24 && prompt === importWords(style) ? 1 : 0;
  }
  (Array.isArray(drafts) ? drafts : []).forEach(function(d) {
    if (!d || !d.id || typeof d.id !== 'string') return;
    var score = Math.max(importLyricScore(sheet,d.lyrics),importLyricScore(sheet,d.sung));
    if (score) lab.set(d.id,score);
  });
  projects.forEach(function(p) {
    if (p.published) return;
    var count = matches.length;
    // Revisions are prepended. The original draft number stays stable.
    p.drafts.forEach(function(d,index) {
      var labId = lab.has(d.from) ? d.from : '';
      if (labId) represented.add(labId);
      var score = Math.max(importLyricScore(sheet,d.lyrics),lab.get(labId) || 0);
      if (!d.lyrics) score = score || promptScore(d.title,d.style);
      add(score,p,p.drafts.length - index,labId);
    });
    if (count === matches.length && title === importSongTitle(p.title) && p.takes.some(function(id) { return siblings.has(id); })) {
      add(3,p,0,'');
    } else if (!p.drafts.length) add(promptScore(p.title,p.idea),p,0,'');
  });
  lab.forEach(function(score,id) {
    if (!represented.has(id)) add(score,null,0,id);
  });
  var best = matches.reduce(function(max,m) { return Math.max(max,m.score); },0);
  var choices = matches.filter(function(m) { return m.score === best; });
  // A manually copied project revision may lack the original Song Lab ID.
  // A single exact match on each side identifies both records.
  if (best === 3 && choices.length === 2) {
    var project = choices.find(function(m) { return m.projectId && !m.labId; });
    var source = choices.find(function(m) { return !m.projectId; });
    if (project && source) return [Object.assign({},project,{labId:source.labId})];
  }
  return choices;
}

function importLinkDescription(choice, projects, drafts) {
  var p = choice && projects.find(function(item) { return item.id === choice.projectId; });
  var d = choice && choice.labId && drafts.find(function(item) { return item && item.id === choice.labId; });
  return [p && p.title, p && choice.revision && 'Draft ' + choice.revision,
    d && 'Song Lab · ' + d.title].filter(Boolean).join(' · ');
}

// Produce a replacement project list only when membership changes.
// The caller saves the recording independently if project storage is full.
function planImportLink(track, projects, drafts, now, selected, library) {
  if ((track.importLink && !selected) || projects.some(function(p) { return p.takes.includes(track.id); })) return null;
  var choices = importLinkChoices(track,projects,drafts,library);
  if (!choices.length) return null;
  if (!selected && choices.length > 1) return { link:{status:'review'} };
  var choice = selected ? choices.find(function(m) {
    return m.projectId === selected.projectId && m.labId === selected.labId && m.revision === selected.revision;
  }) : choices[0];
  if (!choice) return null;
  var result = { link:Object.assign({status:'linked',manual:!!selected},choice) };
  if (choice.projectId) {
    result.projects = projects.map(function(p) {
      if (p.id !== choice.projectId) return p;
      var text = (selected ? 'Linked' : 'Auto-linked') + ' · ' + (track.title || 'Untitled')
        + (choice.revision ? ' · Draft ' + choice.revision : '');
      return Object.assign({},p,{ takes:p.takes.concat(track.id), updated:now,
        events:[{at:now,text:text}].concat(p.events) });
    });
  }
  return result;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { planImportLink, importTakeIds };
