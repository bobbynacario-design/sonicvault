// Firebase: owner sign-in, the private vault sync, and the public share
// documents. The only ES module. Module scripts run after every classic
// script has loaded, and this one talks to them only through window.*
// (fbSave/fbSaveTrack out, svApplyRemoteTracks/refreshAll back in).

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getFirestore, doc, collection, setDoc, getDoc, getDocFromServer, getDocsFromServer, deleteDoc, writeBatch, runTransaction, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyB_6PnXWdtpR-x-jcJIuzOaROoVRplY5SM",
  authDomain: "pokerhq-a67e4.firebaseapp.com",
  projectId: "pokerhq-a67e4",
  storageBucket: "pokerhq-a67e4.firebasestorage.app",
  messagingSenderId: "91226487101",
  appId: "1:91226487101:web:0cf1b3411ff9d17a00ad54"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const provider = new GoogleAuthProvider();
const USER_PATH = 'sonicvault-bob';
// One document per track. The old single `tracks` document held the whole
// library as one JSON string: ~1,286 bytes per track against a hard 1MiB
// ceiling, rewritten in full on every play.
const TRACKS_PATH = 'sonicvault-bob-tracks';
const PUBLIC_TRACKS_PATH = 'sonicvault-public-tracks';
const PUBLIC_PLAYLISTS_PATH = 'sonicvault-public-playlists';
let _privateSyncStarted = false;

// True until the first sync attempt resolves one way or the other. A fresh
// device has an empty localStorage cache, so without this the library paints
// the "Start your private label" empty state while the vault is still on the
// wire — telling the owner their music is gone.
window.svBootPending = true;
function settleBoot() {
  if (!window.svBootPending) return;
  window.svBootPending = false;
  if (window.refreshAll) window.refreshAll();
}

// A signed-in account the rules refuse is not the vault's owner. The sign-in
// page (js/features/sign-in.js) decides what to tell them.
function reportDenied(err) {
  if (err && err.code === 'permission-denied' && window.fbOwnerUser && window.svAccessDenied) {
    window.svAccessDenied(window.fbOwnerUser.email);
  }
}

function getInitialRouteState() {
  var search = new URLSearchParams(window.location.search);
  var redirected = search.get('sv-route');
  var rawPath = redirected || window.location.pathname || '/';
  var parts = String(rawPath).replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  var routeIndex = parts.findIndex(function(part) { return part === 'track' || part === 'playlist' || part === 'artist'; });
  var kind = parts[routeIndex];
  if (routeIndex !== -1 && parts[routeIndex + 1]) {
    return { mode:kind, id:decodeURIComponent(parts[routeIndex + 1]) };
  }
  return { mode:'app', id:'' };
}

function getPublicPath(kind) {
  return kind === 'playlist' || kind === 'artist' ? PUBLIC_PLAYLISTS_PATH : PUBLIC_TRACKS_PATH;
}

function setSyncStatus(status, msg) {
  var el = document.getElementById('sync-status');
  if (!el) return;
  var dots = {
    syncing: 'LIVE',
    ok: 'SYNC',
    error: 'ERR',
    offline: 'OFF'
  };
  var key = dots[status] ? status : 'offline';
  el.textContent = dots[key] + ' ' + msg;
  el.classList.remove('sync-syncing', 'sync-ok', 'sync-error', 'sync-offline');
  el.classList.add('sync-' + key);
  el.style.color = '';
}
// updateOnlineStatus() in js/features/sync.js needs this.
window.setSyncStatus = setSyncStatus;

// Reports success so save() can keep the write queued until the server has
// actually taken it. Swallowing the error here used to drop the write.
async function fbSave(key, data) {
  try {
    setSyncStatus('syncing', 'Saving');
    await setDoc(doc(db, USER_PATH, key), { value: JSON.stringify(data), updated: Date.now() });
    setSyncStatus('ok', 'Synced');
    return true;
  } catch (e) {
    setSyncStatus('error', 'Save failed');
    console.error('fbSave error:', e);
    return false;
  }
}

