"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const {loadDataScripts} = require("./helpers/data-scripts");
loadDataScripts();

const today = "2026-12-26";
const spotify = "https://open.spotify.com/track/1234567890123456789012";

test("Home keeps draft-only and missing-take projects actionable and prefers an available master", () => {
  const projects = ["idea", "draft", "missing", "mix", "done"].map((id,i) => newSongProject(id,id,"",i+1));
  projects[1].drafts.push({ lyrics:"text" });
  projects[2].takes = ["missing"];
  projects[3].takes = ["a","b"];
  projects[3].master = "b";
  projects[4].published = 123;
  const work = creatorWork([{id:"a"},{id:"b"}],projects,null,today);
  assert.deepEqual(work.projects.map(item => item.project.id), ["mix","missing","draft","idea"]);
  assert.equal(work.projects[0].track.id, "b");
  assert.equal(work.projects[0].tab, "release");
  assert.equal(work.projects[1].track, undefined);
  assert.equal(work.projects[2].hint, "Continue draft");
  assert.equal(work.imports.length, 0);
  assert.equal(creatorWork([], projects, null, today).projects.length,4);
});

test("first listens use import order and exclude played, linked, shared and planned recordings", () => {
  const list = [{id:"old",importedAt:100},{id:"played",plays:1},{id:"new",importedAt:200,autoImported:true},
    {id:"linked"},{id:"shared",shared:true},{id:"plan",release:{started:1}}];
  const work = creatorWork(list,[{takes:["linked"],published:1}],null,today);
  assert.deepEqual(work.imports.map(item => item.track.id), ["new","old"]);
  assert.equal(list[0].id,"old");
  assert.match(work.imports[0].hint,/Watcher/);
});

test("upcoming dates include today and skip invalid dates, past dates and live releases", () => {
  const list = ["2027-01-01","bad","2026-12-25","2026-12-28",today].map(day => ({id:day,release:{day}}));
  list.push({id:"live",release:{day:today,url:spotify}});
  const work = creatorWork(list,[],null,today);
  assert.deepEqual(work.releases.map(item => item.day),[today,"2026-12-28","2027-01-01"]);
  assert.equal(work.releases[0].hint,"Due today");
});

test("listener interest uses only this week's activity on currently shared tracks", () => {
  const list = ["a","b","c","d","private"].map(id => ({ id, shared:id !== "private", plays:100 }));
  const stats = {a:{plays:400},b:{heartsWeek:1},c:{playsWeek:5},d:{playsWeek:5,heartsWeek:1},private:{playsWeek:50}};
  assert.deepEqual(creatorWork(list,[],stats,today).audience.map(item => item.track.id),["d","c","b"]);
  assert.deepEqual(creatorWork(list,[],null,today).audience,[]);
});

test("library siblings and linked recordings overlap without merging membership", () => {
  const [a,b,c] = ["a","b","c"].map(id => ({id}));
  const result = workspaceRecordings(a,[a,b],{takes:["c","a","gone"]},[a,b,c]);
  assert.deepEqual(result.all,[a,b,c]);
  assert.deepEqual(result.linked,[c,a]);
  assert.deepEqual(result.versions,[a,b]);
  assert.deepEqual(workspaceRecordings(a,null,null,[a,b,c]).all,[a]);
});

function fixture() {
  const root = { dataset:{}, innerHTML:"", querySelectorAll:() => [] };
  const lyrics = "An original test line for grouping two recordings in the vault with the same lyrics.";
  const a = {id:"a",title:"<Take A>",lyrics,shared:true,plays:12,release:{url:spotify},audioURL:"a.wav"};
  const b = {id:"b",title:"B",lyrics,versionPick:true};
  const c = {id:"c",title:"C",lyrics:"different",audioURL:"c.wav"};
  const project = newSongProject("p","Project","<idea>",10);
  project.takes = ["a","c"];
  projectDraft(project,{title:"Draft",lyrics:"<draft>"},20);
  const ctx = vm.createContext({
    getCoverPalette:() => ({a:"#abc",b:"#def"}),
    URL, Blob, onPlayerEvent(){}, _audio:{addEventListener() {}}, window:null, _tracksVersion:1, _isPlaying:false, tracks:[a,b,c], appSettings:{},
    _routeState:{mode:"app"}, _activeView:"workspace", _aiConfig:{endpoint:"https://example.invalid"},
    fbOwnerUser:{uid:"test"}, _coverDemoActive:false, load:() => [project],
    document:{getElementById:id => id === "song-workspace" ? root : null,querySelector:() => null},
    getTrackById:id => ctx.getVaultTrack(id), demoCoverButton:() => "Change cover",
    buildCoverArt:() => "", getSongCoverIndex:() => ({}), releaseArtistName:() => "",
    readReleaseCoverMeta:() => ({a:{pictures:[{},{}]}}), songLabDrafts:() => [], lyriaOn:() => false,
    save:() => {}, showToast:() => {}, persistTracks:() => {}, renderTracks:() => ctx.renderSongWorkspace()
  });
  ctx.window = ctx;
  loadDataScripts(ctx);
  for (const script of ["listener","import-links","projects","versions","lyric-sync","release","release-page","listens","publishing","home","workspace"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,"../js/features",script+".js"),"utf8"),ctx,{filename:script});
  }
  ctx._songWorkspace.id = a.id;
  return {ctx, root, a, b, c, project};
}

