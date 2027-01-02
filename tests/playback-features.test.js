// Run with: node --test tests/playback-features.test.js
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const root = path.resolve(__dirname, "..");
const audioSource = fs.readFileSync(path.join(root, "js/7. audio.js"), "utf8");
const outputSource = fs.readFileSync(path.join(root, "js/11. audio-output.js"), "utf8");
const stateSource = fs.readFileSync(path.join(root, "js/2. state.js"), "utf8");
const storageSource = fs.readFileSync(path.join(root, "js/3. storage.js"), "utf8");
const indexSource = fs.readFileSync(path.join(root, "index.html"), "utf8");
const librarySource = fs.readFileSync(path.join(root, "js/4. library.js"), "utf8");
const uiSource = fs.readFileSync(path.join(root, "js/6. ui.js"), "utf8");
const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");

function extractBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected source between ${startMarker} and ${endMarker}`);
  return source.slice(start, end);
}

test("resume-position setting defaults off and rejects invalid or completed positions", () => {
  assert.match(stateSource, /resumePosition: loadBool\(STORAGE\.resumePosition, false\)/);
  assert.match(audioSource, /STORAGE\.resumePosition, String\(state\.resumePosition === true\)/);
  assert.match(indexSource, /前回の再生位置から再開/);
  const helperSource = extractBetween(
    librarySource,
    "  function getResumePositionForSong(",
    "\n  function savePlaybackMemory("
  );
  const sandbox = {};
  vm.runInNewContext(helperSource + `
    result = [
      getResumePositionForSong({ duration: 200 }, false, 40),
      getResumePositionForSong({ duration: 200 }, true, 40),
      getResumePositionForSong({ duration: 200 }, true, 199.5),
      getResumePositionForSong({ duration: 200 }, true, "NaN"),
      getResumePositionForSong({ duration: 0 }, true, 40)
    ];`, sandbox);
  assert.deepEqual(Array.from(sandbox.result), [0, 40, 0, 0, 40]);

  const memorySource = extractBetween(
    librarySource,
    "  let playbackMemorySaveTimer = null;",
    "\n  function restoreLastPlaybackMemory("
  );
  const savedValues = new Map();
  const memorySandbox = {
    state: { resumePosition: true, currentSong: { name: "local-track", mediaType: "audio" } },
    audio: { currentTime: 42 },
    STORAGE: { lastSong: "last-song", lastPosition: "last-position", lastPlayback: "last-playback" },
    playbackIntent: false,
    localStorage: {
      setItem(key, value) { savedValues.set(key, String(value)); },
      getItem(key) { return savedValues.get(key) ?? null; },
      removeItem(key) { savedValues.delete(key); }
    }
  };
  vm.runInNewContext(memorySource + `
    savePlaybackMemory(true);
    const savedPosition = localStorage.getItem("last-position");
    state.resumePosition = false;
    savePlaybackMemory(true);
    const disabledPosition = localStorage.getItem("last-position");
    state.resumePosition = true;
    state.currentSong = { name: "yt:video", mediaType: "youtube" };
    savePlaybackMemory(true);
    result = [savedPosition, disabledPosition, localStorage.getItem("last-position")];
  `, memorySandbox);
  assert.deepEqual(Array.from(memorySandbox.result), ["42", null, null]);
});

test("last-playback restoration applies the opt-in position to media and progress UI", () => {
  const helperSource = extractBetween(
    librarySource,
    "  function getResumePositionForSong(",
    "\n  function savePlaybackMemory("
  );
  const restoreSource = extractBetween(
    librarySource,
    "  function restoreLastPlaybackMemory(",
    "\n  function getSmartPlaylistSongs("
  );

  const restore = (enabled, savedPosition) => {
    const storedValues = new Map([["last-song", "track"], ["last-position", savedPosition]]);
    const song = { name: "track", url: "blob:track", duration: 200 };
    const progress = { value: -1 };
    const miniProgress = { value: -1 };
    const timeNow = { textContent: "" };
    const miniTimeNow = { textContent: "" };
    const audio = {
      currentTime: 0,
      set src(value) { this._src = value; this.currentTime = 0; },
      get src() { return this._src; }
    };
    const sandbox = {
      state: { resumePosition: enabled, playlist: [song], currentSong: null },
      STORAGE: { lastSong: "last-song", lastPosition: "last-position" },
      audio,
      el: { progress, miniProgress, timeNow, miniTimeNow },
      loadStr(key, fallback) { return storedValues.get(key) ?? fallback; },
      updateArtwork() {},
      updateNowPlayingUI() {},
      formatTrackDuration(seconds) {
        return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
      },
      localStorage: {
        removeItem(key) { storedValues.delete(key); },
        getItem(key) { return storedValues.get(key) ?? null; }
      }
    };
    vm.runInNewContext(helperSource + "\n" + restoreSource + `
      restoreLastPlaybackMemory();
      result = {
        currentSong: state.currentSong?.name,
        src: audio.src,
        position: audio.currentTime,
        progress: el.progress.value,
        miniProgress: el.miniProgress.value,
        timeNow: el.timeNow.textContent,
        miniTimeNow: el.miniTimeNow.textContent,
        savedPosition: localStorage.getItem("last-position")
      };`, sandbox);
    return JSON.parse(JSON.stringify(sandbox.result));
  };

  assert.deepEqual(restore(false, "40"), {
    currentSong: "track", src: "blob:track", position: 0, progress: 0,
    miniProgress: 0, timeNow: "0:00", miniTimeNow: "0:00", savedPosition: null
  });
  assert.deepEqual(restore(true, "40"), {
    currentSong: "track", src: "blob:track", position: 40, progress: 20,
    miniProgress: 20, timeNow: "0:40", miniTimeNow: "0:40", savedPosition: "40"
  });
});

test("smart playlists select favorites, recent, popular, and truly unplayed tracks dynamically", () => {
  const smartPlaylistSource = extractBetween(
    librarySource,
    "  function getSmartPlaylistSongs(",
    "\n  function renderSmartPlaylists("
  );
  const sandbox = {
    state: {
      playlist: ["A", "B", "C", "D"].map(name => ({ name })),
      favorites: ["C"],
      playCounts: { A: 5, B: 1, C: 0 },
      playStats: {
        A: { lastPlayed: 100, totalPlayback: 90, partialPlays: 0 },
        B: { lastPlayed: 200, totalPlayback: 40, partialPlays: 0 },
        C: { lastPlayed: 0, totalPlayback: 0, partialPlays: 2 },
        D: { lastPlayed: 0, totalPlayback: 0, partialPlays: 0 }
      }
    }
  };
  vm.runInNewContext(smartPlaylistSource + `
    result = {
      favorites: getSmartPlaylistSongs("favorites").map(song => song.name),
      recent: getSmartPlaylistSongs("recent").map(song => song.name),
      popular: getSmartPlaylistSongs("popular").map(song => song.name),
      unplayed: getSmartPlaylistSongs("unplayed").map(song => song.name),
      unknown: getSmartPlaylistSongs("unknown")
    };`, sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.result)), {
    favorites: ["C"],
    recent: ["B", "A"],
    popular: ["A", "B"],
    unplayed: ["D"],
    unknown: []
  });
});

test("custom smart playlists combine favorite, artist, play count and duration rules", () => {
  const smartPlaylistSource = extractBetween(
    librarySource,
    "  function getSmartPlaylistSongs(",
    "\n  function addSmartPlaylistToQueue("
  );
  const sandbox = {
    state: {
      playlist: [
        { name: "A", title: "Blue Sky", artist: "Artist One", duration: 180 },
        { name: "B", title: "Blue Moon", artist: "Artist Two", duration: 260 },
        { name: "C", title: "Red Sky", artist: "Artist One", duration: 120 }
      ],
      favorites: ["A", "B"],
      playCounts: { A: 8, B: 2, C: 10 },
      playStats: {
        A: { lastPlayed: Date.now() - 40 * 86400000 },
        B: { lastPlayed: Date.now() - 5 * 86400000 },
        C: { lastPlayed: 0 }
      },
      smartPlaylistRules: [
        { id: "all", name: "Blue favorites", match: "all", conditions: [
          { field: "favorite", operator: "equals", value: true },
          { field: "title", operator: "contains", value: "Blue" },
          { field: "plays", operator: "gte", value: 3 }
        ] },
        { id: "any", name: "Short or Artist Two", match: "any", conditions: [
          { field: "duration", operator: "lte", value: 130 },
          { field: "artist", operator: "equals", value: "Artist Two" }
        ] }
      ]
    }
  };
  vm.runInNewContext(smartPlaylistSource + "\nresult = { all: getSmartPlaylistSongs('custom:all').map(song => song.name), any: getSmartPlaylistSongs('custom:any').map(song => song.name), unknown: getSmartPlaylistSongs('custom:missing').map(song => song.name) };", sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.result)), {
    all: ["A"],
    any: ["B", "C"],
    unknown: []
  });
});

test("smart-playlist actions enqueue only new current matches and persist the queue", () => {
  const smartPlaylistSource = extractBetween(
    librarySource,
    "  function getSmartPlaylistSongs(",
    "\n  function renderSmartPlaylists("
  );
  assert.match(librarySource, /addButton\.addEventListener\("click", \(\) => addSmartPlaylistToQueue\(definition\.id\)\)/);
  const calls = [];
  const sandbox = {
    state: {
      playlist: ["A", "B", "C"].map(name => ({ name })),
      favorites: ["A", "B"],
      playCounts: {},
      playStats: {},
      queue: ["B"]
    },
    saveState() { calls.push("save"); },
    renderQueue() { calls.push("render"); },
    toast(message) { calls.push(`toast:${message}`); }
  };
  vm.runInNewContext(smartPlaylistSource + `
    addSmartPlaylistToQueue("favorites");
    state.favorites = ["C"];
    addSmartPlaylistToQueue("favorites");
    addSmartPlaylistToQueue("favorites");
    result = state.queue;`, sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.result)), ["B", "A", "C"]);
  assert.deepEqual(calls, [
    "save", "render", "toast:1曲をキューに追加しました",
    "save", "render", "toast:1曲をキューに追加しました",
    "toast:対象の曲はすでにキューにあります"
  ]);
});

test("queue actions append to the end or explicitly place a track next", () => {
  const queueSource = extractBetween(
    librarySource,
    "  function normalizeQueue()",
    "\n  function getPlannedQueue("
  );
  const calls = [];
  const sandbox = {
    state: {
      playlist: ["A", "B", "C"].map(name => ({ name })),
      queue: ["A", "B"]
    },
    saveState() { calls.push("save"); },
    renderQueue() { calls.push("render"); },
    toast(message) { calls.push(message); }
  };
  vm.runInNewContext(queueSource + `
    addToQueue("C");
    addToQueueNext("A");
    result = state.queue;`, sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.result)), ["A", "B", "C"]);
  assert.deepEqual(calls, [
    "save", "render", "キューの最後に追加しました",
    "save", "render", "次に再生する曲に設定しました"
  ]);
  assert.match(librarySource, /attachLongPressReorder\([\s\S]*?queuePreviewRow/);
  assert.match(librarySource, /btnQueueSavePlaylist/);
});

test("quick playback check identifies actionable output and underrun problems", () => {
  assert.match(indexSource, /id="mpDiagnosticsQuickCheck"/);
  const checkSource = extractBetween(
    indexSource,
    "  function getPlaybackQuickCheckFindings(",
    "\n  function summarizeLiveAudioDiagnostics("
  );
  const sandbox = {};
  vm.runInNewContext(checkSource + `
    result = [
      getPlaybackQuickCheckFindings(
        { available: true, contextState: "running", playbackIntent: true, mediaElement: { paused: false } },
        { pcmUnderrun: { totalCount: 2 }, mainOutput: { outputRoutingBlocked: true, mainEnabled: true } }
      ),
      getPlaybackQuickCheckFindings(
        { available: true, contextState: "suspended", playbackIntent: true, mediaElement: { paused: false } },
        { pcmUnderrun: { totalCount: 0 }, mainOutput: { mainEnabled: true } }
      ),
      getPlaybackQuickCheckFindings(
        {
          available: true,
          contextState: "running",
          playbackIntent: true,
          mediaElement: { paused: false },
          postLimiterSignal: { signalDetected: false }
        },
        { pcmUnderrun: { totalCount: 0 }, mainOutput: { mainEnabled: true } }
      ),
      getPlaybackQuickCheckFindings(
        { available: true, contextState: "running", mediaElement: { paused: true } },
        { pcmUnderrun: { totalCount: 0 }, mainOutput: { mainEnabled: true } }
      )
    ];`, sandbox);
  const [issues, suspended, silent, healthy] = sandbox.result.map(messages => Array.from(messages).join(" "));
  assert.match(issues, /出力が無効/);
  assert.match(issues, /供給遅れ/);
  assert.match(suspended, /一時停止中/);
  assert.match(silent, /音声信号を検出できません/);
  assert.match(healthy, /大きな問題は見つかりませんでした/);
});

test("track metadata edits persist fields and prevent Ogg metadata refresh from overwriting them", async () => {
  const persistenceSource = extractBetween(
    librarySource,
    "  function saveTrackMetadataToDB(",
    "\n  function editTrackMetadata("
  );
  const savedTrack = { name: "song.ogg", artist: "Old Artist", title: "Old Title", coverBlob: null };
  const txState = { stored: null };
  const sandbox = {
    db: {
      transaction() {
        const tx = {
          objectStore() {
            return {
              get() {
                const request = {};
                queueMicrotask(() => {
                  request.result = savedTrack;
                  request.onsuccess();
                  queueMicrotask(() => tx.oncomplete());
                });
                return request;
              },
              put(track) { txState.stored = { ...track }; }
            };
          }
        };
        return tx;
      }
    },
    queueMicrotask
  };
  vm.runInNewContext(persistenceSource + `
    resultPromise = saveTrackMetadataToDB(
      { name: "song.ogg" }, "Edited Title", "Edited Artist", null, true, true,
      { album: "Edited Album", genre: "Jazz", year: "2024" }
    );`, sandbox);
  assert.equal(await sandbox.resultPromise, true);
  assert.deepEqual(JSON.parse(JSON.stringify(txState.stored)), {
    name: "song.ogg",
    artist: "Edited Artist",
    title: "Edited Title",
    coverBlob: null,
    artistEditedByUser: true,
    coverEditedByUser: true,
    oggMetadataChecked: true,
    album: "Edited Album",
    genre: "Jazz",
    year: "2024"
  });
  assert.match(librarySource, /function downloadEditedMp3/);
  assert.match(librarySource, /createId3Frame\("APIC"/);
  assert.match(librarySource, /addText\("TIT2"/);
});


test("Android local playback uses the native media element instead of the timer-fed PCM scheduler", () => {
  assert.match(stateSource, /useNativeAndroidPlayback = \/Android\/i\.test\(navigator\.userAgent \|\| ""\)/);
  assert.match(stateSource, /if \(isLocalAudio && !useNativeAndroidPlayback\)/);
  assert.match(librarySource, /try \{ if \(!audio\.paused\) audio\.pause\(\); \} catch/);
  assert.match(librarySource, /updatePlayPauseUI\(false\)/);
});

test("mini-player progress is percentage-based and synchronized on pause", () => {
  assert.match(uiSource, /--mini-progress-percent/);
  assert.match(uiSource, /audio\.addEventListener\("pause"[\s\S]*?syncProgressBars\(/);
  assert.match(styleSource, /linear-gradient\(90deg, var\(--accent\) 0%, var\(--accent\) var\(--mini-progress-percent\)/);
  assert.match(styleSource, /padding: 8px max\(6px, env\(safe-area-inset-left\)\) 10px max\(6px, env\(safe-area-inset-right\)\)/);
});


test("background track start never advances media while AudioContext remains suspended", async () => {
  const resumeSource = extractBetween(
    audioSource,
    "  async function resumeAudioCtx(){",
    "\n  async function upgradePitchShifterToAudioWorklet"
  );
  const createResumeSandbox = resumeContext => {
    const sandbox = {
      ensureGraph() {},
      state: { speakerSettings: {} },
      window: { __musicPlayerVerifyOutputSafetyBeforePlayback: async () => true },
      mainOutputSinkInitializationPromise: null,
      audioCtx: resumeContext,
      waitForTruePeakLimiterWorklets: async () => true
    };
    vm.runInNewContext(resumeSource + "\nthis.resumeAudioCtx = resumeAudioCtx;", sandbox);
    return sandbox;
  };

  const stillSuspended = createResumeSandbox({
    state: "suspended",
    async resume() {}
  });
  await assert.rejects(
    () => stillSuspended.resumeAudioCtx(),
    /AudioContext did not enter the running state/
  );

  const resumed = createResumeSandbox({
    state: "suspended",
    async resume() { this.state = "running"; }
  });
  await assert.doesNotReject(() => resumed.resumeAudioCtx());

  const recoverySource = extractBetween(
    audioSource,
    "  async function recoverBackgroundPlayback(forceRetry = false)",
    "\n  window.__musicPlayerRecoverBackgroundPlayback = recoverBackgroundPlayback;"
  );
  assert.match(recoverySource, /if \(audioCtx && audioCtx\.state !== "running"\)/);
  assert.match(recoverySource, /audio\.pause\(\)[\s\S]*?updateMediaSessionPosition\(true\)/);

  const startSource = extractBetween(
    librarySource,
    "  async function startNewSong(song, pushHistory, requestId, options = {}) {",
    "\n  // --- DOMのピンポイント更新 ---"
  );
  assert.match(startSource, /document\.visibilityState === "hidden" && playbackIntent/);
  assert.match(startSource, /navigator\.mediaSession\.playbackState = "paused"/);
  assert.match(startSource, /playbackRate: 0/);
});

test("foreground recovery verifies actual media-time progress and never bypasses output safety", () => {
  const recoverySource = extractBetween(
    audioSource,
    "  async function recoverBackgroundPlayback(forceRetry = false)",
    "\n  window.__musicPlayerRecoverBackgroundPlayback = recoverBackgroundPlayback;"
  );
  assert.match(recoverySource, /document\.visibilityState === "visible"/);
  assert.match(recoverySource, /audio\.currentTime/);
  assert.match(recoverySource, /waitForPlaybackAdvance/);
  assert.match(recoverySource, /stalled-playback-recovery/);
  assert.match(recoverySource, /__musicPlayerVerifyOutputSafetyBeforePlayback/);
  assert.match(recoverySource, /audio\.pause\(\)[\s\S]*?await audio\.play\(\)/);
  assert.match(recoverySource, /setPlaybackIntent\(false\)/);
  assert.match(recoverySource, /state\.currentSong !== recoverySong/);
});

test("wireless pause during background recovery cannot be overridden by a delayed resume", () => {
  const recoverySource = extractBetween(
    audioSource,
    "  async function recoverBackgroundPlayback(forceRetry = false)",
    "\n  window.__musicPlayerRecoverBackgroundPlayback = recoverBackgroundPlayback;"
  );
  const playEventSource = extractBetween(
    audioSource,
    "  audio.addEventListener(\"play\", () => {",
    "\n  audio.addEventListener(\"pause\""
  );
  assert.match(recoverySource, /const recoveryStillWanted = \(\) => playbackIntent/);
  assert.match(recoverySource, /if \(!recoveryStillWanted\(\)\) return false;/);
  assert.match(recoverySource, /if \(!recoveryStillWanted\(\)\) \{\s*audio\.pause\(\);\s*return false;/);
  assert.match(playEventSource, /backgroundPlaybackRecovery && !playbackIntent/);
  assert.match(playEventSource, /audio\.pause\(\);\s*return;/);
  assert.match(audioSource, /bindAction\('pause', \(\) => \{[\s\S]*?setPlaybackIntent\(false\);[\s\S]*?audio\.pause\(\)/);
});


test("foreground and newer-track recovery requests are queued while recovery is running", () => {
  assert.match(audioSource, /let backgroundPlaybackRecoveryPending = false/);
  assert.match(audioSource, /let backgroundPlaybackRecoveryPendingSong = null/);
  const recoverySource = extractBetween(
    audioSource,
    "  async function recoverBackgroundPlayback(forceRetry = false)",
    "\n  window.__musicPlayerRecoverBackgroundPlayback = recoverBackgroundPlayback;"
  );
  assert.match(recoverySource, /forceRetry \|\| document\.visibilityState === "visible" \|\| requestedSong !== backgroundPlaybackRecoverySong/);
  assert.match(recoverySource, /backgroundPlaybackRecoveryPendingSong = requestedSong/);
  assert.match(recoverySource, /if \(playbackIntent && pendingSong && state\.currentSong === pendingSong\)/);
  assert.match(recoverySource, /Promise\.resolve\(\)\.then\(\(\) => recoverBackgroundPlayback\(\)\.catch\(\(\) => \{\}\)\)/);
});

test("output-device changes fade the shared mix before muting and pausing physical outputs", () => {
  const transitionSource = extractBetween(
    outputSource,
    "  let outputDeviceTransitionMuted = false;",
    "\n  function muteAllAppOutputsForRoutingFailure("
  );
  assert.match(transitionSource, /finalMixGainNode\?\.gain/);
  assert.match(transitionSource, /linearRampToValueAtTime\(0, now \+ 0\.02\)/);
  assert.match(transitionSource, /outputDeviceTransitionMuteTimer = setTimeout\([\s\S]*?\}, 24\)/);
  assert.match(transitionSource, /if \(!playbackIntent\)[\s\S]*?audio\.pause\(\)/);
  assert.match(transitionSource, /outputDeviceTransitionFadeGain/);
  assert.match(transitionSource, /linearRampToValueAtTime\(outputDeviceTransitionFadeGain, now \+ 0\.01\)/);
});

test("track changes preserve Media Session playback state while updating the player UI", () => {
  const updateSource = extractBetween(
    librarySource,
    "  function updatePlayPauseUI(",
    "\n  function refreshMediaSessionMetadata("
  );
  const mediaSession = { playbackState: "playing" };
  const button = () => ({ textContent: "", classList: { toggle() {} } });
  const sandbox = {
    audio: { paused: true, src: "blob:next-track" },
    navigator: { mediaSession },
    el: { btnPlay: button(), miniPlay: button() },
    requestWakeLock() {},
    releaseWakeLock() {}
  };

  vm.runInNewContext(updateSource + `
    updatePlayPauseUI(true, true);
    preservedState = navigator.mediaSession.playbackState;
    playingLabel = el.btnPlay.textContent;
    updatePlayPauseUI(false);
    pausedState = navigator.mediaSession.playbackState;
  `, sandbox);

  assert.equal(sandbox.preservedState, "playing");
  assert.equal(sandbox.playingLabel, "❚❚ 一時停止");
  assert.equal(sandbox.pausedState, "paused");
  assert.ok(librarySource.includes("function updateNowPlayingUI(song, preserveMediaSessionState = false)"));
  assert.ok(librarySource.includes("updatePlayPauseUI(preserveMediaSessionState ? true : null, preserveMediaSessionState)"));
  assert.ok(librarySource.includes("updatePlayPauseUI(null, true)"));
  assert.ok(librarySource.includes("updateNowPlayingUI(song, true)"));
});

test("automatic track advance keeps Media Session playing until the next track starts", () => {
  const advanceSource = extractBetween(
    uiSource,
    "  function advanceEndedTrack()",
    "\n  function activateNavigationTab("
  );
  const sandbox = {
    state: { currentSong: { name: "ended-track" } },
    audio: { paused: true },
    setPlaybackIntent() { throw new Error("next-track transition must not pause playback intent"); },
    updatePlayPauseUI(value) { this.updatedPlaybackUI = value; },
    advanceTrackPreservingNavigation() {
      sandbox.state.currentSong = { name: "next-track" };
    }
  };
  vm.runInNewContext(advanceSource + "\nadvanceEndedTrack();", sandbox);
  assert.equal(sandbox.playbackIntent, undefined);
  assert.equal(sandbox.updatedPlaybackUI, undefined);
  assert.equal(sandbox.state.currentSong.name, "next-track");
  assert.doesNotMatch(audioSource, /audio\.addEventListener\("ended",\s*\(\)\s*=>\s*\{\s*setPlaybackIntent\(false\)/);
});

test("automatic track advance pauses Media Session only when there is no next track", () => {
  const advanceSource = extractBetween(
    uiSource,
    "  function advanceEndedTrack()",
    "\n  function activateNavigationTab("
  );
  const calls = [];
  const sandbox = {
    state: { currentSong: { name: "last-track" } },
    audio: { paused: true },
    setPlaybackIntent(value) { calls.push(["intent", value]); },
    updatePlayPauseUI(value) { calls.push(["ui", value]); },
    advanceTrackPreservingNavigation() {}
  };
  vm.runInNewContext(advanceSource + "\nadvanceEndedTrack();", sandbox);
  assert.deepEqual(calls, [["intent", false], ["ui", false]]);
});

test("repeat playback restores playing state before replaying the ended track", () => {
  const endedSource = extractBetween(
    uiSource,
    '  audio.addEventListener("ended", () => {',
    "\n  if (el.progress)"
  );
  assert.match(endedSource, /if\(state\.repeat\)\s*\{\s*setPlaybackIntent\(true\);[\s\S]*?audio\.play\(\)/);
  assert.match(endedSource, /catch\(\(\)\s*=> \{\s*setPlaybackIntent\(false\);/);
});

test("paused media session refreshes track metadata and freezes its position", () => {
  const positionSource = extractBetween(
    audioSource,
    "  function updateMediaSessionPosition(",
    "\n  function setupMediaSessionRemoteControls("
  );
  const updates = [];
  const sandbox = {
    playbackIntent: false,
    audio: { duration: 180, currentTime: 42, playbackRate: 1.25 },
    navigator: {
      mediaSession: {
        setPositionState(value) { updates.push(value); }
      }
    }
  };

  vm.runInNewContext(positionSource + "\nupdateMediaSessionPosition();", sandbox);

  assert.equal(updates.length, 1);
  assert.equal(updates[0].duration, 180);
  assert.equal(updates[0].position, 42);
  assert.equal(updates[0].playbackRate, 0);
  assert.match(audioSource, /一時停止中もAndroidのメディア通知に正確な曲情報と停止位置を保持する/);
  assert.match(audioSource, /__musicPlayerRefreshMediaSessionMetadata\?\.\(state\.currentSong\)/);
});

test("main output bridge must be playing before source media is allowed to advance", async () => {
  const bridgeHelperSource = extractBetween(
    outputSource,
    "  async function ensureMainOutputBridgeReady()",
    "\n  function getActiveSpeakerPair()"
  );
  const makeSandbox = playBridge => {
    const diagnostics = [];
    const sandbox = {
      mainOutputBridgeStartPromise: null,
      mainOutputUsesDirectSink: false,
      mainOutputUsesNativeDestination: false,
      state: { speakerSettings: { mainEnabled: true } },
      outputDeviceChangeSequence: 0,
      lastProcessedOutputDeviceChangeSequence: 0,
      outputBridgeAudio: {
        paused: true,
        async play() {
          await playBridge.call(this);
        },
        pause() { this.paused = true; }
      },
      recordOutputRoutingDiagnostic(name, details) {
        diagnostics.push({ name, details });
      },
      diagnostics
    };
    vm.runInNewContext(
      bridgeHelperSource + "\nthis.ensureMainOutputBridgeReady = ensureMainOutputBridgeReady;",
      sandbox
    );
    return sandbox;
  };

  const started = makeSandbox(function () { this.paused = false; });
  assert.equal(await started.ensureMainOutputBridgeReady(), true);
  assert.equal(started.outputBridgeAudio.paused, false);
  assert.equal(started.diagnostics.at(-1).name, "main-output-bridge-started");

  const rejected = makeSandbox(function () {
    const error = new Error("background playback was rejected");
    error.name = "NotAllowedError";
    throw error;
  });
  await assert.rejects(
    () => rejected.ensureMainOutputBridgeReady(),
    error => error.name === "NotAllowedError"
  );
  assert.equal(rejected.outputBridgeAudio.paused, true);
  assert.equal(rejected.diagnostics.at(-1).name, "main-output-bridge-start-failed");
});

test("track start and background recovery verify the main output bridge before media play", () => {
  const startSource = extractBetween(
    librarySource,
    "  async function startNewSong(song, pushHistory, requestId, options = {}) {",
    "\n  // --- DOMのピンポイント更新 ---"
  );
  assert.ok(
    startSource.indexOf("await ensureMainOutputBridgeReady()") >= 0 &&
    startSource.indexOf("await ensureMainOutputBridgeReady()") < startSource.indexOf("await audio.play()"),
    "track start must activate the output bridge before source playback"
  );

  const recoverySource = extractBetween(
    audioSource,
    "  async function recoverBackgroundPlayback(forceRetry = false)",
    "\n  window.__musicPlayerRecoverBackgroundPlayback = recoverBackgroundPlayback;"
  );
  assert.ok(
    recoverySource.indexOf("await ensureMainOutputBridgeReady()") >= 0 &&
    recoverySource.indexOf("await ensureMainOutputBridgeReady()") < recoverySource.indexOf("await audio.play()"),
    "background recovery must activate the output bridge before source playback"
  );

  const bridgeStartSource = extractBetween(
    outputSource,
    "  async function startOutputBridge()",
    "\n  async function addAdditionalOutputSpeaker("
  );
  assert.match(bridgeStartSource, /await ensureMainOutputBridgeReady\(\)/);
});


test("custom smart playlists filter by album, genre, and year and retain those rules", () => {
  const smartPlaylistSource = extractBetween(
    librarySource,
    "  function getSmartPlaylistSongs(",
    "\n  function addSmartPlaylistToQueue("
  );
  const sandbox = {
    state: {
      playlist: [
        { name: "A", title: "Track A", artist: "Artist", album: "Blue EP", genre: "J-Pop", year: "2024" },
        { name: "B", title: "Track B", artist: "Artist", album: "Red Album", genre: "Jazz", year: "1998" },
        { name: "C", title: "Track C", artist: "Other", album: "Blue EP", genre: "Jazz", year: "2024" }
      ],
      favorites: [],
      playCounts: {},
      playStats: {},
      smartPlaylistRules: [
        { id: "all", name: "Blue J-Pop", match: "all", conditions: [
          { field: "album", operator: "equals", value: "Blue EP" },
          { field: "genre", operator: "contains", value: "pop" },
          { field: "year", operator: "equals", value: "2024" }
        ] },
        { id: "any", name: "Jazz or old", match: "any", conditions: [
          { field: "genre", operator: "equals", value: "Jazz" },
          { field: "year", operator: "equals", value: "1998" }
        ] }
      ]
    }
  };
  vm.runInNewContext(smartPlaylistSource + "\nresult = { all: getSmartPlaylistSongs('custom:all').map(song => song.name), any: getSmartPlaylistSongs('custom:any').map(song => song.name) };", sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.result)), {
    all: ["A"],
    any: ["B", "C"]
  });

  const ruleLoader = extractBetween(
    stateSource,
    "  function loadSmartPlaylistRules(",
    "\n  function loadBookmarks("
  );
  const storedRules = [{
    id: "metadata",
    name: "Metadata",
    match: "all",
    conditions: [
      { field: "album", operator: "contains", value: "Blue" },
      { field: "genre", operator: "equals", value: "Pop" },
      { field: "year", operator: "equals", value: "2024" }
    ]
  }];
  const loaderSandbox = {
    loadJSON(key, fallback) { return key === "rules" ? storedRules : fallback; }
  };
  vm.runInNewContext(ruleLoader + "\nresult = loadSmartPlaylistRules('rules');", loaderSandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(loaderSandbox.result[0].conditions)), storedRules[0].conditions);
  assert.match(librarySource, /<option value="album">アルバム<\/option>/);
  assert.match(librarySource, /<option value="genre">ジャンル<\/option>/);
  assert.match(librarySource, /<option value="year">年<\/option>/);
});


test("saved queues persist multiple named snapshots and load only tracks present in the library", () => {
  assert.match(storageSource, /savedQueues: "mp_saved_queues_v1"/);
  assert.match(indexSource, /id="savedQueueSelect"/);
  assert.match(indexSource, /id="btnSaveQueueSnapshot"/);
  assert.match(librarySource, /btnLoadSavedQueue/);
  assert.match(librarySource, /btnDeleteSavedQueue/);
  assert.match(audioSource, /localStorage\.removeItem\(STORAGE\.savedQueues\)/);

  const loadSource = extractBetween(
    librarySource,
    "  function loadSavedQueues(",
    "\n  function persistSavedQueues("
  );
  const stored = [
    { id: "evening", name: "Evening", tracks: ["A", "B", "A", "", 4], savedAt: 10 },
    { id: "empty", name: "Empty", tracks: [] },
    { id: "", name: "Invalid", tracks: ["A"] },
    { id: "weekend", name: "Weekend", tracks: ["C"] }
  ];
  const sandbox = {
    STORAGE: { savedQueues: "saved-queues" },
    localStorage: { getItem(key) { return key === "saved-queues" ? JSON.stringify(stored) : null; } }
  };
  vm.runInNewContext(loadSource + "\nresult = loadSavedQueues();", sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.result)), [
    { id: "evening", name: "Evening", tracks: ["A", "B"], savedAt: 10 },
    { id: "weekend", name: "Weekend", tracks: ["C"], savedAt: 0 }
  ]);

  const availableSource = extractBetween(
    librarySource,
    "  function getAvailableSavedQueueTracks(",
    "\n  function updateQueueSummary("
  );
  vm.runInNewContext(availableSource + "\nresult = getAvailableSavedQueueTracks({ tracks: ['A', 'B', 'A', 'C'] }, [{ name: 'A' }, { name: 'C' }]);", sandbox);
  assert.deepEqual(Array.from(sandbox.result), ["A", "C"]);
});



test("ten-band EQ migrates legacy five-band settings and preserves ten-band values", () => {
  const loaderSource = extractBetween(
    stateSource,
    "  function loadEqState(",
    "\n  function loadCustomTheme("
  );
  const normalizeStoredNumber = (value, fallback = 0, min = 0, max = Number.MAX_SAFE_INTEGER) => {
    if (typeof value !== "number" && !(typeof value === "string" && value.trim() !== "")) return fallback;
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  };
  const runLoader = stored => {
    const sandbox = {
      loadJSON(_key, fallback) { return stored ?? fallback; },
      normalizeStoredNumber
    };
    vm.runInNewContext(loaderSource + "\nresult = loadEqState('eq', { preset: 'Normal', gains: Array(10).fill(0) });", sandbox);
    return JSON.parse(JSON.stringify(sandbox.result));
  };

  const legacy = runLoader({ preset: "Custom", gains: [2, 4, 6, 8, 10] });
  assert.equal(legacy.gains.length, 10);
  assert.deepEqual([legacy.gains[1], legacy.gains[3], legacy.gains[5], legacy.gains[7], legacy.gains[9]], [2, 4, 6, 8, 10]);
  assert.ok(legacy.gains.every(value => Number.isFinite(value) && value >= -24 && value <= 24));

  const currentValues = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.deepEqual(runLoader({ preset: "Custom", gains: currentValues }).gains, currentValues);
  assert.equal(runLoader({ preset: "Custom", gains: [1, 2, 3] }).gains.length, 10);
  assert.match(storageSource, /"Vocal": \[-2,-1,0,2,3,3,2,1,0,-1\]/);
  assert.match(audioSource, /const freqs = \[31, 60, 125, 250, 500, 1000, 2000, 4000, 8000, 12000\]/);
  assert.match(audioSource, /const labels = \["31Hz", "60Hz", "125Hz", "250Hz", "500Hz", "1kHz", "2kHz", "4kHz", "8kHz", "12kHz"\]/);
  const workerSource = fs.readFileSync(path.join(root, "js/10. pcm-processing-worker.js"), "utf8");
  const engineSource = fs.readFileSync(path.join(root, "js/9. buffered-playback-engine.js"), "utf8");
  assert.match(workerSource, /BAND_FREQUENCIES = \[31, 60, 125, 250, 500, 1000, 2000, 4000, 8000, 12000\]/);
  assert.match(engineSource, /state\.eqState\.gains\.slice\(0, 10\)/);
  assert.match(styleSource, /grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(styleSource, /grid-template-columns:\s*repeat\(10,\s*minmax\(0,\s*1fr\)\)/);
});

test("metadata manager searches genre and year as well as existing fields", () => {
  const managerSource = extractBetween(
    librarySource,
    "  function renderTrackMetadataManager()",
    "\n  document.getElementById(\"trackMetadataManagerSearch\")"
  );
  assert.match(managerSource, /\[song\.title, song\.artist, song\.album, song\.genre, song\.year, song\.name\]/);
  assert.match(managerSource, /\[song\.artist, song\.album, song\.genre, song\.year\]/);
});




test("pausing cancels a pending crossfade or asynchronous track start", () => {
  const transitionSource = extractBetween(
    librarySource,
    "  let trackStartGeneration = 0;",
    "\n  function playSong("
  );
  const clearedTimers = [];
  const gainEvents = [];
  const sandbox = {
    window: {},
    clearTimeout(id) { clearedTimers.push(id); },
    audioCtx: { currentTime: 12.5 },
    masterGain: {
      gain: {
        cancelScheduledValues(time) { gainEvents.push(["cancel", time]); },
        setTargetAtTime(value, time, constant) { gainEvents.push(["target", value, time, constant]); }
      }
    },
    currentVolumeTarget: 0.65
  };
  const setupSource = [
    "trackStartGeneration = 8;",
    "pendingTrackStartRequestId = 8;",
    "pendingTrackStartTimer = 123;",
    "const cancelled = cancelPendingTrackStart();",
    "const afterCancel = { generation: trackStartGeneration, requestId: pendingTrackStartRequestId, timer: pendingTrackStartTimer };",
    "const cancelledAgain = cancelPendingTrackStart();",
    "result = { cancelled, afterCancel, cancelledAgain };"
  ].join("\n");
  vm.runInNewContext(transitionSource + "\n" + setupSource, sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.result)), {
    cancelled: true,
    afterCancel: { generation: 9, requestId: null, timer: null },
    cancelledAgain: false
  });
  assert.deepEqual(clearedTimers, [123]);
  assert.deepEqual(gainEvents, [
    ["cancel", 12.5],
    ["target", 0.65, 12.5, 0.04]
  ]);

  const playPauseSource = extractBetween(
    librarySource,
    "  async function playPause(){",
    "\n  function prevTrack(){"
  );
  assert.match(playPauseSource, /pendingTrackStartRequestId !== null/);
  assert.match(playPauseSource, /cancelPendingTrackStart\(\)/);

  const startSource = extractBetween(
    librarySource,
    "  async function startNewSong(",
    "\n  // --- DOMのピンポイント更新 ---"
  );
  assert.match(startSource, /finally\s*\{\s*if\s*\(pendingTrackStartRequestId === requestId\)\s*\{\s*pendingTrackStartRequestId = null;\s*window\.__musicPlayerTrackStartPending = false;/);
});

test("hidden next-track start failure explicitly requests background recovery", () => {
  const startSource = extractBetween(
    librarySource,
    "  async function startNewSong(",
    "\n  // --- DOMのピンポイント更新 ---"
  );
  assert.match(startSource, /__musicPlayerRecoverBackgroundPlayback\?\.\(true\)/);
  assert.match(audioSource, /window\.__musicPlayerRecoverBackgroundPlayback = recoverBackgroundPlayback/);
});

test("output-device snapshot fallback runs on all foreground platforms", () => {
  const snapshotSource = extractBetween(
    outputSource,
    "  function getOutputDeviceSnapshotSignature(",
    "\n  if (navigator.mediaDevices?.addEventListener)"
  );
  assert.match(snapshotSource, /document\.visibilityState !== "visible"/);
  assert.match(snapshotSource, /new Event\("devicechange"\)/);
  assert.doesNotMatch(snapshotSource, /Android/i);
  assert.match(outputSource, /setInterval\(\(\) => \{ void checkOutputDeviceSnapshot\("poll"\); \}, 2000\)/);
});

test("AudioContext running transition recovers a paused track without racing an active track start", () => {
  const stateChangeSource = extractBetween(
    audioSource,
    'audioCtx.addEventListener("statechange", () => {',
    "\n        });"
  );
  assert.match(stateChangeSource, /audioCtx\.state === "running" && audio\.paused/);
  assert.match(stateChangeSource, /window\.__musicPlayerTrackStartPending !== true/);
  assert.match(librarySource, /pendingTrackStartRequestId = requestId;[\s\S]*?window\.__musicPlayerTrackStartPending = true;/);
  const playSongSource = extractBetween(
    librarySource,
    "function playSong(",
    "\n  async function startNewSong("
  );
  assert.ok(playSongSource.indexOf("window.__musicPlayerTrackStartPending = true;") < playSongSource.indexOf("ensureGraph();"));
  assert.match(playSongSource, /try \{\s*ensureGraph\(\);\s*\} catch \(error\)/);
  assert.match(librarySource, /function cancelPendingTrackStart\(\)[\s\S]*?window\.__musicPlayerTrackStartPending = false;/);
  assert.match(librarySource, /finally \{[\s\S]*?pendingTrackStartRequestId = null;[\s\S]*?window\.__musicPlayerTrackStartPending = false;/);
});


test("desktop PlayView uses a two-column player layout while smaller screens stay stacked", () => {
  assert.match(indexSource, /id="homeElements" class="home-layout-default"/);
  assert.match(indexSource, /data-home-layout="play-simple"[^>]*>[\s\S]*?<span>プレイビュー<\/span>/);
  assert.doesNotMatch(indexSource, /data-home-layout="play"/);
  assert.doesNotMatch(indexSource, /プレイビュー（デフォルト）|プレイビュー（シンプル）/);
  assert.match(uiSource, /const HOME_LAYOUTS = \["default", "simple", "play-simple"\]/);
  assert.match(uiSource, /storedMode === "play" \? "play-simple" : storedMode/);
  assert.match(styleSource, /@media \(min-width: 961px\)[\s\S]*?#homeElements\.home-layout-play-simple \.homeLayout \{[\s\S]*?display: grid/);
  assert.match(styleSource, /grid-template-columns: minmax\(240px, min\(34vw, 400px\)\) minmax\(0, 1fr\)/);
  assert.match(styleSource, /#homeElements\.home-layout-play-simple #nowCoverBox[\s\S]*?aspect-ratio: 1/);
});

test("settings back navigation has no visible frame in the topbar", () => {
  assert.match(styleSource, /#settingsTabContainer > \.settingsTopbar > #btnCloseSettingsPage \{[\s\S]*?border: 0;[\s\S]*?background: transparent/);
  assert.match(styleSource, /#settingsTabContainer > \.settingsTopbar > #btnCloseSettingsPage:hover,[\s\S]*?background: transparent/);
});

test("BOOT script-resource diagnostics ignore extension and foreign-origin scripts", () => {
  assert.match(indexSource, /new URL\(scriptUrl, window\.location\.href\)\.origin === window\.location\.origin/);
  assert.match(indexSource, /if \(isAppScript\) \{\s*report\("BOOT", "script-resource"/);
  assert.match(indexSource, /Browser extensions inject their own scripts/);
});

test("each diagnostic history entry copies its complete record when tapped", () => {
  assert.match(indexSource, /copyHint\.textContent = "タップでコピー"/);
  assert.match(indexSource, /summary\.addEventListener\("click", \(\) => \{\s*copyDiagnosticEntry\(entry, item\);/);
  assert.match(indexSource, /"Music Player 診断ログ\\\\n" \+ JSON\.stringify\(entry, null, 2\)/);
  assert.match(indexSource, /navigator\.clipboard\.writeText\(value\)/);
  assert.match(indexSource, /document\.execCommand\("copy"\)/);
  assert.match(indexSource, /hint\.textContent = copied \? "コピーしました" : "コピーできませんでした"/);
});

test("advanced settings toggle preserves all navigation items and shares the topbar with search", () => {
  assert.match(indexSource, /class="settingsTopbar"[\s\S]*?id="btnCloseSettingsPage"[\s\S]*?class="settingsSearchControl"[\s\S]*?id="settingsSearch"[\s\S]*?id="btnAdvancedSettingsToggle"/);
  assert.match(indexSource, /id="advancedSettingsToggleLabel">詳細表示/);
  assert.match(storageSource, /advancedSettings: "mp_advanced_settings_enabled_v1"/);
  assert.match(uiSource, /\["inputSection", "🎤", "入力設定"[^\]]*, true\]/);
  assert.match(uiSource, /\["delaySection", "⏱️", "遅延"[^\]]*, true\]/);
  assert.match(uiSource, /\["audioInfoSection", "ℹ️", "音声情報"[^\]]*, true\]/);
  assert.match(uiSource, /\["visualizerDetailSection", "📈", "ビジュアライザー詳細"[^\]]*, true\]/);
  assert.match(uiSource, /\["diagnosticsSection", "📋", "診断情報の履歴"[^\]]*, true\]/);
  assert.match(uiSource, /function applyAdvancedSettingsVisibility\(enabled, persist = true\)/);
  assert.match(uiSource, /cards\.forEach\(card => \{ card\.hidden = false; \}\)/);
  assert.match(uiSource, /group\.hidden = cards\.length === 0/);
  assert.match(uiSource, /filter\(card => !card\.hidden && card\.dataset\.search\.includes\(query\)\)/);
  assert.match(uiSource, /localStorage\.setItem\(STORAGE\.advancedSettings, advancedSettingsEnabled \? "true" : "false"\)/);
  assert.match(styleSource, /#settingsTabContainer > \.settingsTopbar \{[\s\S]*?gap: 24px/);
  assert.match(styleSource, /padding: 8px 18px 12px/);
  assert.match(styleSource, /margin: 0 8px/);
  assert.match(styleSource, /flex: 0 0 104px/);
  assert.match(styleSource, /#settingsTabContainer > \.settingsTopbar > \.settingsSearchControl \{[\s\S]*?flex: 1 1 0/);
});

test("artist-group spacing is modestly reduced without changing individual song-row spacing", () => {
  assert.match(styleSource, /\.songArtistGroup \{ gap: 5px; \}/);
  assert.match(styleSource, /\.songArtistGroup \+ \.songArtistGroup \{ margin-top: 6px; \}/);
  assert.match(styleSource, /\.songArtistGroupHeader \{ padding-top: 7px; padding-bottom: 7px; \}/);
});


test("advanced settings OFF keeps all categories visible and search shares the top row", () => {
  assert.match(indexSource, /class="settingsTopbar"[\s\S]*?id="btnCloseSettingsPage"[\s\S]*?class="settingsSearchControl"[\s\S]*?id="settingsSearch"[\s\S]*?id="btnAdvancedSettingsToggle"/);
  assert.doesNotMatch(indexSource, /class="settingsSidebarHeader"/);
  assert.match(uiSource, /cards\.forEach\(card => \{ card\.hidden = false; \}\)/);
  assert.match(uiSource, /group\.hidden = cards\.length === 0/);
  assert.match(styleSource, /#settingsTabContainer > \.settingsTopbar \{[\s\S]*?gap: 24px/);
  assert.match(styleSource, /#settingsTabContainer > \.settingsTopbar > \.settingsSearchControl \{[\s\S]*?flex: 1 1 0/);
  assert.match(styleSource, /#settingsTabContainer > \.settingsTopbar > \.advancedSettingsToggle \{[\s\S]*?flex: 0 0 104px/);
});


test("silence skip uses a configurable time-domain RMS dBFS threshold and keeps its existing skip timing", () => {
  assert.ok(indexSource.includes('id="silenceSkipThresholdDb" type="range" min="-90" max="-20" step="1"'));
  assert.ok(stateSource.includes("silenceSkipThresholdDb: Math.max(-90, Math.min(-20, Math.round(loadNum(STORAGE.silenceSkipThresholdDb, -60))))"));
  assert.ok(storageSource.includes('silenceSkipThresholdDb: "mp_silence_skip_threshold_db_v1"'));
  assert.ok(uiSource.includes("analyser.getFloatTimeDomainData(silenceSkipTimeData)"));
  assert.ok(uiSource.includes("20 * Math.log10(rms)"));
  assert.ok(uiSource.includes("rmsDbfs <= thresholdDbfs"));
  assert.ok(uiSource.includes("silenceTimer >= 2.0") && uiSource.includes("audio.currentTime += 0.5"));
  assert.ok(uiSource.includes("silenceSkipThresholdDb.disabled = !enabled"));
});

test("crossfade duration is disabled while crossfade is off and receives additional visual spacing", () => {
  assert.ok(uiSource.includes("crossfadeDurationInput.disabled = !enabled"));
  assert.ok(uiSource.includes("updateCrossfadeDurationAvailability()"));
  assert.ok(styleSource.includes(".crossfadeDurationField{margin-top:18px}"));
  assert.ok(styleSource.includes(".settingDetailField.crossfadeDurationField{margin-top:18px}"));
});

test("clipping protection strength updates main and additional output compressors consistently", () => {
  assert.ok(indexSource.includes('id="clippingProtectionStrength" type="range" min="0" max="100" step="1" value="45"'));
  assert.ok(storageSource.includes('clippingProtectionStrength: "mp_clipping_protection_strength_v1"'));
  assert.ok(stateSource.includes("clippingProtectionStrength: Math.max(0, Math.min(100, Math.round(loadNum(STORAGE.clippingProtectionStrength, 45))))"));
  assert.ok(outputSource.includes("function getClippingProtectionDynamicsSettings"));
  assert.ok(outputSource.includes("applyClippingProtectionStrengthToNode(limiterNode)"));
  assert.ok(outputSource.includes("for (const runtime of additionalOutputRuntimes.values()) applyClippingProtectionStrengthToNode(runtime.limiterNode)"));
  assert.ok(outputSource.includes("applyClippingProtectionStrengthToNode(runtime.limiterNode)"));
  assert.ok(outputSource.includes("window.__musicPlayerSetClippingProtectionStrength = applyClippingProtectionStrength"));
});