// Firestore rejects undefined field values outright, and audioData is legacy
// base64 that must never leave the device.
function cleanTrackForWrite(track) {
  var out = {};
  Object.keys(track || {}).forEach(function(key) {
    if (key === 'audioData') return;
    if (track[key] === undefined) return;
    out[key] = track[key];
  });
  return out;
}

async function fbSaveTrack(track) {
  if (!track || !track.id) return true;
  try {
    setSyncStatus('syncing', 'Saving');
    await setDoc(doc(db, TRACKS_PATH, String(track.id)), cleanTrackForWrite(track));
    setSyncStatus('ok', 'Synced');
    return true;
  } catch (e) {
    setSyncStatus('error', 'Save failed');
    console.error('fbSaveTrack error:', e);
    return false;
  }
}

async function fbDeleteTrack(id) {
  try {
    setSyncStatus('syncing', 'Saving');
    await deleteDoc(doc(db, TRACKS_PATH, String(id)));
    setSyncStatus('ok', 'Synced');
    return true;
  } catch (e) {
    setSyncStatus('error', 'Save failed');
    console.error('fbDeleteTrack error:', e);
    return false;
  }
}

// The old document remains a rollback copy. An empty collection alone
// cannot tell us whether an owner deliberately deleted the last track.
async function migrateTracksToCollection() {
  var marker = doc(db, USER_PATH, 'tracksMigrationV1');
  var state = await getDocFromServer(marker);
  if (state.exists() && state.data().complete) return;
  var offset = state.exists() ? state.data().offset : 0;
  if (!offset) {
    var existing = await getDocsFromServer(collection(db, TRACKS_PATH));
    if (!existing.empty) {
      await setDoc(marker, { complete: true });
      return existing;
    }
  }
  var legacy = await getDocFromServer(doc(db, USER_PATH, 'tracks'));
  var arr = legacy.exists() ? JSON.parse(legacy.data().value) : [];
  if (!Array.isArray(arr) || offset > arr.length) throw new Error('Invalid legacy track backup');
  if (!arr.length || (!offset && !window.confirm('The vault is empty. Restore ' + arr.length + ' tracks from the old backup? Cancel keeps the vault empty and leaves the backup untouched.'))) {
    await setDoc(marker, { complete: true });
    return;
  }
  setSyncStatus('syncing', 'Upgrading vault');
  // Commit the checkpoint with the tracks so interrupted upgrades resume
  // without overwriting earlier batches or mistaking them for completion.
  for (var i = offset; i < arr.length; i += 400) {
    var batch = writeBatch(db);
    arr.slice(i, i + 400).forEach(function(track) {
      if (track && track.id) batch.set(doc(db, TRACKS_PATH, String(track.id)), cleanTrackForWrite(track));
    });
    var next = Math.min(i + 400, arr.length);
    batch.set(marker, { offset: next, complete: next === arr.length });
    await batch.commit();
  }
}

async function fbPublishShare(kind, id, data) {
  try {
    setSyncStatus('syncing', 'Publishing');
    await setDoc(doc(db, getPublicPath(kind), id), Object.assign({
      id: id,
      kind: kind,
      updated: Date.now(),
      shared: true
    }, data || {}));
    setSyncStatus('ok', 'Shared');
    return true;
  } catch (e) {
    setSyncStatus('error', 'Share failed');
    console.error('fbPublishShare error:', e);
    throw e;
  }
}

// Revoking a share has to delete the public document, not just flip the
// private `shared` flag: the public doc is world-readable and carries the
// prompt, a lyrics excerpt, and the Cloudinary URL. Leaving it behind means
// the link keeps working after the owner thinks they took it down.
async function fbUnpublishShare(kind, id) {
  try {
    setSyncStatus('syncing', 'Revoking');
    await deleteDoc(shareRef(kind,id));
    setSyncStatus('ok', 'Share revoked');
    return true;
  } catch (e) {
    setSyncStatus('error', 'Revoke failed');
    console.error('fbUnpublishShare error:', e);
    throw e;
  }
}