test("owner overview escapes content and separates public counts, private plays and device art", () => {
  const {ctx,root} = fixture();
  ctx._shareListens.data = {a:{plays:4,hearts:1,playsWeek:2}};
  ctx.renderSongWorkspace();
  assert.match(root.innerHTML,/&lt;idea&gt;/);
  assert.match(root.innerHTML,/&lt;Take A&gt;/);
  assert.match(root.innerHTML,/2 pictures/);
  assert.match(root.innerHTML,/Your plays · 12/);
  assert.match(root.innerHTML,/Public link · 4 plays/);
  assert.ok(root.innerHTML.includes(spotify));
  ctx.showSongSection("lyrics");
  assert.match(root.innerHTML,/&lt;draft&gt;/);
  assert.match(root.innerHTML,/New revision/);
});

test("selecting a project master doesn't change the library main and vice versa", () => {
  const {ctx,root,a,b} = fixture();
  ctx.showSongSection("versions");
  assert.match(root.innerHTML,/Compare project takes/);
  assert.match(root.innerHTML,/Compare versions/);
  assert.doesNotMatch(root.innerHTML,/chooseProjectMaster\(&quot;b/);
  assert.doesNotMatch(root.innerHTML,/setMainVersion\(&quot;c/);
  ctx.chooseProjectMaster("c","p");
  assert.equal(b.versionPick,true);
  ctx.setMainVersion("a");
  assert.equal(a.versionPick,true);
  assert.equal(ctx.activeProject().master,"c");
  ctx.showSongSection("release");
  assert.match(root.innerHTML,/Different recording/);
  assert.match(root.innerHTML,/Out on Spotify/);
  assert.match(root.innerHTML,/song-project-check-art/);
});

test("the workspace respects the chosen project, missing tracks and private route boundary", () => {
  const {ctx,root} = fixture();
  ctx.songProjects.push({...newSongProject("q","Other","Second idea",10),takes:["a"]});
  ctx._songWorkspace.projectId = "q";
  ctx.renderSongWorkspace();
  assert.match(root.innerHTML,/Second idea/);
  assert.equal(ctx.activeProject().id,"q");
  ctx.tracks = [];
  ctx.renderSongWorkspace();
  assert.match(root.innerHTML,/no longer available/);
  ctx._routeState.mode = "track";
  ctx.renderSongWorkspace();
  assert.equal(root.innerHTML,"");
  assert.equal(ctx.creatorHomeHTML(),"");
});

test("demo hides public actions and Home can open a project before the first import", () => {
  const {ctx,root} = fixture();
  ctx._coverDemoActive = true;
  ctx.renderSongWorkspace();
  assert.doesNotMatch(root.innerHTML,/shareTrack|openReleaseCover|playTrack|openCompareTakes|loadShareListens/);
  ctx.tracks = [];
  ctx._demoProjects = [newSongProject("q","Just an idea","",10)];
  assert.match(ctx.creatorHomeHTML(),/showSongProject\(&quot;q&quot;\)/);
});

test("an audience response arriving after sign-out cannot repopulate the next session", async () => {
  const {ctx,root} = fixture();
  ctx.fetch = async () => ({ok:true,json:async () => ({tracks:{a:{plays:18}}})});
  const pending = ctx.loadShareListens();
  ctx.resetSongWorkspace();
  await pending;
  assert.equal(ctx._shareListens.data,null);
  assert.equal(root.innerHTML,"");
  assert.equal(ctx._activeView,"library");
});

test("private player offers a workspace even for a single recording and hides it on a share", () => {
  const {ctx,c} = fixture();
  const panel = {};
  ctx.document.getElementById = id => id === "xp-versions" ? panel : null;
  ctx.renderPlayerVersions(c);
  assert.match(panel.innerHTML,/openSongWorkspace\(&quot;c/);
  ctx._routeState.mode = "track";
  ctx.renderPlayerVersions(c);
  assert.equal(panel.hidden,true);
  assert.equal(panel.innerHTML,"");
});

test("Home preserves an expanded work group when it redraws and escapes title and project ID", () => {
  const {ctx,project} = fixture();
  ctx.songProjects.push(newSongProject('q"<','<Test>',"idea",1));
  ctx.document.getElementById = id => id === "creator-projects" ? {open:true} : null;
  const html = ctx.creatorHomeHTML();
  assert.match(html,/id="creator-projects" open/);
  assert.match(html,/&lt;Test&gt;/);
  assert.ok(!html.includes('q"<'));
  assert.match(html,/openSongWorkspace/);
  assert.equal(project.master,"");
});
