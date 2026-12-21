// Artist pages are curated public collections. Store references only, never
// a second copy of audio, lyrics, prompts or the owner's vault settings.
function artistHandle(value) {
  var slug = String(value || '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,47}$/.test(slug) ? slug : '';
}

function artistProfile(input, inventory) {
  var id = artistHandle(input.id);
  var name = String(input.name || '').trim();
  var bio = String(input.bio || '').trim();
  if (!id || !name || name.length > 80 || bio.length > 600) throw Error('Enter an artist name and a valid page address.');
  function selected(kind, ids, limit) {
    var allowed = new Set(inventory.filter(function(row) { return row.kind === kind; }).map(function(row) { return row.id; }));
    var chosen = Array.from(new Set(ids || []));
    if (chosen.some(function(key) { return !allowed.has(key); })) throw Error('Choose only live public links.');
    if (chosen.length > limit) throw Error('Choose up to 12 songs and 6 playlists.');
    return chosen;
  }
  var songs = selected('track', input.songs, 12);
  var mixes = selected('playlist', input.mixes, 6);
  if (!songs.length && !mixes.length) throw Error('Select at least one public song or playlist.');
  if (input.featured && !songs.includes(input.featured)) throw Error('Include the featured song in your selection.');
  return { kind:'artist', id:id, name:name, bio:bio, songs:songs, mixes:mixes, featured:input.featured || '' };
}

async function resolveArtist(profile, read) {
  var jobs = [];
  function queue(kind, ids, max) {
    if (!Array.isArray(ids)) return;
    Array.from(new Set(ids)).slice(0,max).forEach(function(id) {
      if (typeof id !== 'string' || !id || id.includes('/')) return;
      jobs.push(read(kind,id).then(function(item) {
        return item && item.kind === kind && item.id === id ? item : null;
      }));
    });
  }
  queue('track', profile.songs, 12);
  queue('playlist', profile.mixes, 6);
  var items = (await Promise.all(jobs)).filter(Boolean);
  var tracks = items.filter(function(t) { return t.kind === 'track' && t.audioURL; });
  var featured = tracks.findIndex(function(t) { return t.id === profile.featured; });
  if (featured > 0) tracks.unshift(tracks.splice(featured,1)[0]);
  return { kind:'artist', id:profile.id, name:profile.name, bio:profile.bio, featured:profile.featured,
    tracks:tracks, playlists:items.filter(function(t) { return t.kind === 'playlist'; }) };
}

// The worker counts events by recording, across all share links. Weekly
// counts are a subset of lifetime counts, not an additional source.
function audienceSummary(songs, stats, week, sort) {
  var seen = new Set();
  var result = { plays:0, hearts:0, active:0, rows:[] };
  function count(value) { return Number.isSafeInteger(value) && value > 0 ? value : 0; }
  songs.forEach(function(song) {
    if (seen.has(song.id)) return;
    seen.add(song.id);
    var entry = stats[song.id] || {};
    var plays = count(week ? entry.playsWeek : entry.plays);
    var hearts = count(week ? entry.heartsWeek : entry.hearts);
    result.plays += plays;
    result.hearts += hearts;
    if (plays || hearts) result.active++;
    result.rows.push({ id:song.id, title:song.title, plays:plays, hearts:hearts });
  });
  result.rows.sort(function(a,b) {
    var by = sort === 'hearts' ? b.hearts - a.hearts : b.plays - a.plays;
    return by || b.plays - a.plays || b.hearts - a.hearts || a.title.localeCompare(b.title);
  });
  return result;
}