// An artist collection uses the existing public playlist permissions (single
// public get, owner-only list/write). Its distinct kind and reserved document
// prefix keep it separate from a playable playlist.
function shareRef(kind, id) {
  return doc(db, getPublicPath(kind), kind === 'artist' ? 'artist-' + id : id);
}

async function fbListShares() {
  var lists = await Promise.all([PUBLIC_TRACKS_PATH, PUBLIC_PLAYLISTS_PATH].map(function(path) {
    return getDocsFromServer(collection(db,path));
  }));
  var rows = [];
  lists.forEach(function(list, index) {
    list.forEach(function(snap) {
      var data = snap.data();
      if (index && data.kind === 'artist' && snap.id === 'artist-' + data.id) {
        rows.push({ kind:'artist', id:data.id, title:data.name, profile:data, updated:data.updated });
      } else {
        rows.push({ kind:index ? 'playlist' : 'track', id:snap.id,
          title:(index ? data.name : data.title) || snap.id, updated:data.updated });
      }
    });
  });
  return rows.sort(function(a,b) { return (b.updated || 0) - (a.updated || 0); });
}

async function fbSaveArtist(profile, previous) {
  var ref = shareRef('artist',profile.id);
  return runTransaction(db, async function(tx) {
    var snap = await tx.get(ref);
    if (snap.exists() ? !previous || snap.data().kind !== 'artist' || snap.data().updated !== previous : !!previous) {
      throw Error('This address is taken or the page changed. Refresh public links and try again.');
    }
    var updated = Math.max(Date.now(), (previous || 0) + 1);
    tx.set(ref, Object.assign({},profile,{updated:updated}));
    return updated;
  });
}

async function fbLoadPublicRoute(kind, id, live) {
  if (kind === 'artist' && window.artistHandle(id) !== id) return null;
  var snap = await (live || kind === 'artist' ? getDocFromServer : getDoc)(shareRef(kind,id));
  if (!snap.exists()) return null;
  var data = snap.data();
  if (data.kind && data.kind !== kind) return null;
  if ((live || kind === 'artist') && data.id !== id) return null;
  if (kind === 'artist') return window.resolveArtist(data, function(type,key) { return fbLoadPublicRoute(type,key,true); });
  return data;
}

async function fbLoadAll() {
  try {
    setSyncStatus('syncing', 'Syncing');
    var keys = ['playlists', 'settings', 'projects'];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (window.svHasPendingWrite && window.svHasPendingWrite(k)) continue;
      var snap = await getDoc(doc(db, USER_PATH, k));
      // An edit may have been queued while the server read was in flight.
      if (!snap.exists() || (window.svHasPendingWrite && window.svHasPendingWrite(k))) continue;
      var val = JSON.parse(snap.data().value);
      if (k === 'playlists') window.applyVaultPlaylists(Array.isArray(val) ? val : []);
      if (k === 'settings') window.appSettings = val || {};
      if (k === 'projects') {
        if (!window.validSongProjects(val)) continue;
        window.songProjects = val;
      }
      localStorage.setItem('sv_' + k, JSON.stringify(val));
    }
    // The vault's settings are known now (or this device's unsaved copy
    // stands), so the AI worker settings can be compared against them.
    window.svVaultSettingsLoaded = true;
    var tracksResult = await loadTracksFromServer();
    if (window.svApplyRemoteTracks) window.svApplyRemoteTracks(tracksResult.list);
    setSyncStatus('ok', 'Synced');
    settleBoot();
    if (window.refreshAll) window.refreshAll();
  } catch (e) {
    setSyncStatus('error', e && e.code === 'permission-denied' ? 'Permission denied' : 'Local only');
    console.error('fbLoadAll error:', e && e.code, e);
    settleBoot();
    reportDenied(e);
  }
}

