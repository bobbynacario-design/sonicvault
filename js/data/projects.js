// Project history holds text snapshots and track IDs, never audio or art.
var PROJECT_CHECKS = [
  ['mix', 'Listen through the final mix'],
  ['credits', 'Confirm the title, credits and lyrics'],
  ['art', 'Approve the cover artwork'],
  ['rights', 'Review release checks and confirm distribution rights']
];

function newSongProject(id, title, idea, now) {
  return { id:id, title:title.trim(), idea:idea.trim(), created:now, updated:now,
    drafts:[], takes:[], master:'', checks:{}, events:[], published:0 };
}

function projectEvent(p, text, now) {
  p.updated = now;
  p.events.unshift({ at:now, text:text });
}

function projectDraft(p, source, now) {
  var draft = { title:String(source.title || p.title).trim(), style:String(source.style || '').trim(),
    lyrics:String(source.lyrics || '').trim(), from:source.id || '', at:now };
  var last = p.drafts[0];
  if (!draft.style && !draft.lyrics) return false;
  if (last && last.title === draft.title && last.style === draft.style && last.lyrics === draft.lyrics) return false;
  p.drafts.unshift(draft);
  projectEvent(p, 'Saved draft ' + p.drafts.length + ' · ' + draft.title, now);
  return true;
}

function projectRecordings(p, library) {
  var byId = new Map(library.map(function(t) { return [t.id, t]; }));
  return p.takes.map(function(id) { return byId.get(id); }).filter(Boolean);
}

function projectState(p, library) {
  var takes = projectRecordings(p, library);
  var master = takes.find(function(t) { return t.id === p.master; });
  var done = PROJECT_CHECKS.filter(function(pair) { return p.checks[pair[0]] === true; }).length;
  var ready = !!(master && (master.audioURL || master.audioData) && done === PROJECT_CHECKS.length);
  var stage = p.published ? 'Published' : ready ? 'Ready' : master ? 'Master selected'
    : takes.length > 1 ? 'Compare takes' : takes.length ? 'Recorded' : p.drafts.length ? 'Draft' : 'Idea';
  return { stage:stage, takes:takes, master:master, done:done, ready:ready };
}

// Changing the recording invalidates approvals for the previous master.
function projectMaster(p, track, now) {
  if (p.published || (track && !p.takes.includes(track.id))) return false;
  var id = track ? track.id : '';
  if (p.master === id) return false;
  p.master = id;
  p.checks = {};
  projectEvent(p, track ? 'Selected master · ' + track.title : 'Cleared master', now);
  return true;
}

function projectTakes(p, library, ids, now) {
  if (p.published) return false;
  var previous = new Set(p.takes);
  var allowed = new Set(library.map(function(t) { return t.id; }));
  p.takes = Array.from(new Set(ids)).filter(function(id) { return previous.has(id) || allowed.has(id); });
  if (p.master && !p.takes.includes(p.master)) projectMaster(p, null, now);
  var additions = p.takes.filter(function(id) { return !previous.has(id); });
  var removed = Array.from(previous).filter(function(id) { return !p.takes.includes(id); });
  if (!additions.length && !removed.length) return false;
  var labels = new Map(library.map(function(t) { return [t.id, t.title]; }));
  function names(list) { return list.map(function(id) { return labels.get(id) || 'Unavailable take'; }).join(', '); }
  if (removed.length) projectEvent(p, 'Unlinked · ' + names(removed), now);
  if (additions.length) projectEvent(p, 'Linked · ' + names(additions), now);
  return true;
}

function projectPublication(p, library, now) {
  var state = projectState(p, library);
  if (!p.published && !state.ready) return false;
  p.published = p.published ? 0 : now;
  projectEvent(p, p.published ? 'Marked published · ' + state.master.title : 'Reopened project', now);
  return true;
}

function validSongProjects(list) {
  if (!Array.isArray(list)) return false;
  var ids = new Set();
  return list.every(function(p) {
    if (!p || typeof p.id !== 'string' || !p.id || ids.has(p.id)) return false;
    ids.add(p.id);
    return typeof p.title === 'string' && typeof p.idea === 'string' && typeof p.master === 'string'
      && Array.isArray(p.takes) && p.takes.every(function(id) { return typeof id === 'string'; })
      && (!p.master || p.takes.includes(p.master))
      && Array.isArray(p.drafts) && p.drafts.every(function(d) {
        return d && typeof d.title === 'string' && typeof d.style === 'string' && typeof d.lyrics === 'string';
      })
      && p.checks && typeof p.checks === 'object' && !Array.isArray(p.checks)
      && Array.isArray(p.events) && p.events.every(function(e) { return e && typeof e.text === 'string'; });
  });
}

if (typeof module !== 'undefined' && module.exports) module.exports = { validSongProjects };
