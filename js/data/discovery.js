// Use listening evidence across all takes, but offer one playable take.
// No external requests: genre, mood and tags explain each recommendation.
function discoveryPicks(library, history, current, mode, now, keyOf) {
  var pool = library.filter(function(t) {
    return (t.audioURL || t.audioData) && !oftenSkipped(t, now);
  });
  var grouped = collapseVersions(pool, library, keyOf);
  var recent = new Set(history.slice(0,5));
  var songs = grouped.list.map(function(t) {
    var versions = grouped.versions[t.id] || [t];
    var heard = 0, plays = 0, last = '', rank = -1;
    versions.forEach(function(take) {
      plays += Number(take.plays) || 0;
      heard += Math.max(0, countSince(take.playDays,now,30) - countSince(take.skipDays,now,30));
      var day = lastPlayedDay(take);
      if (day > last) last = day;
      var i = history.indexOf(take.id);
      if (i >= 0 && (rank < 0 || i < rank)) rank = i;
    });
    return { track:t, plays:plays, last:last, recent:versions.some(function(v) { return recent.has(v.id); }),
      active:versions.some(function(v) { return v.id === current; }),
      weight:heard + (rank < 0 ? 0 : 1 / (1 + rank)), unseen:!plays && !last && rank < 0 };
  });
  var seeds = songs.filter(function(s) { return s.weight > 0; })
    .sort(function(a,b) { return b.weight - a.weight; }).slice(0,4);
  seeds.forEach(function(seed) { seed.tags = radioTags(seed.track); });
  var cutoff = localDayKey(new Date(now.getTime() - 30 * DAY_MS));
  return songs.filter(function(s) {
    if (s.active) return false;
    if (mode === 'unplayed') return s.unseen;
    if (mode === 'rediscover') return s.plays > 0 && s.last && s.last <= cutoff && !s.recent;
    return true;
  }).map(function(s) {
    var t = s.track;
    var candidateTags = radioTags(t);
    var best = 0, match = '';
    seeds.forEach(function(seed) {
      if (seed.track === t) return;
      var other = seed.track;
      var genre = t.genre && lower(t.genre) !== 'other' && lower(t.genre) === lower(other.genre);
      var mood = t.mood && lower(t.mood) === lower(other.mood);
      var tag = candidateTags.find(function(item) { return seed.tags.includes(item); });
      var score = (genre ? 3 : 0) + (mood ? 2 : 0) + (tag ? 2 : 0);
      if (score > best) {
        best = score;
        match = (genre ? t.genre : mood ? t.mood : tag) + ' like “' + (other.title || 'Untitled') + '”';
      }
    });
    var reason = mode === 'rediscover' ? 'Last played ' + s.last :
      match || (s.unseen ? 'Not played yet' : s.last ? 'Last played ' + s.last : 'From your vault');
    return { track:t, reason:reason, score:best + (s.unseen ? 2 : 0) - (s.recent ? 10 : 0), last:s.last };
  }).sort(function(a,b) {
    if (mode === 'rediscover' && a.last !== b.last) return a.last.localeCompare(b.last);
    return b.score - a.score || compareNewestFirst(a.track,b.track);
  });
}