// On read failure fbLoadAll keeps the local cache. Never apply the old
// rollback copy as current data when the server is unavailable.
async function loadTracksFromServer() {
  var snap = await migrateTracksToCollection() || await getDocsFromServer(collection(db, TRACKS_PATH));
  var list = [];
  snap.forEach(function(d) { list.push(d.data()); });
  subscribeTracks();
  return { list: list };
}

let _privateUnsubs = [];

function stopPrivateSync() {
  _privateUnsubs.forEach(function(unsub) { try { unsub(); } catch (e) {} });
  _privateUnsubs = [];
  _privateSyncStarted = false;
}

function startPrivateSync() {
  // Always rebuild the listeners: a permission-denied error (signed out)
  // kills an onSnapshot subscription permanently, so re-entry after
  // sign-in must subscribe fresh rather than assume the old ones live.
  stopPrivateSync();
  _privateSyncStarted = true;
  // The tracks collection is subscribed from fbLoadAll(), after the one-time
  // migration has run -- subscribing first would deliver an empty snapshot
  // while the legacy document still held the whole library.
  var owner = window.fbOwnerUser.uid;
  _privateUnsubs.push(onSnapshot(doc(db, USER_PATH, 'playback'), function(snap) {
    if (snap.exists() && window.fbOwnerUser && owner === window.fbOwnerUser.uid) window.receivePlayback(snap.data());
  }, function(e) { console.warn('Playback sync unavailable', e); }));
  ['playlists', 'settings', 'projects'].forEach(function(k) {
    var unsub = onSnapshot(doc(db, USER_PATH, k), function(snap) {
      if (!snap.exists()) return;
      // A local write for this key is still unconfirmed. Applying the server
      // copy here would wipe it from the UI while it sat in the retry queue.
      if (window.svHasPendingWrite && window.svHasPendingWrite(k)) return;
      var val = JSON.parse(snap.data().value);
      if (k === 'playlists') window.applyVaultPlaylists(Array.isArray(val) ? val : []);
      if (k === 'settings') window.appSettings = val || {};
      if (k === 'projects') {
        if (!window.validSongProjects(val)) return;
        window.songProjects = val;
      }
      localStorage.setItem('sv_' + k, JSON.stringify(val));
      setSyncStatus('ok', 'Synced');
      if (window.refreshAll) window.refreshAll();
    }, function(err) {
      var who = window.fbOwnerUser && window.fbOwnerUser.email;
      setSyncStatus('error', who ? 'Blocked: ' + who : 'Sign in required');
      console.error('onSnapshot error:', err);
      reportDenied(err);
    });
    _privateUnsubs.push(unsub);
  });
  fbLoadAll();
}

// Subscribed only after the migration has run, and only once per sync
// session -- fbLoadAll() can be called again on re-auth.
let _tracksUnsub = null;

function subscribeTracks() {
  if (_tracksUnsub) return;
  _tracksUnsub = onSnapshot(collection(db, TRACKS_PATH), function(snap) {
    var list = [];
    snap.forEach(function(d) { list.push(d.data()); });
    if (window.svApplyRemoteTracks) window.svApplyRemoteTracks(list);
    setSyncStatus('ok', 'Synced');
    if (window.refreshAll) window.refreshAll();
  }, function(err) {
    var who = window.fbOwnerUser && window.fbOwnerUser.email;
    setSyncStatus('error', who ? 'Blocked: ' + who : 'Sign in required');
    console.error('tracks onSnapshot error:', err);
    reportDenied(err);
  });
  _privateUnsubs.push(function() { _tracksUnsub = null; });
  _privateUnsubs.push(_tracksUnsub);
}

// A popup first; where popups are blocked or unsupported (home-screen apps,
// some in-app browsers) the whole page goes to Google and back instead, and
// getRedirectResult below picks the session up. A popup the person closed
// is their answer, not a reason to redirect.
const REDIRECT_FALLBACK_CODES = ['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'];

