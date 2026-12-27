// A project can span different lyrics. Only explicit links qualify a take
// for master selection, and only library siblings can become library main.
function workspaceRecordings(track, group, project, library) {
  var versions = group || [track];
  var linked = project ? projectRecordings(project, library) : [];
  var all = new Map();
  versions.concat(linked).forEach(function(t) { all.set(t.id, t); });
  return { all:Array.from(all.values()), versions:versions, linked:linked };
}

// One pass over the vault. No release audits, lyric matching or writes
// while painting Home. "Review" means a first listen is still outstanding.
function creatorWork(library, projects, stats, today) {
  var byId = new Map(library.map(function(t) { return [t.id, t]; }));
  var linked = new Set();
  var work = { projects:[], imports:[], releases:[], audience:[] };
  projects.forEach(function(p) {
    p.takes.forEach(function(id) { linked.add(id); });
    if (p.published) return;
    var takes = p.takes.map(function(id) { return byId.get(id); }).filter(Boolean);
    var master = takes.find(function(t) { return t.id === p.master; });
    work.projects.push({
      project:p, track:master || takes[0], tab:master ? 'release' : 'versions',
      hint:master ? 'Review checklist' : takes.length > 1 ? 'Compare takes' : takes.length ? 'Choose a master'
        : p.takes.length ? 'Check missing takes' : p.drafts.length ? 'Continue draft' : 'Write first draft'
    });
  });
  library.forEach(function(t) {
    var release = t.release && releaseRecord(t);
    if (release && release.day >= today && !release.url) {
      work.releases.push({ track:t, tab:'release', day:release.day,
        hint:release.day === today ? 'Due today' : releaseDayLabel(release.day) });
    }
    var review = t.importLink && t.importLink.status === 'review';
    if ((review || !t.plays) && !linked.has(t.id) && !t.shared && !(release && (release.started || release.day || release.url))) {
      work.imports.push({ track:t, tab:'overview', hint:review ? 'Review draft matches' : t.autoImported ? 'Watcher · First listen' : 'First listen' });
    }
    var counts = t.shared && stats && stats[t.id];
    if (!counts) return;
    var plays = Number(counts.playsWeek) || 0, hearts = Number(counts.heartsWeek) || 0;
    if (plays || hearts) work.audience.push({ track:t, tab:'overview', plays:plays, hearts:hearts,
      hint:plays + (plays === 1 ? ' play' : ' plays') + ' · ' + hearts + ' ♥ this week' });
  });
  work.projects.sort(function(a,b) { return b.project.updated - a.project.updated; });
  work.imports.sort(function(a,b) { return compareNewestFirst(a.track,b.track); });
  work.releases.sort(function(a,b) { return a.day.localeCompare(b.day); });
  work.audience.sort(function(a,b) { return b.plays - a.plays || b.hearts - a.hearts; });
  return work;
}
