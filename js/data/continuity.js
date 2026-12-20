// The canonical queue and the audible order are separate while shuffled.
// The checkpoint never includes song text, audio URLs, or device volume.
function playableSession(raw, library) {
  if (!raw || typeof raw.id !== 'string' || !Number.isSafeInteger(raw.at) || raw.at <= 0) return null;
  var playable = new Set(library.filter(function(t) { return t.audioURL || t.audioData; }).map(function(t) { return t.id; }));
  if (!playable.has(raw.id)) return null;
  function unique(ids, allowed) {
    return Array.from(new Set((Array.isArray(ids) ? ids : []).filter(function(id) { return allowed.has(id); })));
  }
  var ids = unique(raw.ids, playable);
  if (!ids.includes(raw.id)) ids.unshift(raw.id);
  var order = unique(raw.order, new Set(ids));
  var shuffled = raw.shuffle === true && order.length === ids.length;
  return {
    at:raw.at, id:raw.id, ids:ids, label:typeof raw.label === 'string' ? raw.label.slice(0,160) : 'Your queue',
    position:Number.isFinite(raw.position) ? Math.max(0,raw.position) : 0,
    shuffle:shuffled, order:shuffled ? order : [],
    repeat:['all','one'].includes(raw.repeat) ? raw.repeat : 'off',
    rate:[0.75,1,1.25,1.5,2].includes(raw.rate) ? raw.rate : 1,
    seed:playable.has(raw.seed) ? raw.seed : ''
  };
}

function resumeSecond(position, duration) {
  if (!Number.isFinite(position) || position <= 0) return 0;
  return duration > 0 && position >= duration - 2 ? 0 : position;
}

function reorderQueue(ids, id, target) {
  var from = ids.indexOf(id);
  if (from < 0 || from === target || !Number.isInteger(target) || target < 0 || target >= ids.length) return ids;
  var result = ids.slice();
  result.splice(from,1);
  result.splice(target,0,id);
  return result;
}

// Removing a song affects both orders. Clearing upcoming songs retains
// the current song and its history in the order the listener heard it.
function trimQueue(ids, order, current, removeId) {
  var audible = order.length ? order : ids;
  var at = audible.indexOf(current);
  if (at < 0 || removeId === current || (removeId && !audible.includes(removeId))) return null;
  var keep = new Set(removeId ? audible.filter(function(id) { return id !== removeId; }) : audible.slice(0,at + 1));
  if (keep.size === ids.length) return null;
  function retained(id) { return keep.has(id); }
  return { ids:ids.filter(retained), order:order.filter(retained) };
}