async function fbSignIn() {
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    if (err && REDIRECT_FALLBACK_CODES.indexOf(err.code) !== -1) {
      await signInWithRedirect(auth, provider);
      return;
    }
    throw err;
  }
}

async function fbSignOutOwner() {
  await signOut(auth);
}

window.fbSave = fbSave;
window.fbSaveTrack = fbSaveTrack;
window.fbDeleteTrack = fbDeleteTrack;
window.fbLoadAll = fbLoadAll;
window.fbPublishShare = fbPublishShare;
window.fbUnpublishShare = fbUnpublishShare;
window.fbListShares = fbListShares;
window.fbSaveArtist = fbSaveArtist;
window.fbLoadPublicRoute = fbLoadPublicRoute;
// An offline device reconnecting must not replace a more recent listen.
window.fbSavePlayback = function(mark, uid) {
  var ref = doc(db, USER_PATH, 'playback');
  return runTransaction(db, async function(tx) {
    var snap = await tx.get(ref);
    if (!window.fbOwnerUser || window.fbOwnerUser.uid !== uid) return null;
    if (snap.exists() && snap.data().at >= mark.at) return snap.data();
    tx.set(ref, mark);
    return null;
  });
};
window.fbStartPrivateSync = startPrivateSync;
window.fbSignIn = fbSignIn;
window.fbSignOutOwner = fbSignOutOwner;

onAuthStateChanged(auth, function(user) {
  // Email-less sessions (e.g. anonymous auth left behind by PokerHQ or
  // Daily Briefer on this shared origin) can never pass the owner rules.
  // Treat them as signed out so the Owner button offers sign-in instead
  // of silently signing the phantom session out.
  var ownerCandidate = !!(user && user.email);
  if (window.fbOwnerUser && (!ownerCandidate || window.fbOwnerUser.uid !== user.uid)) window.resetImportSession();
  window.fbOwnerUser = ownerCandidate ? { email:user.email, uid:user.uid || '' } : null;
  if (window.resetOfflineStorage) window.resetOfflineStorage();
  if (window.resetMaintenance) window.resetMaintenance();
  if (window.resetPublishing) window.resetPublishing();
  window.selectPlaybackOwner(ownerCandidate ? user.uid : '');
  if (ownerCandidate) {
    startPrivateSync();
    if (window.svFlushQueue) window.svFlushQueue();
  } else {
    if (_privateSyncStarted) stopPrivateSync();
    setSyncStatus('offline', user ? 'Sign in required' : 'Local only');
    settleBoot();
  }
  if (window.svSignInGate) window.svSignInGate(ownerCandidate ? 'owner' : 'signed-out');
  if (window.refreshAll) window.refreshAll();
});

// The answer to a redirect sign-in arrives through onAuthStateChanged; only
// a failure needs saying.
getRedirectResult(auth).catch(function(err) {
  if (window.svSignInError) window.svSignInError(err);
});

var initialRoute = getInitialRouteState();
if (initialRoute.mode === 'app') {
  // Private sync starts from onAuthStateChanged once the restored session
  // is known — subscribing before the token is ready just gets a
  // permission-denied that kills the listeners.
  setSyncStatus('syncing', 'Connecting');
} else if (initialRoute.mode === 'artist') {
  // The route renderer owns the in-flight flag. Authentication also
  // refreshes the view, so a separate boot read would fetch every song twice.
  window.renderRouteAwareView(true);
} else {
  setSyncStatus('syncing', 'Loading share');
  fbLoadPublicRoute(initialRoute.mode, initialRoute.id).then(function(payload) {
    window._publicShareData = payload;
    setSyncStatus(payload ? 'ok' : 'error', payload ? 'Shared' : 'Missing');
    if (window.refreshAll) window.refreshAll();
  }).catch(function(err) {
    window._publicShareData = null;
    setSyncStatus('error', 'Share failed');
    console.error('fbLoadPublicRoute error:', err);
    if (window.refreshAll) window.refreshAll();
  });
}
