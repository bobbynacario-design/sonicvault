// Play/skip day maps provide the historical totals. Keep only a bounded
// list of starts for replaying recent sessions, even in very large vaults.
function appendListeningStart(log,id,at) {
  return [{id:id,at:at}].concat(Array.isArray(log) ? log.slice(0,499) : []);
}

function listeningSessions(library,log) {
  var byId = new Map(library.map(function(t) { return [t.id,t]; }));
  var sessions = [];
  (Array.isArray(log) ? log : []).filter(function(row) {
    return row && Number.isFinite(row.at) && row.at > 0 && byId.has(row.id);
  }).sort(function(a,b) { return a.at - b.at; }).forEach(function(row) {
    var session = sessions[sessions.length - 1];
    if (!session || row.at - session.last >= 30 * 60000) {
      session = { at:row.at, ids:[], starts:0 };
      sessions.push(session);
    }
    session.last = row.at;
    session.starts++;
    if (!session.ids.includes(row.id)) session.ids.push(row.id);
  });
  return sessions.reverse();
}

function listeningMonths(library,now) {
  var today = localDayKey(now);
  var months = new Set([today.slice(0,7)]);
  library.forEach(function(t) {
    Object.keys(t.playDays || {}).forEach(function(day) {
      if (isReleaseDay(day) && day <= today && Number(t.playDays[day]) > 0) months.add(day.slice(0,7));
    });
  });
  return Array.from(months).sort().reverse();
}

function monthRecap(library,month) {
  var days = new Set(), genres = new Map(), rows = [];
  var plays = 0, seconds = 0, skips = 0;
  library.forEach(function(t) {
    var total = 0, skipped = 0;
    Object.keys(t.playDays || {}).forEach(function(day) {
      if (!day.startsWith(month + '-') || !isReleaseDay(day)) return;
      var count = Number(t.playDays[day]);
      if (!Number.isFinite(count) || count <= 0) return;
      days.add(day);
      total += count;
      skipped += Math.min(count,Math.max(0,Number(t.skipDays && t.skipDays[day]) || 0));
    });
    if (!total) return;
    var duration = Math.max(0,Number(t.duration) || 0);
    seconds += (total - skipped) * duration + skipped * Math.min(15,duration);
    plays += total;
    skips += skipped;
    var genre = t.genre || 'Other';
    genres.set(genre,(genres.get(genre) || 0) + total);
    rows.push({track:t,plays:total});
  });
  rows.sort(function(a,b) { return b.plays - a.plays || compareNewestFirst(a.track,b.track); });
  var top = Array.from(genres).sort(function(a,b) { return b[1]-a[1]; })[0];
  return { plays:plays, skips:skips, days:days.size, seconds:seconds, rows:rows, genre:top ? top[0] : '' };
}
