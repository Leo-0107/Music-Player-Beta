// Run with: node --test tests/pcm-processing.test.js
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const root = path.resolve(__dirname, "..");
const engineSource = fs.readFileSync(path.join(root, "js/9. buffered-playback-engine.js"), "utf8");
const workerSource = fs.readFileSync(path.join(root, "js/10. pcm-processing-worker.js"), "utf8");
const audioSource = fs.readFileSync(path.join(root, "js/7. audio.js"), "utf8");
const pitchWorkletSource = fs.readFileSync(path.join(root, "js/8. pitch-worklet.js"), "utf8");
const delayWorkletSource = fs.readFileSync(path.join(root, "js/12. speaker-delay-worklet.js"), "utf8");
const truePeakWorkletSource = fs.readFileSync(path.join(root, "js/14. true-peak-worklet.js"), "utf8");
const outputSource = fs.readFileSync(path.join(root, "js/11. audio-output.js"), "utf8");
const stateSource = fs.readFileSync(path.join(root, "js/2. state.js"), "utf8");
const uiSource = fs.readFileSync(path.join(root, "js/6. ui.js"), "utf8");
const indexSource = fs.readFileSync(path.join(root, "index.html"), "utf8");
const youtubeSource = fs.readFileSync(path.join(root, "js/5. youtube.js"), "utf8");
const librarySource = fs.readFileSync(path.join(root, "js/4. library.js"), "utf8");
const storageSource = fs.readFileSync(path.join(root, "js/3. storage.js"), "utf8");
const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");

const controllerSource = fs.readFileSync(path.join(root, "js/1. ctrl.js"), "utf8");
const serviceWorkerSource = fs.readFileSync(path.join(root, "js/13. sw.js"), "utf8");
const rootServiceWorkerSource = fs.readFileSync(path.join(root, "sw.js"), "utf8");
const workflowSource = fs.readFileSync(path.join(root, ".github/workflows/pcm-processing-regression.yml"), "utf8");
const releaseSyncSource = fs.readFileSync(path.join(root, "scripts/sync-release-version.js"), "utf8");
const appVersion = indexSource.match(/const APP_VERSION = "([^"]+)";/)?.[1];
const buildRevision = Number(indexSource.match(/const BUILD_REVISION = (\d+);/)?.[1]);
const releaseTag = `${String(appVersion).replace(/^v/, "")}-r${buildRevision}`;

test("release version synchronization and diagnostic history bound are explicit", () => {
  assert.ok(appVersion);
  assert.ok(Number.isInteger(buildRevision) && buildRevision >= 0);
  assert.equal(Number(appVersion.match(/^v\d+\.\d+\.(\d+)$/)?.[1]), buildRevision,
    "APP_VERSION suffix and BUILD_REVISION must always match");
  assert.match(indexSource, /const DIAGNOSTIC_HISTORY_LIMIT = 10;/);
  assert.doesNotMatch(indexSource, /entries = entries\.slice\(-10\)/);
  assert.match(indexSource, /entries = saved\.slice\(-DIAGNOSTIC_HISTORY_LIMIT\)/);
  assert.ok(fs.existsSync(path.join(root, "scripts/sync-release-version.js")));
  assert.match(releaseSyncSource, /same numeric suffix/);
  assert.match(releaseSyncSource, /`v\$\{releaseTag\}`/);
  assert.ok(controllerSource.includes(`music-player-app-v${releaseTag}`), "offline JS cache fallback must use the same versioned cache name");
  assert.match(workflowSource, /node scripts\/sync-release-version\.js --check/);
  assert.match(workflowSource, /git diff --exit-code/);
});

test("Android media-session metadata is refreshed with artwork fallback and fails safely", () => {
  const start = librarySource.indexOf("  function refreshMediaSessionMetadata(song = state.currentSong) {");
  const end = librarySource.indexOf("  window.__musicPlayerRefreshMediaSessionMetadata = refreshMediaSessionMetadata;", start);
  assert.ok(start >= 0 && end > start);
  const metadataSource = librarySource.slice(start, end) + "\nwindow.__testRefreshMediaSessionMetadata = refreshMediaSessionMetadata;";
  class TestMediaMetadata {
    constructor(value) { Object.assign(this, value); }
  }
  const session = {};
  const sandbox = {
    state: { currentSong: null },
    navigator: { mediaSession: session },
    window: {},
    document: { baseURI: "https://example.test/player/" },
    URL,
    MediaMetadata: TestMediaMetadata,
    Date
  };
  vm.runInNewContext(metadataSource, sandbox);
  assert.equal(sandbox.window.__testRefreshMediaSessionMetadata({
    title: "Test Track", artist: "Test Artist", name: "test.mp3"
  }), true);
  assert.equal(session.metadata.title, "Test Track");
  assert.equal(session.metadata.album, "Music Player Beta");
  assert.ok(session.metadata.artwork.some(item => item.src === "https://example.test/player/icon-512.png"));
  assert.equal(sandbox.window.__musicPlayerMediaSessionDiagnostics.metadataSet, true);

  sandbox.MediaMetadata = undefined;
  assert.equal(sandbox.window.__testRefreshMediaSessionMetadata({ title: "No Constructor" }), false);
  assert.equal(sandbox.window.__musicPlayerMediaSessionDiagnostics.reason, "MediaMetadata-unavailable");
});

test("PWA media-session controls are registered and route playback actions for audio and YouTube", async () => {
  assert.match(audioSource, /bindAction\('play', \(\) => \{[\s\S]*?recoverBackgroundPlayback\(\)/);
  assert.match(audioSource, /bindAction\('pause', \(\) => \{[\s\S]*?setPlaybackIntent\(false\)/);
  assert.match(audioSource, /setupMediaSessionRemoteControls\(\);/);
  assert.match(audioSource, /__musicPlayerSeekMediaSession\?\.\("relative", -skip\)/);
  assert.match(audioSource, /__musicPlayerStopYoutube\?\.\(\)/);
  assert.match(youtubeSource, /window\.__musicPlayerSeekMediaSession = \(mode, value\) =>/);
  assert.match(youtubeSource, /window\.__musicPlayerStopYoutube = \(\) =>/);
  assert.match(youtubeSource, /navigator\.mediaSession\.setPositionState\(\{/);
  assert.match(librarySource, /i\.ytimg\.com\/vi\/" \+ song\.youtubeId \+ "\/hqdefault\.jpg/);
  assert.match(librarySource, /function refreshMediaSessionMetadata\(song = state\.currentSong\)/);
  assert.match(librarySource, /navigator\.mediaSession\.metadata = new MediaMetadata\(metadataInit\)/);
  assert.match(librarySource, /album: "Music Player Beta"/);
  assert.match(librarySource, /icon-512\.png/);
  assert.match(librarySource, /window\.__musicPlayerRefreshMediaSessionMetadata = refreshMediaSessionMetadata/);
  assert.match(librarySource, /catch \(error\) \{[\s\S]*metadataSet: false/);
  assert.match(audioSource, /window\.__musicPlayerRefreshMediaSessionMetadata\?\.\(state\.currentSong\)/);
  assert.match(audioSource, /navigator\.mediaSession\.playbackState = "playing"/);
  assert.match(audioSource, /playbackStateSet: true/);

  const setupStart = audioSource.indexOf("  function setupMediaSessionRemoteControls() {");
  const setupEnd = audioSource.indexOf("\n  setupMediaSessionRemoteControls();", setupStart);
  const actions = new Map();
  const calls = [];
  const sandbox = {
    navigator: { mediaSession: { setActionHandler: (action, handler) => actions.set(action, handler) } },
    window: {
      __musicPlayerSeekMediaSession: (mode, value) => { calls.push([mode, value]); return true; },
      __musicPlayerStopYoutube: () => { calls.push(["stop"]); return true; }
    },
    playbackIntent: false,
    state: { currentSong: { mediaType: "audio" } },
    audio: { paused: false, currentTime: 0, pause() { calls.push(["pause"]); } },
    setPlaybackIntent(value) { sandbox.playbackIntent = value; },
    releaseWakeLock() {}, updatePlayPauseUI() {}, savePlaybackMemory() {}, updateMediaSessionPosition() {},
    recoverBackgroundPlayback: async () => { calls.push(["recover"]); },
    playPause: () => { calls.push(["toggle"]); },
    prevTrack: () => { calls.push(["previous"]); },
    nextTrack: () => { calls.push(["next"]); }
  };
  vm.runInNewContext(audioSource.slice(setupStart, setupEnd) +
    "\nsetupMediaSessionRemoteControls();", sandbox);

  await actions.get("play")();
  sandbox.playbackIntent = true;
  actions.get("pause")();
  actions.get("previoustrack")();
  actions.get("nexttrack")();
  actions.get("seekbackward")({ seekOffset: 5 });
  actions.get("seekforward")({ seekOffset: 12 });
  actions.get("seekto")({ seekTime: 42 });
  actions.get("stop")();
  assert.deepEqual(calls, [
    ["toggle"], ["pause"], ["previous"], ["next"],
    ["relative", -5], ["relative", 12], ["absolute", 42], ["stop"]
  ]);
});

test("error notice fades out automatically and resets for new reports", () => {
  assert.match(indexSource, /const ERROR_NOTICE_VISIBLE_MS = 8000;/);
  assert.match(indexSource, /const ERROR_NOTICE_FADE_MS = 400;/);
  assert.match(indexSource, /scheduleNoticeFade\(panel\)/);
  assert.match(indexSource, /panel\.classList\.add\("mpErrorNoticeFading"\)/);
  assert.match(indexSource, /panel\.classList\.add\("mpErrorNoticeEntering"\)/);
  assert.match(indexSource, /clearTimeout\(noticeHideTimer\)/);
  assert.match(styleSource, /@keyframes mpErrorNoticeFadeIn[\s\S]*from \{ opacity: 0; transform: translateY\(8px\); \}[\s\S]*to \{ opacity: 1; transform: translateY\(0\); \}/);
  assert.match(styleSource, /\.mpErrorNotice\.mpErrorNoticeEntering\s*\{\s*animation: mpErrorNoticeFadeIn \.4s ease both;/);
  assert.match(styleSource, /\.mpErrorNotice\.mpErrorNoticeFading[\s\S]*opacity: 0 !important/);
  assert.match(styleSource, /transition: opacity \.4s ease, transform \.4s ease;/);
});

test("installed app name follows the current release version", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const shortVersion = appVersion.match(/^v(\d+\.\d+)/)?.[1];

  assert.equal(manifest.name, `Music Player ${appVersion}`);
  assert.equal(manifest.short_name, `Music Player v${shortVersion}`);
  assert.match(fs.readFileSync(path.join(root, "scripts/sync-release-version.js"), "utf8"),
    /"short_name": "Music Player v\$\{shortVersion\}"/);
});

test("home layout supports default, simple and PlayView modes with legacy migration", () => {
  assert.match(indexSource, /id="homeElements" class="home-layout-default"/);
  assert.match(indexSource, /data-home-layout="default"/);
  assert.match(indexSource, /data-home-layout="simple"/);
  assert.match(indexSource, /data-home-layout="play-simple"/);
  assert.doesNotMatch(indexSource, /data-home-layout="play"/);
  assert.doesNotMatch(indexSource, /プレイビュー（デフォルト）|プレイビュー（シンプル）/);
  assert.match(uiSource, /const HOME_LAYOUTS = \["default", "simple", "play-simple"\]/);
  const normalizeStart = uiSource.indexOf("  const HOME_LAYOUTS =");
  const normalizeEnd = uiSource.indexOf("\n  function applyHomeLayout", normalizeStart);
  assert.ok(normalizeStart >= 0 && normalizeEnd > normalizeStart);
  const sandbox = {};
  vm.runInNewContext(uiSource.slice(normalizeStart, normalizeEnd) +
    "\nthis.normalizeHomeLayout = normalizeHomeLayout;", sandbox);
  assert.equal(sandbox.normalizeHomeLayout("simple"), "simple");
  assert.equal(sandbox.normalizeHomeLayout("play"), "play-simple");
  assert.equal(sandbox.normalizeHomeLayout("play-simple"), "play-simple");
  assert.equal(sandbox.normalizeHomeLayout("default"), "default");
  assert.equal(sandbox.normalizeHomeLayout("4"), "default");
  assert.match(styleSource, /home-layout-simple \.homeControls > \.controls:has\(#btnRewind10\)/);
  assert.match(styleSource, /home-layout-simple #btnPlay::before\s*\{\s*content: "▶"/);
  assert.match(styleSource, /home-layout-simple #btnPlay\.playing::before\s*\{\s*content: "❚❚"/);
  assert.match(styleSource, /home-layout-simple \.homeControls > \.meter,\s*#homeElements\.home-layout-simple > \.waveWrap/);
});

test("simple home layout keeps the cover, progress and three transport controls", () => {
  const indexCoverIndex = indexSource.indexOf('id="nowCoverBox"');
  const progressIndex = indexSource.indexOf('id="progress"');
  const previousIndex = indexSource.indexOf('id="btnPrev"');
  const playIndex = indexSource.indexOf('id="btnPlay"');
  const nextIndex = indexSource.indexOf('id="btnNext"');
  assert.ok(indexCoverIndex >= 0 && progressIndex > indexCoverIndex);
  assert.ok(previousIndex > progressIndex && playIndex > previousIndex && nextIndex > playIndex);
  assert.match(styleSource, /home-layout-simple #btnRewind10/);
  assert.match(styleSource, /home-layout-simple #btnForward10/);
  assert.match(styleSource, /home-layout-simple \.homeControls > \.controls:has\(#btnFav\)/);
});

test("YouTube shared mini-player remains a visible 16:9 official iframe during playback on other app tabs", () => {
  assert.match(indexSource, /id="youtubeMiniPlayer" class="youtubeMiniPlayer" hidden/);
  assert.match(indexSource, /id="youtubePlayerInline" class="youtubePlayerInline"/);
  assert.match(styleSource, /\.youtubePlayerInline,\s*\.youtubeMiniPlayerMount\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/);
  const helperStart = youtubeSource.indexOf("  function shouldShowYoutubeMiniPlayer(");
  const helperEnd = youtubeSource.indexOf("\n  function updateYoutubeMiniPlayer(", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart, "mini-player visibility policy must exist");
  const sandbox = {};
  vm.runInNewContext(youtubeSource.slice(helperStart, helperEnd) +
    "\nthis.shouldShowYoutubeMiniPlayer = shouldShowYoutubeMiniPlayer;", sandbox);
  assert.equal(sandbox.shouldShowYoutubeMiniPlayer(true, true, true, false), true);
  assert.equal(sandbox.shouldShowYoutubeMiniPlayer(false, true, true, false), false);
  assert.equal(sandbox.shouldShowYoutubeMiniPlayer(true, false, true, false), false);
  assert.equal(sandbox.shouldShowYoutubeMiniPlayer(true, true, false, false), false);
  assert.equal(sandbox.shouldShowYoutubeMiniPlayer(true, true, true, true), false);
  assert.doesNotMatch(youtubeSource, /YouTube画面を離れたため、自動的に一時停止しました/);
  assert.doesNotMatch(youtubeSource, /pauseYoutubeForBackground\("tab"\)/);
  assert.match(indexSource, /id="youtubeMiniPlayerMount" class="youtubeMiniPlayerMount">[\s\S]*id="youtubePlayer"/);
  assert.match(youtubeSource, /miniPlayer\.classList\.toggle\("youtubeMiniPlayerInlineMode", showInlinePlayer\)/);
  assert.match(youtubeSource, /miniPlayer\.style\.position = "absolute"[\s\S]*bounds\.left \+ window\.scrollX[\s\S]*bounds\.top \+ window\.scrollY/);
  assert.doesNotMatch(youtubeSource, /getIframe\?\.\(\)[\s\S]*appendChild\(iframe\)/);
  assert.match(youtubeSource, /youtubeMiniPlayerPosition = \{ left, top \}/);
  assert.match(youtubeSource, /window\.addEventListener\("pointermove", moveWithPointer/);
  assert.match(styleSource, /\.youtubeMiniPlayer\.youtubeMiniPlayerInlineMode\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*none;/);
  assert.match(youtubeSource, /function isYoutubePlaybackContextActive\(\)\s*\{\s*return document\.visibilityState === "visible";/);
  assert.match(uiSource, /window\.__musicPlayerUpdateYoutubeMiniPlayer\?\.\(\)/);
  assert.doesNotMatch(uiSource, /updateCoverPlacement|coverFloatingHost|nowCoverPlaceholder/);
  assert.match(youtubeSource, /audioMiniPlayer\.hidden = false/);
  assert.match(youtubeSource, /el\.miniTimeNow\.textContent = isLive[\s\S]*el\.miniProgress\.value = String\(miniProgress\)/);
  assert.match(youtubeSource, /window\.__musicPlayerSeekYoutubeProgress = percentage =>/);
  assert.match(uiSource, /window\.__musicPlayerSeekYoutubeProgress\?\.\(value\)/);
  assert.match(styleSource, /\.miniPlayer\[hidden\]\s*\{\s*display:\s*none !important;/);
  assert.match(styleSource, /\.youtubeMiniPlayerMount #youtubePlayer\s*\{[^}]*width:\s*100%;[^}]*height:\s*100%;/);
});

test("YouTube mini-player resize keeps the official minimum size and fixed 16:9 ratio", () => {
  const constantsStart = youtubeSource.indexOf("  const YOUTUBE_MINI_PLAYER_MIN_WIDTH");
  const helperStart = youtubeSource.indexOf("  function clampYoutubeMiniPlayerWidth(");
  const helperEnd = youtubeSource.indexOf("\n  function updateYoutubeMiniPlayer(", helperStart);
  assert.ok(constantsStart >= 0 && helperStart > constantsStart && helperEnd > helperStart,
    "mini-player width constants and clamp must exist");
  const sandbox = { window: { innerWidth: 1024 } };
  vm.runInNewContext(youtubeSource.slice(constantsStart, helperEnd) +
    "\nthis.clampYoutubeMiniPlayerWidth = clampYoutubeMiniPlayerWidth;" +
    "\nthis.calculateYoutubeMiniPlayerResizeWidth = calculateYoutubeMiniPlayerResizeWidth;" +
    "\nthis.getYoutubeMiniPlayerResizeGeometry = getYoutubeMiniPlayerResizeGeometry;", sandbox);
  assert.equal(sandbox.clampYoutubeMiniPlayerWidth(200), 358);
  assert.equal(sandbox.clampYoutubeMiniPlayerWidth(900), 720);
  assert.equal(sandbox.clampYoutubeMiniPlayerWidth(600, 500), 476);
  assert.equal(sandbox.clampYoutubeMiniPlayerWidth(300, 320), 358);
  assert.equal(sandbox.calculateYoutubeMiniPlayerResizeWidth(358, 100, 100, 80, 80), 398);
  const resized = sandbox.getYoutubeMiniPlayerResizeGeometry(
    { width: 358, height: 231, right: 900, bottom: 700 },
    400,
    1024
  );
  assert.equal(resized.width, 400);
  assert.equal(resized.left, 500);
  assert.equal(resized.top, 445);
  assert.equal(Math.round(resized.top + resized.height), 700);
  assert.match(styleSource, /\.youtubeMiniPlayerMount\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/);
  assert.match(styleSource, /\.youtubeMiniPlayer\s*\{[^}]*min-width:\s*358px/);
  assert.match(indexSource, /id="youtubeMiniPlayerDrag"[^>]*>移動<\/button>/);
  assert.ok(indexSource.indexOf('id="youtubeMiniPlayerResize"') < indexSource.indexOf('id="youtubeMiniPlayerDrag"'),
    "resize arrow should be at the top-left, before the move control");
  assert.ok(indexSource.indexOf('class="youtubeMiniPlayerResizeRow"') < indexSource.indexOf('id="youtubeMiniPlayerMount"'),
    "mini-player controls should be above the video");
  assert.match(indexSource, /id="youtubeMiniPlayerResize"[^>]*>↖<\/button>/);
  assert.match(indexSource, /矢印キーで左上方向にサイズ変更/);
  assert.match(styleSource, /\.youtubeMiniPlayer\.youtubeMiniPlayerInlineMode\s*\{[^}]*z-index:\s*999;/);
  assert.match(styleSource, /\.youtubeMiniPlayer\s*\{[^}]*grid-template-rows:\s*28px auto/);
  assert.match(indexSource, /id="youtubeMiniPlayerResize"[^>]*aria-label="YouTubeミニプレイヤーのサイズを変更"/);
  assert.match(youtubeSource, /resizeHandle\.addEventListener\("pointerdown"/);
  assert.match(youtubeSource, /resizeHandle\.addEventListener\("keydown"/);
  assert.match(youtubeSource, /calculateYoutubeMiniPlayerResizeWidth\(/);
  assert.match(youtubeSource, /getYoutubeMiniPlayerResizeGeometry\(/);
});


test("PCM regression workflow covers main pushes and style-only pull requests", () => {
  assert.match(workflowSource, /push:\s*\n\s+branches:\s*\n\s+- main/);
  assert.match(workflowSource, /pull_request:[\s\S]*?paths:[\s\S]*?- "style\.css"/);
  assert.doesNotMatch(workflowSource, /main15\/pcm-worker-protocol-hardening/);
});

test("Android installed PWA uses app-colored system bars and maskable launcher icons", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const themeColorMeta = indexSource.match(/<meta name="theme-color" content="([^"]+)">/);
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.background_color, "#121212");
  assert.equal(manifest.theme_color, "#121212");
  assert.ok(themeColorMeta, "index.html declares the PWA theme color");
  assert.equal(themeColorMeta[1], manifest.theme_color);
  assert.match(indexSource, /viewport-fit=cover/);
  assert.equal(manifest.icons.length, 2);
  for (const icon of manifest.icons) {
    assert.equal(icon.purpose, "any maskable");
    assert.match(icon.src, /^\.\/icon-(192|512)\.png$/);
    assert.match(icon.sizes, /^(192|512)x\1$/);
  }
});

test("ZIP size thresholds warn and allow explicit continuation instead of rejecting", () => {
  assert.ok(librarySource.includes("oversizedZipFiles = zipFiles.filter"));
  assert.ok(librarySource.includes("window.confirm(message)"));
  assert.ok(librarySource.includes("今回の読み込みを続行しますか"));
  assert.ok(!librarySource.includes("ZIPが大きすぎるため読み込みを停止しました"));
});

test("permanently disposed additional output runtimes disconnect every audio stage", () => {
  const start = outputSource.indexOf("function disposeAdditionalOutputRuntime(");
  const end = outputSource.indexOf("\n  function disconnectAdditionalOutputRuntime", start);
  assert.ok(start >= 0 && end > start);
  const helperSource = outputSource.slice(start, end);
  const makeNode = () => ({
    disconnected: false,
    disconnect() { this.disconnected = true; }
  });
  const speakerBusNode = { disconnected: false, disconnect() { this.disconnected = true; } };
  const audio = {
    paused: false,
    srcObject: {},
    removed: false,
    pause() { this.paused = true; },
    remove() { this.removed = true; }
  };
  const runtime = {
    audio,
    connected: true,
    splitter: makeNode(),
    leftGain: makeNode(),
    rightGain: makeNode(),
    merger: makeNode(),
    limiterNode: makeNode(),
    truePeakLimiterNode: makeNode(),
    delayNode: makeNode()
  };
  const sandbox = { speakerBusNode, releaseTruePeakLimiterNode() {} };
  vm.runInNewContext(helperSource + "\nthis.disposeRuntime = disposeAdditionalOutputRuntime;", sandbox);
  sandbox.disposeRuntime(runtime);
  assert.equal(speakerBusNode.disconnected, true);
  for (const node of [runtime.splitter, runtime.leftGain, runtime.rightGain, runtime.merger, runtime.limiterNode, runtime.truePeakLimiterNode, runtime.delayNode]) {
    assert.equal(node.disconnected, true);
  }
  assert.equal(runtime.connected, false);
  assert.equal(audio.paused, true);
  assert.equal(audio.srcObject, null);
  assert.equal(audio.removed, true);
});

test("additional speaker route graph applies compression before optional delay", () => {
  const start = outputSource.indexOf("function applyAdditionalOutputRouteGraph(");
  const end = outputSource.indexOf("\n  function applyAllSpeakerDelayNodes", start);
  assert.ok(start >= 0 && end > start);
  const helperSource = outputSource.slice(start, end);
  const makeNode = name => ({
    name,
    connections: new Set(),
    connect(target) { this.connections.add(target); },
    disconnect(target) { if (target) this.connections.delete(target); else this.connections.clear(); }
  });
  const merger = makeNode("merger");
  const limiterNode = makeNode("limiter");
  const delayNode = makeNode("delay");
  const destination = makeNode("destination");
  const truePeakLimiterNode = makeNode("truePeak");
  const runtime = { merger, limiterNode, truePeakLimiterNode, delayNode, destination };
  const sandbox = {
    state: { clippingProtection: true },
    getEffectiveSpeakerDelay: value => value,
    connectTruePeakLimiterInput(source, node) { source.connect(node); },
    connectTruePeakLimiterOutput(node, destination) { node.connect(destination); },
    disconnectTruePeakLimiterInput(source, node) { source.disconnect(node); },
    disconnectTruePeakLimiterOutput(node, destination) { node.disconnect(destination); }
  };
  vm.runInNewContext(helperSource + "\nthis.applyRouteGraph = applyAdditionalOutputRouteGraph;", sandbox);
  sandbox.applyRouteGraph(runtime, 0);
  assert.equal(merger.connections.has(limiterNode), true);
  assert.equal(limiterNode.connections.has(truePeakLimiterNode), true);
  assert.equal(truePeakLimiterNode.connections.has(destination), true);
  assert.equal(limiterNode.connections.has(delayNode), false);
  sandbox.applyRouteGraph(runtime, 25);
  assert.equal(merger.connections.has(limiterNode), true);
  assert.equal(limiterNode.connections.has(truePeakLimiterNode), true);
  assert.equal(truePeakLimiterNode.connections.has(delayNode), true);
  assert.equal(delayNode.connections.has(destination), true);
  sandbox.state.clippingProtection = false;
  sandbox.applyRouteGraph(runtime, 0);
  assert.equal(merger.connections.has(limiterNode), false);
  assert.equal(merger.connections.has(truePeakLimiterNode), true);
  assert.equal(truePeakLimiterNode.connections.has(destination), true);
  assert.equal(limiterNode.connections.has(delayNode), false);
});

test("additional speaker routes use the same optional peak compression stage", () => {
  assert.match(outputSource, /const routeLimiterNode = audioCtx\.createDynamicsCompressor\(\)/);
  assert.match(outputSource, /limiterNode: routeLimiterNode/);
  assert.match(outputSource, /function applyAdditionalOutputRouteGraph\([\s\S]*?runtime\.merger\.connect\(runtime\.limiterNode\)[\s\S]*?connectTruePeakLimiterInput\(runtime\.limiterNode, runtime\.truePeakLimiterNode\)[\s\S]*?connectTruePeakLimiterOutput\(runtime\.truePeakLimiterNode, target\)/);
  assert.match(outputSource, /for \(const route of state\.outputRoutes \|\| \[\]\)[\s\S]*?applyAdditionalOutputRouteGraph\(runtime, route\.delayMs\)/);
});

test("JSZip CDN asset uses the verified v3.10.1 SRI hash when ZIP import is requested", () => {
  assert.equal(indexSource.includes("cdnjs.cloudflare.com/ajax/libs/jszip"), false);
  assert.ok(librarySource.includes('script.src = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js"'));
  assert.ok(librarySource.includes('script.integrity = "sha256-rMfkFFWoB2W1/Zx+4bgHim0WC7vKRVrq6FTeZclH1Z4="'));
  assert.ok(librarySource.includes('script.crossOrigin = "anonymous"'));
});

test("BUILD_COMMIT_ID is explicitly defined as the implementation commit", () => {
  assert.match(indexSource, /BUILD_COMMIT_ID identifies the implementation commit, not the later PR merge commit/);
  assert.match(indexSource, /const BUILD_COMMIT_ID = "[0-9a-f]{40}"/);
});

test("Build implementation commit and main source base commit are reported", () => {
  const implementationId = indexSource.match(/const BUILD_COMMIT_ID = "([0-9a-f]{40})"/)?.[1];
  const sourceBaseId = indexSource.match(/const BUILD_SOURCE_BASE_COMMIT_ID = "([0-9a-f]{40})"/)?.[1];
  assert.ok(implementationId);
  assert.ok(sourceBaseId);
  assert.match(implementationId, /^[0-9a-f]{40}$/);
  assert.match(sourceBaseId, /^[0-9a-f]{40}$/);
  assert.match(indexSource, /Build commit: " \+ BUILD_COMMIT_ID/);
  assert.match(indexSource, /Source base: " \+ BUILD_SOURCE_BASE_COMMIT_ID/);
  assert.match(indexSource, /previousBuildId !== BUILD_SOURCE_BASE_COMMIT_ID/);
});

test("clipping protection uses a concise audio-clipping prevention label", () => {
  assert.match(indexSource, /<strong>音割れ防止<\/strong>/);
  assert.match(outputSource, /el\.btnClippingProtection\.checked = !!state\.clippingProtection/);
});

test("settings ON/OFF controls use the same right-side switch layout", () => {
  const checkboxIds = [
    "btnCrossfade", "btnSilenceSkip", "resumePosition", "btnClippingProtection",
    "btnMicMonitor", "autoDelayEnabled", "multipleOutputToggle", "normalizeTrackVolume",
    "integratedLufsEnabled", "truePeakLimiterEnabled", "visualizerLowPerformance",
    "visualizerShowFps", "visualizerShowLoad"
  ];
  for (const id of checkboxIds) {
    const inputIndex = indexSource.indexOf(`id="${id}"`);
    const labelStart = indexSource.lastIndexOf('<label class="settingCheckRow settingToggleRow', inputIndex);
    const labelEnd = indexSource.indexOf("</label>", inputIndex);
    assert.ok(labelStart >= 0 && labelEnd > inputIndex, `${id} must be inside a toggle row`);
    const row = indexSource.slice(labelStart, labelEnd);
    assert.ok(row.indexOf("<span") < row.indexOf(`id="${id}"`), `${id} label must precede its control`);
    assert.match(row, new RegExp(`id="${id}"[^>]*role="switch"`));
  }
  assert.match(outputSource, /className = "settingCheckRow settingToggleRow additionalOutputSpeakerNameRow"/);
  assert.match(outputSource, /const mainToggle = document\.createElement\("input"\)/);
  assert.match(outputSource, /const toggle = document\.createElement\("input"\)/);
  assert.match(uiSource, /toast\(state\.crossfade\s*\?\s*"曲の切り替え時にフェードを適用します。"\s*:\s*"クロスフェードをOFFにしました"\)/);
});

test("YouTube playback control reflects the selected video's actual play state", () => {
  const start = youtubeSource.indexOf("  const originalUpdatePlayPauseUI = updatePlayPauseUI;");
  const end = youtubeSource.indexOf("\n  const originalPrevTrack = prevTrack;", start);
  assert.ok(start >= 0 && end > start, "YouTube playback-state override must exist");
  const source = youtubeSource.slice(start, end);

  const makeButton = () => ({
    textContent: "",
    active: null,
    classList: { toggle(name, value) { if (name === "playing") this.active = value; } }
  });
  const buttons = { btnPlay: makeButton(), miniPlay: makeButton() };
  let loadedVideoId = "previous-video";
  const sandbox = {
    updatePlayPauseUI() {},
    currentYoutubeItem: { id: "selected-video" },
    state: { currentSong: { mediaType: "youtube", youtubeId: "selected-video", name: "yt:selected-video" } },
    isYoutubeSong(song) { return song?.mediaType === "youtube"; },
    window: { YT: { PlayerState: { PLAYING: 1 } } },
    youtubePlayer: {
      getVideoData() { return { video_id: loadedVideoId }; },
      getPlayerState() { return 1; }
    },
    el: buttons,
    updateYoutubeMiniPlayer() {},
    updateYoutubePlaybackControls() {},
    navigator: { mediaSession: {} },
    document: { getElementById() { return null; } }
  };
  vm.runInNewContext(source + "\nthis.syncPlayPauseUI = updatePlayPauseUI;", sandbox);

  sandbox.syncPlayPauseUI();
  assert.equal(buttons.btnPlay.textContent, "▶ 再生");
  assert.equal(sandbox.navigator.mediaSession.playbackState, "paused");

  loadedVideoId = "selected-video";
  sandbox.syncPlayPauseUI();
  assert.equal(buttons.btnPlay.textContent, "❚❚ 一時停止");
  assert.equal(sandbox.navigator.mediaSession.playbackState, "playing");
});

test("playback quick check records an audio diagnostic snapshot without reporting an error", () => {
  assert.match(indexSource, /id="mpDiagnosticsQuickCheck"/);
  assert.match(indexSource, /captureAudioDiagnostics\(\);/);
  assert.match(indexSource, /function captureAudioDiagnostics\(\)/);
  assert.match(indexSource, /audioDiagnostics: compact/);
  assert.match(indexSource, /再生チェック・音声診断を記録/);
  assert.match(indexSource, /manual-snapshot/);
});

test("network probe failures are not classified as confirmed offline", () => {
  assert.match(uiSource, /uncertain: "接続確認できず"/);
  assert.match(uiSource, /reachable \? "online" : "uncertain"/);
  assert.match(uiSource, /navigator\.onLine === false/);
  assert.match(uiSource, /navigator\.onLine === true/);
  assert.match(uiSource, /else renderNetworkStatus\("uncertain"\)/);
  assert.doesNotMatch(styleSource, /\.networkStatus\.isOffline\s*\{\s*color:\s*var\(--accent\)/);
  assert.match(styleSource, /\.networkStatus\.isOffline\s*\{\s*color:\s*var\(--danger\)/);
  assert.match(styleSource, /networkStatus\.isUncertain/);
});

test("manual audio diagnostics emit baseline and changed fields instead of full unchanged dumps", () => {
  assert.match(indexSource, /AUDIO_DIAGNOSTIC_BASELINE_KEY/);
  assert.match(indexSource, /function flattenAudioDiagnostic/);
  assert.match(indexSource, /function compactAudioDiagnostic/);
  assert.match(indexSource, /function shortenAudioDiagnosticKey/);
  assert.equal(indexSource.split("function shortenAudioDiagnosticKey(").length - 1, 1, "diagnostic key shortener must have one canonical definition");
  assert.ok(indexSource.includes("result[shortenAudioDiagnosticKey(key)]"));
  assert.match(indexSource, /changed\[shortenAudioDiagnosticKey\(key\)\]/);
  assert.match(indexSource, /status\[shortenAudioDiagnosticKey\(key\)\]/);
  assert.match(indexSource, /poc=physicalOutputCount/);
  assert.match(indexSource, /mode: previous \? "delta" : "baseline"/);
  assert.match(indexSource, /omittedUnchangedCount/);
  assert.match(indexSource, /const priorityKeys = keys\.filter\(key => AUDIO_DIAGNOSTIC_ALWAYS_PATH\.test\(key\)\)/);
  assert.match(indexSource, /priorityKeys\.slice\(0, 64\)/);
  assert.match(indexSource, /selectedKeys\.forEach\(key =>/);
  assert.match(indexSource, /omittedFieldCount/);
  assert.match(indexSource, /DIAGNOSTIC_REPORT_MAX_CHARS = 10000/);
  assert.match(indexSource, /entries\.slice\(-3\)/);
  assert.match(indexSource, /stackLines\.slice\(0, 4\)/);
  assert.match(indexSource, /changed/);
  assert.match(indexSource, /deviceId|deviceName|label|url|filename|title|songName|trackName|stack/);
  assert.match(indexSource, /要点形式/);
  assert.doesNotMatch(indexSource, /AudioSignal: " \+ JSON\.stringify\(audioSignalDiagnostics\)/);
});


test("playback statistics and output latency diagnostics distinguish API estimates and unavailable values", () => {
  assert.ok(outputSource.includes("audioPlaybackStats: { status: \"unavailable\" }"));
  assert.ok(outputSource.includes("status: apiCapabilities.audioPlaybackStats ? \"unavailable\" : \"unsupported\""));
  assert.ok(outputSource.includes("totalDurationMs:"));
  assert.ok(outputSource.includes("avgLatencyMs:"));
  assert.ok(outputSource.includes("minLatencyMs:"));
  assert.ok(outputSource.includes("maxLatencyMs:"));
  assert.ok(outputSource.includes("outputLatencyStatus"));
  assert.ok(outputSource.includes("outputTimestampStatus"));
  assert.ok(outputSource.includes("apiEstimatedLatencyMs"));
  assert.ok(outputSource.includes("estimatedTotalMs"));
  assert.ok(outputSource.includes("if (value == null) return null;"));
  assert.ok(indexSource.includes("apiEstimatedLatencyMs"));
  assert.ok(indexSource.includes("priorityKeys"));
});

test("audio diagnostics include final signal, media state, and main output route", () => {
  assert.match(audioSource, /__musicPlayerGetAudioSignalDiagnostics/);
  assert.match(audioSource, /postLimiterSignal/);
  assert.match(audioSource, /signalDetected/);
  assert.match(indexSource, /現在状態（重要項目）/);
  assert.match(indexSource, /summarizeLiveAudioDiagnostics/);
  assert.match(outputSource, /mainOutput: \{/);
  assert.match(outputSource, /directGain:/);
  assert.match(outputSource, /MediaStreamDestination bridge/);
});

test("audio diagnostics expose local underrun, compressor, and additional-route metrics", () => {
  assert.match(engineSource, /__musicPlayerPcmUnderrunDiagnostics/);
  assert.match(outputSource, /limiterReductionDb:/);
  assert.match(outputSource, /pcmUnderrun:/);
  assert.match(outputSource, /additionalOutputRoutes:/);
});

test("PCM queue diagnostics publish an empty snapshot after scheduler terminal transitions", () => {
  const schedulerStart = engineSource.indexOf("class PcmOutputScheduler");
  const schedulerSource = engineSource.slice(schedulerStart);
  for (const method of ["finish", "fail", "stop"]) {
    const start = schedulerSource.indexOf(`  ${method}(`);
    assert.notEqual(start, -1, `${method} method exists`);
    const end = schedulerSource.indexOf("\n  }", start);
    assert.notEqual(end, -1, `${method} method closes`);
    assert.match(schedulerSource.slice(start, end), /this\.publishQueueDiagnostics\(\)/);
  }
  assert.match(schedulerSource, /const availableFrames = ring\s*\?/);
});

test("audio diagnostics expose optional queue, playback, sink, and route calibration metrics", () => {
  assert.match(engineSource, /publishQueueDiagnostics\(\)/);
  assert.match(engineSource, /__musicPlayerPcmQueueDiagnostics/);
  assert.match(outputSource, /audioPlaybackStats:/);
  assert.match(outputSource, /sinkChanges:/);
  assert.match(outputSource, /routeSyncMeasurements:/);
  assert.match(outputSource, /lastRouteMeasurements/);
  assert.match(outputSource, /setOutputSinkId\(media, route\.deviceId, "additional-route-media-element"\)/);
  assert.match(audioSource, /addEventListener\("sinkchange"/);
});

test("mini-player progress fill and thumb share one visual position", () => {
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  const manifestSource = fs.readFileSync(path.join(root, "manifest.json"), "utf8");
  assert.ok(styleSource.includes('.miniProgressWrap input[type="range"] {'));
  assert.ok(styleSource.includes("-webkit-appearance: none;"));
  assert.ok(styleSource.includes("appearance: none;"));
  assert.ok(styleSource.includes(".miniProgressWrap::after"));
  assert.ok(styleSource.includes("width: 100%;"));
  assert.ok(styleSource.includes("var(--mini-progress-percent)"));
  assert.ok(styleSource.includes("left: clamp(1.5px, var(--mini-progress-percent), calc(100% - 1.5px));"));
  assert.ok(styleSource.includes(".miniProgressThumb"));
  assert.ok(indexSource.includes('<span class="miniProgressThumb" aria-hidden="true"></span>'));
  assert.ok(uiSource.includes("wrap.style.setProperty(\"--mini-progress-percent\""));
  assert.ok(uiSource.includes("const thumbSize = wrap.classList.contains(\"is-scrubbing\") ? 6 : 3;"));
  assert.ok(!uiSource.includes("(progress / 100) * Math.max(0, width - thumbSize)"));
  assert.ok(uiSource.includes('style.setProperty("--mini-progress-percent"'));
  assert.ok(uiSource.includes('style.setProperty("--mini-progress-size"'));
  assert.ok(styleSource.includes("::-webkit-slider-runnable-track"));
  assert.ok(styleSource.includes("::-moz-range-track"));
  assert.match(styleSource, /\.miniProgressWrap input\[type="range"\]::-webkit-slider-thumb\s*\{[^}]*background:\s*transparent;/);
  assert.match(styleSource, /\.miniProgressWrap input\[type="range"\]::-moz-range-thumb\s*\{[^}]*background:\s*transparent;/);
  assert.ok(indexSource.includes(`<title>Music Player ${appVersion}</title>`));
  assert.ok(indexSource.includes(`const APP_VERSION = "${appVersion}";`));
  assert.ok(indexSource.includes(`const BUILD_REVISION = ${buildRevision}`));
  assert.doesNotMatch(indexSource, /temporary-load-dummy|showTemporaryLoadError|一時確認用のダミーエラー/);
  // The artwork placeholder and application diagnostics share the same BR.
  assert.match(indexSource, /\.fileLoadProgress\s*\{[^}]*position:\s*fixed/);
  assert.match(indexSource, /\.fileLoadProgress\s*\{[^}]*pointer-events:\s*none/);
  assert.doesNotMatch(indexSource, /\.fileLoadProgress\s*\{[^}]*inset:\s*0/);
  assert.match(indexSource, /right:max\(10px,env\(safe-area-inset-right,0px\)\)/);
  assert.ok(librarySource.includes("miniPlayerEl?.getBoundingClientRect().top"));
  assert.ok(librarySource.includes("new ResizeObserver(syncProgressPosition)"));
  assert.ok(indexSource.includes(`window.__musicPlayerBuildRevision = BUILD_REVISION;`));
  assert.match(audioSource, /no image #\$\{window\.__musicPlayerBuildRevision \?\? "\?"\}/);
  assert.ok(manifestSource.includes(`Music Player ${appVersion}`));
  assert.ok(serviceWorkerSource.includes(`music-player-app-v${releaseTag}`));
  assert.ok(indexSource.includes(releaseTag));
  assert.ok(controllerSource.includes(releaseTag));
  assert.ok(rootServiceWorkerSource.includes(releaseTag));
  assert.match(styleSource, /@media \(max-width: 700px\)[\s\S]*?\.settingsTools:first-child \.settingsToolRow \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  assert.doesNotMatch(styleSource, /@media \(max-width: 420px\)[\s\S]*?settingsDataTools \.settingsTools:first-child \.settingsToolRow \{\s*grid-template-columns: repeat\(2/);
});

test("video tracks display the active playback element in the cover and restore still artwork for audio tracks", () => {
  const artworkStart = audioSource.indexOf("function updateArtwork(song)");
  const artworkEnd = audioSource.indexOf("async function clearAllTracksFromDB()", artworkStart);
  assert.ok(artworkStart >= 0 && artworkEnd > artworkStart);
  const artworkSource = audioSource.slice(artworkStart, artworkEnd);
  assert.match(artworkSource, /song\?\.mediaType === "video"/);
  assert.match(artworkSource, /el\.nowCoverBox\.insertBefore\(mediaElement/);
  assert.match(artworkSource, /mediaElement\.classList\.add\("coverVideo"\)/);
  assert.match(artworkSource, /mediaElement\.poster = song\.coverUrl/);
  assert.match(artworkSource, /mediaElement\.remove\(\)/);
  assert.match(artworkSource, /el\.nowCoverCanvas\.hidden = false/);
  assert.match(artworkSource, /el\.btnVideoFullscreen\.hidden = true/);
  assert.match(artworkSource, /mediaElement\.requestFullscreen/);
  assert.match(styleSource, /\.coverVideo\s*\{[^}]*object-fit:\s*cover/s);
  assert.match(styleSource, /#nowCoverCanvas\[hidden\]/);
  assert.match(indexSource, /id="nowCoverBox"[\s\S]*?id="nowCoverCanvas"[\s\S]*?id="btnVideoFullscreen"/);
});

test("automatic track advance preserves selected tab without floating cover artwork", () => {
  const endedStart = uiSource.indexOf('audio.addEventListener("ended"');
  const endedEnd = uiSource.indexOf("if (el.progress)", endedStart);
  assert.ok(endedStart >= 0 && endedEnd > endedStart);
  const endedSource = uiSource.slice(endedStart, endedEnd);
  assert.match(endedSource, /advanceEndedTrack\(\)/);
  assert.match(uiSource, /function advanceTrackPreservingNavigation\(\)[\s\S]*?nextTrack\(true\)[\s\S]*?activateNavigationTab\(activeTab\)/);
  assert.doesNotMatch(uiSource, /updateCoverPlacement|coverFloatingHost|nowCoverPlaceholder/);
  assert.doesNotMatch(indexSource, /coverFloatingHost|nowCoverPlaceholder/);
  assert.doesNotMatch(styleSource, /#coverFloatingHost/);
  assert.match(indexSource, /id="homeElements"[\s\S]*?id="nowCoverBox"[\s\S]*?id="nowCoverCanvas"/);
});

test("song library starts with collapsed artist buttons and expands one artist at a time", () => {
  assert.ok(librarySource.includes('let expandedSongArtistName = null'));
  assert.ok(librarySource.includes('heading.type = "button"'));
  assert.ok(librarySource.includes('heading.className = "songArtistGroupHeader"'));
  assert.ok(librarySource.includes('heading.setAttribute("aria-expanded", String(isExpanded))'));
  assert.ok(librarySource.includes('heading.setAttribute("aria-controls"'));
  assert.ok(librarySource.includes('groupList.hidden = !isExpanded'));
  assert.ok(librarySource.includes('expandedSongArtistName === artist ? null : artist'));
  assert.ok(librarySource.includes('section.querySelector(".songArtistGroupList")'));
  assert.ok(librarySource.includes('list.hidden = !open'));
  assert.ok(librarySource.includes('ordered => reorderSongsByVisibleOrder(ordered)'));
  assert.ok(librarySource.includes('a.localeCompare(b, "ja", { numeric: true, sensitivity: "base" })'));
  assert.ok(styleSource.includes(".songArtistGroupHeader"));
  assert.ok(styleSource.includes(".songArtistGroupHeaderRight"));
  assert.ok(styleSource.includes(".songArtistGroupList[hidden]"));
  assert.match(styleSource, /\.songArtistGroupList\[hidden\]\s*\{\s*display:\s*none !important;/);
});

test("home and mini-player seek bars synchronize in both directions", () => {
  assert.ok(uiSource.includes("const syncProgressBars = (value, source = null) =>"));
  assert.ok(uiSource.includes('syncProgressBars(value, "main")'));
  assert.ok(uiSource.includes('syncProgressBars(miniProgressValue, "mini")'));
  assert.ok(uiSource.includes("syncProgressBars((cur / dur) * 100)"));
  assert.ok(uiSource.includes("syncProgressBars(progress)"));
});

test("top song title keeps a stable CSS font size and uses marquee without auto fitting", () => {
  assert.match(audioSource, /function updateTitleTextAndScroll\(element, text\)/);
  assert.match(audioSource, /const overflow = element\.scrollWidth - container\.clientWidth/);
  assert.match(audioSource, /element\.classList\.add\("scrolling"\)/);
  assert.match(audioSource, /new ResizeObserver\(refitNowTitle\)/);
  assert.doesNotMatch(audioSource, /fitBaseFontSize|minFontSize|baseFontSize/);
  assert.match(styleSource, /#nowTitle\s*\{[^}]*font-size:\s*1\.15rem;/);
});

test("mini-player progress bar and thumb enlarge only while the pointer is held", () => {
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  assert.match(styleSource, /\.miniProgressWrap\s*\{[^}]*height:\s*3px;[^}]*margin-top:\s*4px;/);
  assert.match(styleSource, /\.miniProgressWrap input\[type="range"\]\s*\{[^}]*height:\s*20px;/);
  assert.match(styleSource, /\.miniInner\s*\{[^}]*padding:\s*8px max\(6px, env\(safe-area-inset-left\)\) 10px max\(6px, env\(safe-area-inset-right\)\);/);
  assert.ok(styleSource.includes("--mini-progress-size: 3px;"));
  assert.ok(styleSource.includes(".miniProgressWrap.is-scrubbing {"));
  assert.ok(styleSource.includes("--mini-progress-size: 6px;"));
  assert.ok(styleSource.includes("--mini-progress-percent"));
  assert.ok(styleSource.includes("transition: width 140ms ease, height 140ms ease;"));
  assert.doesNotMatch(styleSource, /--mini-progress\s+\d+ms/);
  assert.ok(styleSource.includes(".miniProgressWrap.is-scrubbing .miniProgressThumb"));
  assert.ok(styleSource.includes("transition: none !important;"));
  assert.ok(styleSource.includes("@media (prefers-reduced-motion: reduce)"));
  assert.ok(uiSource.includes('miniProgressWrap?.classList.add("is-scrubbing")'));
  assert.ok(uiSource.includes('miniProgressWrap?.classList.remove("is-scrubbing")'));
  assert.ok(uiSource.includes('window.addEventListener("pointerup", finishMiniProgressScrub, true)'));
  assert.ok(uiSource.includes('window.addEventListener("pointercancel", finishMiniProgressScrub, true)'));
  assert.ok(uiSource.includes('el.miniProgress.addEventListener("lostpointercapture", finishMiniProgressScrub)'));
  assert.ok(uiSource.includes('document.visibilityState !== "visible"'));
  assert.ok(uiSource.includes("miniProgressPendingValue = miniProgressValue"));
  assert.ok(uiSource.includes("miniProgressSeekFrame = requestAnimationFrame"));
  assert.ok(uiSource.includes("cancelAnimationFrame(miniProgressSeekFrame)"));
  assert.ok(uiSource.includes("flushMiniProgressSeek();"));
  assert.ok(uiSource.includes("audio.currentTime = (value / 100) * duration"));
});

test("diagnostic history is grouped under settings history and records the BR from the error occurrence", () => {
  const historyStart = uiSource.indexOf("history: {");
  const otherStart = uiSource.indexOf("other: {", historyStart);
  const otherEnd = uiSource.indexOf("\n    }\n  };", otherStart);
  assert.ok(historyStart >= 0 && otherStart > historyStart);
  assert.ok(otherEnd > otherStart);
  const historySource = uiSource.slice(historyStart, otherStart);
  const otherSource = uiSource.slice(otherStart, otherEnd);
  assert.ok(historySource.includes('["diagnosticsSection", "📋", "診断情報の履歴"'));
  assert.equal(otherSource.includes('["diagnosticsSection"'), false);
  assert.ok(indexSource.includes("revision: BUILD_REVISION"));
  assert.ok(indexSource.includes('codeNode.textContent = entry.code + " ／ エラー発生時BR: " + entry.revision;'));
  assert.ok(indexSource.includes('"エラー発生時BR: " + (entry.revision ?? "不明")'));
  assert.ok(indexSource.includes('"Version: " + APP_VERSION + " / BR: " + BUILD_REVISION'));
});

test("accent colour is persisted and applied through shared theme tokens", () => {
  const storageSource = fs.readFileSync(path.join(root, "js/3. storage.js"), "utf8");
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  assert.ok(storageSource.includes('accentColor: "mp_accent_color_v1"'));
  assert.ok(stateSource.includes('accentColor: loadStr(STORAGE.accentColor, "#35D977")'));
  assert.ok(audioSource.includes('localStorage.setItem(STORAGE.accentColor, state.accentColor || "#35D977")'));
  assert.ok(audioSource.includes('document.body.style.setProperty("--accent", safeAccent)'));
  assert.ok(audioSource.includes('STORAGE.accentColor,'));
  assert.ok(indexSource.includes('id="accentColorInput"'));
  assert.ok(indexSource.includes('id="btnResetAccentColor"'));
  assert.ok(styleSource.includes('accent-color: var(--accent)'));
  assert.ok(!styleSource.includes("rgba(53, 217, 119") && !styleSource.includes("rgba(53,217,119"));
  assert.ok(styleSource.includes('var(--accent-contrast, #07120a)'));
});

test("custom theme background is also applied to the sidebar surface", () => {
  assert.ok(indexSource.includes('document.body.style.setProperty("--bg", c2)'));
  assert.ok(audioSource.includes('document.body.style.setProperty("--bg", computedC2)'));
  assert.ok(audioSource.includes('document.body.style.removeProperty("--bg")'));
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  assert.ok(styleSource.includes(".sidebar {"));
  assert.ok(styleSource.includes("background: var(--bg);"));
});

test("settings are displayed inline in the app instead of a centered black layer", () => {
  assert.ok(indexSource.includes('class="settingsBackButton settingsCategoryTitle settingsCategoryBackTitle" id="btnSettingsCategoryBack"'));
  assert.ok(indexSource.includes('class="settingsBackButton settingsCategoryTitle settingsCategoryBackTitle" id="btnMenuCategoryBack"'));
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  assert.ok(indexSource.includes('class="settingsSidebar"'));
  assert.ok(indexSource.includes('class="settingsContent"'));
  assert.ok(indexSource.includes('id="btnCloseSettingsPage"'));
  assert.ok(!styleSource.includes(".settingsCategoryView > div.settingsCategoryTitle { display: none !important; }"));
  assert.ok(styleSource.includes(".settingsCategoryView > .settingsBackButton.settingsCategoryTitle"));
  assert.doesNotMatch(styleSource, /\.sidebar\.settingsPanel/);
  assert.match(styleSource, /\.settingsHome\s*\{[^}]*grid-template-columns:\s*minmax\(205px,\s*250px\)\s+minmax\(0,\s*1fr\)/);
});

test("2D spectrum and stereo peak meters retain their original rainbow colours", () => {
  assert.ok(uiSource.includes("const hue = (i / Math.max(1, bars - 1)) * 280 + 120;"));
  assert.ok(uiSource.includes('ctx.fillStyle = `hsla(${hue}, 85%, 55%, 0.8)`;'));
  assert.ok(uiSource.includes('ctx.fillStyle = `hsla(${hue}, 100%, 75%, 0.25)`;'));
  assert.ok(uiSource.includes('meterGradient.addColorStop(0, "#35D977")'));
  assert.ok(uiSource.includes('meterGradient.addColorStop(0.58, "#d7df28")'));
  assert.ok(uiSource.includes('meterGradient.addColorStop(1, "#ff3b30")'));
  assert.ok(!uiSource.includes('const accentColor = document.body.style.getPropertyValue("--accent")'));
});

test("settings navigation opens each selected section directly and menu profile has a back path", () => {
  assert.ok(uiSource.includes("card.dataset.settingsSection = sectionId"));
  assert.ok(uiSource.includes('card.addEventListener("click", () => openSettingsDetail(sectionId, title))'));
  assert.ok(uiSource.includes("btnSettingsCategoryBack.hidden = true"));
  assert.ok(uiSource.includes('btnMenuCategoryBack.textContent = "← メニュー"'));
  assert.ok(uiSource.includes('activeMenuCategoryTitle = "ユーザー"'));
  const sectionIds = [...uiSource.matchAll(/\["([A-Za-z][A-Za-z0-9]+Section)",\s*"[^"]+",\s*"[^"]+"/g)]
    .map(match => match[1]);
  assert.ok(sectionIds.length >= 14, "all settings sections should remain navigable");
  for (const id of sectionIds) {
    assert.ok(indexSource.includes(`id="${id}"`), `${id} must have a renderable settings section`);
  }
});

test("the menu contains only user and settings actions and reset controls live in settings", () => {
  const menuRenderStart = uiSource.indexOf("if (menuCategoryHome) {", uiSource.indexOf("function renderSettingsStructure()"));
  const menuRenderEnd = uiSource.indexOf("\n  }\n\n  function openUserProfile", menuRenderStart);
  assert.ok(menuRenderStart >= 0 && menuRenderEnd > menuRenderStart);
  const menuRender = uiSource.slice(menuRenderStart, menuRenderEnd);
  assert.ok(menuRender.includes("ユーザー"));
  assert.ok(menuRender.includes("設定"));
  assert.equal((menuRender.match(/menuCategoryHome\.appendChild/g) || []).length, 2);
  assert.ok(indexSource.includes('id="dataManagementSection"'));
  assert.ok(indexSource.includes('id="btnResetSettings"'));
  assert.ok(!indexSource.includes('id="btnSettingsResetSettings"'));
  assert.ok(!indexSource.includes('data-target="settings"'));
  assert.match(uiSource, /function openSettingsFromMenu\(\)[\s\S]*?settingsTabContainer\.style\.display = "block"/);
  assert.doesNotMatch(uiSource, /classList\.add\("open", "settingsPanel"\)/);
  assert.ok(uiSource.includes("プロフィール機能は今後追加予定です。"));
});

test("settings container stays in the app shell and is not moved into the menu drawer", () => {
  const start = uiSource.indexOf("function renderSettingsStructure()");
  const end = uiSource.indexOf("\n  function openUserProfile", start);
  assert.ok(start >= 0 && end > start);
  const renderSource = uiSource.slice(start, end);
  assert.equal(renderSource.includes("sidebarBody.appendChild(el.settingsTabContainer)"), false);
  assert.ok(renderSource.includes("settingsSectionHost.appendChild(section)"));
  assert.match(indexSource, /id="playlistElements"[\s\S]*id="settingsTabContainer"/);
  assert.match(uiSource, /el\.settingsTabContainer\?\.scrollIntoView\(\{ block: "start", behavior: "smooth" \}\)/);
});

test("mobile music data actions stack vertically at narrow widths", () => {
  assert.ok(styleSource.includes(".settingsTools:first-child .settingsToolRow { grid-template-columns: minmax(0, 1fr); }"));
  assert.ok(!styleSource.includes(".settingsDataTools .settingsTools:first-child .settingsToolRow { grid-template-columns: repeat(2, minmax(0, 1fr)); }"));
});

test("settings detail hides the back header", () => {
  const start = uiSource.indexOf("function openSettingsDetail(secId, title)");
  const end = uiSource.indexOf("\n  renderSettingsStructure();", start);
  const detailSource = uiSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(detailSource.includes("btnSettingsCategoryBack.hidden = true"));
  assert.equal(detailSource.includes('btnSettingsCategoryBack.textContent = "← " + activeSettingsCategoryTitle'), false);
});

test("settings keyword search uses the specified custom clear glyph", () => {
  assert.ok(indexSource.includes('id="settingsSearchClear"'));
  assert.ok(indexSource.includes('aria-label="検索文字を消去"'));
  assert.ok(indexSource.includes('hidden>✕</button>'));
  assert.ok(uiSource.includes('settingsSearchClearButton.addEventListener("click"'));
  assert.ok(uiSource.includes('applySettingsSearch("")'));
  assert.ok(styleSource.includes("#settingsSearch::-webkit-search-cancel-button"));
});

test("settings detail uses the category view's back header and returns to the selected list", () => {
  assert.ok(indexSource.includes('class="settingsBackButton settingsCategoryTitle settingsCategoryBackTitle" id="btnSettingsCategoryBack"'));
  assert.ok(!indexSource.includes('id="btnSettingsDetailBack"'));
  assert.ok(!indexSource.includes("settingsDetailOverlay"));
  assert.ok(!indexSource.includes("settingsDetailPanelTitle"));
  assert.ok(indexSource.includes('id="settingsSectionHost"'));
  assert.ok(uiSource.includes('btnSettingsCategoryBack.hidden = true'));
  assert.ok(uiSource.includes("settingsSectionHost.appendChild(section)"));
  assert.ok(uiSource.includes("target.parentElement !== settingsSectionHost"));
  assert.ok(uiSource.includes("if (settingsCategoryTitle) settingsCategoryTitle.hidden = true;"));
  assert.match(uiSource, /settingsCategoryTitle\.hidden = false/);
});

test("settings detail resets to its first screen when leaving settings or opening a menu section", () => {
  const resetStart = uiSource.indexOf("function resetSettingsNavigation()");
  const resetEnd = uiSource.indexOf("\n  function openSettingsDetail", resetStart);
  const openSettingsStart = uiSource.indexOf("function openSettingsFromMenu()");
  const openSettingsEnd = uiSource.indexOf("\n  let activeSettingsDetail", openSettingsStart);
  const navigationStart = uiSource.indexOf("function activateNavigationTab(");
  const navigationEnd = uiSource.indexOf("\n  navigationTabs.forEach", navigationStart);
  assert.ok(resetStart >= 0 && resetEnd > resetStart);
  assert.ok(openSettingsStart >= 0 && openSettingsEnd > openSettingsStart);
  assert.ok(navigationStart >= 0 && navigationEnd > navigationStart);
  assert.match(uiSource.slice(resetStart, resetEnd), /restoreSettingsDetail\(\)/);
  assert.match(uiSource.slice(resetStart, resetEnd), /settingsCategoryHome\.hidden = false/);
  assert.match(uiSource, /function closeSidebar\(\)[\s\S]*?resetSettingsNavigation\(\)/);
  assert.match(uiSource.slice(openSettingsStart, openSettingsEnd), /closeSidebar\(\)[\s\S]*?settingsTabContainer\.style\.display = "block"[\s\S]*?openSettingsDetail\("optionsSection", "再生設定"\)/);
  assert.match(uiSource.slice(navigationStart, navigationEnd), /settingsTabContainer\.style\.display = "none"[\s\S]*?resetSettingsNavigation\(\)/);
});

test("range progress fill follows the value and speaker volume controls are long enough", () => {
  const start = uiSource.indexOf("function updateRangeProgressVisual(");
  const end = uiSource.indexOf("\n  window.__musicPlayerUpdateRangeProgress", start);
  assert.ok(start >= 0 && end > start);
  const sandbox = {};
  vm.runInNewContext(uiSource.slice(start, end) + "\nthis.update = updateRangeProgressVisual;", sandbox);
  const properties = {};
  let vertical = false;
  const range = {
    type: "range", id: "progress", min: "0", max: "100", value: "35",
    classList: { contains() { return vertical; } },
    style: { setProperty(name, value) { properties[name] = value; } }
  };
  sandbox.update(range);
  assert.equal(properties["--range-progress"], "35%");
  range.value = "120";
  sandbox.update(range);
  assert.equal(properties["--range-progress"], "100%");
  range.id = "miniProgress";
  sandbox.update(range);
  assert.equal(properties["--range-progress"], "100%", "mini-player progress keeps its separate thumb-aligned rendering");
  delete properties["--range-progress"];
  vertical = true;
  range.id = "speakerVolume";
  sandbox.update(range);
  assert.equal(properties["--range-progress"], undefined, "vertical sliders do not use horizontal progress fill");
  assert.match(styleSource, /input\[type="range"\]:not\(\.vSlider\):not\(\.channelSlider\)::-webkit-slider-runnable-track[\s\S]*?linear-gradient\(/);
  assert.match(styleSource, /#eqBands \.vTrack\s*\{[^}]*height:\s*clamp\(420px,/);
  assert.match(styleSource, /#eqBands \.vSlider\s*\{[^}]*height:\s*100%/);
  assert.match(styleSource, /\.additionalOutputSpeakerCard \.channelSliderFrame\s*\{[^}]*position:\s*relative[^}]*height:\s*clamp\(180px,\s*32d?vh,\s*260px\)/s);
  assert.match(styleSource, /\.additionalOutputSpeakerCard \.channelRail\s*\{[^}]*top:\s*13px[^}]*bottom:\s*13px[^}]*left:\s*50%[^}]*width:\s*6px/s);
  assert.match(styleSource, /@media \(min-width:\s*521px\)[\s\S]*?\.additionalOutputSpeakerCard \.channelSliderFrame\s*\{[^}]*flex-basis:\s*34px[^}]*width:\s*34px/s);
  assert.match(styleSource, /@media \(min-width:\s*521px\)[\s\S]*?\.additionalOutputSpeakerCard \.channelRail\s*\{[^}]*width:\s*6px/s);
  assert.match(styleSource, /#additionalOutputSpeakers\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*360px\),\s*1fr\)\)/s);
  assert.match(styleSource, /#additionalOutputSpeakers \.additionalOutputSpeakerCard\s*\{[^}]*min-width:\s*0[^}]*margin-top:\s*0/s);
  assert.match(styleSource, /\.additionalOutputSpeakerCard \.channelRail::after\s*\{[^}]*bottom:\s*var\(--channel-fill,\s*50%\)[^}]*width:\s*14px[^}]*height:\s*14px/s);
  assert.match(styleSource, /\.additionalOutputSpeakerCard input\[type="range"\]\.channelSlider\s*\{[^}]*height:\s*100%/);
  assert.match(styleSource, /\.additionalOutputSpeakerCard input\[type="range"\]\.channelSlider::-webkit-slider-runnable-track\s*\{[^}]*background:\s*transparent/s);
  assert.match(styleSource, /\.additionalOutputSpeakerCard input\[type="range"\]\.channelSlider::-moz-range-track\s*\{[^}]*background:\s*transparent/s);
  assert.match(styleSource, /\.additionalOutputSpeakerCard input\[type="range"\]\.channelSlider::-moz-range-progress\s*\{[^}]*background:\s*transparent/s);
  assert.match(styleSource, /\.additionalOutputSpeakerCard input\[type="range"\]\.channelSlider::-webkit-slider-thumb\s*\{[^}]*background:\s*transparent[^}]*box-shadow:\s*none/s);
  assert.match(styleSource, /\.additionalOutputSpeakerCard input\[type="range"\]\.channelSlider::-moz-range-thumb\s*\{[^}]*background:\s*transparent[^}]*box-shadow:\s*none/s);
  assert.match(outputSource, /className\s*=\s*"channelRail"/);
  assert.match(outputSource, /--channel-fill/);
  assert.doesNotMatch(styleSource, /input\[type="range"\]\.channelSlider\s*\{[^}]*height:\s*clamp\(380px/);
  assert.ok(uiSource.includes("updateRangeProgressVisual(el.progress)"));
});

test("settings icons retain full colour and bottom navigation uses frosted glass styling", () => {
  const cssSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  assert.ok(cssSource.includes(".settingsIcon {\n  filter: none !important;"));
  assert.ok(!cssSource.includes("filter: grayscale(.72)"));
  assert.ok(cssSource.includes("backdrop-filter: blur(24px) saturate(1.55)"));
  assert.ok(cssSource.includes("body.theme-light .bottomNav"));
  assert.ok(!cssSource.includes(".settingsDetailBackTitle"));
  assert.ok(cssSource.includes(".settingsCategoryTitle {\n  font-size: 1rem;\n  font-weight: 700;\n  padding: 4px 2px 2px;"));
  assert.ok(cssSource.includes(".settingsCategoryView > .settingsBackButton.settingsCategoryTitle"));
});

test("navigation and settings interactions include subtle motion with reduced-motion support", () => {
  const cssSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  assert.ok(uiSource.includes("animateUiEntry(activePanel)"));
  assert.ok(uiSource.includes("animateUiEntry(menuCategoryView)"));
  assert.ok(cssSource.includes("@keyframes navTabTap"));
  assert.ok(cssSource.includes("@keyframes uiEnter"));
  assert.ok(cssSource.includes("@media (prefers-reduced-motion: reduce)"));
  assert.ok(cssSource.includes(".settingsCategoryCard:hover"));
});

test("nonessential explanatory UI copy and section help controls are removed", () => {
  assert.ok(!uiSource.includes("sectionHelpBtn"));
  assert.ok(!uiSource.includes("この設定の説明"));
  assert.ok(!uiSource.includes("description ? `<small>${description}</small>`"));
  assert.ok(!indexSource.includes("再生速度・音質・スリープタイマーなど"));
  assert.ok(!indexSource.includes("アプリで記録された診断ログを新しい順に表示します"));
  assert.ok(!indexSource.includes("曲を長押しすると順番を入れ替えできます"));
});

test("Only 2D waveform remains and settings history is available", () => {
  assert.ok(indexSource.includes('data-wave="2d"'));
  assert.doesNotMatch(indexSource, /data-wave="(?!2d")/);
  assert.ok(indexSource.includes('id="settingsHistory"'));
  assert.ok(audioSource.includes("trackSettingsHistory()"));
  assert.ok(!controllerSource.includes("wave-visualizer.js"));
  assert.ok(!serviceWorkerSource.includes("wave-visualizer.js"));
});

test("JavaScript files are numbered and grouped by responsibility with all paths synchronized", () => {
  const expectedFiles = [
    "1. ctrl.js", "2. state.js", "3. storage.js", "4. library.js",
    "5. youtube.js", "6. ui.js", "7. audio.js", "8. pitch-worklet.js",
    "9. buffered-playback-engine.js", "10. pcm-processing-worker.js",
    "11. audio-output.js", "12. speaker-delay-worklet.js", "13. sw.js",
    "14. true-peak-worklet.js"
  ].sort();
  const actualFiles = fs.readdirSync(path.join(root, "js"))
    .filter(file => file.endsWith(".js"))
    .sort();
  assert.deepEqual(actualFiles, expectedFiles, "every JavaScript module must have its assigned number");
  for (const file of expectedFiles) {
    assert.ok(serviceWorkerSource.includes(`"./js/${file}"`), `Service Worker cache list must include ${file}`);
  }
  assert.ok(controllerSource.includes(`3. storage.js?v=${releaseTag}`));
  assert.ok(controllerSource.includes(`2. state.js?v=${releaseTag}`));
  assert.ok(controllerSource.includes(`7. audio.js?v=${releaseTag}`));
  assert.ok(controllerSource.includes(`11. audio-output.js?v=${releaseTag}`));
  assert.ok(engineSource.includes("js/10. pcm-processing-worker.js"));
  assert.ok(audioSource.includes("js/8. pitch-worklet.js"));
  assert.ok(outputSource.includes("js/12. speaker-delay-worklet.js"));
  assert.ok(audioSource.includes(`js/14. true-peak-worklet.js?v=${releaseTag}`));
  assert.ok(rootServiceWorkerSource.includes(`./js/13. sw.js?v=${releaseTag}`));
});


function createWorkerScope(host) {
  const self = {
    onmessage: null,
    postMessage(data) {
      host.onmessage?.({ data });
    }
  };
  vm.runInNewContext(workerSource, { self });
  return self;
}

class MockWorker {
  constructor() {
    this.scope = createWorkerScope(this);
    this.terminated = false;
  }

  postMessage(data) {
    this.scope.onmessage({ data });
  }

  terminate() {
    this.terminated = true;
  }
}

class WrongResponseWorker extends MockWorker {
  postMessage(data) {
    if (data.type === "process") {
      this.onmessage?.({ data: { type: "ready", id: data.id } });
      return;
    }
    super.postMessage(data);
  }
}

class DeferredProcessWorker extends MockWorker {
  constructor() {
    super();
    this.deferredResponses = [];
  }

  postMessage(data) {
    if (data.type !== "process") {
      super.postMessage(data);
      return;
    }
    const handler = this.onmessage;
    this.onmessage = event => this.deferredResponses.push({ handler, event });
    try {
      super.postMessage(data);
    } finally {
      this.onmessage = handler;
    }
  }

  flushNextResponse() {
    const pending = this.deferredResponses.shift();
    if (!pending) throw new Error("No deferred PCM worker response is available");
    pending.handler(pending.event);
  }
}

function createEngineClass(WorkerClass = MockWorker, overrides = {}) {
  const sandbox = {
    Worker: WorkerClass,
    URL,
    document: { baseURI: "https://music-player.invalid/" },
    navigator: { deviceMemory: 4 },
    state: { eqState: { gains: [0, 0, 0, 0, 0] }, pitchSemitones: 0, currentSong: null },
    audioCtx: { sampleRate: 48000 },
    setTimeout,
    clearTimeout,
    setGraphInputNode() {}
  };
  Object.assign(sandbox, overrides);
  vm.runInNewContext(engineSource + "\nthis.BufferedPlaybackEngine = BufferedPlaybackEngine;\n  this.PcmProcessingWorkerSession = PcmProcessingWorkerSession;\n  this.PcmGraphInputOwnership = PcmGraphInputOwnership;\n  this.ProcessedPcmRingBuffer = ProcessedPcmRingBuffer;\n  this.PcmPrebufferQueue = PcmPrebufferQueue;\n  this.PcmOutputScheduler = PcmOutputScheduler;\n  this.PcmOutputPumpLoop = PcmOutputPumpLoop;\n  this.PcmOutputGraphRouter = PcmOutputGraphRouter;\n  this.PcmPlaybackSessionController = PcmPlaybackSessionController;", sandbox);
  return { Engine: sandbox.BufferedPlaybackEngine, PcmProcessingWorkerSession: sandbox.PcmProcessingWorkerSession, GraphInputOwnership: sandbox.PcmGraphInputOwnership, RingBuffer: sandbox.ProcessedPcmRingBuffer, PcmPrebufferQueue: sandbox.PcmPrebufferQueue, PcmOutputScheduler: sandbox.PcmOutputScheduler, PcmOutputPumpLoop: sandbox.PcmOutputPumpLoop, PcmOutputGraphRouter: sandbox.PcmOutputGraphRouter, PcmPlaybackSessionController: sandbox.PcmPlaybackSessionController };
}

function makeMonoBuffer(sampleRate, durationSeconds = 2) {
  const length = sampleRate * durationSeconds;
  const samples = new Float32Array(length);
  for (let i = 0; i < length; i++) samples[i] = Math.sin(i * 0.01);
  return {
    sampleRate,
    length,
    duration: durationSeconds,
    numberOfChannels: 1,
    getChannelData: () => samples
  };
}



function createMockOutputContext() {
  const sources = [];
  const gains = [];
  const context = {
    currentTime: 10,
    createGain() {
      const events = [];
      const parameter = {
        value: 1,
        events,
        cancelScheduledValues(time) { events.push(["cancel", time]); },
        setValueAtTime(value, time) { this.value = value; events.push(["set", value, time]); },
        linearRampToValueAtTime(value, time) { this.value = value; events.push(["ramp", value, time]); }
      };
      const node = {
        gain: parameter,
        connect(target) { this.connectedTo = target; },
        disconnect() { this.disconnected = true; }
      };
      gains.push(node);
      return node;
    },
    createBuffer(channelCount, frameCount, sampleRate) {
      const channels = Array.from({ length: channelCount }, () => new Float32Array(frameCount));
      return {
        numberOfChannels: channelCount,
        length: frameCount,
        sampleRate,
        getChannelData(index) { return channels[index]; }
      };
    },
    createBufferSource() {
      const source = {
        playbackRate: {
          value: 1,
          setValueAtTime(value, time) { this.value = value; this.time = time; }
        },
        connect(node) { this.connectedNode = node; },
        disconnect() { this.disconnected = true; },
        start(time) { this.startAt = time; },
        stop() { this.stopped = true; this.onended?.(); },
        finish() { this.onended?.(); }
      };
      sources.push(source);
      return source;
    },
    sources,
    gains
  };
  return context;
}

test("concurrent PCM processing sessions keep independent Worker and DSP state", async () => {
  const { PcmProcessingWorkerSession } = createEngineClass(MockWorker);
  const first = new PcmProcessingWorkerSession();
  const second = new PcmProcessingWorkerSession();

  assert.notEqual(first.worker, second.worker);
  await Promise.all([
    first.initialize({ sampleRate: 48000, eqGains: [0, 0, 0, 0, 0], pitch: 1 }),
    second.initialize({ sampleRate: 48000, eqGains: [0, 0, 0, 0, 0], pitch: 1.5 })
  ]);

  const makeInput = sequence => ({
    sequence,
    left: Float32Array.from({ length: 4096 }, (_, index) => Math.sin((index + sequence) * 0.025)),
    right: Float32Array.from({ length: 4096 }, (_, index) => Math.cos((index + sequence) * 0.025))
  });
  const firstBlock = await first.send("process", makeInput(0));
  const secondBlock = await second.send("process", makeInput(0));
  assert.equal(firstBlock.type, "processed");
  assert.equal(secondBlock.type, "processed");
  assert.equal(firstBlock.sequence, 0);
  assert.equal(secondBlock.sequence, 0);

  // Advancing one worker's state must not advance the other worker's sequence or DSP state.
  const nextFirstBlock = await first.send("process", makeInput(1));
  assert.equal(nextFirstBlock.sequence, 1);
  const nextSecondBlock = await second.send("process", makeInput(1));
  assert.equal(nextSecondBlock.sequence, 1);

  first.dispose();
  second.dispose();
  assert.equal(first.active, false);
  assert.equal(second.active, false);
  assert.equal(first.worker, null);
  assert.equal(second.worker, null);
});

test("concurrent processed PCM queues use isolated Workers and cancel independently", async () => {
  const workers = [];
  class TrackingWorker extends MockWorker {
    constructor() {
      super();
      workers.push(this);
    }
  }

  const { Engine } = createEngineClass(TrackingWorker);
  const engine = new Engine();
  engine.buffer = makeMonoBuffer(48000, 1);
  const options = {
    concurrentSession: true,
    chunkFrames: 1024,
    capacityFrames: 4096,
    eqGains: [0, 0, 0, 0, 0]
  };

  const firstQueue = await engine.createProcessedPcmQueue({ ...options, pitch: 1 });
  const secondQueue = await engine.createProcessedPcmQueue({ ...options, pitch: 1.5 });
  assert.equal(workers.length, 2);
  assert.notEqual(workers[0], workers[1]);
  assert.equal(engine.activePcmQueues.size, 2);

  const [firstChunk, secondChunk] = await Promise.all([
    firstQueue.readAsync(1024),
    secondQueue.readAsync(1024)
  ]);
  assert.equal(firstChunk.startFrame, 0);
  assert.equal(secondChunk.startFrame, 0);
  assert.equal(firstChunk.frameCount, 1024);
  assert.equal(secondChunk.frameCount, 1024);

  firstQueue.cancel();
  assert.equal(workers[0].terminated, true);
  assert.equal(workers[1].terminated, false);
  assert.equal(engine.activePcmQueues.size, 1);

  const remainingChunk = await secondQueue.readAsync(1024);
  assert.ok(remainingChunk);
  assert.equal(secondQueue.cancelled, false);

  engine.cancelProcessedPcmQueue();
  assert.equal(engine.activePcmQueues.size, 0);
  assert.equal(workers.every(worker => worker.terminated), true);
});

test("completed PCM queue remains cancellable until its buffered tail is consumed", async () => {
  const workers = [];
  class TrackingWorker extends MockWorker {
    constructor() {
      super();
      workers.push(this);
    }
  }

  const { Engine } = createEngineClass(TrackingWorker);
  const engine = new Engine();
  engine.buffer = makeMonoBuffer(8000, 0.125);
  const queue = await engine.createProcessedPcmQueue({
    concurrentSession: true,
    chunkFrames: 1024,
    capacityFrames: 2048,
    eqGains: [0, 0, 0, 0, 0],
    pitch: 1
  });

  await queue.pumpPromise;
  assert.equal(queue.done, true);
  assert.equal(queue.ringBuffer.availableFrames, 1000);
  assert.equal(engine.activePcmQueues.has(queue), true);
  assert.equal(workers[0].terminated, false);

  const tail = await queue.readAsync(1024);
  assert.equal(tail.frameCount, 1000);
  assert.equal(engine.activePcmQueues.has(queue), false);
  assert.equal(workers[0].terminated, true);
});

test("worker preserves the identity signal when EQ is flat and pitch is unchanged", () => {
  let response;
  const host = { onmessage: event => { response = event.data; } };
  const self = createWorkerScope(host);
  self.onmessage({ data: { type: "init", id: 1, protocolVersion: 1, sampleRate: 48000, eqGains: [0, 0, 0, 0, 0], pitch: 1 } });

  const input = Float32Array.from({ length: 2048 }, (_, i) => Math.sin(i * 0.03));
  self.onmessage({ data: { type: "process", id: 2, sequence: 0, left: input.slice(), right: input.slice() } });

  assert.equal(response.type, "processed");
  assert.deepEqual(Array.from(response.left), Array.from(input));
  assert.deepEqual(Array.from(response.right), Array.from(input));
});

test("worker rejects malformed sequence numbers and oversized chunks", () => {
  let response;
  const self = createWorkerScope({ onmessage: event => { response = event.data; } });
  self.onmessage({ data: { type: "init", id: 1, protocolVersion: 1, sampleRate: 48000, eqGains: [0, 0, 0, 0, 0], pitch: 1 } });

  self.onmessage({ data: { type: "process", id: 2, sequence: "0", left: new Float32Array(8), right: new Float32Array(8) } });
  assert.equal(response.type, "error");
  assert.match(response.message, /sequence/);

  self.onmessage({ data: { type: "process", id: 3, sequence: 0, left: new Float32Array(32769), right: new Float32Array(32769) } });
  assert.equal(response.type, "error");
  assert.match(response.message, /32768/);
});

test("processed chunks remain contiguous and cover the requested source range", async () => {
  const { Engine } = createEngineClass();
  const sampleRates = [8000, 44100, 96000, 192000];
  const chunkSizes = [1024, 4096, 8192, 32768];
  const pitches = [0.5, 0.99, 1.01, 2];

  for (const sampleRate of sampleRates) {
    for (const chunkFrames of chunkSizes) {
      for (const pitch of pitches) {
        const engine = new Engine();
        engine.buffer = makeMonoBuffer(sampleRate);
        engine.sourceUrl = "blob:pcm-test";
        const startFrame = Math.floor(engine.buffer.length * 0.37);
        let expectedStart = startFrame;
        let totalFrames = 0;

        for await (const chunk of engine.iterateProcessedChunks({ pitch, chunkFrames, startFrame })) {
          assert.equal(chunk.startFrame, expectedStart);
          assert.equal(chunk.frameCount, chunk.left.length);
          assert.equal(chunk.frameCount, chunk.right.length);
          expectedStart += chunk.frameCount;
          totalFrames += chunk.frameCount;
        }

        assert.equal(totalFrames, engine.buffer.length - startFrame);
      }
    }
  }
});

test("engine rejects a worker response with the wrong message type", async () => {
  const { Engine } = createEngineClass(WrongResponseWorker);
  const engine = new Engine();
  engine.buffer = makeMonoBuffer(8000, 1);
  engine.sourceUrl = "blob:pcm-test";

  await assert.rejects(async () => {
    for await (const chunk of engine.iterateProcessedChunks({ pitch: 1 })) {
      void chunk;
    }
  }, /Unexpected PCM worker response/);
});

test("processed PCM ring buffer wraps without losing frame order", () => {
  const { RingBuffer } = createEngineClass();
  const ring = new RingBuffer(5);
  ring.clear(100);
  ring.write({ startFrame: 100, frameCount: 4, left: Float32Array.from([1, 2, 3, 4]), right: Float32Array.from([11, 12, 13, 14]) });

  const first = ring.read(3);
  assert.equal(first.startFrame, 100);
  assert.deepEqual(Array.from(first.left), [1, 2, 3]);
  assert.equal(ring.freeFrames, 4);

  ring.write({ startFrame: 104, frameCount: 4, left: Float32Array.from([5, 6, 7, 8]), right: Float32Array.from([15, 16, 17, 18]) });
  const second = ring.read(5);
  assert.equal(second.startFrame, 103);
  assert.deepEqual(Array.from(second.left), [4, 5, 6, 7, 8]);
  assert.deepEqual(Array.from(second.right), [14, 15, 16, 17, 18]);
  assert.equal(ring.availableFrames, 0);
  assert.equal(ring.read(1), null);
});

test("processed PCM ring buffer rejects gaps, overflow, and invalid discard ranges", () => {
  const { RingBuffer } = createEngineClass();
  const ring = new RingBuffer(3);
  ring.clear(20);
  const chunk = { startFrame: 20, frameCount: 2, left: Float32Array.from([1, 2]), right: Float32Array.from([1, 2]) };
  assert.throws(() => ring.write({ ...chunk, startFrame: 21 }), /not contiguous/);
  ring.write(chunk);
  assert.throws(() => ring.write({ ...chunk, startFrame: 22 }), /full/);
  assert.throws(() => ring.discardBefore(23), /outside the buffered range/);
  assert.equal(ring.discardBefore(21), 1);
  assert.equal(ring.readFrame, 21);
});


function makePcmChunk(startFrame, values) {
  const left = Float32Array.from(values);
  const right = Float32Array.from(values, value => value + 100);
  return { startFrame, frameCount: left.length, left, right };
}

test("PCM prebuffer queue applies bounded backpressure and resumes after reads", async () => {
  const { RingBuffer, PcmPrebufferQueue } = createEngineClass();
  const ring = new RingBuffer(8);
  assert.throws(
    () => new PcmPrebufferQueue(new RingBuffer(4), { next: async () => ({ done: true }) }, 4),
    /two maximum-sized chunks/
  );
  let produced = 0;
  async function* source() {
    for (let index = 0; index < 3; index++) {
      produced++;
      yield makePcmChunk(index * 4, [index * 4 + 1, index * 4 + 2, index * 4 + 3, index * 4 + 4]);
    }
  }

  const queue = new PcmPrebufferQueue(ring, source(), 4).start();
  await assert.rejects(() => queue.readAsync(5), /maximum chunk size/);
  const first = await queue.readAsync(3);
  assert.equal(first.startFrame, 0);
  assert.deepEqual(Array.from(first.left), [1, 2, 3]);

  const second = await queue.readAsync(4);
  assert.equal(second.startFrame, 3);
  assert.deepEqual(Array.from(second.left), [4, 5, 6, 7]);
  const third = await queue.readAsync(4);
  assert.equal(third.startFrame, 7);
  assert.deepEqual(Array.from(third.left), [8, 9, 10, 11]);
  const fourth = await queue.readAsync(4);
  assert.equal(fourth.startFrame, 11);
  assert.deepEqual(Array.from(fourth.left), [12]);
  assert.equal(await queue.readAsync(1), null);
  assert.equal(produced, 3);
  assert.equal(ring.availableFrames, 0);
});

test("PCM prebuffer queue propagates producer errors and rejects invalid chunks", async () => {
  const { RingBuffer, PcmPrebufferQueue } = createEngineClass();
  async function* brokenSource() {
    yield { startFrame: 0, frameCount: 5, left: new Float32Array(5), right: new Float32Array(5) };
  }
  const queue = new PcmPrebufferQueue(new RingBuffer(8), brokenSource(), 4).start();
  await assert.rejects(() => queue.readAsync(1), /invalid or oversized chunk/);
});

test("PCM prebuffer queue discards a chunk returned after cancellation", async () => {
  const { RingBuffer, PcmPrebufferQueue } = createEngineClass();
  let release;
  const iterator = {
    next: () => new Promise(resolve => { release = resolve; }),
    return: async () => ({ done: true })
  };
  const ring = new RingBuffer(8);
  ring.write(makePcmChunk(0, [1, 2, 3, 4]));
  const queue = new PcmPrebufferQueue(ring, iterator, 4).start();
  await Promise.resolve();
  queue.cancel();
  release({ done: false, value: makePcmChunk(4, [5, 6, 7, 8]) });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(ring.availableFrames, 0);
  assert.equal(ring.readFrame, 0);
  assert.equal(await queue.readAsync(1), null);
});


test("PCM worker iterator streams through the bounded prebuffer queue without gaps", async () => {
  const { Engine, RingBuffer, PcmPrebufferQueue } = createEngineClass();
  const engine = new Engine();
  engine.buffer = makeMonoBuffer(8000, 1);
  engine.sourceUrl = "blob:pcm-test";

  const ring = new RingBuffer(4096);
  const queue = new PcmPrebufferQueue(
    ring,
    engine.iterateProcessedChunks({ pitch: 1, chunkFrames: 1024, startFrame: 0 }),
    1024
  ).start();

  let expectedFrame = 0;
  let totalFrames = 0;
  for (;;) {
    const chunk = await queue.readAsync(1024);
    if (!chunk) break;
    assert.equal(chunk.startFrame, expectedFrame);
    assert.equal(chunk.frameCount, chunk.left.length);
    assert.equal(chunk.frameCount, chunk.right.length);
    expectedFrame += chunk.frameCount;
    totalFrames += chunk.frameCount;
  }

  assert.equal(totalFrames, engine.buffer.length);
  assert.equal(expectedFrame, engine.buffer.length);
  assert.equal(ring.availableFrames, 0);
  engine.disposeProcessorWorker();
});


test("BufferedPlaybackEngine routes play, pause, resume, seek, and rate handoff through post-DSP PCM output", async () => {
  const workers = [];
  class TrackingWorker extends MockWorker {
    constructor() {
      super();
      this.messages = [];
      workers.push(this);
    }

    postMessage(data, transfer) {
      this.messages.push(data);
      super.postMessage(data, transfer);
    }
  }

  const appState = {
    eqState: { gains: [0, 0, 0, 0, 0] },
    pitchSemitones: 0,
    currentSong: { name: "sample.mp3", mimeType: "audio/mpeg", duration: 1 }
  };
  const context = createMockOutputContext();
  const routeNode = { connect() {}, disconnect() {} };
  context._musicPlayerPostDspInputNode = routeNode;
  let ownership;
  const events = [];
  let timerId = 0;
  const { Engine, GraphInputOwnership } = createEngineClass(TrackingWorker, {
    audioCtx: context,
    state: appState,
    setGraphInputNode(node, target) { return ownership.set(node, target); },
    clearGraphInputNode(node, target) { return ownership.clear(node, target); },
    ensureGraph() {},
    async resumeAudioCtx() {},
    canUseBufferedPlayback() { return true; },
    mediaElement: { dispatchEvent(event) { events.push(event.type); return true; } },
    Event: class MockEvent { constructor(type) { this.type = type; } },
    setInterval() { return ++timerId; },
    clearInterval() {},
    setTimeout() { return ++timerId; },
    clearTimeout() {}
  });
  ownership = new GraphInputOwnership();
  const engine = new Engine();
  engine.sourceUrl = "blob:pcm-integration";
  engine.buffer = makeMonoBuffer(48000, 10);
  engine._readyState = 4;

  await engine.play();
  assert.equal(engine.paused, false);
  assert.equal(engine.pcmOutputController.state, "running");
  assert.ok(engine.pcmOutputController.activeSession);
  assert.equal(ownership.activeTarget, routeNode);
  assert.equal(ownership.activeNode, engine.pcmGraphRouter.bus);
  assert.ok(context.sources.length >= 2);
  assert.ok(context.sources.every(source => source.connectedNode));

  context.currentTime = 10.1001;
  assert.ok(Math.abs(engine.currentTime - 0.0701) < 0.0001);
  engine.pause();
  assert.equal(engine.paused, true);
  assert.equal(engine.offset, engine.pcmOutputController.lastFrame / 48000);
  assert.equal(engine.pcmOutputController.activeSession, null);

  await engine.play();
  assert.equal(engine.paused, false);
  assert.equal(engine.pcmOutputController.activeSession.scheduler.initialFrame, Math.round(engine.offset * 48000));

  await engine.seek(0.5);
  assert.equal(engine.pcmOutputController.activeSession.scheduler.initialFrame, 24000);
  assert.equal(engine.paused, false);

  appState.eqState.gains = [2, -1, 0, 0, 0];
  appState.pitchSemitones = 12;
  engine.setPlaybackRate(1.25);
  const handoff = await engine.updateProcessingSettings();
  assert.equal(handoff.session.scheduler.playbackRate, 1.25);
  const latestWorkerInit = workers[workers.length - 1].messages.find(message => message.type === "init");
  assert.deepEqual(latestWorkerInit.eqGains, [2, -1, 0, 0, 0]);
  assert.equal(latestWorkerInit.pitch, 1.6);
  assert.equal(handoff.session.scheduler.initialFrame, handoff.handoff.startFrame);
  assert.ok(engine.currentTime < handoff.handoff.startFrame / 48000);
  assert.ok(Math.abs(engine.currentTime - 0.5) < 0.0001);
  assert.ok(workers.length >= 4);
  assert.ok(engine.pcmOutputController.drainingSessions.size >= 1);

  // Pausing before the replacement's scheduled start must retain the old
  // audible frame, not jump forward to the replacement handoff boundary.
  engine.pause();
  assert.equal(engine.paused, true);
  assert.ok(Math.abs(engine.offset - 0.5) < 0.0001);
  assert.equal(engine.pcmOutputController.activeSession, null);
  assert.equal(engine.pcmOutputController.drainingSessions.size, 0);

  engine.releaseForFallback();
  assert.equal(engine.pcmOutputController, null);
  assert.equal(ownership.activeNode, null);
  assert.equal(engine.paused, true);
  assert.equal(workers.every(worker => worker.terminated), true);
  assert.ok(events.includes("play"), `Missing play event: ${events.join(",")}`);
  assert.ok(events.includes("pause"), `Missing pause event: ${events.join(",")}`);
  assert.ok(events.includes("seeked"), `Missing seeked event: ${events.join(",")}`);
});

test("PCM playback keeps a time-based startup reserve and queue on high sample rates", async () => {
  const { Engine } = createEngineClass();
  const engine = new Engine();
  engine.buffer = makeMonoBuffer(192000, 1);
  let queueOptions;
  engine.createProcessedPcmQueue = async options => {
    queueOptions = options;
    return {};
  };

  await engine.createPlaybackPcmQueue(0);
  const sessionOptions = engine.createPcmSessionOptions(1, engine.buffer.sampleRate);

  assert.ok(queueOptions.capacityFrames / engine.buffer.sampleRate >= 2);
  assert.ok(queueOptions.capacityFrames >= queueOptions.chunkFrames * 2);
  assert.ok(sessionOptions.startBufferFrames / sessionOptions.sampleRate >= 0.5);
  assert.ok(sessionOptions.lookAheadSeconds >= 0.75);
});

test("engine invalidates active PCM queues on pause, seek, rate change, and source replacement", async () => {
  const { Engine } = createEngineClass();
  const engine = new Engine();
  engine.buffer = makeMonoBuffer(8000, 1);
  engine.sourceUrl = "blob:pcm-test";

  const first = await engine.createProcessedPcmQueue({ pitch: 1, chunkFrames: 1024, capacityFrames: 2048 });
  await assert.rejects(
    () => engine.createProcessedPcmQueue({ pitch: 1, chunkFrames: 1024, capacityFrames: 512 }),
    /queue capacity/
  );
  assert.equal(first.cancelled, false);
  const firstBlock = await first.readAsync(1024);
  assert.equal(firstBlock.startFrame, 0);
  engine.seek(0.5);
  assert.equal(first.ringBuffer.availableFrames, 0);
  assert.equal(await first.readAsync(1), null);

  const second = await engine.createProcessedPcmQueue({
    pitch: 1, chunkFrames: 1024, capacityFrames: 2048, startFrame: 4000
  });
  assert.equal(second.ringBuffer.readFrame, 4000);
  const secondBlock = await second.readAsync(1024);
  assert.equal(secondBlock.startFrame, 4000);
  engine.setPlaybackRate(1.25);
  assert.equal(second.ringBuffer.availableFrames, 0);
  assert.equal(await second.readAsync(1), null);

  const third = await engine.createProcessedPcmQueue({ pitch: 1, chunkFrames: 1024, capacityFrames: 2048 });
  await third.readAsync(1024);
  engine.pause();
  assert.equal(third.ringBuffer.availableFrames, 0);
  assert.equal(await third.readAsync(1), null);

  const fourth = await engine.createProcessedPcmQueue({ pitch: 1, chunkFrames: 1024, capacityFrames: 2048 });
  await fourth.readAsync(1024);
  engine.setSource("blob:replacement");
  assert.equal(fourth.ringBuffer.availableFrames, 0);
  assert.equal(await fourth.readAsync(1), null);
  engine.disposeProcessorWorker();
});

test("PCM queue creation is rejected if pause invalidates source preparation", async () => {
  const { Engine } = createEngineClass();
  const engine = new Engine();
  let finishPreparation;
  engine.prepare = () => new Promise(resolve => { finishPreparation = resolve; });
  const pending = engine.createProcessedPcmQueue({ pitch: 1, chunkFrames: 1024, capacityFrames: 2048 });
  await Promise.resolve();
  engine.pause();
  engine.buffer = makeMonoBuffer(8000, 1);
  finishPreparation(engine.buffer);
  await assert.rejects(() => pending, /queue creation was cancelled/);
  assert.equal(engine.activePcmQueue, null);
  engine.disposeProcessorWorker();
});


test("direct PCM iterator is invalidated when cancelled during preparation", async () => {
  const { Engine } = createEngineClass();
  const engine = new Engine();
  let finishPreparation;
  engine.prepare = () => new Promise(resolve => { finishPreparation = resolve; });
  const iterator = engine.iterateProcessedChunks({ pitch: 1, chunkFrames: 1024 });
  const pending = iterator.next();
  await Promise.resolve();
  engine.cancelProcessedPcmQueue();
  engine.buffer = makeMonoBuffer(8000, 1);
  finishPreparation(engine.buffer);
  await assert.rejects(() => pending, /PCM processing was cancelled/);
  engine.disposeProcessorWorker();
});


test("cancelled PCM worker responses cannot enter a newer seek session", async () => {
  const { Engine } = createEngineClass(DeferredProcessWorker);
  const engine = new Engine();
  engine.buffer = makeMonoBuffer(8000, 2);
  engine.sourceUrl = "blob:pcm-test";

  const oldQueue = await engine.createProcessedPcmQueue({
    pitch: 1, chunkFrames: 1024, capacityFrames: 2048, startFrame: 0
  });
  for (let i = 0; i < 12; i++) await Promise.resolve();
  const worker = engine.processorWorker;
  assert.equal(worker.deferredResponses.length, 1);

  engine.seek(0.5);
  const newQueue = await engine.createProcessedPcmQueue({
    pitch: 1, chunkFrames: 1024, capacityFrames: 2048, startFrame: 1000
  });
  for (let i = 0; i < 12; i++) await Promise.resolve();
  assert.equal(worker.deferredResponses.length, 2);

  worker.flushNextResponse();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(oldQueue.ringBuffer.availableFrames, 0);
  assert.equal(newQueue.ringBuffer.availableFrames, 0);
  assert.equal(await oldQueue.readAsync(1), null);

  worker.flushNextResponse();
  for (let i = 0; i < 12; i++) await Promise.resolve();
  assert.ok(newQueue.ringBuffer.availableFrames > 0);
  assert.equal((await newQueue.readAsync(1)).startFrame, 1000);
  engine.disposeProcessorWorker();
});

test("cancelled producer errors do not turn a cancelled queue into a failed read", async () => {
  const { RingBuffer, PcmPrebufferQueue } = createEngineClass();
  let rejectNext;
  const iterator = {
    next: () => new Promise((resolve, reject) => { rejectNext = reject; }),
    return: async () => ({ done: true })
  };
  const queue = new PcmPrebufferQueue(new RingBuffer(8), iterator, 4).start();
  await Promise.resolve();
  queue.cancel();
  rejectNext(new Error("iterator closed"));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(await queue.readAsync(1), null);
});


test("a newer PCM queue request supersedes an older request waiting for preparation", async () => {
  const { Engine } = createEngineClass();
  const engine = new Engine();
  let finishPreparation;
  const preparation = new Promise(resolve => { finishPreparation = resolve; });
  engine.prepare = () => preparation;

  const oldRequest = engine.createProcessedPcmQueue({
    pitch: 1, chunkFrames: 1024, capacityFrames: 2048, startFrame: 0
  });
  await Promise.resolve();
  const newRequest = engine.createProcessedPcmQueue({
    pitch: 1, chunkFrames: 1024, capacityFrames: 2048, startFrame: 1000
  });
  await Promise.resolve();

  engine.buffer = makeMonoBuffer(8000, 1);
  finishPreparation(engine.buffer);
  await assert.rejects(() => oldRequest, /queue creation was cancelled/);
  const queue = await newRequest;
  assert.equal(queue.ringBuffer.readFrame, 1000);
  assert.equal(engine.activePcmQueue, queue);
  engine.disposeProcessorWorker();
});

test("source replacement invalidates a PCM queue request still waiting for preparation", async () => {
  const { Engine } = createEngineClass();
  const engine = new Engine();
  let finishPreparation;
  engine.prepare = () => new Promise(resolve => { finishPreparation = resolve; });

  const pending = engine.createProcessedPcmQueue({
    pitch: 1, chunkFrames: 1024, capacityFrames: 2048
  });
  await Promise.resolve();
  engine.setSource("blob:new-source");
  finishPreparation(makeMonoBuffer(8000, 1));
  await assert.rejects(() => pending, /queue creation was cancelled/);
  assert.equal(engine.sourceUrl, "blob:new-source");
  assert.equal(engine.activePcmQueue, null);
  engine.disposeProcessorWorker();
});


test("repeated pause and resume recreates queues at the exact next source frame", async () => {
  const { Engine } = createEngineClass();
  const engine = new Engine();
  engine.buffer = makeMonoBuffer(8000, 3);
  engine.sourceUrl = "blob:pcm-test";

  let nextFrame = 0;
  for (let cycle = 0; cycle < 6; cycle++) {
    const queue = await engine.createProcessedPcmQueue({
      pitch: 1, chunkFrames: 1024, capacityFrames: 2048, startFrame: nextFrame
    });
    const block = await queue.readAsync(512);
    assert.equal(block.startFrame, nextFrame);
    assert.equal(block.frameCount, 512);
    nextFrame += block.frameCount;

    engine.pause();
    assert.equal(queue.cancelled, true);
    assert.equal(queue.ringBuffer.availableFrames, 0);
    assert.equal(await queue.readAsync(1), null);
    assert.equal(engine.activePcmQueue, null);
  }

  const resumed = await engine.createProcessedPcmQueue({
    pitch: 1, chunkFrames: 1024, capacityFrames: 2048, startFrame: nextFrame
  });
  const finalBlock = await resumed.readAsync(512);
  assert.equal(finalBlock.startFrame, nextFrame);
  assert.equal(finalBlock.frameCount, 512);
  engine.disposeProcessorWorker();
});

test("pause during an in-flight PCM block cannot contaminate the resumed queue", async () => {
  const { Engine } = createEngineClass(DeferredProcessWorker);
  const engine = new Engine();
  engine.buffer = makeMonoBuffer(8000, 2);
  engine.sourceUrl = "blob:pcm-test";

  const pausedQueue = await engine.createProcessedPcmQueue({
    pitch: 1, chunkFrames: 1024, capacityFrames: 2048, startFrame: 0
  });
  for (let i = 0; i < 12; i++) await Promise.resolve();
  const worker = engine.processorWorker;
  assert.equal(worker.deferredResponses.length, 1);

  engine.pause();
  assert.equal(pausedQueue.cancelled, true);

  const resumedQueue = await engine.createProcessedPcmQueue({
    pitch: 1, chunkFrames: 1024, capacityFrames: 2048, startFrame: 2048
  });
  for (let i = 0; i < 12; i++) await Promise.resolve();
  assert.equal(worker.deferredResponses.length, 2);

  worker.flushNextResponse();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(pausedQueue.ringBuffer.availableFrames, 0);
  assert.equal(resumedQueue.ringBuffer.availableFrames, 0);
  assert.equal(await pausedQueue.readAsync(1), null);

  for (let i = 0; i < 8 && resumedQueue.ringBuffer.availableFrames === 0; i++) {
    if (worker.deferredResponses.length) worker.flushNextResponse();
    for (let tick = 0; tick < 12; tick++) await Promise.resolve();
  }
  assert.equal(pausedQueue.ringBuffer.availableFrames, 0);
  assert.ok(resumedQueue.ringBuffer.availableFrames > 0);
  assert.equal((await resumedQueue.readAsync(512)).startFrame, 2048);
  engine.disposeProcessorWorker();
});


test("PCM output scheduler schedules contiguous chunks at playback-rate-adjusted times", async () => {
  const { PcmOutputScheduler } = createEngineClass();
  const context = createMockOutputContext();
  const inputNode = { connect() {} };
  const chunks = [
    makePcmChunk(100, [1, 2, 3, 4]),
    makePcmChunk(104, [5, 6, 7, 8])
  ];
  const queue = {
    maxChunkFrames: 4,
    async readAsync() { return chunks.length ? chunks.shift() : null; },
    cancel() { this.cancelled = true; }
  };
  const ended = [];
  const scheduler = new PcmOutputScheduler(context, inputNode, {
    lookAheadSeconds: 1,
    minimumLeadSeconds: 0.05,
    onEnded: frame => ended.push(frame)
  });

  await scheduler.start(queue, {
    startFrame: 100, sampleRate: 8000, playbackRate: 2,
    blockFrames: 4, lookAheadSeconds: 1, minimumLeadSeconds: 0.05
  });

  assert.equal(context.sources.length, 2);
  assert.equal(context.sources[0].startAt, 10.05);
  assert.equal(context.sources[1].startAt, 10.05025);
  assert.equal(context.sources[0].playbackRate.value, 2);
  assert.equal(context.sources[0].buffer.getChannelData(0)[0], 1);
  assert.equal(context.sources[1].buffer.getChannelData(1)[3], 108);
  assert.equal(scheduler.eof, true);
  assert.equal(scheduler.active, true);

  context.currentTime = 10.050126;
  assert.equal(scheduler.currentFrame, 102);
  context.currentTime = 10.050501;
  assert.equal(scheduler.currentFrame, 108);

  context.sources[0].finish();
  assert.equal(scheduler.active, true);
  context.sources[1].finish();
  assert.equal(scheduler.active, false);
  assert.deepEqual(ended, [108]);
});

test("PCM scheduler freezes the frame clock across underrun when queue cannot skip", async () => {
  const { PcmOutputScheduler } = createEngineClass();
  const context = createMockOutputContext();
  let reads = 0;
  let releaseSecond;
  const largeChunk = Array.from({ length: 1024 }, (_, index) => index);
  const queue = {
    maxChunkFrames: 1024,
    async readAsync() {
      reads++;
      if (reads === 1) return makePcmChunk(0, largeChunk);
      if (reads === 2) return new Promise(resolve => { releaseSecond = resolve; });
      return null;
    },
    cancel() {}
  };
  const underruns = [];
  const scheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 0.1,
    minimumLeadSeconds: 0.05,
    onUnderrun: detail => underruns.push(detail)
  });

  await scheduler.start(queue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  context.currentTime = 10.2;
  const pendingPump = scheduler.pump();
  await Promise.resolve();
  assert.equal(typeof releaseSecond, "function");
  releaseSecond(makePcmChunk(1024, largeChunk));
  await pendingPump;

  assert.equal(context.sources.length, 2);
  assert.equal(context.sources[1].startAt, 10.25);
  assert.equal(underruns.length, 1);
  assert.equal(underruns[0].frame, 1024);
  assert.equal(scheduler.currentFrame, 1024);

  context.currentTime = 10.250125;
  assert.equal(scheduler.currentFrame, 1025);
  assert.equal(scheduler.underrunCount, 1);
  scheduler.stop();
});

test("stopping PCM scheduling while a queue read is pending rejects late source scheduling", async () => {
  const { PcmOutputScheduler } = createEngineClass();
  const context = createMockOutputContext();
  let releaseSecond;
  const largeChunk = Array.from({ length: 1024 }, (_, index) => index);
  const queue = {
    maxChunkFrames: 1024,
    async readAsync() {
      if (!this.sentFirst) {
        this.sentFirst = true;
        return makePcmChunk(0, largeChunk);
      }
      return new Promise(resolve => { releaseSecond = resolve; });
    },
    cancel() { this.cancelled = true; }
  };
  const scheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  await scheduler.start(queue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  context.currentTime = 10.2;
  const pendingPump = scheduler.pump();
  await Promise.resolve();
  const frozenFrame = scheduler.stop();
  assert.equal(frozenFrame, 1024);
  assert.equal(queue.cancelled, true);
  releaseSecond(makePcmChunk(4, [5, 6, 7, 8]));
  await pendingPump;
  assert.equal(context.sources.length, 1);
  assert.equal(context.sources[0].stopped, true);
  assert.equal(scheduler.currentFrame, 1024);
});

test("PCM output scheduler rejects discontinuous or invalid chunk ranges", async () => {
  const { PcmOutputScheduler } = createEngineClass();
  const context = createMockOutputContext();
  const queue = {
    maxChunkFrames: 4,
    async readAsync() { return makePcmChunk(10, [1, 2, 3, 4]); },
    cancel() { this.cancelled = true; }
  };
  const scheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 1, minimumLeadSeconds: 0.05
  });
  await assert.rejects(() => scheduler.start(queue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 4, lookAheadSeconds: 1, minimumLeadSeconds: 0.05
  }), /invalid, discontinuous/);
  assert.equal(scheduler.active, false);
  assert.equal(queue.cancelled, true);
  assert.equal(context.sources.length, 0);
});


test("PCM scheduler preserves timing across sample-rate, block-size, and playback-rate matrix", async () => {
  const { PcmOutputScheduler } = createEngineClass();
  const sampleRates = [8000, 44100, 96000, 192000];
  const blockSizes = [1024, 8192, 32768];
  const playbackRates = [0.5, 1, 2];

  for (const sampleRate of sampleRates) {
    for (const blockFrames of blockSizes) {
      for (const playbackRate of playbackRates) {
        const context = createMockOutputContext();
        const makeChunk = startFrame => ({
          startFrame,
          sampleRate,
          frameCount: blockFrames,
          left: new Float32Array(blockFrames),
          right: new Float32Array(blockFrames)
        });
        const chunks = [makeChunk(0), makeChunk(blockFrames)];
        const queue = {
          maxChunkFrames: blockFrames,
          async readAsync() { return chunks.length ? chunks.shift() : null; },
          cancel() {}
        };
        const scheduler = new PcmOutputScheduler(context, { connect() {} }, {
          lookAheadSeconds: 20, minimumLeadSeconds: 0.05
        });
        await scheduler.start(queue, {
          startFrame: 0, sampleRate, playbackRate, blockFrames,
          lookAheadSeconds: 20, minimumLeadSeconds: 0.05
        });
        assert.equal(context.sources.length, 2);
        const expectedDuration = blockFrames / sampleRate / playbackRate;
        const actualDuration = context.sources[1].startAt - context.sources[0].startAt;
        assert.ok(Math.abs(actualDuration - expectedDuration) < 0.0000001);
        assert.equal(scheduler.nextFrame, blockFrames * 2);
        scheduler.stop();
      }
    }
  }
});

test("PCM scheduler detects sub-millisecond underruns and freezes its clock", async () => {
  const { PcmOutputScheduler } = createEngineClass();
  const context = createMockOutputContext();
  const chunks = [
    makePcmChunk(0, [1, 2, 3, 4]),
    makePcmChunk(4, [5, 6, 7, 8])
  ];
  const queue = {
    maxChunkFrames: 4,
    async readAsync() { return chunks.length ? chunks.shift() : null; },
    cancel() {}
  };
  const underruns = [];
  const scheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 0.0001,
    minimumLeadSeconds: 0.00005,
    onUnderrun: detail => underruns.push(detail)
  });
  await scheduler.start(queue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 4, startBufferFrames: 4,
    lookAheadSeconds: 0.0001, minimumLeadSeconds: 0.00005
  });

  context.currentTime = 10.00105;
  await scheduler.pump();
  assert.equal(underruns.length, 1);
  assert.ok(underruns[0].gapSeconds > 0.0005);
  assert.equal(scheduler.currentFrame, 4);
  context.currentTime = 10.001225;
  assert.equal(scheduler.currentFrame, 5);
  scheduler.stop();
});


test("PCM scheduler waits for its startup reserve but permits short tracks to reach EOF", async () => {
  const { PcmOutputScheduler } = createEngineClass();
  const context = createMockOutputContext();
  let releaseSecond;
  let notifySecondRead;
  const secondReadStarted = new Promise(resolve => { notifySecondRead = resolve; });
  let reads = 0;
  const queue = {
    maxChunkFrames: 4,
    async readAsync() {
      reads++;
      if (reads === 1) return makePcmChunk(0, [1, 2, 3, 4]);
      if (reads === 2) return new Promise(resolve => {
        releaseSecond = resolve;
        notifySecondRead();
      });
      return null;
    },
    cancel() {}
  };
  const scheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 1, minimumLeadSeconds: 0.05
  });
  const starting = scheduler.start(queue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 4, startBufferFrames: 8,
    lookAheadSeconds: 1, minimumLeadSeconds: 0.05
  });
  await secondReadStarted;
  assert.equal(typeof releaseSecond, "function");
  assert.equal(context.sources.length, 0);
  releaseSecond(makePcmChunk(4, [5, 6, 7, 8]));
  await starting;
  assert.equal(context.sources.length, 2);
  scheduler.stop();

  const shortContext = createMockOutputContext();
  const shortChunks = [makePcmChunk(20, [1, 2, 3, 4])];
  const shortQueue = {
    maxChunkFrames: 4,
    async readAsync() { return shortChunks.length ? shortChunks.shift() : null; },
    cancel() {}
  };
  const shortScheduler = new PcmOutputScheduler(shortContext, { connect() {} }, {
    lookAheadSeconds: 1, minimumLeadSeconds: 0.05
  });
  await shortScheduler.start(shortQueue, {
    startFrame: 20, sampleRate: 8000, playbackRate: 1,
    blockFrames: 4, startBufferFrames: 8,
    lookAheadSeconds: 1, minimumLeadSeconds: 0.05
  });
  assert.equal(shortContext.sources.length, 1);
  assert.equal(shortScheduler.eof, true);
  shortContext.sources[0].finish();
  assert.equal(shortScheduler.active, false);
});


test("PCM scheduler can drain old scheduled audio into a new settings queue without a frame gap", async () => {
  const { PcmOutputScheduler } = createEngineClass();
  const context = createMockOutputContext();
  const oldQueue = {
    maxChunkFrames: 1024,
    async readAsync() {
      return {
        startFrame: 0, sampleRate: 8000, frameCount: 1024,
        left: new Float32Array(1024), right: new Float32Array(1024)
      };
    },
    cancel() { this.cancelled = true; }
  };
  const drained = [];
  const ended = [];
  const oldScheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05,
    onDrained: frame => drained.push(frame),
    onEnded: frame => ended.push(frame)
  });
  await oldScheduler.start(oldQueue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });

  const handoff = oldScheduler.drainForHandoff();
  assert.equal(handoff.startFrame, 1024);
  assert.equal(handoff.startAtTime, 10.178);
  assert.equal(oldQueue.cancelled, true);
  assert.equal(oldScheduler.active, true);

  const newQueue = {
    maxChunkFrames: 1024,
    async readAsync() {
      return {
        startFrame: 1024, sampleRate: 8000, frameCount: 1024,
        left: new Float32Array(1024), right: new Float32Array(1024)
      };
    },
    cancel() {}
  };
  const newScheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  await newScheduler.start(newQueue, {
    startFrame: handoff.startFrame, startAtTime: handoff.startAtTime,
    sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });

  assert.equal(context.sources.length, 2);
  assert.equal(context.sources[1].startAt, context.sources[0].startAt + 1024 / 8000);
  assert.equal(newScheduler.underrunCount, 0);
  context.sources[0].finish();
  assert.deepEqual(drained, [1024]);
  assert.deepEqual(ended, []);
  newScheduler.stop();
});

test("late PCM settings handoff freezes the frame clock instead of skipping frames", async () => {
  const { PcmOutputScheduler } = createEngineClass();
  const context = createMockOutputContext();
  const oldQueue = {
    maxChunkFrames: 1024,
    async readAsync() {
      return {
        startFrame: 0, sampleRate: 8000, frameCount: 1024,
        left: new Float32Array(1024), right: new Float32Array(1024)
      };
    },
    cancel() {}
  };
  const oldScheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  await oldScheduler.start(oldQueue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  const handoff = oldScheduler.drainForHandoff();
  context.currentTime = 10.2;
  context.sources[0].finish();

  const chunks = [{
    startFrame: handoff.startFrame, sampleRate: 8000, frameCount: 1024,
    left: new Float32Array(1024), right: new Float32Array(1024)
  }];
  const newQueue = {
    maxChunkFrames: 1024,
    async readAsync() { return chunks.length ? chunks.shift() : null; },
    cancel() {}
  };
  const underruns = [];
  const newScheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05,
    onUnderrun: detail => underruns.push(detail)
  });
  await newScheduler.start(newQueue, {
    startFrame: handoff.startFrame, startAtTime: handoff.startAtTime,
    sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });

  assert.equal(context.sources[1].startAt, 10.25);
  assert.equal(underruns.length, 1);
  assert.equal(underruns[0].frame, 1024);
  assert.equal(newScheduler.currentFrame, 1024);
  context.currentTime = 10.250125;
  assert.equal(newScheduler.currentFrame, 1025);
  newScheduler.stop();
});


test("PCM scheduler handoff invalidates an in-flight producer read without scheduling stale frames", async () => {
  const { PcmOutputScheduler } = createEngineClass();
  const context = createMockOutputContext();
  let releaseSecond;
  const queue = {
    maxChunkFrames: 1024,
    async readAsync() {
      if (!this.sentFirst) {
        this.sentFirst = true;
        return {
          startFrame: 0, sampleRate: 8000, frameCount: 1024,
          left: new Float32Array(1024), right: new Float32Array(1024)
        };
      }
      return new Promise(resolve => { releaseSecond = resolve; });
    },
    cancel() { this.cancelled = true; }
  };
  const drained = [];
  const scheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05,
    onDrained: frame => drained.push(frame)
  });
  await scheduler.start(queue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });

  context.currentTime = 10.2;
  const pendingPump = scheduler.pump();
  await Promise.resolve();
  assert.equal(typeof releaseSecond, "function");
  const handoff = scheduler.drainForHandoff();
  assert.equal(handoff.startFrame, 1024);
  assert.equal(queue.cancelled, true);
  releaseSecond({
    startFrame: 1024, sampleRate: 8000, frameCount: 1024,
    left: new Float32Array(1024), right: new Float32Array(1024)
  });
  await pendingPump;

  assert.equal(context.sources.length, 1);
  assert.equal(scheduler.active, true);
  context.sources[0].finish();
  assert.deepEqual(drained, [1024]);
});


test("PCM graph router keeps one graph input and crossfades session gains safely", () => {
  const { PcmOutputGraphRouter } = createEngineClass();
  const context = createMockOutputContext();
  const routeNode = { connect() {} };
  const graphCalls = [];
  let activeInput = null;
  const setGraphInput = (node, target) => {
    if (activeInput?.node && activeInput.node !== node) {
      try { activeInput.node.disconnect(activeInput.target); } catch (error) {}
    }
    graphCalls.push({ node, target });
    activeInput = node ? { node, target } : null;
    return true;
  };
  const clearGraphInput = (expectedNode, expectedTarget) => {
    if (activeInput?.node !== expectedNode || activeInput.target !== expectedTarget) return false;
    try { expectedNode.disconnect(expectedTarget); } catch (error) {}
    activeInput = null;
    graphCalls.push({ node: null, target: expectedTarget });
    return true;
  };
  assert.throws(
    () => new PcmOutputGraphRouter(context, routeNode, setGraphInput),
    /AudioContext, route node, and graph input setter/
  );
  assert.throws(
    () => new PcmOutputGraphRouter(context, routeNode, () => false, clearGraphInput),
    /could not be connected/
  );
  const failedBus = context.gains[context.gains.length - 1];
  assert.equal(failedBus.disconnected, true);

  const router = new PcmOutputGraphRouter(context, routeNode, setGraphInput, clearGraphInput);
  assert.equal(activeInput.node, router.bus);
  assert.equal(activeInput.target, routeNode);

  const oldGain = router.createSessionGain(1);
  const newGain = router.createSessionGain(0);
  assert.equal(oldGain.connectedTo, router.bus);
  assert.equal(newGain.connectedTo, router.bus);
  assert.equal(router.crossfade(oldGain, newGain, 12, 0.01), 12.01);
  assert.deepEqual(oldGain.gain.events, [
    ["cancel", 12], ["set", 1, 12], ["ramp", 0, 12.01]
  ]);
  assert.deepEqual(newGain.gain.events, [
    ["cancel", 12], ["set", 0, 12], ["ramp", 1, 12.01]
  ]);
  assert.equal(router.crossfade(newGain, oldGain, 13, 0.02), 13.02);
  assert.deepEqual(oldGain.gain.events.slice(-3), [
    ["cancel", 13], ["set", 0, 13], ["ramp", 1, 13.02]
  ]);
  assert.deepEqual(newGain.gain.events.slice(-3), [
    ["cancel", 13], ["set", 1, 13], ["ramp", 0, 13.02]
  ]);
  assert.throws(() => router.crossfade(oldGain, oldGain, 12, 0.01), /unknown session gain/);
  assert.throws(() => router.createSessionGain(1.5), /between 0 and 1/);

  assert.equal(router.retireSessionGain(oldGain), true);
  assert.equal(oldGain.disconnected, true);
  assert.equal(router.attach(), true);
  assert.equal(activeInput.node, router.bus);
  assert.equal(router.detach(), true);
  assert.equal(activeInput, null);
  assert.equal(router.attach(), true);
  assert.equal(activeInput.node, router.bus);

  const fallbackNode = { connect() {} };
  const fallbackTarget = { connect() {} };
  setGraphInput(fallbackNode, fallbackTarget);
  assert.equal(activeInput.node, fallbackNode);
  assert.equal(router.detach(), false);
  router.dispose();
  assert.equal(activeInput.node, fallbackNode);
  assert.equal(newGain.disconnected, true);
  assert.equal(router.bus.disconnected, true);
  assert.equal(graphCalls.length, 5);
  assert.throws(() => router.attach(), /disposed/);
  router.dispose();

  const ownedRouter = new PcmOutputGraphRouter(context, routeNode, setGraphInput, clearGraphInput);
  const ownedBus = ownedRouter.bus;
  ownedRouter.dispose();
  assert.equal(activeInput, null);
  assert.equal(ownedBus.disconnected, true);
  assert.equal(graphCalls[graphCalls.length - 1].node, null);
});


test("audio graph input functions use transactional ownership and preserve fallback", () => {
  const ownerStart = engineSource.indexOf("class PcmGraphInputOwnership {");
  const ownerEnd = engineSource.indexOf("class PcmOutputGraphRouter {", ownerStart);
  assert.ok(ownerStart >= 0 && ownerEnd > ownerStart, "PCM graph ownership class must exist");
  const ownerSource = engineSource.slice(ownerStart, ownerEnd);
  const ownerDecl = "let graphInputOwnership = null;";
  const getStart = audioSource.indexOf("function getGraphInputOwnership()");
  const clearEnd = audioSource.indexOf("\n  }", audioSource.indexOf("function clearGraphInputNode(", getStart)) + 4;
  assert.ok(getStart >= 0 && clearEnd > getStart, "audio graph ownership functions must exist");
  const audioOwnershipSource = audioSource.slice(getStart, clearEnd);
  const events = [];
  const targetA = {};
  const targetB = {};
  const makeNode = name => ({
    connect(target) { events.push([name, "connect", target]); },
    disconnect(target) { events.push([name, "disconnect", target]); }
  });
  const mediaNode = makeNode("media");
  const pcmBus = makeNode("pcm");
  const fallbackNode = makeNode("fallback");
  const sandbox = { filters: [targetA] };
  vm.runInNewContext(`
    ${ownerSource}
    ${ownerDecl}
    ${audioOwnershipSource}
    this.setGraphInputNode = setGraphInputNode;
    this.clearGraphInputNode = clearGraphInputNode;
    this.getOwner = () => graphInputOwnership;
  `, sandbox);
  assert.equal(sandbox.setGraphInputNode(mediaNode, targetA), true);
  assert.equal(sandbox.setGraphInputNode(pcmBus, targetB), true);
  assert.equal(sandbox.getOwner().activeNode, pcmBus);
  assert.equal(sandbox.getOwner().activeTarget, targetB);
  assert.equal(events.some(event => event[0] === "media" && event[1] === "disconnect" && event[2] === targetA), true);
  assert.equal(sandbox.setGraphInputNode(fallbackNode, targetA), true);
  assert.equal(sandbox.getOwner().activeNode, fallbackNode);
  assert.equal(sandbox.clearGraphInputNode(pcmBus, targetB), false);
  assert.equal(sandbox.getOwner().activeNode, fallbackNode);
  assert.equal(sandbox.clearGraphInputNode(fallbackNode, targetA), true);
  assert.equal(sandbox.getOwner().activeNode, null);
});


test("PCM pump loop refills at a bounded cadence and cancels stale timers", async () => {
  const { PcmOutputScheduler, PcmOutputPumpLoop } = createEngineClass();
  const context = createMockOutputContext();
  const timerTasks = new Map();
  let timerId = 0;
  const schedule = (callback, delay) => {
    const id = ++timerId;
    timerTasks.set(id, { callback, delay });
    return id;
  };
  const cancel = id => timerTasks.delete(id);
  const chunks = [0, 1024, 2048].map(startFrame => ({
    startFrame, sampleRate: 8000, frameCount: 1024,
    left: new Float32Array(1024), right: new Float32Array(1024)
  }));
  const queue = {
    maxChunkFrames: 1024,
    async readAsync() { return chunks.shift() || null; },
    cancel() { this.cancelled = true; }
  };
  const scheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  const loop = new PcmOutputPumpLoop(scheduler, {
    intervalMs: 25, schedule, cancel
  });

  await loop.start(queue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  assert.equal(context.sources.length, 1);
  assert.equal(timerTasks.size, 1);
  assert.equal(timerTasks.values().next().value.delay, 25);

  const [firstTimerId, firstTimer] = timerTasks.entries().next().value;
  timerTasks.delete(firstTimerId);
  context.currentTime = 10.08;
  firstTimer.callback();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(context.sources.length, 2);
  assert.equal(scheduler.underrunCount, 0);
  assert.equal(timerTasks.size, 1);

  const stale = timerTasks.values().next().value.callback;
  loop.stop();
  assert.equal(queue.cancelled, true);
  assert.equal(timerTasks.size, 0);
  stale();
  await Promise.resolve();
  assert.equal(context.sources.length, 2);
  assert.equal(loop.active, false);
});

test("PCM pump loop waits for an in-flight read before starting a replacement session", async () => {
  const { PcmOutputScheduler, PcmOutputPumpLoop } = createEngineClass();
  const context = createMockOutputContext();
  const timerTasks = new Map();
  let timerId = 0;
  const schedule = (callback, delay) => {
    const id = ++timerId;
    timerTasks.set(id, callback);
    return id;
  };
  const cancel = id => timerTasks.delete(id);
  let releaseRead;
  const oldQueue = {
    maxChunkFrames: 1024,
    reads: 0,
    async readAsync() {
      this.reads++;
      if (this.reads === 1) {
        return {
          startFrame: 0, sampleRate: 8000, frameCount: 1024,
          left: new Float32Array(1024), right: new Float32Array(1024)
        };
      }
      return new Promise(resolve => { releaseRead = resolve; });
    },
    cancel() {
      this.cancelled = true;
      releaseRead?.(null);
    }
  };
  const scheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  const loop = new PcmOutputPumpLoop(scheduler, {
    intervalMs: 25, schedule, cancel
  });
  await loop.start(oldQueue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });

  const [timerKey, timerCallback] = timerTasks.entries().next().value;
  timerTasks.delete(timerKey);
  context.currentTime = 10.1;
  timerCallback();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(typeof releaseRead, "function");

  loop.stop();
  assert.equal(oldQueue.cancelled, true);

  const newQueue = {
    maxChunkFrames: 1024,
    async readAsync() {
      return {
        startFrame: 1024, sampleRate: 8000, frameCount: 1024,
        left: new Float32Array(1024), right: new Float32Array(1024)
      };
    },
    cancel() { this.cancelled = true; }
  };
  await loop.start(newQueue, {
    startFrame: 1024, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  assert.equal(loop.active, true);
  assert.equal(scheduler.active, true);
  assert.equal(context.sources.length, 2);
  loop.stop();
});


function createStreamingResponse(buffer, options = {}) {
  const chunks = options.chunks || [new Uint8Array(buffer)];
  const contentLength = Object.prototype.hasOwnProperty.call(options, "contentLength")
    ? options.contentLength
    : buffer.byteLength;
  let chunkIndex = 0;
  let readCount = 0;
  let cancelled = false;
  let readerCreated = false;
  let arrayBufferCalls = 0;
  const body = {
    getReader() {
      readerCreated = true;
      return {
        async read() {
          readCount++;
          if (cancelled || chunkIndex >= chunks.length) return { done: true };
          return { done: false, value: chunks[chunkIndex++] };
        },
        async cancel() { cancelled = true; },
        releaseLock() {}
      };
    },
    async cancel() { cancelled = true; }
  };
  const response = {
    ok: true,
    headers: {
      get(name) {
        return name.toLowerCase() === "content-length" && contentLength !== null
          ? String(contentLength)
          : null;
      }
    },
    body,
    async arrayBuffer() {
      arrayBufferCalls++;
      return buffer;
    }
  };
  response.stats = {
    get readCount() { return readCount; },
    get cancelled() { return cancelled; },
    get readerCreated() { return readerCreated; },
    get arrayBufferCalls() { return arrayBufferCalls; }
  };
  return response;
}

test("PCM preparation budgets compressed copies together with estimated decoded PCM", async () => {
  let decodeCalls = 0;
  const compressed = new ArrayBuffer(60);
  const { Engine } = createEngineClass(MockWorker, {
    fetch: async () => createStreamingResponse(compressed),
    audioCtx: {
      sampleRate: 48000,
      async decodeAudioData() {
        decodeCalls++;
        throw new Error("decode should not run when peak memory exceeds budget");
      }
    },
    state: {
      eqState: { gains: [0, 0, 0, 0, 0] },
      pitchSemitones: 0,
      currentSong: { name: "sample.mp3", mimeType: "audio/mpeg", duration: 1 }
    },
    ensureGraph() {}
  });
  const engine = new Engine();
  engine.sourceUrl = "https://music-player.invalid/audio";
  engine.maxPcmBytes = 384100;

  await assert.rejects(
    () => engine.prepare(),
    /exceed the PCM memory budget before decoding/
  );
  assert.equal(decodeCalls, 0);
  assert.equal(engine.buffer, null);
});

test("PCM preparation cancels an oversized Content-Length before reading or allocating the body", async () => {
  const compressed = new ArrayBuffer(120);
  const response = createStreamingResponse(compressed);
  let decodeCalls = 0;
  const { Engine } = createEngineClass(MockWorker, {
    fetch: async () => response,
    audioCtx: {
      sampleRate: 48000,
      async decodeAudioData() { decodeCalls++; throw new Error("decode must not run"); }
    },
    state: {
      eqState: { gains: [0, 0, 0, 0, 0] },
      pitchSemitones: 0,
      currentSong: { name: "oversized.mp3", duration: 1 }
    },
    ensureGraph() {}
  });
  const engine = new Engine();
  engine.sourceUrl = "https://music-player.invalid/oversized";
  engine.maxPcmBytes = 200;

  await assert.rejects(() => engine.prepare(), /Compressed source exceeds the PCM memory budget/);
  assert.equal(response.stats.readerCreated, false);
  assert.equal(response.stats.readCount, 0);
  assert.equal(response.stats.cancelled, true);
  assert.equal(response.stats.arrayBufferCalls, 0);
  assert.equal(decodeCalls, 0);
});

test("PCM preparation enforces a cumulative byte cap when Content-Length is unknown", async () => {
  const compressed = new ArrayBuffer(120);
  const response = createStreamingResponse(compressed, {
    contentLength: null,
    chunks: [new Uint8Array(60), new Uint8Array(60)]
  });
  let decodeCalls = 0;
  const { Engine } = createEngineClass(MockWorker, {
    fetch: async () => response,
    audioCtx: {
      sampleRate: 48000,
      async decodeAudioData() { decodeCalls++; throw new Error("decode must not run"); }
    },
    state: {
      eqState: { gains: [0, 0, 0, 0, 0] },
      pitchSemitones: 0,
      currentSong: { name: "unknown-length.mp3", duration: 1 }
    },
    ensureGraph() {}
  });
  const engine = new Engine();
  engine.sourceUrl = "https://music-player.invalid/unknown-length";
  engine.maxPcmBytes = 200;

  await assert.rejects(() => engine.prepare(), /Compressed source exceeds the PCM memory budget/);
  assert.equal(response.stats.readerCreated, true);
  assert.equal(response.stats.readCount, 2);
  assert.equal(response.stats.cancelled, true);
  assert.equal(response.stats.arrayBufferCalls, 0);
  assert.equal(decodeCalls, 0);
});

function makeWaveHeader(channels) {
  const buffer = new ArrayBuffer(44);
  const view = new DataView(buffer);
  const writeAscii = (offset, value) => {
    for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, 48000, true);
  view.setUint32(28, 48000 * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, 0, true);
  return buffer;
}

test("PCM preparation detects multichannel WAV and falls back before decoding", async () => {
  let decodeCalls = 0;
  const compressed = makeWaveHeader(6);
  const { Engine } = createEngineClass(MockWorker, {
    fetch: async () => createStreamingResponse(compressed),
    audioCtx: {
      sampleRate: 48000,
      async decodeAudioData() {
        decodeCalls++;
        throw new Error("multichannel WAV must use MediaElement playback");
      }
    },
    state: {
      eqState: { gains: [0, 0, 0, 0, 0] },
      pitchSemitones: 0,
      currentSong: { name: "surround.wav", mimeType: "audio/wav", duration: 120 }
    },
    ensureGraph() {}
  });
  const engine = new Engine();
  engine.sourceUrl = "https://music-player.invalid/surround.wav";

  await assert.rejects(() => engine.prepare(), /source has 6 channels and requires MediaElement playback/);
  assert.equal(decodeCalls, 0);
  assert.equal(engine.buffer, null);
});

test("PCM preparation uses a conservative 32-channel estimate for unknown containers", async () => {
  let decodeCalls = 0;
  const compressed = new ArrayBuffer(128);
  const { Engine } = createEngineClass(MockWorker, {
    fetch: async () => createStreamingResponse(compressed),
    audioCtx: {
      sampleRate: 48000,
      async decodeAudioData() {
        decodeCalls++;
        throw new Error("decode must not run above the conservative channel budget");
      }
    },
    state: {
      eqState: { gains: [0, 0, 0, 0, 0] },
      pitchSemitones: 0,
      currentSong: { name: "unknown-audio.bin", mimeType: "application/octet-stream", duration: 60 }
    },
    ensureGraph() {}
  });
  const engine = new Engine();
  engine.sourceUrl = "https://music-player.invalid/unknown-audio.bin";
  engine.maxPcmBytes = 64 * 1024 * 1024;

  await assert.rejects(() => engine.prepare(), /exceed the PCM memory budget before decoding/);
  assert.equal(decodeCalls, 0);
  assert.equal(engine.buffer, null);
});

test("local audio Proxy falls back to MediaElement when PCM preparation rejects a channel layout", async () => {
  const start = stateSource.indexOf("const audio = new Proxy(mediaElement, {");
  const end = stateSource.indexOf("\n  let audioCtx", start);
  assert.ok(start >= 0 && end > start, "audio Proxy source must exist");
  const proxySource = stateSource.slice(start, end);
  const events = [];
  const mediaElement = {
    removeAttribute() {},
    load() {},
    async play() { events.push("media-element-play"); return true; }
  };
  let bufferedPlaybackMode = false;
  const bufferedPlaybackEngine = {
    setSource(url) { this.sourceUrl = url; },
    buffer: {},
    async play() { throw new Error("multichannel PCM is not supported"); },
    clear() {}
  };
  const sandbox = {
    mediaElement,
    navigator: { userAgent: "Desktop", deviceMemory: 0 },
    window: { __musicPlayerVerifyOutputSafetyBeforePlayback: async () => { events.push("output-safety-check"); return true; } },
    state: { currentSong: { mediaType: "audio" } },
    bufferedPlaybackEngine,
    bufferedPlaybackMode,
    canUseBufferedPlayback: () => true,
    async switchBufferedPlaybackToMediaElement() {
      events.push("media-element-fallback");
      bufferedPlaybackMode = false;
      sandbox.bufferedPlaybackMode = false;
      return true;
    },
    async resumeAudioCtx() {},
    setGraphInputNode() {},
    sourceNode: {},
    filters: []
  };
  vm.runInNewContext(proxySource + "\nthis.testAudio = audio;", sandbox);
  sandbox.testAudio.src = "blob:multichannel-test";
  await sandbox.testAudio.play();

  assert.deepEqual(events, ["media-element-fallback", "output-safety-check", "media-element-play"]);
});

test("PCM preparation refuses an unknown duration before allocating decoded audio", async () => {
  const compressed = new ArrayBuffer(100);
  let decodeCalls = 0;
  const { Engine } = createEngineClass(MockWorker, {
    fetch: async () => createStreamingResponse(compressed),
    audioCtx: {
      sampleRate: 48000,
      async decodeAudioData() {
        decodeCalls++;
        throw new Error("decode must not run without a duration estimate");
      }
    },
    state: {
      eqState: { gains: [0, 0, 0, 0, 0] },
      pitchSemitones: 0,
      currentSong: null
    },
    ensureGraph() {}
  });
  const engine = new Engine();
  engine.sourceUrl = "https://music-player.invalid/audio";

  await assert.rejects(
    () => engine.prepare(),
    /duration is unavailable; PCM memory use cannot be estimated safely/
  );
  assert.equal(decodeCalls, 0);
  assert.equal(engine.buffer, null);
});

test("PCM preparation checks actual compressed-plus-decoded peak if duration metadata underestimates", async () => {
  const compressed = new ArrayBuffer(100);
  let decodeCalls = 0;
  const samples = new Float32Array(101);
  const { Engine } = createEngineClass(MockWorker, {
    fetch: async () => createStreamingResponse(compressed),
    audioCtx: {
      sampleRate: 48000,
      async decodeAudioData() {
        decodeCalls++;
        return {
          length: 101,
          numberOfChannels: 2,
          duration: 101 / 48000,
          sampleRate: 48000,
          getChannelData() { return samples; }
        };
      }
    },
    state: {
      eqState: { gains: [0, 0, 0, 0, 0] },
      pitchSemitones: 0,
      currentSong: { name: "sample.mp3", mimeType: "audio/mpeg", duration: 0.001 }
    },
    ensureGraph() {}
  });
  const engine = new Engine();
  engine.sourceUrl = "https://music-player.invalid/audio";
  engine.maxPcmBytes = 700;

  await assert.rejects(
    () => engine.prepare(),
    /Compressed and decoded PCM exceed the available memory budget/
  );
  assert.equal(decodeCalls, 1);
  assert.equal(engine.buffer, null);
});

test("fallback invalidates an in-flight decode without surfacing a stale play failure", async () => {
  let finishDecode;
  let markDecodeStarted;
  const decodeStarted = new Promise(resolve => { markDecodeStarted = resolve; });
  const { Engine } = createEngineClass(MockWorker, {
    fetch: async () => createStreamingResponse(new ArrayBuffer(100)),
    audioCtx: {
      sampleRate: 48000,
      decodeAudioData() {
        markDecodeStarted();
        return new Promise(resolve => { finishDecode = resolve; });
      }
    },
    state: {
      eqState: { gains: [0, 0, 0, 0, 0] },
      pitchSemitones: 0,
      currentSong: { name: "sample.mp3", mimeType: "audio/mpeg", duration: 1 }
    },
    ensureGraph() {},
    resumeAudioCtx: async () => {},
    canUseBufferedPlayback: () => true
  });
  const engine = new Engine();
  engine.sourceUrl = "blob:pcm-fallback-race";
  const playRequest = engine.play();
  await decodeStarted;
  engine.releaseForFallback();
  finishDecode({});
  await playRequest;

  assert.equal(engine.buffer, null);
  assert.equal(engine.playRequested, false);
  assert.equal(engine.paused, true);
});


test("PCM prebuffer queue streams a long sequence within a two-chunk ring capacity", async () => {
  const { RingBuffer, PcmPrebufferQueue } = createEngineClass();
  const chunkFrames = 4096;
  const chunkCount = 128;
  const ring = new RingBuffer(chunkFrames * 2);
  ring.clear(0);
  async function* produce() {
    for (let index = 0; index < chunkCount; index++) {
      const startFrame = index * chunkFrames;
      const left = new Float32Array(chunkFrames);
      const right = new Float32Array(chunkFrames);
      left.fill(index);
      right.fill(-index);
      yield {
        startFrame, sampleRate: 48000, frameCount: chunkFrames,
        left, right
      };
    }
  }
  const queue = new PcmPrebufferQueue(ring, produce(), chunkFrames).start();
  let expectedFrame = 0;
  let consumedChunks = 0;
  while (true) {
    const chunk = await queue.readAsync(chunkFrames);
    if (!chunk) break;
    assert.equal(chunk.startFrame, expectedFrame);
    assert.equal(chunk.frameCount, chunkFrames);
    assert.equal(chunk.left[0], consumedChunks);
    assert.equal(chunk.right[0], -consumedChunks);
    expectedFrame += chunk.frameCount;
    consumedChunks++;
  }
  assert.equal(consumedChunks, chunkCount);
  assert.equal(expectedFrame, chunkCount * chunkFrames);
  assert.equal(ring.availableFrames, 0);
  assert.equal(ring.capacityFrames, chunkFrames * 2);
  assert.equal(ring.left.byteLength + ring.right.byteLength, chunkFrames * 2 * 2 * 4);
  assert.equal(queue.done, true);
});


test("PCM worker keeps a multi-chunk 192 kHz maximum-pitch stream contiguous", async () => {
  const { Engine } = createEngineClass();
  const engine = new Engine();
  const sampleRate = 192000;
  const durationSeconds = 1;
  const length = sampleRate * durationSeconds;
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let index = 0; index < length; index++) {
    left[index] = Math.sin(index * 0.0007) * 0.5;
    right[index] = Math.cos(index * 0.0009) * 0.5;
  }
  engine.buffer = {
    sampleRate,
    length,
    duration: durationSeconds,
    numberOfChannels: 2,
    getChannelData(channel) { return channel === 0 ? left : right; }
  };

  let expectedFrame = 0;
  let chunkCount = 0;
  for await (const chunk of engine.iterateProcessedChunks({
    chunkFrames: 32768,
    eqGains: [0, 0, 0, 0, 0],
    pitch: 2
  })) {
    assert.equal(chunk.startFrame, expectedFrame);
    assert.ok(chunk.frameCount > 0 && chunk.frameCount <= 32768);
    for (let index = 0; index < chunk.frameCount; index += 4096) {
      assert.ok(Number.isFinite(chunk.left[index]));
      assert.ok(Number.isFinite(chunk.right[index]));
    }
    expectedFrame += chunk.frameCount;
    chunkCount++;
  }
  assert.equal(expectedFrame, length);
  assert.ok(chunkCount >= 6);
  engine.disposeProcessorWorker();
});


test("PCM pump loop fails closed when timer registration is unavailable", async () => {
  const { PcmOutputScheduler, PcmOutputPumpLoop } = createEngineClass();
  const context = createMockOutputContext();
  const queue = {
    maxChunkFrames: 1024,
    async readAsync() {
      return {
        startFrame: 0, sampleRate: 8000, frameCount: 1024,
        left: new Float32Array(1024), right: new Float32Array(1024)
      };
    },
    cancel() { this.cancelled = true; }
  };
  const errors = [];
  const scheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  const loop = new PcmOutputPumpLoop(scheduler, {
    intervalMs: 25,
    schedule() { throw new Error("timer registration failed"); },
    cancel() {},
    onError(error) { errors.push(error.message); }
  });

  await assert.rejects(
    () => loop.start(queue, {
      startFrame: 0, sampleRate: 8000, playbackRate: 1,
      blockFrames: 1024, startBufferFrames: 1024,
      lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
    }),
    /timer registration failed/
  );
  assert.equal(loop.active, false);
  assert.equal(scheduler.active, false);
  assert.equal(queue.cancelled, true);
  assert.equal(context.sources[0].stopped, true);
  assert.deepEqual(errors, ["timer registration failed"]);
});


test("PCM pump loop treats immediate EOF and cancelled startup as normal lifecycle outcomes", async () => {
  const { PcmOutputScheduler, PcmOutputPumpLoop } = createEngineClass();
  const context = createMockOutputContext();
  const timers = new Map();
  let timerId = 0;
  const schedule = (callback, delay) => {
    const id = ++timerId;
    timers.set(id, { callback, delay });
    return id;
  };
  const cancel = id => timers.delete(id);

  const endedFrames = [];
  const endedScheduler = new PcmOutputScheduler(context, { connect() {} }, {
    onEnded: frame => endedFrames.push(frame)
  });
  const endedLoop = new PcmOutputPumpLoop(endedScheduler, { schedule, cancel });
  const eofQueue = {
    maxChunkFrames: 1024,
    async readAsync() { return null; },
    cancel() {}
  };
  await endedLoop.start(eofQueue, {
    startFrame: 0, sampleRate: 48000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024
  });
  assert.equal(endedScheduler.active, false);
  assert.equal(endedLoop.active, false);
  assert.equal(timers.size, 0);
  assert.deepEqual(endedFrames, [0]);

  let releaseRead;
  const waitingQueue = {
    maxChunkFrames: 1024,
    async readAsync() {
      return new Promise(resolve => { releaseRead = resolve; });
    },
    cancel() { releaseRead?.(null); }
  };
  const waitingScheduler = new PcmOutputScheduler(context, { connect() {} });
  const waitingLoop = new PcmOutputPumpLoop(waitingScheduler, { schedule, cancel });
  const startPromise = waitingLoop.start(waitingQueue, {
    startFrame: 4096, sampleRate: 48000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024
  });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(typeof releaseRead, "function");
  waitingLoop.stop();
  const startResult = await startPromise;
  assert.equal(startResult, false);
  assert.equal(waitingScheduler.active, false);
  assert.equal(waitingLoop.active, false);
  assert.equal(timers.size, 0);
});


test("PCM session controller owns graph routing and cleans up on pause/dispose", async () => {
  const { PcmOutputGraphRouter, PcmPlaybackSessionController } = createEngineClass();
  const context = createMockOutputContext();
  const routeNode = { connect() {} };
  let activeInput = null;
  const setGraphInput = (node, target) => {
    if (activeInput?.node && activeInput.node !== node) {
      try { activeInput.node.disconnect(activeInput.target); } catch (error) {}
    }
    activeInput = node ? { node, target } : null;
    return true;
  };
  const clearGraphInput = (node, target) => {
    if (activeInput?.node !== node || activeInput.target !== target) return false;
    try { node.disconnect(target); } catch (error) {}
    activeInput = null;
    return true;
  };
  const router = new PcmOutputGraphRouter(context, routeNode, setGraphInput, clearGraphInput);
  const timers = new Map();
  let timerId = 0;
  const controller = new PcmPlaybackSessionController(context, router, {
    intervalMs: 25,
    schedule(callback, delay) {
      const id = ++timerId;
      timers.set(id, { callback, delay });
      return id;
    },
    cancel(id) { timers.delete(id); }
  });
  const queue = {
    maxChunkFrames: 1024,
    async readAsync() {
      return {
        startFrame: 0, sampleRate: 8000, frameCount: 1024,
        left: new Float32Array(1024), right: new Float32Array(1024)
      };
    },
    cancel() { this.cancelled = true; }
  };

  const session = await controller.start(queue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  assert.equal(controller.state, "running");
  assert.equal(controller.activeSession, session);
  assert.equal(controller.currentFrame, 0);
  assert.equal(activeInput.node, router.bus);
  assert.equal(session.gain.gain.value, 1);

  const stoppedFrame = controller.stop();
  assert.equal(stoppedFrame, 0);
  assert.equal(controller.state, "paused");
  assert.equal(controller.activeSession, null);
  assert.equal(queue.cancelled, true);
  assert.equal(session.gain.disconnected, true);
  assert.equal(activeInput.node, router.bus);

  controller.dispose();
  assert.equal(controller.state, "disposed");
  assert.equal(activeInput, null);
  assert.equal(router.bus.disconnected, true);
});

test("PCM session controller hands off contiguous frames and retires the old gain", async () => {
  const { PcmOutputGraphRouter, PcmPlaybackSessionController } = createEngineClass();
  const context = createMockOutputContext();
  const routeNode = { connect() {} };
  let activeInput = null;
  const setGraphInput = (node, target) => {
    if (activeInput?.node && activeInput.node !== node) {
      try { activeInput.node.disconnect(activeInput.target); } catch (error) {}
    }
    activeInput = node ? { node, target } : null;
    return true;
  };
  const clearGraphInput = (node, target) => {
    if (activeInput?.node !== node || activeInput.target !== target) return false;
    try { node.disconnect(target); } catch (error) {}
    activeInput = null;
    return true;
  };
  const router = new PcmOutputGraphRouter(context, routeNode, setGraphInput, clearGraphInput);
  const controller = new PcmPlaybackSessionController(context, router);
  const makeQueue = startFrame => ({
    maxChunkFrames: 1024,
    async readAsync() {
      return {
        startFrame, sampleRate: 8000, frameCount: 1024,
        left: new Float32Array(1024), right: new Float32Array(1024)
      };
    },
    cancel() { this.cancelled = true; }
  });
  const oldQueue = makeQueue(0);
  const oldSession = await controller.start(oldQueue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  let factoryBoundary = null;
  const result = await controller.handoff(async boundary => {
    factoryBoundary = boundary;
    return makeQueue(boundary.startFrame);
  }, {
    sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05,
    crossfadeSeconds: 0.02
  });

  assert.deepEqual(factoryBoundary, result.handoff);
  assert.equal(result.handoff.startFrame, 1024);
  assert.equal(result.handoff.startAtTime, 10.178);
  assert.equal(controller.activeSession, result.session);
  assert.equal(controller.currentFrame, 0);
  context.currentTime = result.session.scheduler.firstScheduledAt + 0.022;
  assert.equal(controller.currentFrame, 1200);
  assert.equal(controller.state, "running");
  assert.equal(oldQueue.cancelled, true);
  assert.equal(result.session.scheduler.firstScheduledAt, result.handoff.startAtTime);
  const oldFade = oldSession.gain.gain.events.slice(-3);
  const newFade = result.session.gain.gain.events.slice(-3);
  assert.ok(Math.abs(oldFade[0][1] - 10.158) < 0.000001);
  assert.ok(Math.abs(oldFade[1][2] - 10.158) < 0.000001);
  assert.equal(oldFade[2][1], 0);
  assert.equal(oldFade[2][2], 10.178);
  assert.ok(Math.abs(newFade[0][1] - 10.158) < 0.000001);
  assert.ok(Math.abs(newFade[1][2] - 10.158) < 0.000001);
  assert.equal(newFade[1][1], 0);
  assert.equal(newFade[2][1], 1);
  assert.equal(newFade[2][2], 10.178);

  context.sources[0].finish();
  assert.equal(oldSession.gain.disconnected, true);
  assert.equal(controller.drainingSessions.size, 0);
  controller.dispose();
  assert.equal(result.session.gain.disconnected, true);
});


test("PCM controller handoff creates the next isolated Worker queue at the exact drain frame", async () => {
  const workers = [];
  class TrackingWorker extends MockWorker {
    constructor() {
      super();
      workers.push(this);
    }
  }
  const { Engine, PcmOutputGraphRouter, PcmPlaybackSessionController } = createEngineClass(TrackingWorker);
  const engine = new Engine();
  engine.buffer = makeMonoBuffer(48000, 2);
  const context = createMockOutputContext();
  const routeNode = { connect() {} };
  let activeInput = null;
  const setGraphInput = (node, target) => {
    if (activeInput?.node && activeInput.node !== node) {
      try { activeInput.node.disconnect(activeInput.target); } catch (error) {}
    }
    activeInput = node ? { node, target } : null;
    return true;
  };
  const clearGraphInput = (node, target) => {
    if (activeInput?.node !== node || activeInput.target !== target) return false;
    try { node.disconnect(target); } catch (error) {}
    activeInput = null;
    return true;
  };
  const router = new PcmOutputGraphRouter(context, routeNode, setGraphInput, clearGraphInput);
  const controller = new PcmPlaybackSessionController(context, router);
  const queueOptions = {
    concurrentSession: true,
    chunkFrames: 1024,
    capacityFrames: 4096,
    eqGains: [0, 0, 0, 0, 0]
  };
  const firstQueue = await engine.createProcessedPcmQueue({ ...queueOptions, startFrame: 0, pitch: 1 });
  const firstSession = await controller.start(firstQueue, {
    startFrame: 0, sampleRate: 48000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.25, minimumLeadSeconds: 0.03
  });

  let factoryBoundary = null;
  let secondQueue = null;
  const handoffResult = await controller.handoff(async boundary => {
    factoryBoundary = boundary;
    secondQueue = await engine.createProcessedPcmQueue({
      ...queueOptions,
      startFrame: boundary.startFrame,
      pitch: 1.5
    });
    return secondQueue;
  }, {
    sampleRate: 48000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.25, minimumLeadSeconds: 0.03,
    crossfadeSeconds: 0.02
  });

  assert.equal(workers.length, 2);
  assert.notEqual(workers[0], workers[1]);
  assert.equal(firstQueue.cancelled, true);
  assert.equal(workers[0].terminated, true);
  assert.equal(handoffResult.handoff.startFrame, factoryBoundary.startFrame);
  assert.equal(handoffResult.session.scheduler.initialFrame, factoryBoundary.startFrame);
  assert.equal(handoffResult.session.scheduler.firstScheduledAt, factoryBoundary.startAtTime);
  assert.equal(controller.activeSession, handoffResult.session);
  assert.equal(controller.state, "running");
  assert.equal(engine.activePcmQueues.has(secondQueue), true);

  controller.dispose();
  engine.cancelProcessedPcmQueue();
  assert.equal(workers.every(worker => worker.terminated), true);
  assert.equal(engine.activePcmQueues.size, 0);
  assert.equal(activeInput, null);
  assert.equal(firstSession.gain.disconnected, true);
});

test("PCM session handoff cancels a factory queue when a newer stop invalidates preparation", async () => {
  const { PcmOutputGraphRouter, PcmPlaybackSessionController } = createEngineClass();
  const context = createMockOutputContext();
  const routeNode = { connect() {} };
  let activeInput = null;
  const setGraphInput = (node, target) => {
    if (activeInput?.node && activeInput.node !== node) {
      try { activeInput.node.disconnect(activeInput.target); } catch (error) {}
    }
    activeInput = node ? { node, target } : null;
    return true;
  };
  const clearGraphInput = (node, target) => {
    if (activeInput?.node !== node || activeInput.target !== target) return false;
    try { node.disconnect(target); } catch (error) {}
    activeInput = null;
    return true;
  };
  const router = new PcmOutputGraphRouter(context, routeNode, setGraphInput, clearGraphInput);
  const controller = new PcmPlaybackSessionController(context, router);
  const makeQueue = startFrame => ({
    maxChunkFrames: 1024,
    async readAsync() {
      return {
        startFrame, sampleRate: 8000, frameCount: 1024,
        left: new Float32Array(1024), right: new Float32Array(1024)
      };
    },
    cancel() { this.cancelled = true; }
  });
  await controller.start(makeQueue(0), {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });

  let resolveFactory;
  const handoffPromise = controller.handoff(() => new Promise(resolve => {
    resolveFactory = resolve;
  }), {
    sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  assert.equal(typeof resolveFactory, "function");
  const handoffBoundary = controller.lastFrame;
  assert.equal(handoffBoundary, 1024);
  context.currentTime = 10.1001;
  const audibleFrameDuringDrain = controller.currentFrame;
  assert.equal(audibleFrameDuringDrain, 400);
  const stoppedFrame = controller.stop();
  assert.equal(stoppedFrame, audibleFrameDuringDrain);
  const staleQueue = makeQueue(1024);
  resolveFactory(staleQueue);

  assert.equal(await handoffPromise, false);
  assert.equal(staleQueue.cancelled, true);
  assert.equal(controller.state, "paused");
  assert.equal(controller.lastFrame, audibleFrameDuringDrain);
  assert.equal(controller.activeSession, null);
  controller.dispose();
  assert.equal(activeInput, null);
});

test("PCM controller chains a newer handoff from the latest draining scheduler", async () => {
  const { PcmOutputGraphRouter, PcmPlaybackSessionController } = createEngineClass();
  const context = createMockOutputContext();
  const routeNode = { connect() {} };
  let activeInput = null;
  const setGraphInput = (node, target) => {
    if (activeInput?.node && activeInput.node !== node) {
      try { activeInput.node.disconnect(activeInput.target); } catch (error) {}
    }
    activeInput = node ? { node, target } : null;
    return true;
  };
  const clearGraphInput = (node, target) => {
    if (activeInput?.node !== node || activeInput.target !== target) return false;
    try { node.disconnect(target); } catch (error) {}
    activeInput = null;
    return true;
  };
  const router = new PcmOutputGraphRouter(context, routeNode, setGraphInput, clearGraphInput);
  const controller = new PcmPlaybackSessionController(context, router);
  const makeQueue = startFrame => ({
    maxChunkFrames: 1024,
    async readAsync() {
      return {
        startFrame, sampleRate: 8000, frameCount: 1024,
        left: new Float32Array(1024), right: new Float32Array(1024)
      };
    },
    cancel() { this.cancelled = true; }
  });
  const firstQueue = makeQueue(0);
  const firstSession = await controller.start(firstQueue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });

  let resolveStaleFactory;
  const staleHandoff = controller.handoff(() => new Promise(resolve => {
    resolveStaleFactory = resolve;
  }), {
    sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  const nextQueue = makeQueue(1024);
  const nextHandoff = await controller.handoff(boundary => {
    assert.equal(boundary.startFrame, 1024);
    assert.equal(boundary.startAtTime, firstSession.scheduler.nextStartTime);
    return nextQueue;
  }, {
    sampleRate: 8000, playbackRate: 1.25,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });

  assert.equal(nextHandoff.session.scheduler.initialFrame, 1024);
  assert.equal(controller.activeSession, nextHandoff.session);
  assert.equal(controller.drainingSessions.has(firstSession), true);
  assert.equal(controller.currentFrame, 0);
  context.currentTime = nextHandoff.session.scheduler.firstScheduledAt + 0.022;
  assert.equal(controller.currentFrame, 1244);
  const staleQueue = makeQueue(0);
  resolveStaleFactory(staleQueue);
  assert.equal(await staleHandoff, false);
  assert.equal(staleQueue.cancelled, true);
  controller.dispose();
  assert.equal(activeInput, null);
});

test("PCM session handoff reports queue factory errors without creating a new session", async () => {
  const { PcmOutputGraphRouter, PcmPlaybackSessionController } = createEngineClass();
  const context = createMockOutputContext();
  const routeNode = { connect() {} };
  let activeInput = null;
  const setGraphInput = (node, target) => {
    if (activeInput?.node && activeInput.node !== node) {
      try { activeInput.node.disconnect(activeInput.target); } catch (error) {}
    }
    activeInput = node ? { node, target } : null;
    return true;
  };
  const clearGraphInput = (node, target) => {
    if (activeInput?.node !== node || activeInput.target !== target) return false;
    try { node.disconnect(target); } catch (error) {}
    activeInput = null;
    return true;
  };
  const router = new PcmOutputGraphRouter(context, routeNode, setGraphInput, clearGraphInput);
  const controller = new PcmPlaybackSessionController(context, router);
  const oldQueue = {
    maxChunkFrames: 1024,
    async readAsync() {
      return {
        startFrame: 0, sampleRate: 8000, frameCount: 1024,
        left: new Float32Array(1024), right: new Float32Array(1024)
      };
    },
    cancel() { this.cancelled = true; }
  };
  const oldSession = await controller.start(oldQueue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });

  await assert.rejects(
    () => controller.handoff(async () => { throw new Error("queue preparation failed"); }, {
      sampleRate: 8000, playbackRate: 1,
      blockFrames: 1024, startBufferFrames: 1024,
      lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
    }),
    /queue preparation failed/
  );
  assert.equal(controller.state, "error");
  assert.equal(controller.activeSession, null);
  assert.equal(controller.lastError.message, "queue preparation failed");
  assert.equal(controller.drainingSessions.has(oldSession), true);
  controller.dispose();
  assert.equal(activeInput, null);
});

test("PCM session handoff cleans up transactionally when new gain creation fails", async () => {
  const { PcmOutputGraphRouter, PcmPlaybackSessionController } = createEngineClass();
  const context = createMockOutputContext();
  const routeNode = { connect() {} };
  let activeInput = null;
  const setGraphInput = (node, target) => {
    if (activeInput?.node && activeInput.node !== node) {
      try { activeInput.node.disconnect(activeInput.target); } catch (error) {}
    }
    activeInput = node ? { node, target } : null;
    return true;
  };
  const clearGraphInput = (node, target) => {
    if (activeInput?.node !== node || activeInput.target !== target) return false;
    try { node.disconnect(target); } catch (error) {}
    activeInput = null;
    return true;
  };
  const router = new PcmOutputGraphRouter(context, routeNode, setGraphInput, clearGraphInput);
  const controller = new PcmPlaybackSessionController(context, router);
  const makeQueue = startFrame => ({
    maxChunkFrames: 1024,
    async readAsync() {
      return {
        startFrame, sampleRate: 8000, frameCount: 1024,
        left: new Float32Array(1024), right: new Float32Array(1024)
      };
    },
    cancel() { this.cancelled = true; }
  });
  const oldQueue = makeQueue(0);
  const oldSession = await controller.start(oldQueue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  const createGain = router.createSessionGain.bind(router);
  router.createSessionGain = () => { throw new Error("gain creation failed"); };

  await assert.rejects(
    () => controller.handoff(makeQueue(1024), {
      sampleRate: 8000, playbackRate: 1,
      blockFrames: 1024, startBufferFrames: 1024,
      lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
    }),
    /gain creation failed/
  );
  assert.equal(controller.state, "error");
  assert.equal(controller.activeSession, null);
  assert.equal(controller.lastError.message, "gain creation failed");
  assert.equal(controller.drainingSessions.has(oldSession), true);

  router.createSessionGain = createGain;
  controller.dispose();
  assert.equal(controller.state, "disposed");
  assert.equal(oldSession.gain.disconnected, true);
  assert.equal(activeInput, null);
});

test("PCM session handoff retires the new session when crossfade scheduling fails", async () => {
  const { PcmOutputGraphRouter, PcmPlaybackSessionController } = createEngineClass();
  const context = createMockOutputContext();
  const routeNode = { connect() {} };
  let activeInput = null;
  const setGraphInput = (node, target) => {
    if (activeInput?.node && activeInput.node !== node) {
      try { activeInput.node.disconnect(activeInput.target); } catch (error) {}
    }
    activeInput = node ? { node, target } : null;
    return true;
  };
  const clearGraphInput = (node, target) => {
    if (activeInput?.node !== node || activeInput.target !== target) return false;
    try { node.disconnect(target); } catch (error) {}
    activeInput = null;
    return true;
  };
  const router = new PcmOutputGraphRouter(context, routeNode, setGraphInput, clearGraphInput);
  const controller = new PcmPlaybackSessionController(context, router);
  const makeQueue = startFrame => ({
    maxChunkFrames: 1024,
    async readAsync() {
      return {
        startFrame, sampleRate: 8000, frameCount: 1024,
        left: new Float32Array(1024), right: new Float32Array(1024)
      };
    },
    cancel() { this.cancelled = true; }
  });
  const oldSession = await controller.start(makeQueue(0), {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  router.crossfade = () => { throw new Error("crossfade scheduling failed"); };

  await assert.rejects(
    () => controller.handoff(makeQueue(1024), {
      sampleRate: 8000, playbackRate: 1,
      blockFrames: 1024, startBufferFrames: 1024,
      lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
    }),
    /crossfade scheduling failed/
  );
  assert.equal(controller.state, "error");
  assert.equal(controller.activeSession, null);
  assert.equal(controller.lastError.message, "crossfade scheduling failed");
  assert.equal(controller.drainingSessions.has(oldSession), true);
  assert.equal(context.sources[1].stopped, true);

  controller.dispose();
  assert.equal(oldSession.gain.disconnected, true);
  assert.equal(activeInput, null);
});


test("PCM graph input ownership preserves the current route when replacement connection fails", () => {
  const { GraphInputOwnership } = createEngineClass();
  const ownership = new GraphInputOwnership();
  const targetA = {};
  const targetB = {};
  const events = [];
  const oldNode = {
    connect(target) { events.push(["old-connect", target]); },
    disconnect(target) { events.push(["old-disconnect", target]); }
  };
  const failingNode = {
    connect(target) { events.push(["failed-connect", target]); throw new Error("connect failed"); },
    disconnect(target) { events.push(["failed-disconnect", target]); }
  };

  ownership.set(oldNode, targetA);
  assert.throws(() => ownership.set(failingNode, targetB), /connect failed/);
  assert.equal(ownership.activeNode, oldNode);
  assert.equal(ownership.activeTarget, targetA);
  assert.deepEqual(events.map(event => event[0]), ["old-connect", "failed-connect"]);
});

test("PCM graph input ownership switches and clears only the exact owned connection", () => {
  const { GraphInputOwnership } = createEngineClass();
  const ownership = new GraphInputOwnership();
  const targetA = {};
  const targetB = {};
  const events = [];
  const makeNode = name => ({
    connect(target) { events.push([name, "connect", target]); },
    disconnect(target) { events.push([name, "disconnect", target]); }
  });
  const mediaNode = makeNode("media");
  const pcmNode = makeNode("pcm");

  ownership.set(mediaNode, targetA);
  ownership.set(mediaNode, targetA);
  ownership.set(pcmNode, targetB);
  assert.equal(ownership.activeNode, pcmNode);
  assert.equal(ownership.activeTarget, targetB);
  assert.equal(events.filter(event => event[0] === "media" && event[1] === "connect").length, 1);
  assert.equal(events.some(event => event[0] === "media" && event[1] === "disconnect" && event[2] === targetA), true);
  assert.equal(ownership.clear(mediaNode, targetA), false);
  assert.equal(ownership.activeNode, pcmNode);
  assert.equal(ownership.clear(pcmNode, {}), false);
  assert.equal(ownership.activeNode, pcmNode);
  assert.equal(ownership.clear(pcmNode, targetB), true);
  assert.equal(ownership.activeNode, null);
  assert.equal(ownership.activeTarget, null);
});

test("PCM graph input ownership reset detaches a stale graph edge", () => {
  const { GraphInputOwnership } = createEngineClass();
  const ownership = new GraphInputOwnership();
  const target = {};
  let disconnectCount = 0;
  const node = {
    connect() {},
    disconnect(value) { assert.equal(value, target); disconnectCount++; }
  };
  ownership.set(node, target);
  ownership.reset();
  ownership.reset();
  assert.equal(disconnectCount, 1);
  assert.equal(ownership.activeNode, null);
  assert.equal(ownership.activeTarget, null);
});


test("PCM graph detach disconnects only its owned edge once", () => {
  const { PcmOutputGraphRouter } = createEngineClass();
  const context = createMockOutputContext();
  const routeNode = { connect() {} };
  let activeInput = null;
  const router = new PcmOutputGraphRouter(
    context,
    routeNode,
    (node, target) => {
      node.connect(target);
      activeInput = { node, target };
      return true;
    },
    (node, target) => {
      if (activeInput?.node !== node || activeInput.target !== target) return false;
      node.disconnect(target);
      activeInput = null;
      return true;
    }
  );
  const disconnectCalls = [];
  router.bus.disconnect = target => { disconnectCalls.push(target); };
  const sessionGain = router.createSessionGain(1);

  assert.equal(sessionGain.connectedTo, router.bus);
  assert.equal(router.detach(), true);
  assert.deepEqual(disconnectCalls, [routeNode]);
  assert.equal(sessionGain.connectedTo, router.bus);
  assert.equal(activeInput, null);

  router.dispose();
});


test("audio graph exposes and clears the stable post-DSP PCM insertion boundary", () => {
  const boundary = audioSource.indexOf("audioCtx._musicPlayerPostDspInputNode = pitchRouteNode;");
  const spatialRoute = audioSource.indexOf("if (pannerNode)", boundary);
  assert.ok(boundary >= 0, "post-DSP input boundary must be exposed");
  assert.ok(spatialRoute > boundary, "PCM boundary must precede spatial processing");
  assert.match(audioSource, /if \(audioCtx\) audioCtx\._musicPlayerPostDspInputNode = null;/);
});


test("MediaElement fallback preserves the PCM position and resumes through the existing Web Audio graph", async () => {
  const start = audioSource.indexOf("async function switchBufferedPlaybackToMediaElement(");
  const end = audioSource.indexOf("\n  let outputTransitionPromise", start);
  assert.ok(start >= 0 && end > start, "audio.js fallback function must exist");
  const fallbackSource = audioSource.slice(start, end);

  const events = [];
  const mediaElement = {
    readyState: 1,
    currentTime: 0,
    playbackRate: 1,
    preservesPitch: false,
    src: "",
    async play() { events.push("play"); return true; },
    addEventListener() {},
    removeEventListener() {}
  };
  const engine = {
    sourceUrl: "blob:pcm-fallback-test",
    currentTime: 12.5,
    paused: false,
    released: false,
    releaseForFallback() { this.released = true; this.paused = true; }
  };
  const graphInput = { node: null, target: null };
  const sandbox = {
    bufferedPlaybackMode: true,
    bufferedPlaybackEngine: engine,
    mediaElement,
    audio: mediaElement,
    currentRate: 1.25,
    filters: [{}],
    audioCtx: null,
    ensureGraph() { events.push("ensureGraph"); },
    async resumeAudioCtx() {},
    setGraphInputNode(node, target) { graphInput.node = node; graphInput.target = target; },
    updatePitchShiftNode() { events.push("updatePitchShiftNode"); },
    sourceNode: { name: "media-element-source" },
    console: { warn() {} },
    setTimeout,
    clearTimeout
  };

  vm.runInNewContext(fallbackSource + "\nthis.runFallback = switchBufferedPlaybackToMediaElement;", sandbox);
  const switched = await sandbox.runFallback(new Error("simulated PCM failure"), true);

  assert.equal(switched, true);
  assert.equal(sandbox.bufferedPlaybackMode, false);
  assert.equal(engine.released, true);
  assert.equal(mediaElement.src, "blob:pcm-fallback-test");
  assert.equal(mediaElement.currentTime, 12.5);
  assert.equal(mediaElement.playbackRate, 1.25);
  assert.equal(mediaElement.preservesPitch, true);
  assert.equal(graphInput.node, sandbox.sourceNode);
  assert.equal(graphInput.target, sandbox.filters[0]);
  assert.deepEqual(events, ["ensureGraph", "updatePitchShiftNode", "play"]);
});

test("MediaElement fallback keeps a paused PCM session paused", async () => {
  const start = audioSource.indexOf("async function switchBufferedPlaybackToMediaElement(");
  const end = audioSource.indexOf("\n  let outputTransitionPromise", start);
  assert.ok(start >= 0 && end > start, "audio.js fallback function must exist");
  const fallbackSource = audioSource.slice(start, end);

  let playCalls = 0;
  const mediaElement = {
    readyState: 1,
    currentTime: 0,
    playbackRate: 1,
    async play() { playCalls++; }
  };
  const engine = {
    sourceUrl: "blob:pcm-paused-fallback",
    currentTime: 4,
    paused: true,
    releaseForFallback() { this.released = true; }
  };
  const sandbox = {
    bufferedPlaybackMode: true,
    bufferedPlaybackEngine: engine,
    mediaElement,
    audio: mediaElement,
    currentRate: 1,
    filters: [],
    audioCtx: null,
    ensureGraph() {},
    setGraphInputNode() {},
    updatePitchShiftNode() {},
    sourceNode: {},
    console: { warn() {} },
    setTimeout,
    clearTimeout
  };

  vm.runInNewContext(fallbackSource + "\nthis.runFallback = switchBufferedPlaybackToMediaElement;", sandbox);
  assert.equal(await sandbox.runFallback(new Error("paused fallback"), false), true);
  assert.equal(playCalls, 0);
  assert.equal(mediaElement.currentTime, 4);
  assert.equal(mediaElement.src, "blob:pcm-paused-fallback");
});


test("MediaElement fallback waits for delayed metadata before restoring seek and resuming", async () => {
  const start = audioSource.indexOf("async function switchBufferedPlaybackToMediaElement(");
  const end = audioSource.indexOf("\n  let outputTransitionPromise", start);
  assert.ok(start >= 0 && end > start, "audio.js fallback function must exist");
  const fallbackSource = audioSource.slice(start, end);

  let onMetadata = null;
  let playCalls = 0;
  const mediaElement = {
    readyState: 0,
    currentTime: 0,
    playbackRate: 1,
    src: "",
    async play() { playCalls++; },
    addEventListener(type, callback) { if (type === "loadedmetadata") onMetadata = callback; },
    removeEventListener(type, callback) { if (type === "loadedmetadata" && onMetadata === callback) onMetadata = null; }
  };
  const engine = {
    sourceUrl: "blob:pcm-delayed-metadata",
    currentTime: 18.25,
    paused: false,
    releaseForFallback() { this.released = true; this.paused = true; }
  };
  const sandbox = {
    bufferedPlaybackMode: true,
    bufferedPlaybackEngine: engine,
    mediaElement,
    audio: mediaElement,
    currentRate: 1.5,
    filters: [{}],
    audioCtx: null,
    ensureGraph() {},
    async resumeAudioCtx() {},
    setGraphInputNode() {},
    updatePitchShiftNode() {},
    sourceNode: {},
    console: { warn() {} },
    setTimeout() { return 1; },
    clearTimeout() {}
  };

  vm.runInNewContext(fallbackSource + "\nthis.runFallback = switchBufferedPlaybackToMediaElement;", sandbox);
  const resultPromise = sandbox.runFallback(new Error("metadata delayed"), true);
  assert.equal(typeof onMetadata, "function");
  mediaElement.readyState = 1;
  onMetadata();

  assert.equal(await resultPromise, true);
  assert.equal(mediaElement.currentTime, 18.25);
  assert.equal(mediaElement.playbackRate, 1.5);
  assert.equal(playCalls, 1);
  assert.equal(onMetadata, null);
});

test("MediaElement fallback timeout stays paused and restores the saved seek when metadata arrives later", async () => {
  const start = audioSource.indexOf("async function switchBufferedPlaybackToMediaElement(");
  const end = audioSource.indexOf("\n  let outputTransitionPromise", start);
  assert.ok(start >= 0 && end > start, "audio.js fallback function must exist");
  const fallbackSource = audioSource.slice(start, end);

  let onMetadata = null;
  let playCalls = 0;
  const mediaElement = {
    readyState: 0,
    currentTime: 0,
    playbackRate: 1,
    src: "",
    async play() { playCalls++; },
    addEventListener(type, callback) { if (type === "loadedmetadata") onMetadata = callback; },
    removeEventListener(type, callback) { if (type === "loadedmetadata" && onMetadata === callback) onMetadata = null; }
  };
  const engine = {
    sourceUrl: "blob:pcm-metadata-timeout",
    currentTime: 31.75,
    paused: false,
    releaseForFallback() { this.released = true; this.paused = true; }
  };
  const sandbox = {
    bufferedPlaybackMode: true,
    bufferedPlaybackEngine: engine,
    mediaElement,
    audio: mediaElement,
    currentRate: 1,
    filters: [{}],
    audioCtx: null,
    ensureGraph() {},
    setGraphInputNode() {},
    updatePitchShiftNode() {},
    sourceNode: {},
    console: { warn() {} },
    setTimeout(callback) { queueMicrotask(callback); return 1; },
    clearTimeout() {},
    queueMicrotask
  };

  vm.runInNewContext(fallbackSource + "\nthis.runFallback = switchBufferedPlaybackToMediaElement;", sandbox);
  assert.equal(await sandbox.runFallback(new Error("metadata timeout"), true), false);
  assert.equal(playCalls, 0);
  assert.equal(mediaElement.currentTime, 0);
  assert.equal(typeof onMetadata, "function");

  mediaElement.readyState = 1;
  onMetadata();
  assert.equal(mediaElement.currentTime, 31.75);
  assert.equal(onMetadata, null);
  assert.equal(playCalls, 0);
});


test("rapid PCM rate, pitch, and EQ updates keep only the newest handoff active", async () => {
  const workers = [];
  class TrackingWorker extends MockWorker {
    constructor() {
      super();
      this.messages = [];
      workers.push(this);
    }
    postMessage(data, transfer) {
      this.messages.push(data);
      super.postMessage(data, transfer);
    }
  }

  const appState = {
    eqState: { gains: [0, 0, 0, 0, 0] },
    pitchSemitones: 0,
    currentSong: { name: "sample.mp3", mimeType: "audio/mpeg", duration: 1 }
  };
  const context = createMockOutputContext();
  const routeNode = { connect() {}, disconnect() {} };
  context._musicPlayerPostDspInputNode = routeNode;
  let ownership;
  let timerId = 0;
  const { Engine, GraphInputOwnership } = createEngineClass(TrackingWorker, {
    audioCtx: context,
    state: appState,
    setGraphInputNode(node, target) { return ownership.set(node, target); },
    clearGraphInputNode(node, target) { return ownership.clear(node, target); },
    ensureGraph() {},
    async resumeAudioCtx() {},
    canUseBufferedPlayback() { return true; },
    mediaElement: { dispatchEvent() { return true; } },
    Event: class MockEvent { constructor(type) { this.type = type; } },
    setInterval() { return ++timerId; },
    clearInterval() {},
    setTimeout() { return ++timerId; },
    clearTimeout() {}
  });
  ownership = new GraphInputOwnership();
  const engine = new Engine();
  engine.sourceUrl = "blob:pcm-rapid-settings";
  engine.buffer = makeMonoBuffer(48000, 1);
  engine._readyState = 4;
  await engine.play();

  const settings = [
    { rate: 1.05, pitch: 1, eq: [1, 0, 0, 0, 0] },
    { rate: 1.1, pitch: 2, eq: [0, 1, 0, 0, 0] },
    { rate: 1.15, pitch: 3, eq: [0, 0, 1, 0, 0] },
    { rate: 1.2, pitch: 4, eq: [0, 0, 0, 1, 0] },
    { rate: 1.25, pitch: 5, eq: [0, 0, 0, 0, 1] }
  ];
  const pending = [];
  for (const setting of settings) {
    appState.eqState.gains = setting.eq.slice();
    appState.pitchSemitones = setting.pitch;
    engine.setPlaybackRate(setting.rate);
    pending.push(engine.updateProcessingSettings());
  }

  const results = await Promise.all(pending);
  assert.equal(results.filter(Boolean).length, 1);
  const latest = results[results.length - 1];
  assert.ok(latest && latest.session);
  assert.equal(engine.pcmOutputController.activeSession, latest.session);
  assert.equal(latest.session.scheduler.playbackRate, 1.25);
  assert.equal(engine.pcmOutputController.state, "running");

  const latestInit = workers
    .flatMap(worker => worker.messages.filter(message => message.type === "init"))
    .filter(message =>
      JSON.stringify(message.eqGains) === JSON.stringify([0, 0, 0, 0, 1]) &&
      Math.abs(message.pitch - Math.pow(2, 5 / 12) / 1.25) < 1e-10
    );
  assert.ok(latestInit.length >= 1, "latest Worker must receive the newest EQ and compensated pitch");
  assert.ok(workers.length >= settings.length + 1);

  engine.pause();
  engine.releaseForFallback();
  assert.equal(engine.pcmOutputController, null);
  assert.equal(ownership.activeNode, null);
  assert.equal(workers.every(worker => worker.terminated), true);
});

test("repeated EQ scheduling debounces to one PCM settings handoff", async () => {
  const timers = [];
  const cleared = [];
  let nextTimerId = 0;
  const { Engine } = createEngineClass(MockWorker, {
    setTimeout(callback, delay) {
      const timer = { id: ++nextTimerId, callback, delay };
      timers.push(timer);
      return timer.id;
    },
    clearTimeout(id) { cleared.push(id); }
  });
  const engine = new Engine();
  engine.buffer = makeMonoBuffer(48000, 1);
  engine.paused = false;
  engine.playRequested = true;
  let updateCount = 0;
  engine.updateProcessingSettings = async () => {
    updateCount++;
    return true;
  };

  assert.equal(engine.scheduleProcessingSettingsUpdate(120), true);
  assert.equal(engine.scheduleProcessingSettingsUpdate(120), true);
  assert.equal(engine.scheduleProcessingSettingsUpdate(120), true);
  assert.equal(timers.length, 3);
  assert.deepEqual(cleared, [1, 2]);
  assert.equal(engine.pcmSettingsTimer, 3);

  timers[2].callback();
  await Promise.resolve();
  assert.equal(updateCount, 1);
  assert.equal(engine.pcmSettingsTimer, null);
});


test("PCM settings changed during initial startup are deferred without cancelling the startup queue", async () => {
  const cancelCalls = [];
  const invalidateStart = audioSource.indexOf("function invalidateBufferedPcmProcessing()");
  const invalidateEnd = audioSource.indexOf("\n  function applyPitchAndRate", invalidateStart);
  assert.ok(invalidateStart >= 0 && invalidateEnd > invalidateStart,
    "PCM invalidation helper must exist");
  const invalidateSource = audioSource.slice(invalidateStart, invalidateEnd);
  const engineStub = {
    playRequested: true,
    cancelProcessedPcmQueue() { cancelCalls.push("cancel"); }
  };
  const audioSandbox = {
    bufferedPlaybackMode: true,
    bufferedPlaybackEngine: engineStub,
    audio: { paused: true }
  };
  vm.runInNewContext(invalidateSource + "\nthis.invalidateBufferedPcmProcessing = invalidateBufferedPcmProcessing;", audioSandbox);
  audioSandbox.invalidateBufferedPcmProcessing();
  assert.deepEqual(cancelCalls, [], "startup queue must remain alive while play is requested");
  engineStub.playRequested = false;
  audioSandbox.invalidateBufferedPcmProcessing();
  assert.deepEqual(cancelCalls, ["cancel"], "idle paused queue may still be invalidated");

  const { Engine } = createEngineClass(MockWorker, {
    canUseBufferedPlayback: () => true,
    ensureGraph() {},
    resumeAudioCtx: async () => {}
  });
  const engine = new Engine();
  engine.sourceUrl = "blob:startup-settings-test";
  engine.buffer = makeMonoBuffer(48000, 1);
  engine.paused = true;
  engine.playRequested = true;

  assert.equal(await engine.updateProcessingSettings(), false);
  assert.equal(engine.pendingProcessingSettingsUpdate, true);
  assert.equal(engine.scheduleProcessingSettingsUpdate(), true);
  assert.equal(engine.pendingProcessingSettingsUpdate, true);

  const originalUpdate = engine.updateProcessingSettings.bind(engine);
  let postStartupHandoffs = 0;
  engine.updateProcessingSettings = async () => {
    postStartupHandoffs++;
    return true;
  };
  engine.prepare = async () => engine.buffer;
  engine.startPcmSession = async () => {
    await originalUpdate();
    return { started: true };
  };
  engine.startTimeUpdates = () => {};
  engine.dispatch = () => {};

  await engine.play();
  assert.equal(engine.paused, false);
  assert.equal(engine.pendingProcessingSettingsUpdate, false);
  assert.equal(postStartupHandoffs, 1,
    "latest settings must be handed off after the initial PCM session starts");
});

test("2D spatial mode selects the direct stereo route and disables the 3D branch", () => {
  const start = audioSource.indexOf("function updateSpatialAudioRouting()");
  const end = audioSource.indexOf("\n  function setDMode", start);
  assert.ok(start >= 0 && end > start, "spatial routing function must exist");
  const routingSource = audioSource.slice(start, end);
  const makeParam = () => ({
    calls: [],
    cancelScheduledValues(time) { this.calls.push(["cancel", time]); },
    setTargetAtTime(value, time, constant) { this.calls.push(["target", value, time, constant]); }
  });
  const directGain = makeParam();
  const spatialGain = makeParam();
  const sandbox = {
    state: { dMode: "2D" },
    audioCtx: { currentTime: 3.5 },
    panner3DNode: {},
    spatialDirectGainNode: { gain: directGain },
    spatial3DGainNode: { gain: spatialGain }
  };
  vm.runInNewContext(routingSource + "\nthis.updateSpatialAudioRouting = updateSpatialAudioRouting;", sandbox);

  sandbox.updateSpatialAudioRouting();
  assert.deepEqual(directGain.calls[1], ["target", 1, 3.5, 0.02]);
  assert.deepEqual(spatialGain.calls[1], ["target", 0, 3.5, 0.02]);

  sandbox.state.dMode = "3D";
  sandbox.updateSpatialAudioRouting();
  assert.deepEqual(directGain.calls[3], ["target", 0, 3.5, 0.02]);
  assert.deepEqual(spatialGain.calls[3], ["target", 1, 3.5, 0.02]);
});

test("PCM insertion boundary traverses the shared stereo output and optional clipping limiter", () => {
  const orderedMarkers = [
    "audioCtx._musicPlayerPostDspInputNode = pitchRouteNode;",
    "spatialDirectGainNode.connect(channelNormalizeNode);",
    "channelNormalizeNode.connect(trackLoudnessAnalyser);",
    "trackLoudnessAnalyser.connect(trackLoudnessGainNode);",
    "trackLoudnessGainNode.connect(masterGain);",
    "masterGain.connect(finalMixGainNode);",
    "finalMixGainNode.connect(outputLevelGainNode);",
    "outputLevelGainNode.connect(loudnessCompressorNode);",
    "loudnessCompressorNode.connect(loudnessMakeupGainNode);",
    "loudnessMakeupGainNode.connect(speakerBusNode);",
    "speakerBusNode.connect(channelSplitter);",
    "leftGainNode.connect(channelMerger, 0, 0);",
    "rightGainNode.connect(channelMerger, 0, 1);",
    "channelMerger.connect(limiterNode);",
    "connectTruePeakLimiterInput(limiterNode, truePeakLimiterNode);",
    "connectTruePeakLimiterOutput(truePeakLimiterNode, outputSplitter);",
    "connectTruePeakLimiterOutput(truePeakLimiterNode, analyser);"
  ];
  const positions = orderedMarkers.map(marker => audioSource.indexOf(marker));
  assert.ok(positions.every(position => position >= 0), "all shared output stages must exist");
  for (let i = 1; i < positions.length; i++) {
    assert.ok(positions[i] > positions[i - 1], "PCM audio must traverse the shared output stages in order");
  }
  assert.match(audioSource, /if \(state\.clippingProtection\)\s*\{\s*channelMerger\.connect\(limiterNode\)/);
});

test("clipping protection toggles the main output through the limiter without disturbing additional speaker routing", () => {
  const start = outputSource.indexOf("function setClippingProtection(");
  const end = outputSource.indexOf("\n  if (el.btnClippingProtection)", start);
  assert.ok(start >= 0 && end > start, "clipping protection function must exist");
  const functionSource = outputSource.slice(start, end);

  const makeNode = name => ({
    name,
    connections: new Set(),
    connect(target) { this.connections.add(target); },
    disconnect(target) {
      if (target) this.connections.delete(target);
      else this.connections.clear();
    }
  });
  const channelMerger = makeNode("channelMerger");
  const limiterNode = makeNode("limiterNode");
  const truePeakLimiterNode = makeNode("truePeakLimiterNode");
  const outputSplitter = makeNode("outputSplitter");
  const analyser = makeNode("analyser");
  truePeakLimiterNode.connect(outputSplitter);
  truePeakLimiterNode.connect(analyser);
  const speakerBusNode = makeNode("speakerBusNode");
  const additionalSplitter = makeNode("additionalSplitter");
  const finalMixGainNode = makeNode("finalMixGainNode");
  speakerBusNode.connect(additionalSplitter);

  let saveCount = 0;
  const ui = {
    checked: null,
  };
  const sandbox = {
    state: { clippingProtection: false },
    saveState() { saveCount++; },
    resetTrackLoudnessNormalization() {},
    audioCtx: {},
    pausePlaybackForOutputDeviceChange() {
      stopped++;
      directGain.value = 0;
      bridge.volume = 0;
      bridge.pause();
    },
    channelMerger,
    limiterNode,
    truePeakLimiterNode,
    outputSplitter,
    analyser,
    speakerBusNode,
    finalMixGainNode,
    disconnectTruePeakLimiterInput(source, node) { source.disconnect(node); },
    connectTruePeakLimiterInput(source, node) { source.connect(node); },
    el: { btnClippingProtection: ui },
    console: { error() {} }
  };
  vm.runInNewContext(functionSource + "\nthis.setClippingProtection = setClippingProtection;", sandbox);

  sandbox.setClippingProtection(true);
  assert.equal(channelMerger.connections.has(limiterNode), true);
  assert.equal(channelMerger.connections.has(outputSplitter), false);
  assert.equal(limiterNode.connections.has(truePeakLimiterNode), true);
  assert.equal(truePeakLimiterNode.connections.has(outputSplitter), true);
  assert.equal(truePeakLimiterNode.connections.has(analyser), true);
  assert.equal(ui.checked, true);

  sandbox.setClippingProtection(false);
  assert.equal(channelMerger.connections.has(limiterNode), false);
  assert.equal(channelMerger.connections.has(truePeakLimiterNode), true);
  assert.equal(channelMerger.connections.has(outputSplitter), false);
  assert.equal(channelMerger.connections.has(analyser), false);
  assert.equal(limiterNode.connections.has(truePeakLimiterNode), false);
  assert.equal(ui.checked, false);

  sandbox.setClippingProtection(true);
  sandbox.setClippingProtection(true);
  assert.equal(channelMerger.connections.has(limiterNode), true);
  assert.equal(channelMerger.connections.has(truePeakLimiterNode), false);
  assert.equal(channelMerger.connections.size, 1);
  assert.equal(limiterNode.connections.has(truePeakLimiterNode), true);
  assert.equal(speakerBusNode.connections.has(additionalSplitter), true);
  assert.equal(limiterNode.connections.has(speakerBusNode), false);
  assert.equal(saveCount, 4);
});


test("audio proxy does not start MediaElement playback when fallback cannot restore the saved position", async () => {
  const start = stateSource.indexOf("const audio = new Proxy(mediaElement, {");
  const end = stateSource.indexOf("\n  });", start) + 6;
  assert.ok(start >= 0 && end > start, "audio compatibility proxy must exist");
  const proxySource = stateSource.slice(start, end);

  let nativePlayCalls = 0;
  let fallbackCalls = 0;
  let fallbackReady = false;
  let canUsePcm = true;
  const mediaElement = {
    async play() { nativePlayCalls++; return "native-played"; },
    pause() {},
    removeAttribute() {},
    load() {}
  };
  const engine = {
    buffer: {},
    async play() { throw new Error("simulated PCM startup failure"); }
  };
  const sandbox = {
    mediaElement,
    bufferedPlaybackMode: true,
    bufferedPlaybackEngine: engine,
    canUseBufferedPlayback() { return canUsePcm; },
    window: { __musicPlayerVerifyOutputSafetyBeforePlayback: async () => true },
    async switchBufferedPlaybackToMediaElement() {
      fallbackCalls++;
      if (fallbackReady) sandbox.bufferedPlaybackMode = false;
      return fallbackReady;
    },
    async resumeAudioCtx() {},
    state: { currentSong: { mediaType: "audio" } },
    setGraphInputNode() {},
    sourceNode: {},
    filters: [{}]
  };
  vm.runInNewContext(proxySource + "\nthis.audio = audio;", sandbox);

  await assert.rejects(
    () => sandbox.audio.play(),
    /フォールバックの再生位置を復元できなかったため/
  );
  assert.equal(nativePlayCalls, 0);
  assert.equal(fallbackCalls, 1);

  canUsePcm = false;
  await assert.rejects(
    () => sandbox.audio.play(),
    /フォールバックの再生位置を復元できなかったため/
  );
  assert.equal(nativePlayCalls, 0);
  assert.equal(fallbackCalls, 2);

  fallbackReady = true;
  assert.equal(await sandbox.audio.play(), "native-played");
  assert.equal(nativePlayCalls, 1);
  assert.equal(fallbackCalls, 3);
});


test("audio proxy routes local audio to PCM while local video and YouTube stay on the native media element", () => {
  const start = stateSource.indexOf("const audio = new Proxy(mediaElement, {");
  const end = stateSource.indexOf("\n  });", start) + 6;
  assert.ok(start >= 0 && end > start, "audio compatibility proxy must exist");
  const proxySource = stateSource.slice(start, end);

  const createHarness = mediaType => {
    const mediaElement = {
      src: "",
      removedAttributes: [],
      loadCalls: 0,
      removeAttribute(name) {
        this.removedAttributes.push(name);
        if (name === "src") this.src = "";
      },
      load() { this.loadCalls++; }
    };
    const engine = {
      sourceUrl: "",
      clearCalls: 0,
      setSource(url) { this.sourceUrl = url; },
      clear() { this.clearCalls++; this.sourceUrl = ""; }
    };
    const graphCalls = [];
    const sandbox = {
      mediaElement,
      navigator: { userAgent: "Desktop", deviceMemory: 0 },
      bufferedPlaybackMode: false,
      bufferedPlaybackEngine: engine,
      state: { currentSong: { mediaType } },
      setGraphInputNode(...args) { graphCalls.push(args); },
      sourceNode: { id: "native-source" },
      filters: [{ id: "eq" }]
    };
    vm.runInNewContext(proxySource + "\nthis.audio = audio;", sandbox);
    return { sandbox, mediaElement, engine, graphCalls };
  };

  const localAudio = createHarness("audio");
  localAudio.sandbox.audio.src = "blob:local-audio";
  assert.equal(localAudio.sandbox.bufferedPlaybackMode, true);
  assert.equal(localAudio.sandbox.audio.src, "blob:local-audio");
  assert.equal(localAudio.engine.sourceUrl, "blob:local-audio");
  assert.deepEqual(localAudio.mediaElement.removedAttributes, ["src"]);
  assert.equal(localAudio.mediaElement.loadCalls, 1);
  assert.equal(localAudio.graphCalls[0][0], null);

  const localVideo = createHarness("video");
  localVideo.sandbox.audio.src = "blob:local-video";
  assert.equal(localVideo.sandbox.bufferedPlaybackMode, false);
  assert.equal(localVideo.sandbox.audio.src, "blob:local-video");
  assert.equal(localVideo.mediaElement.src, "blob:local-video");
  assert.equal(localVideo.engine.clearCalls, 1);
  assert.equal(localVideo.graphCalls[0][0], localVideo.sandbox.sourceNode);
  assert.equal(localVideo.graphCalls[0][1], localVideo.sandbox.filters[0]);

  const youtube = createHarness("youtube");
  youtube.sandbox.audio.src = "";
  assert.equal(youtube.sandbox.bufferedPlaybackMode, false);
  assert.equal(youtube.sandbox.audio.src, "");
  assert.equal(youtube.engine.clearCalls, 1);
  assert.equal(youtube.graphCalls[0][0], youtube.sandbox.sourceNode);
  assert.equal(youtube.graphCalls[0][1], youtube.sandbox.filters[0]);
});


test("3D mode uses HRTF positioning and follows the pan setting", () => {
  const start = audioSource.indexOf("function updateSpatialAudio(dt)");
  const end = audioSource.indexOf("\n  function updateSpatialAudioRouting", start);
  assert.ok(start >= 0 && end > start, "spatial position update function must exist");
  const positionSource = audioSource.slice(start, end);
  const panner = { positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 } };
  const sandbox = {
    audioCtx: {}, panner3DNode: panner, audio: { paused: false },
    state: { dMode: "3D", panValue: 0.25 }, spatialAngle: 0
  };
  vm.runInNewContext(positionSource + "\nthis.updateSpatialAudio = updateSpatialAudio;", sandbox);
  sandbox.updateSpatialAudio(1);
  assert.equal(panner.positionX.value, 0.45);
  assert.equal(panner.positionY.value, 0);
  assert.equal(panner.positionZ.value, -1.5);
  assert.match(audioSource, /panner3DNode\.panningModel\s*=\s*['"]HRTF['"]/);
  assert.doesNotMatch(positionSource, /case ["']BINAURAL["']/);
});

test("legacy BINAURAL spatial mode is migrated to 3D on load", () => {
  const start = stateSource.indexOf("function loadSpatialMode()");
  const end = stateSource.indexOf("\n  const state =", start);
  assert.ok(start >= 0 && end > start, "spatial mode migration helper must exist");
  const helperSource = stateSource.slice(start, end);
  let savedMode = "BINAURAL";
  const sandbox = {
    STORAGE: { dMode: "stored-spatial-mode" },
    loadStr(key, fallback) { return savedMode === undefined ? fallback : savedMode; }
  };
  vm.runInNewContext(helperSource + "\nthis.loadSpatialMode = loadSpatialMode;", sandbox);
  assert.equal(sandbox.loadSpatialMode(), "3D");
  savedMode = "4D";
  assert.equal(sandbox.loadSpatialMode(), "4D");
  savedMode = undefined;
  assert.equal(sandbox.loadSpatialMode(), "2D");
});


test("4D, 8D, and 16D spatial modes update HRTF position from elapsed time", () => {
  const start = audioSource.indexOf("function updateSpatialAudio(dt)");
  const end = audioSource.indexOf("\n  function updateSpatialAudioRouting", start);
  assert.ok(start >= 0 && end > start, "spatial position update function must exist");
  const positionSource = audioSource.slice(start, end);
  const initialAngle = 0.37;
  const deltaSeconds = 0.24;
  const t = initialAngle + 0.6 * deltaSeconds;
  const cases = [
    {
      mode: "4D",
      expected: [
        Math.sin(t * 0.55) * 2.5,
        Math.sin(t * 1.1) * 1.35,
        Math.cos(t * 0.55) * 2.0
      ]
    },
    {
      mode: "8D",
      expected: [Math.sin(t * 0.95) * 2.6, 0, Math.cos(t * 0.95) * 2.6]
    },
    {
      mode: "16D",
      expected: [
        Math.sin(t * 0.72) * 2.45,
        (Math.sin(t * 0.72 * 1.618) + 0.35 * Math.sin(t * 0.72 * 0.5)) * 1.05,
        Math.cos(t * 0.72 * 0.7071) * 2.45
      ]
    }
  ];

  for (const item of cases) {
    const panner = {
      positionX: { value: 0 },
      positionY: { value: 0 },
      positionZ: { value: 0 }
    };
    const sandbox = {
      audioCtx: {},
      panner3DNode: panner,
      audio: { paused: false },
      state: { dMode: item.mode, panValue: 0 },
      spatialAngle: initialAngle
    };
    vm.runInNewContext(positionSource + "\nthis.updateSpatialAudio = updateSpatialAudio;", sandbox);
    sandbox.updateSpatialAudio(deltaSeconds);
    const actual = [panner.positionX.value, panner.positionY.value, panner.positionZ.value];
    for (let axis = 0; axis < 3; axis++) {
      assert.ok(
        Math.abs(actual[axis] - item.expected[axis]) < 1e-12,
        `${item.mode} axis ${axis} expected ${item.expected[axis]}, got ${actual[axis]}`
      );
    }
    assert.equal(sandbox.spatialAngle, t);
  }
});


test("spatial audio rotation uses AudioContext time rather than visualizer frame time", () => {
  const start = uiSource.indexOf("function updateSpatialAudioFromClock(isPlaying)");
  const end = uiSource.indexOf("\n  function drawWave()", start);
  assert.ok(start >= 0 && end > start, "AudioContext-clock spatial update helper must exist");
  const helperSource = uiSource.slice(start, end);
  const calls = [];
  const sandbox = {
    audioCtx: { currentTime: 10 },
    drawWave: {},
    updateSpatialAudio(dt) { calls.push(dt); }
  };
  vm.runInNewContext(helperSource + "\nthis.updateSpatialAudioFromClock = updateSpatialAudioFromClock;", sandbox);

  sandbox.updateSpatialAudioFromClock(true);
  sandbox.audioCtx.currentTime = 10.05;
  sandbox.updateSpatialAudioFromClock(true);
  sandbox.audioCtx.currentTime = 10.10;
  sandbox.updateSpatialAudioFromClock(true);
  sandbox.audioCtx.currentTime = 15.10;
  sandbox.updateSpatialAudioFromClock(false);
  sandbox.audioCtx.currentTime = 15.15;
  sandbox.updateSpatialAudioFromClock(true);

  const expected = [0, 0.05, 0.05, 0, 0.05];
  assert.equal(calls.length, expected.length);
  calls.forEach((value, index) => {
    assert.ok(Math.abs(value - expected[index]) < 1e-9,
      `spatial delta ${index} expected ${expected[index]}, got ${value}`);
  });
});

test("spatial audio updates before visualizer canvas checks and restarts after page visibility returns", () => {
  const drawStart = uiSource.indexOf("function drawWave()");
  const drawEnd = uiSource.indexOf("\n  function startWaveAnimation", drawStart);
  assert.ok(drawStart >= 0 && drawEnd > drawStart, "drawWave function must exist");
  const drawSource = uiSource.slice(drawStart, drawEnd);
  const spatialUpdate = drawSource.indexOf("updateSpatialAudioFromClock(isPlaying)");
  const missingCanvas = drawSource.indexOf("if (!el.wave) return;");
  const zeroCanvas = drawSource.indexOf("if (!width || !height)");
  assert.ok(spatialUpdate >= 0 && missingCanvas > spatialUpdate && zeroCanvas > spatialUpdate,
    "spatial updates must not depend on a visible, non-zero canvas");
  assert.match(drawSource, /if \(lowPerformance\)[\s\S]*?return;[\s\S]*?updateSpatialAudioFromClock\(isPlaying\)/,
    "low-performance frame throttling must occur before the clock-based update, not shorten its elapsed time");
  assert.match(uiSource, /document\.addEventListener\("visibilitychange",\s*\(\)\s*=>\s*\{\s*if \(document\.visibilityState !== "visible"\) isWaveAnimating = false;/);
  assert.match(audioSource, /document\.visibilityState === "visible" && !audio\.paused\)\s*\{\s*lastFrameTime = performance\.now\(\);\s*startWaveAnimation\(\);/);
  assert.match(uiSource, /drawWave\._lastSpatialAudioTime = audioCtx\?\.currentTime/);
});


test("spatial mode changes preserve the rotation phase and restore direct stereo in 2D", () => {
  const start = audioSource.indexOf("function setDMode(mode)");
  const end = audioSource.indexOf("\n  if (el.dModeBtns)", start);
  assert.ok(start >= 0 && end > start, "spatial mode setter must exist");
  const setterSource = audioSource.slice(start, end);
  const panner = {
    positionX: { value: 1 },
    positionY: { value: 2 },
    positionZ: { value: 3 }
  };
  const buttons = ["2D", "3D", "4D", "8D", "16D"].map(mode => ({
    dataset: { d: mode },
    classList: { active: false, toggle(name, value) { if (name === "active") this.active = value; } }
  }));
  let saveCount = 0;
  let routeUpdates = 0;
  const sandbox = {
    state: { dMode: "3D", panValue: 0.25 },
    spatialAngle: 12.345,
    panner3DNode: panner,
    saveState() { saveCount++; },
    updateSpatialAudioRouting() { routeUpdates++; },
    el: {
      dModeDesc: { textContent: "" },
      dModeBtns: { querySelectorAll() { return buttons; } }
    }
  };
  vm.runInNewContext(setterSource + "\nthis.setDMode = setDMode;", sandbox);

  for (const mode of ["4D", "8D", "16D", "3D", "2D"]) {
    sandbox.setDMode(mode);
    assert.equal(sandbox.state.dMode, mode);
    assert.equal(sandbox.spatialAngle, 12.345);
    assert.equal(buttons.find(button => button.dataset.d === mode).classList.active, true);
  }
  sandbox.setDMode("BINAURAL");
  assert.equal(sandbox.state.dMode, "3D");
  assert.equal(buttons.find(button => button.dataset.d === "3D").classList.active, true);

  assert.deepEqual(
    [panner.positionX.value, panner.positionY.value, panner.positionZ.value],
    [0, 0, 0]
  );
  assert.equal(saveCount, 6);
  assert.equal(routeUpdates, 6);
  assert.match(sandbox.el.dModeDesc.textContent, /HRTF方式/);
});


test("seek during pending PCM startup restarts from the requested frame", async () => {
  const { Engine } = createEngineClass();
  const engine = new Engine();
  engine.sourceUrl = "blob:pcm-seek-during-startup";
  engine.buffer = makeMonoBuffer(48000, 2);
  engine.paused = true;
  engine.playRequested = true;
  engine.pcmSampleRate = 48000;
  engine.startTimeUpdates = () => {};
  engine.stopTimeUpdates = () => {};
  let startedFrame = null;
  engine.startPcmSession = async frame => {
    startedFrame = frame;
    return { started: true };
  };

  const result = await engine.seek(0.75);
  assert.equal(result, true);
  assert.equal(startedFrame, 36000);
  assert.equal(engine.paused, false);
  assert.equal(engine.playRequested, true);
});

test("unsupported settings during pending playback startup preserve the play request on native fallback", async () => {
  const start = audioSource.indexOf("function applyPitchAndRate()");
  const end = audioSource.indexOf("\n  // --- 経過時間", start);
  assert.ok(start >= 0 && end > start, "audio.js applyPitchAndRate function must exist");
  const functionSource = audioSource.slice(start, end);
  let fallbackResume = null;
  const sandbox = {
    invalidateBufferedPcmProcessing() {},
    ensureGraph() {},
    bufferedPlaybackMode: true,
    bufferedPlaybackEngine: {
      playRequested: true,
      updateProcessingSettings() { return Promise.resolve(true); }
    },
    canUseBufferedPlayback: () => false,
    switchBufferedPlaybackToMediaElement(error, resume) {
      fallbackResume = resume;
      return Promise.resolve(true);
    },
    audio: { paused: true },
    currentRate: 1.5,
    state: { pitchSemitones: 12 },
    el: { rateText: { textContent: "" }, pitchText: { textContent: "" } },
    updateMediaSessionPosition() {}
  };
  vm.runInNewContext(functionSource + "\nthis.applyPitchAndRate = applyPitchAndRate;", sandbox);
  sandbox.applyPitchAndRate();
  assert.equal(fallbackResume, true);
});


test("Bluetooth safety checks the active output, not every enumerated Bluetooth device", () => {
  const start = outputSource.indexOf("  function isBluetoothAudioOutput(");
  const end = outputSource.indexOf("\n  async function runOutputTransition", start);
  assert.ok(start >= 0 && end > start, "Bluetooth output identity helper must exist");
  const helperSource = outputSource.slice(start, end);
  let activeMainOutputId = "";
  const sandbox = {
    getCurrentMainOutputSinkId() { return activeMainOutputId; },
    normalizeDefaultOutputLabel(label) {
      return String(label || "").replace(/^default\s*[-:]\s*/i, "").trim();
    },
    areSameOutputDevice(a, b) {
      return !!a && !!b && !!a.groupId && a.groupId === b.groupId;
    },
    getDefaultPhysicalOutput(outputs) {
      const alias = outputs.find(device => device.deviceId === "default");
      if (!alias) return null;
      return outputs.find(device =>
        device.deviceId !== "default" && alias.groupId && device.groupId === alias.groupId
      ) || null;
    }
  };
  vm.runInNewContext(
    helperSource + "\nthis.getBluetoothOutputState = getBluetoothOutputState;",
    sandbox
  );
  const outputs = [
    { kind: "audiooutput", deviceId: "default", label: "Default - Built-in Speakers", groupId: "internal" },
    { kind: "audiooutput", deviceId: "internal-1", label: "Built-in Speakers", groupId: "internal" },
    { kind: "audiooutput", deviceId: "bt-1", label: "Bluetooth Headphones", groupId: "bluetooth" }
  ];
  const disconnected = sandbox.getBluetoothOutputState(outputs);
  assert.equal(disconnected.connected, false);
  assert.equal(disconnected.defaultIsBluetooth, false);
  activeMainOutputId = "bt-1";
  const selectedBluetooth = sandbox.getBluetoothOutputState(outputs);
  assert.equal(selectedBluetooth.connected, true);
  assert.equal(selectedBluetooth.selectedMainIsBluetooth, true);
  assert.equal(selectedBluetooth.defaultIsBluetooth, false);

  const bluetoothDefault = [
    { kind: "audiooutput", deviceId: "default", label: "Default - Bluetooth Headphones", groupId: "bluetooth" },
    { kind: "audiooutput", deviceId: "bt-1", label: "Bluetooth Headphones", groupId: "bluetooth" }
  ];
  activeMainOutputId = "internal-1";
  assert.equal(sandbox.getBluetoothOutputState(bluetoothDefault).connected, false);
  activeMainOutputId = "";
  assert.equal(sandbox.getBluetoothOutputState(bluetoothDefault).connected, true);
});

test("adding an additional speaker disables only the main output and restores it if setup fails", async () => {
  const start = outputSource.indexOf("  async function addAdditionalOutputSpeaker(device)");
  const end = outputSource.indexOf("\n  function outputDeviceIsDefaultPhysical", start);
  assert.ok(start >= 0 && end > start, "additional speaker add handler must exist");
  const helperSource = outputSource.slice(start, end);

  const makeSandbox = ({ multipleOutputEnabled, runtime, throwOnCreate = false }) => {
    const calls = [];
    const state = {
      speakerSettings: { mainEnabled: true, multipleOutputEnabled, outputRoutingBlocked: false },
      outputRoutes: [],
      mainOutputDeviceId: "main"
    };
    const sandbox = {
      state,
      latestEnumeratedOutputDevices: [],
      getMainOutputIdentity() { return "main"; },
      isCurrentMainOutputDevice() { return false; },
      hasAdditionalOutput() { return false; },
      getOutputDeviceLabel(device) { return device.label; },
      isMultipleOutputEnabled() { return multipleOutputEnabled; },
      applyMainOutputEnabled(enabled) {
        state.speakerSettings.mainEnabled = enabled;
        calls.push(["main", enabled]);
      },
      saveState() {},
      renderAdditionalOutputSpeakers() {},
      renderOutputDeviceAddPicker() {},
      closeOutputDeviceAddModal() {},
      toast(message) { calls.push(["toast", message]); },
      async createAdditionalOutputRuntime() {
        if (throwOnCreate) throw new Error("runtime setup failed");
        return runtime;
      },
      async startOutputBridge() {}
    };
    vm.runInNewContext(helperSource + "\nthis.addAdditionalOutputSpeaker = addAdditionalOutputSpeaker;", sandbox);
    return { sandbox, state, calls };
  };

  const registered = makeSandbox({ multipleOutputEnabled: false, runtime: null });
  assert.equal(await registered.sandbox.addAdditionalOutputSpeaker({
    deviceId: "extra-1", groupId: "extra", label: "External Speaker"
  }), true);
  assert.equal(registered.state.speakerSettings.mainEnabled, true);
  assert.equal(registered.state.outputRoutes.length, 1);
  assert.equal(registered.state.outputRoutes[0].enabled, true);

  const active = makeSandbox({ multipleOutputEnabled: true, runtime: { connected: true } });
  assert.equal(await active.sandbox.addAdditionalOutputSpeaker({
    deviceId: "extra-2", groupId: "extra", label: "External Speaker"
  }), true);
  assert.equal(active.state.speakerSettings.mainEnabled, false);
  assert.equal(active.state.outputRoutes.length, 1);
  assert.equal(active.state.outputRoutes[0].enabled, true);

  const failed = makeSandbox({ multipleOutputEnabled: true, runtime: null });
  assert.equal(await failed.sandbox.addAdditionalOutputSpeaker({
    deviceId: "extra-3", groupId: "extra", label: "External Speaker"
  }), false);
  assert.equal(failed.state.speakerSettings.mainEnabled, true);
  assert.equal(failed.state.outputRoutes.length, 0);

  const thrown = makeSandbox({ multipleOutputEnabled: true, runtime: null, throwOnCreate: true });
  assert.equal(await thrown.sandbox.addAdditionalOutputSpeaker({
    deviceId: "extra-4", groupId: "extra", label: "External Speaker"
  }), false);
  assert.equal(thrown.state.speakerSettings.mainEnabled, true);
  assert.equal(thrown.state.outputRoutes.length, 0);
});

test("multiple speaker output is opt-in and defaults to OFF", () => {
  const start = outputSource.indexOf("function isMultipleOutputEnabled()");
  const end = outputSource.indexOf("\n  }", start) + 4;
  assert.ok(start >= 0 && end > start, "multiple-output preference helper must exist");
  const helperSource = outputSource.slice(start, end);
  const sandbox = { state: { speakerSettings: {} } };
  vm.runInNewContext(helperSource + "\nthis.isMultipleOutputEnabled = isMultipleOutputEnabled;", sandbox);
  assert.equal(sandbox.isMultipleOutputEnabled(), false);
  sandbox.state.speakerSettings.multipleOutputEnabled = false;
  assert.equal(sandbox.isMultipleOutputEnabled(), false);
  sandbox.state.speakerSettings.multipleOutputEnabled = true;
  assert.equal(sandbox.isMultipleOutputEnabled(), true);
  assert.match(stateSource, /multipleOutputEnabled:\s*false/);
  assert.match(stateSource, /state\.speakerSettings\.multipleOutputEnabled !== true[\s\S]*?state\.mainOutputDeviceId = ""/);
  assert.doesNotMatch(stateSource, /state\.speakerSettings\.outputRoutingBlocked = false/);
  assert.match(outputSource, /複数出力OFFは、列挙できない端末でもOS既定出力へ戻す明示的な選択/);
  assert.match(outputSource, /setMainOutputDevice\("", \{ failClosed: false \}\)/);
  assert.match(outputSource, /const isMain = state\.speakerSettings\?\.outputRoutingBlocked !== true/);
  assert.match(indexSource, /id="multipleOutputToggle" type="checkbox" role="switch"/);
  assert.ok(outputSource.includes('const normalized = isMultipleOutputEnabled() ? requestedId : ""'));
  assert.match(outputSource, /複数出力ONで使用/);
});

test("enabling multiple output mutes the main output when an additional speaker is enabled", async () => {
  const start = outputSource.indexOf("  async function setMultipleOutputEnabled(enabled)");
  const end = outputSource.indexOf("\n  function hasAdditionalOutput", start);
  assert.ok(start >= 0 && end > start, "multiple-output setting handler must exist");
  const helperSource = outputSource.slice(start, end);
  const state = {
    speakerSettings: {
      multipleOutputEnabled: false,
      mainEnabled: true,
      outputRoutingBlocked: false,
      bluetoothOutputSafetyBlocked: false
    },
    outputRoutes: [{ deviceId: "extra", enabled: true }]
  };
  const calls = [];
  const sandbox = {
    state,
    isMultipleOutputEnabled() { return state.speakerSettings.multipleOutputEnabled === true; },
    async enumerateAudioOutputs() { return []; },
    getBluetoothOutputState() { return { connected: false }; },
    resetTrackLoudnessNormalization() {},
    applyMainOutputEnabled(enabled) {
      state.speakerSettings.mainEnabled = enabled;
      calls.push(["main", enabled]);
    },
    syncExternalOutputSafety() {},
    saveState() {},
    updateMultipleOutputToggleUI() {},
    renderAdditionalOutputSpeakers() {},
    async syncAdditionalOutputRuntimes() {},
    toast(message) { calls.push(["toast", message]); },
    audio: { paused: true },
    async startOutputBridge() {}
  };
  vm.runInNewContext(helperSource + "\nthis.setMultipleOutputEnabled = setMultipleOutputEnabled;", sandbox);
  assert.equal(await sandbox.setMultipleOutputEnabled(true), true);
  assert.equal(state.speakerSettings.multipleOutputEnabled, true);
  assert.equal(state.speakerSettings.mainEnabled, false);
  assert.deepEqual(calls[0], ["main", false]);
});

test("turning multiple output OFF restores the OS default even after a blocked route", async () => {
  const start = outputSource.indexOf("  async function setMultipleOutputEnabled(enabled)");
  const end = outputSource.indexOf("\n  function hasAdditionalOutput", start);
  assert.ok(start >= 0 && end > start, "multiple-output setting handler must exist");
  const helperSource = outputSource.slice(start, end);

  const calls = [];
  const state = {
    speakerSettings: { multipleOutputEnabled: true, outputRoutingBlocked: true, mainEnabled: false },
    mainOutputDeviceId: "disconnected-headset"
  };
  const audio = { paused: false };
  const sandbox = {
    state,
    isMultipleOutputEnabled() { return true; },
    pausePlaybackForOutputDeviceChange() {
      calls.push("pause");
      audio.paused = true;
    },
    resetTrackLoudnessNormalization() {},
    syncExternalOutputSafety() {},
    saveState() {},
    async setMainOutputDevice(deviceId, options) {
      calls.push({ deviceId, options });
      state.mainOutputDeviceId = "";
      state.speakerSettings.outputRoutingBlocked = false;
      return true;
    },
    async syncAdditionalOutputRuntimes() {},
    updateMultipleOutputToggleUI() {},
    renderAdditionalOutputSpeakers() {},
    toast(message) { calls.push(message); },
    audio,
    async startOutputBridge() {}
  };
  vm.runInNewContext(helperSource + "\nthis.setMultipleOutputEnabled = setMultipleOutputEnabled;", sandbox);
  assert.equal(await sandbox.setMultipleOutputEnabled(false), true);
  assert.equal(calls[0], "pause");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), {
    deviceId: "",
    options: { failClosed: false }
  });
  assert.equal(audio.paused, true);
  assert.equal(sandbox.state.speakerSettings.multipleOutputEnabled, false);
  assert.equal(sandbox.state.speakerSettings.mainEnabled, true);
  assert.equal(sandbox.state.speakerSettings.outputRoutingBlocked, false);
  assert.equal(calls.some(message => typeof message === "string" && message.includes("停止中")), false);
});

test("enabling multiple output retries a stale default block but preserves an explicit blocked sink", async () => {
  const start = outputSource.indexOf("  async function setMultipleOutputEnabled(enabled)");
  const end = outputSource.indexOf("\n  function hasAdditionalOutput", start);
  const helperSource = outputSource.slice(start, end);

  const makeSandbox = mainOutputDeviceId => {
    const calls = [];
    const state = {
      speakerSettings: { multipleOutputEnabled: false, outputRoutingBlocked: true },
      mainOutputDeviceId
    };
    const sandbox = {
      state,
      isMultipleOutputEnabled() { return false; },
      async enumerateAudioOutputs() { return []; },
      getBluetoothOutputState() { return { connected: false }; },
      resetTrackLoudnessNormalization() {},
      syncExternalOutputSafety() {},
      saveState() {},
      async setMainOutputDevice(deviceId, options) {
        calls.push({ deviceId, options });
        state.speakerSettings.outputRoutingBlocked = false;
        return true;
      },
      async syncAdditionalOutputRuntimes() {},
      updateMultipleOutputToggleUI() {},
      renderAdditionalOutputSpeakers() {},
      toast(message) { calls.push(message); },
      audio: { paused: true },
      async startOutputBridge() {}
    };
    vm.runInNewContext(helperSource + "\nthis.setMultipleOutputEnabled = setMultipleOutputEnabled;", sandbox);
    return { sandbox, calls };
  };

  const unresolvedDefault = makeSandbox("");
  assert.equal(await unresolvedDefault.sandbox.setMultipleOutputEnabled(true), true);
  assert.deepEqual(JSON.parse(JSON.stringify(unresolvedDefault.calls[0])), {
    deviceId: "",
    options: { failClosed: false }
  });
  assert.equal(unresolvedDefault.sandbox.state.speakerSettings.outputRoutingBlocked, false);

  const explicitSink = makeSandbox("disconnected-headset");
  assert.equal(await explicitSink.sandbox.setMultipleOutputEnabled(true), false);
  assert.equal(explicitSink.calls.some(call => typeof call === "object"), false);
  assert.equal(explicitSink.sandbox.state.speakerSettings.outputRoutingBlocked, true);
  assert.equal(explicitSink.sandbox.state.speakerSettings.multipleOutputEnabled, true);
});

test("OS default output resolves to the named physical speaker without an ambiguous label match", () => {
  const start = outputSource.indexOf("  let latestEnumeratedOutputDevices = [];");
  const end = outputSource.indexOf("\n  let recentlyGrantedOutputDevice", start);
  assert.ok(start >= 0 && end > start, "default-output identity helpers must exist");
  const helperSource = outputSource.slice(start, end);
  const sandbox = {};
  vm.runInNewContext(helperSource + "\nthis.getDefaultPhysicalOutput = getDefaultPhysicalOutput; this.getDefaultOutputLabel = getDefaultOutputLabel; this.isDefaultOutputDevice = isDefaultOutputDevice; this.getNewlyConnectedOutputDevice = getNewlyConnectedOutputDevice;", sandbox);
  const outputs = [
    { kind: "audiooutput", deviceId: "default", label: "Default - Speaker", groupId: "internal-speaker" },
    { kind: "audiooutput", deviceId: "speaker-1", label: "Speaker", groupId: "internal-speaker" },
    { kind: "audiooutput", deviceId: "headphones-1", label: "Bluetooth Headphones", groupId: "headphones" }
  ];
  assert.equal(sandbox.getDefaultPhysicalOutput(outputs).deviceId, "speaker-1");
  assert.equal(sandbox.getDefaultOutputLabel(outputs), "Speaker");
  assert.equal(sandbox.isDefaultOutputDevice(outputs[1], outputs), true);
  assert.equal(sandbox.getNewlyConnectedOutputDevice(outputs, new Set(["speaker-1"])).deviceId, "headphones-1");
  const ambiguous = [
    { kind: "audiooutput", deviceId: "default", label: "Default - Speaker", groupId: "" },
    { kind: "audiooutput", deviceId: "speaker-a", label: "Speaker", groupId: "" },
    { kind: "audiooutput", deviceId: "speaker-b", label: "Speaker", groupId: "" }
  ];
  assert.equal(sandbox.getDefaultPhysicalOutput(ambiguous), null);
  assert.equal(sandbox.getDefaultOutputLabel(ambiguous), "Speaker");
});

test("unresolved OS default identity does not globally mute the browser default output", () => {
  const start = outputSource.indexOf("  let latestEnumeratedOutputDevices = [];");
  const end = outputSource.indexOf("\n  let recentlyGrantedOutputDevice", start);
  assert.ok(start >= 0 && end > start, "default-output identity helpers must exist");
  const helperSource = outputSource.slice(start, end);
  const sandbox = {};
  vm.runInNewContext(
    helperSource + "\nthis.isDefaultOutputIdentityUnresolved = isDefaultOutputIdentityUnresolved;",
    sandbox
  );
  const maskedDefault = [
    { kind: "audiooutput", deviceId: "default", label: "", groupId: "" },
    { kind: "audiooutput", deviceId: "speaker-a", label: "", groupId: "" },
    { kind: "audiooutput", deviceId: "speaker-b", label: "", groupId: "" }
  ];
  assert.equal(sandbox.isDefaultOutputIdentityUnresolved(maskedDefault), true);
  const identifiedDefault = [
    { kind: "audiooutput", deviceId: "default", label: "Default - Speaker", groupId: "internal" },
    { kind: "audiooutput", deviceId: "speaker-a", label: "Speaker", groupId: "internal" }
  ];
  assert.equal(sandbox.isDefaultOutputIdentityUnresolved(identifiedDefault), false);
  assert.ok(outputSource.includes("lastSystemDefaultOutputIdentityUnresolved"));
  assert.ok(outputSource.includes("previousDefaultIdentityUnresolved"));
  assert.ok(outputSource.includes("hadOutputDeviceBaseline"));
  assert.ok(outputSource.includes("!hadOutputDeviceBaseline || lastSystemDefaultOutputIdentityUnresolved"));
  assert.ok(outputSource.includes("unresolvedDefaultDeviceChange"));
  assert.ok(outputSource.includes("defaultSinkChangePending"));
  assert.equal(outputSource.includes("preemptiveFailClosed"), false);
  assert.ok(outputSource.includes('setMainOutputDevice("", { failClosed: false })'));
});

test("stored explicit output stays muted until the current sink is confirmed", () => {
  const start = audioSource.indexOf("  function enableMainOutputAfterSinkConfirmed(");
  const end = audioSource.indexOf("\n  function ensureGraph", start);
  assert.ok(start >= 0 && end > start, "sink confirmation helper must exist");
  const helperSource = audioSource.slice(start, end);
  const gain = { value: 0, setTargetAtTime(value) { this.value = value; } };
  const sandbox = {
    audioCtx: { currentTime: 4, sinkId: "saved-speaker" },
    mainOutputDirectGainNode: { gain },
    state: {
      mainOutputDeviceId: "saved-speaker",
      speakerSettings: { outputRoutingBlocked: false, mainEnabled: true }
    }
  };
  vm.runInNewContext(helperSource + "\nthis.enableMainOutputAfterSinkConfirmed = enableMainOutputAfterSinkConfirmed;", sandbox);
  assert.equal(sandbox.enableMainOutputAfterSinkConfirmed("saved-speaker"), true);
  assert.equal(gain.value, 1);

  gain.value = 0;
  sandbox.state.mainOutputDeviceId = "new-speaker";
  assert.equal(sandbox.enableMainOutputAfterSinkConfirmed("saved-speaker"), false);
  assert.equal(gain.value, 0);

  sandbox.state.mainOutputDeviceId = "saved-speaker";
  sandbox.audioCtx.sinkId = "different-speaker";
  assert.equal(sandbox.enableMainOutputAfterSinkConfirmed("saved-speaker"), false);
  assert.equal(gain.value, 0);

  sandbox.audioCtx.sinkId = "saved-speaker";
  sandbox.state.speakerSettings.outputRoutingBlocked = true;
  assert.equal(sandbox.enableMainOutputAfterSinkConfirmed("saved-speaker"), false);
  assert.equal(gain.value, 0);

  sandbox.state.speakerSettings.outputRoutingBlocked = false;
  sandbox.state.speakerSettings.mainEnabled = false;
  assert.equal(sandbox.enableMainOutputAfterSinkConfirmed("saved-speaker"), true);
  assert.equal(gain.value, 0);
  assert.ok(audioSource.includes("!!state.mainOutputDeviceId ? 0 : 1;"));
  assert.ok(audioSource.includes("audioCtx.setSinkId(initialMainOutputDeviceId).then(() => {"));
  assert.ok(audioSource.includes("enableMainOutputAfterSinkConfirmed(initialMainOutputDeviceId)"));
  assert.ok(audioSource.includes("mainOutputSinkInitializationPromise = audioCtx.setSinkId(initialMainOutputDeviceId)"));
  assert.ok(audioSource.includes("mainOutputSinkInitializationPromise = outputBridgeAudio.setSinkId(initialMainOutputDeviceId)"));
  assert.ok(outputSource.includes("await mainOutputSinkInitializationPromise"));
});

test("blocked IndexedDB open closes a connection that succeeds later", async () => {
  const storageSource = fs.readFileSync(path.join(root, "js/3. storage.js"), "utf8");
  const start = storageSource.indexOf("  function openDBConnection()");
  const end = storageSource.indexOf("\n  async function initDB()", start);
  assert.ok(start >= 0 && end > start, "openDBConnection helper must exist");
  const helperSource = storageSource.slice(start, end);
  let request;
  const sandbox = {
    dbName: "music-player-test",
    indexedDB: {
      open(name, version) {
        assert.equal(name, "music-player-test");
        assert.equal(version, 2);
        request = {};
        return request;
      }
    }
  };
  vm.runInNewContext(helperSource + "\nthis.openDBConnection = openDBConnection;", sandbox);

  const pending = sandbox.openDBConnection();
  request.onblocked();
  await assert.rejects(pending, /blocked/);

  let closeCount = 0;
  const openedDB = { close() { closeCount++; } };
  request.onsuccess({ target: { result: openedDB } });
  assert.equal(closeCount, 1);
});

test("normal IndexedDB open success resolves without closing the connection", async () => {
  const storageSource = fs.readFileSync(path.join(root, "js/3. storage.js"), "utf8");
  const start = storageSource.indexOf("  function openDBConnection()");
  const end = storageSource.indexOf("\n  async function initDB()", start);
  const helperSource = storageSource.slice(start, end);
  let request;
  const sandbox = {
    dbName: "music-player-test",
    indexedDB: { open() { request = {}; return request; } }
  };
  vm.runInNewContext(helperSource + "\nthis.openDBConnection = openDBConnection;", sandbox);

  const pending = sandbox.openDBConnection();
  let closeCount = 0;
  const openedDB = { close() { closeCount++; } };
  sandbox.db = openedDB;
  request.onsuccess({ target: { result: openedDB } });
  assert.equal(await pending, openedDB);
  assert.equal(typeof openedDB.onversionchange, "function");
  assert.equal(typeof openedDB.onerror, "function");
  assert.equal(closeCount, 0);
  openedDB.onversionchange();
  assert.equal(closeCount, 1);
  assert.equal(sandbox.db, null);
});

test("persisted JSON loaders reject mismatched root container types", () => {
  const start = stateSource.indexOf("  function isPlainObject(");
  const end = stateSource.indexOf("\n  function loadBool(", start);
  assert.ok(start >= 0 && end > start, "persisted JSON validation helpers must exist");
  const helperSource = stateSource.slice(start, end);
  const values = {
    arrayStoredAsObject: "[]",
    objectStoredAsArray: "{\"unexpected\":true}",
    mixedStrings: "[\"track-a\",7,\"track-b\"]"
  };
  const sandbox = {
    localStorage: {
      getItem(key) {
        return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null;
      }
    }
  };
  vm.runInNewContext(
    helperSource + "\nthis.loadJSON = loadJSON; this.loadStringArray = loadStringArray;",
    sandbox
  );
  const objectFallback = vm.runInNewContext("({ safe: true })", sandbox);
  assert.equal(JSON.stringify(sandbox.loadJSON("arrayStoredAsObject", objectFallback)), JSON.stringify(objectFallback));
  assert.equal(JSON.stringify(sandbox.loadJSON("objectStoredAsArray", [])), "[]");
  assert.equal(JSON.stringify(sandbox.loadStringArray("mixedStrings")), "[\"track-a\",\"track-b\"]");
});

test("invalid persisted speaker routing settings do not persist a global mute and valid legacy settings remain usable", () => {
  const start = stateSource.indexOf("  function isPlainObject(");
  const end = stateSource.indexOf("\n  function loadBool(", start);
  const helperSource = stateSource.slice(start, end);
  const values = {
    malformedFlag: "{\"outputRoutingBlocked\":\"false\",\"mainDelayMs\":2000,\"channelMode\":\"invalid\"}",
    malformedRoot: "[]",
    malformedJson: "{",
    validLegacy: "{\"outputRoutingBlocked\":false,\"multipleOutputEnabled\":true,\"mainEnabled\":false,\"channelMode\":\"left\",\"mainDelayMs\":12.5}"
  };
  const sandbox = {
    localStorage: {
      getItem(key) {
        return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null;
      }
    }
  };
  vm.runInNewContext(helperSource + "\nthis.loadSpeakerSettings = loadSpeakerSettings;", sandbox);
  const defaults = { multipleOutputEnabled: false, outputRoutingBlocked: false, mainEnabled: true, channelMode: "stereo", autoDelayEnabled: true };
  const malformed = sandbox.loadSpeakerSettings("malformedFlag", defaults);
  assert.equal(malformed.outputRoutingBlocked, false);
  assert.equal(malformed.mainDelayMs, 1000);
  assert.equal(malformed.channelMode, "stereo");
  assert.equal(sandbox.loadSpeakerSettings("malformedRoot", defaults).outputRoutingBlocked, false);
  assert.equal(sandbox.loadSpeakerSettings("malformedJson", defaults).outputRoutingBlocked, false);
  const unavailableSandbox = { localStorage: { getItem() { throw new Error("storage unavailable"); } } };
  vm.runInNewContext(helperSource + "\nthis.loadSpeakerSettings = loadSpeakerSettings;", unavailableSandbox);
  assert.equal(unavailableSandbox.loadSpeakerSettings("speaker", defaults).outputRoutingBlocked, false);
  const valid = sandbox.loadSpeakerSettings("validLegacy", defaults);
  assert.equal(valid.outputRoutingBlocked, false);
  assert.equal(valid.multipleOutputEnabled, true);
  assert.equal(valid.mainEnabled, false);
  assert.equal(valid.channelMode, "left");
  assert.equal(valid.mainDelayMs, 12.5);
});

test("persisted EQ, playlist and visualizer values are normalized without dropping valid entries", () => {
  const start = stateSource.indexOf("  function isPlainObject(");
  const end = stateSource.indexOf("\n  function loadBool(", start);
  const helperSource = stateSource.slice(start, end);
  const values = {
    eq: "{\"preset\":\"Custom\",\"gains\":[-40,-12,0,12,40]}",
    badEq: "{\"preset\":\"Custom\",\"gains\":{\"left\":1}}",
    playlists: "{\"Favorites\":[\"song-a\",4,\"song-b\"],\"Broken\":\"not-an-array\"}",
    playlistSettings: "{\"Favorites\":{\"shuffle\":true,\"repeat\":\"yes\"},\"Broken\":[]}",
    visualizer: "{\"2d\":{\"particleCount\":5000},\"3d\":\"broken\"}",
    visualizerSettings: "{\"lowPerformanceMode\":\"yes\",\"showFps\":true,\"showLoad\":false}",
    customTheme: "{\"c1\":\"red\",\"c2\":\"#123456\",\"text\":\"#ffffff\",\"l1\":150,\"l2\":-20,\"lText\":75,\"dir\":\"999deg\"}",
    numericMap: "{\"play\":3,\"negative\":-2,\"bad\":\"x\",\"bool\":true}",
    statsMap: "{\"good\":{\"lastPlayed\":100,\"totalPlayback\":50,\"partialPlays\":2},\"bad\":\"oops\"}"
  };
  const sandbox = {
    localStorage: {
      getItem(key) {
        return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null;
      }
    }
  };
  vm.runInNewContext(
    helperSource + "\nthis.loadEqState = loadEqState; this.loadPlaylists = loadPlaylists; this.loadPlaylistSettings = loadPlaylistSettings; this.loadVisualizerModeSettings = loadVisualizerModeSettings; this.loadVisualizerSettings = loadVisualizerSettings; this.loadCustomTheme = loadCustomTheme; this.loadNonNegativeNumberMap = loadNonNegativeNumberMap; this.loadPlayStatsMap = loadPlayStatsMap;",
    sandbox
  );
  const fallbackEq = vm.runInNewContext("({ preset: 'Normal', gains: [0,0,0,0,0,0,0,0,0,0] })", sandbox);
  const eq = sandbox.loadEqState("eq", fallbackEq);
  assert.equal(JSON.stringify(eq.gains), "[-24,-24,-17.8,-12,-6,0,6,12,19.6,24]");
  assert.equal(JSON.stringify(sandbox.loadEqState("badEq", fallbackEq)), JSON.stringify(fallbackEq));
  assert.equal(JSON.stringify(sandbox.loadPlaylists("playlists")), "{\"Favorites\":[\"song-a\",\"song-b\"]}");
  const settings = sandbox.loadPlaylistSettings("playlistSettings");
  assert.equal(settings.Favorites.shuffle, true);
  assert.equal(settings.Favorites.repeat, false);
  assert.equal(Object.prototype.hasOwnProperty.call(settings, "Broken"), false);
  const visualizer = sandbox.loadVisualizerModeSettings("visualizer");
  assert.equal(visualizer["2d"].particleCount, 1200);
  assert.equal(Object.prototype.hasOwnProperty.call(visualizer, "3d"), false);
  const visualizerSettings = sandbox.loadVisualizerSettings("visualizerSettings", { lowPerformanceMode: false, showFps: false, showLoad: false });
  assert.equal(visualizerSettings.lowPerformanceMode, false);
  assert.equal(visualizerSettings.showFps, true);
  const fallbackTheme = vm.runInNewContext("({ c1: '#1d3557', l1: 100, c2: '#121212', l2: 100, text: '#ffffff', lText: 100, dir: '180deg' })", sandbox);
  const customTheme = sandbox.loadCustomTheme("customTheme", fallbackTheme);
  assert.equal(customTheme.c1, "#1d3557");
  assert.equal(customTheme.c2, "#123456");
  assert.equal(customTheme.l1, 100);
  assert.equal(customTheme.l2, 0);
  assert.equal(customTheme.lText, 75);
  assert.equal(customTheme.dir, "180deg");
  const numericMap = sandbox.loadNonNegativeNumberMap("numericMap");
  assert.equal(JSON.stringify(numericMap), "{\"play\":3,\"negative\":0}");
  const statsMap = sandbox.loadPlayStatsMap("statsMap");
  assert.equal(statsMap.good.totalPlayback, 50);
  assert.equal(Object.prototype.hasOwnProperty.call(statsMap, "bad"), false);
});

test("newly connected output selection prefers the new OS-default physical device", () => {
  const start = outputSource.indexOf("  let latestEnumeratedOutputDevices = [];");
  const end = outputSource.indexOf("\n  let recentlyGrantedOutputDevice", start);
  const helperSource = outputSource.slice(start, end);
  const sandbox = {};
  vm.runInNewContext(helperSource + "\nthis.getNewlyConnectedOutputDevice = getNewlyConnectedOutputDevice;", sandbox);
  const outputs = [
    { kind: "audiooutput", deviceId: "default", label: "Default - USB Speaker", groupId: "usb-speaker" },
    { kind: "audiooutput", deviceId: "old", label: "Old Speaker", groupId: "old" },
    { kind: "audiooutput", deviceId: "usb", label: "USB Speaker", groupId: "usb-speaker" },
    { kind: "audiooutput", deviceId: "new-headphones", label: "Headphones", groupId: "new-headphones" }
  ];
  assert.equal(sandbox.getNewlyConnectedOutputDevice(outputs, new Set(["old"])).deviceId, "usb");
});

test("additional output runtime synchronization is fail-closed while multiple output is OFF", async () => {
  const start = outputSource.indexOf("  async function syncAdditionalOutputRuntimes()");
  const end = outputSource.indexOf("\n  async function startOutputBridge", start);
  assert.ok(start >= 0 && end > start, "additional-output sync function must exist");
  const functionSource = outputSource.slice(start, end);
  let stopped = 0;
  let created = 0;
  const sandbox = {
    audioCtx: {}, analyser: {},
    outputDeviceChangeSequence: 0,
    lastProcessedOutputDeviceChangeSequence: 0,
    state: { speakerSettings: { multipleOutputEnabled: false }, outputRoutes: [{ deviceId: "extra", enabled: true }] },
    isMultipleOutputEnabled: () => false,
    stopAllAdditionalOutputRuntimes() { stopped++; },
    createAdditionalOutputRuntime() { created++; }
  };
  vm.runInNewContext(functionSource + "\nthis.syncAdditionalOutputRuntimes = syncAdditionalOutputRuntimes;", sandbox);
  await sandbox.syncAdditionalOutputRuntimes();
  assert.equal(stopped, 1);
  assert.equal(created, 0);
});

test("Android standalone native default route refresh releases and reacquires the existing AudioContext", async () => {
  const start = outputSource.indexOf("  async function refreshNativeDefaultAudioContextRoute()");
  const end = outputSource.indexOf("\n  async function setMainOutputDevice", start);
  assert.ok(start >= 0 && end > start, "native default context refresh helper must exist");
  const helperSource = outputSource.slice(start, end);
  const events = [];
  const context = {
    state: "running",
    async suspend() { events.push("suspend"); this.state = "suspended"; },
    async resume() { events.push("resume"); this.state = "running"; }
  };
  const diagnostics = [];
  const sandbox = {
    audioCtx: context,
    mainOutputUsesNativeDestination: true,
    recordOutputRoutingDiagnostic(name, details) { diagnostics.push({ name, details }); }
  };
  vm.runInNewContext(helperSource + "\nthis.refresh = refreshNativeDefaultAudioContextRoute;", sandbox);
  assert.equal(await sandbox.refresh(), true);
  assert.deepEqual(events, ["suspend", "resume"]);
  assert.equal(context.state, "running");
  assert.equal(diagnostics.at(-1).name, "native-default-context-refresh");
  assert.equal(diagnostics.at(-1).details.nativeDefaultContextStateBefore, "running");
  assert.equal(diagnostics.at(-1).details.nativeDefaultContextStateAfter, "running");

  events.length = 0;
  context.state = "suspended";
  assert.equal(await sandbox.refresh(), true);
  assert.deepEqual(events, ["resume"], "already-suspended contexts should only resume");

  sandbox.mainOutputUsesNativeDestination = false;
  assert.equal(await sandbox.refresh(), false, "non-native routes must remain untouched");
  assert.deepEqual(events, ["resume"]);
  context.state = "closed";
  sandbox.mainOutputUsesNativeDestination = true;
  assert.equal(await sandbox.refresh(), false, "closed contexts must not be restarted");
});

test("foreground output recovery never reports a failed native-default rebind as success", () => {
  assert.match(outputSource,
    /const routeRefreshSucceeded = await refreshNativeDefaultAudioContextRoute\(\);\s*if \(!routeRefreshSucceeded\)\s*\{\s*throw new Error\("Native default AudioContext route refresh did not reach the running state"\);/);

  const start = outputSource.indexOf("  async function refreshOutputRoutingAfterForeground(");
  const end = outputSource.indexOf("\n  window.__musicPlayerRefreshOutputRoutingAfterForeground", start);
  assert.ok(start >= 0 && end > start, "foreground route recovery function must exist");
  const source = outputSource.slice(start, end);
  assert.match(source,
    /const recovered = await setMainOutputDevice\("",\s*\{\s*failClosed: mainOutputUsesNativeDestination\s*\}\);\s*if \(!recovered\) throw new Error\("Foreground default output recovery failed"\);/);
  assert.match(source, /if \(!await switchToDefaultOutputExclusively\(\)\)\s*\{\s*throw new Error\("Foreground exclusive default output recovery failed"\);/);
  assert.match(source, /if \(!recovered\) throw new Error\("Foreground exclusive output recovery failed"\);/);
  assert.match(source, /lastForegroundRecoveryResult: "failure"/);
});

test("foreground output recovery prefers the OS default and enforces one route after hidden changes", () => {
  const start = outputSource.indexOf("  function getForegroundOutputRecoveryPlan(");
  const end = outputSource.indexOf("\n  async function switchToDefaultOutputExclusively", start);
  assert.ok(start >= 0 && end > start, "foreground output recovery policy must exist");
  const helperSource = outputSource.slice(start, end);
  const sandbox = {};
  vm.runInNewContext(helperSource + "\nthis.getForegroundOutputRecoveryPlan = getForegroundOutputRecoveryPlan;", sandbox);
  assert.equal(sandbox.getForegroundOutputRecoveryPlan({ multipleOutputEnabled: false }), "none",
    "ordinary wake with an unchanged default sink must not restart the output route");
  assert.equal(sandbox.getForegroundOutputRecoveryPlan({ multipleOutputEnabled: false, wasDeferred: true }), "default",
    "a device change deferred while hidden must still rebind the default sink");
  assert.equal(sandbox.getForegroundOutputRecoveryPlan({ multipleOutputEnabled: false, defaultChanged: true }), "default",
    "a confirmed OS default change must still rebind the default sink");
  assert.equal(sandbox.getForegroundOutputRecoveryPlan({ multipleOutputEnabled: false, newlyConnectedOutput: true }), "default");
  assert.equal(sandbox.getForegroundOutputRecoveryPlan({ multipleOutputEnabled: true, defaultChanged: true }), "exclusive");
  assert.equal(sandbox.getForegroundOutputRecoveryPlan({ multipleOutputEnabled: true, wasDeferred: true }), "exclusive-default");
  assert.equal(sandbox.getForegroundOutputRecoveryPlan({
    multipleOutputEnabled: true, androidMobile: true, physicalOutputCount: 1, hasAdditionalRoutes: true
  }), "exclusive-default");
  assert.equal(sandbox.getForegroundOutputRecoveryPlan({
    multipleOutputEnabled: true, androidMobile: false, physicalOutputCount: 3, hasAdditionalRoutes: true
  }), "none");
  assert.ok(outputSource.includes("window.__musicPlayerRefreshOutputRoutingAfterForeground = refreshOutputRoutingAfterForeground"));
  assert.ok(audioSource.includes("__musicPlayerRefreshOutputRoutingAfterForeground?.(deferredOutputChange)"));
  assert.ok(audioSource.includes("window.__musicPlayerRefreshOutputRoutingAfterForeground?.(event.persisted || deferredOutputChange)"),
    "BFCache restoration must still request an output-route rebind");
  assert.ok(audioSource.includes("__musicPlayerOutputRoutingRefreshPromise"));
});

test("automatic new-speaker switch disables all saved additional routes and selects only the new output", async () => {
  const start = outputSource.indexOf("  async function switchToExclusiveOutputDevice");
  const end = outputSource.indexOf("\n  function getForegroundOutputRecoveryPlan", start);
  assert.ok(start >= 0 && end > start, "exclusive output switch helper must exist");
  const functionSource = outputSource.slice(start, end);
  const routes = [{ deviceId: "old-main", enabled: true }, { deviceId: "old-extra", enabled: true }];
  let selectedId = null, failClosed = false, saved = 0, stopped = 0, synced = 0;
  const sandbox = {
    state: { speakerSettings: { multipleOutputEnabled: true }, outputRoutes: routes },
    isMultipleOutputEnabled: () => true,
    isDefaultOutputDevice: () => false,
    saveState() { saved++; },
    async setMainOutputDevice(id, options) { selectedId = id; failClosed = options.failClosed; return true; },
    stopAllAdditionalOutputRuntimes() { stopped++; },
    async syncAdditionalOutputRuntimes() { synced++; },
    renderAdditionalOutputSpeakers() {}
  };
  vm.runInNewContext(functionSource + "\nthis.switchToExclusiveOutputDevice = switchToExclusiveOutputDevice;", sandbox);
  assert.equal(await sandbox.switchToExclusiveOutputDevice({ deviceId: "new-speaker" }, []), true);
  assert.equal(selectedId, "new-speaker");
  assert.equal(failClosed, true);
  assert.deepEqual(routes.map(route => route.enabled), [false, false]);
  assert.equal(stopped, 1);
  assert.equal(synced, 1);
  assert.equal(saved, 2);
});

test("routing failure keeps default output and independent outputs active", () => {
  const start = outputSource.indexOf("  function muteAllAppOutputsForRoutingFailure");
  const end = outputSource.indexOf("\n  async function switchToExclusiveOutputDevice", start);
  assert.ok(start >= 0 && end > start, "default-route recovery helper must exist");
  const functionSource = outputSource.slice(start, end);
  let saved = 0, stopped = 0;
  const directGain = { value: 0, setTargetAtTime(value) { this.value = value; } };
  const bridge = { volume: 0, paused: false };
  const sandbox = {
    state: { speakerSettings: { multipleOutputEnabled: true, mainEnabled: true }, mainOutputDeviceId: "old" },
    mainOutputDirectGainNode: { gain: directGain }, audioCtx: { currentTime: 1, setSinkId: async () => {} },
    outputBridgeAudio: bridge, audio: { paused: false },
    mainOutputUsesDirectSink: false, mainOutputUsesNativeDestination: false,
    syncExternalOutputSafety() {}, getAudioSinkKind() { return "default"; },
    setOutputSinkId: async () => {}, recordOutputRoutingDiagnostic() {},
    applyAllSpeakerDelayNodes() {}, stopAllAdditionalOutputRuntimes() { stopped++; },
    saveState() { saved++; }
  };
  vm.runInNewContext(functionSource + "\nthis.muteAllAppOutputsForRoutingFailure = muteAllAppOutputsForRoutingFailure;", sandbox);
  sandbox.muteAllAppOutputsForRoutingFailure("new-speaker");
  assert.equal(sandbox.state.speakerSettings.outputRoutingBlocked, false);
  assert.equal(sandbox.state.mainOutputDeviceId, "");
  assert.equal(directGain.value, 1);
  assert.equal(bridge.volume, 1);
  assert.equal(bridge.paused, false);
  assert.equal(stopped, 0);
  assert.equal(saved, 1);
});


test("a disconnected selected main output recovers to the browser default", () => {
  const start = outputSource.indexOf("  function getDisconnectedSelectedMainOutputId(");
  const end = outputSource.indexOf("\n  let lastSystemDefaultOutputDeviceId", start);
  assert.ok(start >= 0 && end > start, "selected-output disconnect detector must exist");
  const functionSource = outputSource.slice(start, end);
  const sandbox = {};
  vm.runInNewContext(functionSource + "\nthis.getDisconnectedSelectedMainOutputId = getDisconnectedSelectedMainOutputId;", sandbox);
  const previouslyKnown = new Set(["bluetooth-headset", "wired-speaker"]);
  const afterDisconnect = [
    { kind: "audiooutput", deviceId: "default" },
    { kind: "audiooutput", deviceId: "wired-speaker" }
  ];
  assert.equal(
    sandbox.getDisconnectedSelectedMainOutputId(afterDisconnect, previouslyKnown, "bluetooth-headset", true),
    "bluetooth-headset"
  );
  assert.equal(
    sandbox.getDisconnectedSelectedMainOutputId(afterDisconnect, previouslyKnown, "wired-speaker", true),
    ""
  );
  assert.equal(
    sandbox.getDisconnectedSelectedMainOutputId(afterDisconnect, previouslyKnown, "new-device", true),
    ""
  );
  assert.equal(
    sandbox.getDisconnectedSelectedMainOutputId(afterDisconnect, previouslyKnown, "bluetooth-headset", false),
    ""
  );
  assert.equal(
    sandbox.getDisconnectedSelectedMainOutputId(afterDisconnect, previouslyKnown, "default", true),
    ""
  );
  assert.ok(outputSource.includes("disconnectedSelectedMainOutputId ||") && outputSource.includes('setMainOutputDevice("", { failClosed: false })'));
  assert.doesNotMatch(outputSource, /preemptiveFailClosed/);
  assert.equal(outputSource.includes("unresolvedDefaultDeviceChange) {"), false);
  assert.match(outputSource, /canRecoverDefaultOutputRoute\(/);
  // Default-route recovery is permitted only for an identified external physical output.
  assert.match(outputSource, /lastSystemDefaultOutputDevice = defaultPhysical/);
  assert.ok(audioSource.includes("__musicPlayerRefreshOutputRoutingAfterForeground?.(deferredOutputChange)"));
});


test("multi-output ON suppresses a saved route that aliases the current main speaker", async () => {
  const start = outputSource.indexOf("  async function syncAdditionalOutputRuntimes()");
  const end = outputSource.indexOf("\n  async function startOutputBridge", start);
  const functionSource = outputSource.slice(start, end);
  const route = { deviceId: "speaker-alias", enabled: true };
  let saved = 0, disconnected = 0, created = 0;
  const sandbox = {
    audioCtx: {}, analyser: {},
    outputDeviceChangeSequence: 0,
    lastProcessedOutputDeviceChangeSequence: 0,
    state: { speakerSettings: { multipleOutputEnabled: true, outputRoutingBlocked: false }, outputRoutes: [route] },
    isMultipleOutputEnabled: () => true,
    async enumerateAudioOutputs() { return [{ kind: "audiooutput", deviceId: "default" }, { kind: "audiooutput", deviceId: "speaker-alias" }]; },
    isCurrentMainOutputDevice: () => true,
    saveState() { saved++; },
    additionalOutputRuntimes: new Map(),
    applyPairedSpeakerRouting() {},
    async updateDisconnectedOutputDeviceIds() {},
    disconnectedOutputDeviceIds: new Set(),
    disconnectAdditionalOutputRuntime() { disconnected++; },
    async createAdditionalOutputRuntime() { created++; },
    applyAllSpeakerDelayNodes() {}
  };
  vm.runInNewContext(functionSource + "\nthis.syncAdditionalOutputRuntimes = syncAdditionalOutputRuntimes;", sandbox);
  await sandbox.syncAdditionalOutputRuntimes();
  assert.equal(route.enabled, false);
  assert.equal(saved, 1);
  assert.equal(disconnected, 1);
  assert.equal(created, 0);
});


test("YouTube iframe audio is muted on custom output routing and prior mute state is preserved", () => {
  const start = youtubeSource.indexOf("  function setYouTubeOutputRoutingBlocked(blocked) {");
  const end = youtubeSource.indexOf("\n  window.setYouTubeOutputRoutingBlocked", start);
  assert.ok(start >= 0 && end > start, "YouTube output safety helper must exist");
  const helperSource = youtubeSource.slice(start, end);
  let muted = false;
  let volume = 72;
  const sandbox = {
    youtubePlayerReady: true,
    youtubePlayer: {
      isMuted() { return muted; },
      getVolume() { return volume; },
      setVolume(value) { volume = value; },
      mute() { muted = true; },
      unMute() { muted = false; }
    },
    youtubeOutputRoutingBlocked: false,
    youtubeOutputMuteApplied: false,
    youtubeWasMutedBeforeRoutingBlock: false
  };
  vm.runInNewContext(helperSource + "\nthis.setYouTubeOutputRoutingBlocked = setYouTubeOutputRoutingBlocked;", sandbox);
  sandbox.setYouTubeOutputRoutingBlocked(true);
  assert.equal(muted, true);
  assert.equal(volume, 0);
  sandbox.setYouTubeOutputRoutingBlocked(false);
  assert.equal(muted, false);
  assert.equal(volume, 72);

  muted = true;
  volume = 45;
  sandbox.youtubeOutputMuteApplied = false;
  sandbox.setYouTubeOutputRoutingBlocked(true);
  assert.equal(volume, 0);
  sandbox.setYouTubeOutputRoutingBlocked(false);
  assert.equal(muted, true);
  assert.equal(volume, 45);
});


test("the artificial playback delay is removed while the PCM engine's internal prebuffer remains", () => {
  assert.doesNotMatch(audioSource, /playbackPrebufferDelayNode|setPlaybackPrebufferMs|PLAYBACK_PREBUFFER_STORAGE_KEY/);
  assert.doesNotMatch(uiSource, /playbackPrebufferSlider|playbackPrebufferNumber|setPlaybackPrebufferMs/);
  assert.doesNotMatch(indexSource, /playbackPrebufferSlider|playbackPrebufferNumber|音声先行バッファ/);
  assert.match(audioSource, /loudnessMakeupGainNode\.connect\(speakerBusNode\)/);
  assert.match(engineSource, /startBufferFrames:\s*Math\.ceil\(sampleRate \* 0\.5 \/ blockFrames\) \* blockFrames/);
  assert.match(engineSource, /lookAheadSeconds:\s*0\.75/);
});


test("left-right pan offsets remain effective in 4D, 8D, and 16D orbit modes", () => {
  const start = audioSource.indexOf("function updateSpatialAudio(dt)");
  const end = audioSource.indexOf("\n  function updateSpatialAudioRouting", start);
  assert.ok(start >= 0 && end > start, "spatial position update function must exist");
  const positionSource = audioSource.slice(start, end);
  for (const mode of ["4D", "8D", "16D"]) {
    const panner = { positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 } };
    const sandbox = {
      audioCtx: {}, panner3DNode: panner, audio: { paused: false },
      state: { dMode: mode, panValue: 0.25 }, spatialAngle: 0.37
    };
    vm.runInNewContext(positionSource + "\nthis.updateSpatialAudio = updateSpatialAudio;", sandbox);
    sandbox.updateSpatialAudio(0.24);
    const t = 0.37 + 0.6 * 0.24;
    const baseX = mode === "4D"
      ? Math.sin(t * 0.55) * 2.5
      : mode === "8D"
        ? Math.sin(t * 0.95) * 2.6
        : Math.sin(t * 0.72) * 2.45;
    assert.ok(Math.abs(panner.positionX.value - (baseX + 0.45)) < 1e-12,
      `${mode} pan offset must be added to the orbit's horizontal position`);
  }
});


test("menu profile opens a placeholder and settings switches to the inline settings page", () => {
  const profileStart = uiSource.indexOf("function openUserProfile()");
  const profileEnd = uiSource.indexOf("\n  function openSettingsFromMenu", profileStart);
  assert.ok(profileStart >= 0 && profileEnd > profileStart);
  const profileSource = uiSource.slice(profileStart, profileEnd);
  assert.match(profileSource, /menuCategoryView\.hidden = false/);
  assert.match(profileSource, /プロフィール機能は今後追加予定です/);
  assert.ok(profileSource.includes('btnMenuCategoryBack.textContent = "← メニュー"'));
  const settingsStart = uiSource.indexOf("function openSettingsFromMenu()");
  const settingsEnd = uiSource.indexOf("\n  let activeSettingsDetail", settingsStart);
  assert.ok(settingsStart >= 0 && settingsEnd > settingsStart);
  const settingsSource = uiSource.slice(settingsStart, settingsEnd);
  assert.match(settingsSource, /settingsTabContainer\.style\.display = "block"/);
  assert.match(settingsSource, /homeElements", "youtubeElements", "playlistElements/);
  assert.doesNotMatch(settingsSource, /classList\.add\("open", "settingsPanel"\)/);
  assert.match(settingsSource, /openSettingsDetail\("optionsSection", "再生設定"\)/);
  assert.match(settingsSource, /settingsTabContainer\?\.scrollIntoView/);
  const backStart = uiSource.indexOf("if (btnMenuCategoryBack) {");
  const backEnd = uiSource.indexOf("\n  if (btnSettingsCategoryBack)", backStart);
  assert.ok(backStart >= 0 && backEnd > backStart);
  const backSource = uiSource.slice(backStart, backEnd);
  assert.match(backSource, /activeMenuCategoryTitle === "ユーザー"[\s\S]*?resetSidebarView\(\)/);
});


test("bottom navigation has visible separators between tabs and from the mini-player", () => {
  const cssSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  assert.match(cssSource, /\.bottomNav\s*\{[\s\S]*?border-top-color: color-mix\(in srgb, var\(--line\) 90%, var\(--text\) 10%\)/);
  assert.match(cssSource, /\.navTab:not\(:last-child\)\s*\{\s*border-right: 1px solid color-mix/);
  assert.match(cssSource, /body\.theme-light \.navTab:not\(:last-child\)/);
});


test("full file reset clears playback progress, duration, favorite state, and loudness tracking", () => {
  assert.match(audioSource, /if \(el\.timeNow\) el\.timeNow\.textContent = "0:00"/);
  assert.match(audioSource, /if \(el\.timeAll\) el\.timeAll\.textContent = "0:00"/);
  assert.match(audioSource, /if \(el\.progress\) el\.progress\.value = "0"/);
  assert.match(audioSource, /if \(el\.btnFav\)[\s\S]*?classList\.remove\("active"\)/);
  assert.match(audioSource, /lastStatsTime = 0/);
});
test("mic feedback strength slider and value label are mapped for event registration", () => {
  assert.match(stateSource, /micFeedbackStrength: document\.getElementById\("micFeedbackStrength"\)/);
  assert.match(stateSource, /micFeedbackStrengthText: document\.getElementById\("micFeedbackStrengthText"\)/);
  assert.match(outputSource, /el\.micFeedbackStrength\.addEventListener\("input"/);
});
test("track loudness normalization and manual output level share the protected output path", () => {
  assert.match(stateSource, /normalizeTrackVolume: loadBool\(STORAGE\.normalizeTrackVolume, false\)/);
  assert.match(stateSource, /outputLevelDb: Math\.max\(-12, Math\.min\(0/);
  assert.match(indexSource, /id="outputLevelDb" min="-12" max="0"/);
  assert.match(audioSource, /const canBoost = state\.clippingProtection !== false && state\.speakerSettings\?\.multipleOutputEnabled !== true/);
  assert.match(outputSource, /function setClippingProtection\(enabled\)[\s\S]*?resetTrackLoudnessNormalization\(\)/);
  assert.match(audioSource, /channelNormalizeNode\.connect\(trackLoudnessAnalyser\)/);
  assert.match(audioSource, /trackLoudnessAnalyser\.connect\(trackLoudnessGainNode\)/);
  assert.match(audioSource, /trackLoudnessGainNode\.connect\(masterGain\)/);
  assert.match(audioSource, /finalMixGainNode\.connect\(outputLevelGainNode\)/);
  assert.match(audioSource, /outputLevelGainNode\.connect\(loudnessCompressorNode\);[\s\S]*?loudnessCompressorNode\.connect\(loudnessMakeupGainNode\);[\s\S]*?loudnessMakeupGainNode\.connect\(speakerBusNode\);/);
  assert.match(indexSource, /id="normalizeTrackVolume"/);
  assert.match(indexSource, /id="outputLevelDb"/);
});
test("visualizer FPS uses rendered frame intervals and updates the label every two seconds", () => {
  assert.match(uiSource, /renderedFrameDeltaMs = visualizerLastRenderedAt[\s\S]*?now - visualizerLastRenderedAt/);
  assert.match(uiSource, /now - visualizerDisplayUpdateAt >= 2000/);
  assert.match(uiSource, /visualizerFrameTime = visualizerFrameTime \* 0\.8 \+ renderedFrameDeltaMs \* 0\.2/);
});
test("speaker output switches share the settings toggle layout", () => {
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  assert.match(styleSource, /\.settingToggleRow\{display:flex;align-items:center;justify-content:space-between/);
  assert.match(styleSource, /\.additionalOutputSpeakerNameRow\s*\{[\s\S]*?justify-content:\s*space-between/);
  assert.match(outputSource, /toggle\.checked = isEnabled/);
  assert.match(outputSource, /mainToggle\.checked = mainEnabled/);
});


test("settings search filters the direct-navigation items by category, name, and description", () => {
  assert.match(uiSource, /function applySettingsSearch\(rawQuery\)/);
  assert.match(uiSource, /card\.dataset\.search\.includes\(query\)/);
  assert.match(uiSource, /\[category\.title, title, description, sectionId\]/);
  assert.match(uiSource, /card\.addEventListener\("click", \(\) => openSettingsDetail\(sectionId, title\)\)/);
  assert.doesNotMatch(uiSource, /settingsSearchResultCard/);
  assert.match(uiSource, /一致する設定項目がありません/);
});

test("equalizer slider supports ±24 dB/0.5 while manual input supports ±24 dB/0.1", () => {
  assert.match(audioSource, /id="eqSlider_\$\{idx\}" min="-24" max="24" step="0\.5"/);
  assert.match(audioSource, /id="eqNumber_\$\{idx\}" min="-24" max="24" step="0\.1"/);
  assert.match(audioSource, /const limit = 24/);
  assert.match(audioSource, /const step = manualInput \? 10 : 2/);
  assert.match(audioSource, /numberInput\.addEventListener\("input"/);
  assert.match(audioSource, /numberInput\.addEventListener\("change"/);
  assert.match(audioSource, /slider\.value = String\(Math\.max\(-24, Math\.min\(24, nextValue\)\)\)/);
  assert.match(audioSource, /numberInput\.value = Number\(g\)\.toFixed\(1\)/);
});

test("custom theme background image is validated and stored in IndexedDB", () => {
  const storageSource = fs.readFileSync(path.join(root, "js/3. storage.js"), "utf8");
  assert.match(storageSource, /indexedDB\.open\(dbName, 2\)/);
  assert.match(storageSource, /createObjectStore\("appSettings", \{ keyPath: "key" \}\)/);
  assert.match(storageSource, /function saveCustomThemeBackground\(blob\)/);
  assert.match(storageSource, /function loadCustomThemeBackground\(\)/);
  assert.match(storageSource, /function deleteCustomThemeBackground\(\)/);
  assert.match(indexSource, /id="customThemeBackgroundInput"/);
  assert.match(indexSource, /accept="image\/png,image\/jpeg,image\/webp,image\/avif"/);
  assert.match(audioSource, /file\.size > 8 \* 1024 \* 1024/);
  assert.match(audioSource, /saveCustomThemeBackground\(sourceBlob\)/);
  assert.match(audioSource, /backgroundImage =[\s\S]*?customThemeBackgroundObjectUrl/);
  assert.match(uiSource, /await restoreCustomThemeBackground\(\)/);
});

test("network status checks real internet access through independent external endpoints", async () => {
  assert.match(uiSource, /const NETWORK_PROBE_URLS = \[/);
  assert.match(uiSource, /https:\/\/www\.gstatic\.com\/generate_204/);
  assert.match(uiSource, /https:\/\/www\.google\.com\/generate_204/);
  assert.match(uiSource, /mode: "no-cors"/);
  assert.match(uiSource, /credentials: "omit"/);
  assert.match(uiSource, /Promise\.any\(checks\)/);
  assert.match(uiSource, /response\.type === "opaque"/);
  assert.doesNotMatch(uiSource, /manifest\.json\?mp-network-check|アプリの配信元へ接続/);
  assert.match(uiSource, /const NETWORK_PROBE_TIMEOUT_MS = 3000/);
  assert.match(uiSource, /const NETWORK_PROBE_INTERVAL_MS = 5000/);
  assert.match(uiSource, /window\.setInterval\(updateNetworkStatus, NETWORK_PROBE_INTERVAL_MS\)/);
  assert.match(uiSource, /navigator\.onLine === false/);
  assert.match(uiSource, /window\.addEventListener\("focus", updateNetworkStatus\)/);
  assert.match(uiSource, /window\.addEventListener\("pageshow", updateNetworkStatus\)/);
  assert.match(uiSource, /window\.addEventListener\("offline", markNetworkStatusOffline\)/);
  assert.match(uiSource, /activeNetworkProbeController\.abort\(\)/);
  assert.match(uiSource, /activeNetworkProbeController === controller/);
  assert.match(uiSource, /インターネットへ接続できます/);

  const probeMatch = uiSource.match(/async function probeInternetConnection\(signal\) \{[\s\S]*?\n  \}/);
  assert.ok(probeMatch, "the internet probe helper should exist");
  const calls = [];
  const reachableSandbox = {
    NETWORK_PROBE_URLS: ["https://www.gstatic.com/generate_204", "https://www.google.com/generate_204"],
    URL, Date, Promise,
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { type: "opaque", ok: false, status: 0 };
    }
  };
  vm.runInNewContext(probeMatch[0] + "; this.probeInternetConnection = probeInternetConnection;", reachableSandbox);
  assert.equal(await reachableSandbox.probeInternetConnection(new AbortController().signal), true);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.options.mode, "no-cors");
    assert.equal(call.options.cache, "no-store");
    assert.equal(call.options.credentials, "omit");
    assert.equal(call.options.redirect, "follow");
    assert.ok(call.url.includes("mp-network-check="));
  }

  const offlineSandbox = {
    NETWORK_PROBE_URLS: ["https://www.gstatic.com/generate_204", "https://www.google.com/generate_204"],
    URL, Date, Promise,
    fetch: async () => { throw new Error("network unavailable"); }
  };
  vm.runInNewContext(probeMatch[0] + "; this.probeInternetConnection = probeInternetConnection;", offlineSandbox);
  await assert.rejects(offlineSandbox.probeInternetConnection(new AbortController().signal));

  const invalidResponseSandbox = {
    NETWORK_PROBE_URLS: ["https://www.gstatic.com/generate_204", "https://www.google.com/generate_204"],
    URL, Date, Promise,
    fetch: async () => ({ type: "basic", ok: true, status: 200 })
  };
  vm.runInNewContext(probeMatch[0] + "; this.probeInternetConnection = probeInternetConnection;", invalidResponseSandbox);
  await assert.rejects(invalidResponseSandbox.probeInternetConnection(new AbortController().signal));
});

test("service worker network-only bypass never satisfies requests from its offline cache", async () => {
  async function runProbe(fetchImpl) {
    const listeners = new Map();
    let cacheCalls = 0;
    let responsePromise;
    const context = {
      self: {
        location: { origin: "https://music.example" },
        addEventListener(type, handler) { listeners.set(type, handler); }
      },
      URL,
      Request,
      fetch: fetchImpl,
      caches: {
        open() { cacheCalls++; throw new Error("probe must not open a cache"); },
        match() { cacheCalls++; throw new Error("probe must not read a cache"); }
      }
    };
    vm.runInNewContext(serviceWorkerSource, context);
    const request = new Request("https://music.example/manifest.json?mp-network-check=123", {
      method: "GET", cache: "no-store", redirect: "error"
    });
    listeners.get("fetch")({
      request,
      respondWith(promise) { responsePromise = promise; }
    });
    return { responsePromise, cacheCalls: () => cacheCalls };
  }

  const online = await runProbe(async request => {
    assert.equal(request.cache, "no-store");
    assert.equal(request.redirect, "error");
    return new Response("online", { status: 200 });
  });
  assert.equal((await online.responsePromise).status, 200);
  assert.equal(online.cacheCalls(), 0);

  const offline = await runProbe(async () => {
    throw new Error("network unavailable");
  });
  await assert.rejects(offline.responsePromise, /network unavailable/);
  assert.equal(offline.cacheCalls(), 0);
});

test("settings reset aborts before clearing local settings when IndexedDB cleanup fails", () => {
  const storageSource = fs.readFileSync(path.join(root, "js/3. storage.js"), "utf8");
  assert.match(storageSource, /async function deleteCustomThemeBackground\(\)[\s\S]*?if \(!db && !\(await initDB\(\)\)\) return false/);
  const deleteIndex = audioSource.indexOf("const backgroundDeleted = await deleteCustomThemeBackground();");
  const failureIndex = audioSource.indexOf("if (!backgroundDeleted)", deleteIndex);
  const settingsIndex = audioSource.indexOf("STORAGE.eqState", deleteIndex);
  const reloadIndex = audioSource.indexOf("location.reload();", deleteIndex);
  assert.ok(deleteIndex >= 0 && failureIndex > deleteIndex);
  assert.ok(settingsIndex > failureIndex, "local settings must only be cleared after successful IndexedDB deletion");
  assert.ok(reloadIndex > settingsIndex, "reload must happen after successful cleanup");
  assert.match(audioSource, /if \(!backgroundDeleted\) \{[\s\S]*?return;[\s\S]*?STORAGE\.eqState/);
  assert.doesNotMatch(audioSource, /deleteCustomThemeBackground\(\)\.finally\(\(\) => location\.reload\(\)\)/);
});

test("Service Worker activation deletes only obsolete Music Player cache namespaces", async () => {
  const listeners = new Map();
  const deleted = [];
  const context = {
    self: {
      location: { origin: "https://music.example" },
      clients: { claim: async () => {} },
      addEventListener(type, handler) { listeners.set(type, handler); }
    },
    caches: {
      keys: async () => [
        "music-player-app-v7.5.16-r16",
        "music-player-app-v7.5.58-r58",
        "music-player-app-v7.5.31-r31",
        "another-app-cache",
        "shared-site-cache"
      ],
      delete: async key => { deleted.push(key); return true; }
    },
    URL,
    Promise,
    fetch: async () => { throw new Error("not used by activate test"); },
    setTimeout,
    clearTimeout,
    AbortController
  };
  vm.runInNewContext(serviceWorkerSource, context);
  let activation;
  listeners.get("activate")({ waitUntil(promise) { activation = promise; } });
  await activation;
  assert.deepEqual(deleted, ["music-player-app-v7.5.16-r16", "music-player-app-v7.5.58-r58", "music-player-app-v7.5.31-r31"]);
  assert.ok(serviceWorkerSource.includes('key.startsWith(CACHE_PREFIX)'));
});


test("settings reorganization preserves playback, audio and visualization controls", () => {
  const removedShortcuts = [
    "btnPlay", "btnPrev", "btnNext", "btnRewind10", "btnForward10",
    "btnMainShuffle", "btnMainRepeat", "btnFav", "btnMicMonitor"
  ];
  for (const id of removedShortcuts) {
    assert.ok(indexSource.includes(`id="${id}"`), `${id} should remain available in its original UI`);
  }
  assert.ok(uiSource.includes('["optionsSection", "🎛️", "再生設定"'));
  assert.ok(uiSource.includes('["speakerSection", "🔊", "出力設定"'));
  assert.ok(uiSource.includes('["visualizerDetailSection", "📈", "ビジュアライザー詳細"'));
  assert.ok(indexSource.includes('id="btnAddMusic"'));
  assert.ok(indexSource.includes('id="btnResetFiles"'));
  assert.ok(indexSource.includes('id="btnResetSettings"'));
  assert.match(uiSource, /el\.btnFav\.addEventListener\("click"/);
  assert.match(uiSource, /el\.btnMainShuffle\.addEventListener\("click"/);
  assert.match(uiSource, /el\.btnMainRepeat\.addEventListener\("click"/);
  assert.match(outputSource, /el\.btnMicMonitor\.addEventListener\("change"[\s\S]*?setMicMonitorEnabled/);
  assert.ok(!indexSource.includes('id="btnWaveViewReset"'));
});

test("menu remains a drawer while settings uses the app page without a second layer", () => {
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  const overlayRule = styleSource.match(/\.overlay\s*\{([^}]*)\}/);
  const overlayOpenRule = styleSource.match(/\.overlay\.open\s*\{([^}]*)\}/);
  const sidebarRule = styleSource.match(/\.sidebar\s*\{([^}]*)\}/);
  const sidebarOpenRule = styleSource.match(/\.sidebar\.open\s*\{([^}]*)\}/);
  assert.ok(overlayRule && overlayOpenRule && sidebarRule && sidebarOpenRule);
  assert.match(overlayRule[1], /z-index:\s*20000/);
  assert.match(overlayOpenRule[1], /opacity:\s*1/);
  assert.match(sidebarRule[1], /position:\s*fixed/);
  assert.match(sidebarRule[1], /left:\s*0/);
  assert.match(sidebarRule[1], /width:\s*min\(360px, calc\(100vw - 48px\)\)/);
  assert.match(sidebarRule[1], /z-index:\s*20001/);
  assert.match(sidebarRule[1], /transform:\s*translateX\(-100%\)/);
  assert.match(sidebarRule[1], /opacity:\s*0/);
  assert.match(sidebarOpenRule[1], /transform:\s*translateX\(0\)/);
  assert.match(sidebarOpenRule[1], /opacity:\s*1/);
  assert.doesNotMatch(styleSource, /\.sidebar\.settingsPanel/);
  assert.match(styleSource, /@media \(max-width: 760px\)[\s\S]*?\.settingsHome\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.ok(!indexSource.includes('data-target="settings"'));
  assert.ok(uiSource.includes('userCard.addEventListener("click", openUserProfile)'));
  assert.ok(uiSource.includes('settingsCard.addEventListener("click", openSettingsFromMenu)'));
  assert.match(uiSource, /document\.body\.classList\.add\("menu-open"\)/);
  assert.match(styleSource, /body\.menu-open\s*\{[^}]*overflow:\s*hidden/s);
  assert.match(indexSource, /z-index["']?,?\s*["']2147483647/);
});



test("selecting a settings item opens its controls in the right pane without an extra list step", () => {
  const start = uiSource.indexOf("function openSettingsDetail(secId, title)");
  const end = uiSource.indexOf("\n  renderSettingsStructure();", start);
  assert.ok(start >= 0 && end > start);
  const openSource = uiSource.slice(start, end);
  assert.ok(openSource.includes('settingsSectionHost.querySelectorAll(".panelSection")'));
  assert.ok(openSource.includes('target.parentElement !== settingsSectionHost'));
  assert.ok(openSource.includes('target.classList.add("active", "settingsInlineDetail")'));
  assert.equal(openSource.includes("settingsDetailOverlay"), false);
  assert.equal(openSource.includes("animateUiEntry"), false);
  assert.ok(uiSource.includes('card.addEventListener("click", () => openSettingsDetail(sectionId, title))'));
  assert.equal(indexSource.includes('id="settingsCategoryCards"'), false);
  assert.equal(indexSource.includes("settingsDetailOverlay"), false);
  assert.ok(indexSource.includes('id="eqPresetRow"'));
  assert.ok(indexSource.includes('id="eqBands"'));
  assert.ok(audioSource.includes("function renderEqualizer()"));
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  assert.ok(styleSource.includes(".settingsSectionHost > .panelSection.active.settingsInlineDetail"));
  assert.ok(styleSource.includes(".settingsGrid[hidden]"));
  assert.match(styleSource, /\.settingsGrid\[hidden\]\s*\{\s*display:\s*none !important;/);
  assert.ok(styleSource.includes("animation: none !important"));
  assert.equal(styleSource.includes("settingsDetailScreenFromBottom"), false);
});

test("settings search input text and caret follow active theme tokens", () => {
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  const searchRule = styleSource.match(/^#settingsSearch \{([^}]*)\}/m)?.[1] || "";
  assert.ok(searchRule.includes("color: var(--text)"));
  assert.ok(searchRule.includes("caret-color: var(--accent)"));
});

test("custom theme background editor previews mobile and desktop layouts with rotation and persistent per-device settings", () => {
  assert.ok(indexSource.includes('id="themeBackgroundEditor"'));
  assert.ok(indexSource.includes('id="themeBgPreviewMobile"'));
  assert.ok(indexSource.includes('id="themeBgPreviewDesktop"'));
  assert.ok(indexSource.includes('data-theme-bg-rotation="270"'));
  assert.ok(indexSource.includes('data-theme-bg-setting="mobile.zoom"'));
  assert.ok(indexSource.includes('data-theme-bg-setting="desktop.x"'));
  assert.ok(indexSource.includes('id="btnSaveCustomThemeBackground"'));
  assert.ok(audioSource.includes('CUSTOM_THEME_BACKGROUND_LAYOUT_KEY = "mp_custom_theme_background_layout_v1"'));
  assert.ok(audioSource.includes("prepareCustomThemeBackground(blob, rotation)"));
  assert.ok(audioSource.includes("context.rotate(rotation * Math.PI / 180)"));
  assert.ok(audioSource.includes('window.matchMedia("(max-width: 760px)")'));
  assert.ok(audioSource.includes("customThemeBackgroundLayout[device]"));
  assert.ok(audioSource.includes("saveCustomThemeBackgroundLayout(layout)"));
  assert.ok(audioSource.includes("saveCustomThemeBackground(sourceBlob)"));
  assert.ok(audioSource.includes('backgroundPosition = "center, " + view.x + "% " + view.y + "%"'));
});


test("custom theme background preview reads rotation from its layout and keeps save enabled after a successful preview", () => {
  const previewStart = audioSource.indexOf("function updateCustomThemeBackgroundPreviews()");
  const previewEnd = audioSource.indexOf("async function prepareCustomThemeBackground", previewStart);
  assert.ok(previewStart >= 0 && previewEnd > previewStart);
  const previewSource = audioSource.slice(previewStart, previewEnd);
  assert.ok(previewSource.includes("customThemeBackgroundLayout.rotation"));
  assert.ok(!previewSource.includes("=== rotation"), "preview must not read an undeclared rotation variable");

  const inputStart = audioSource.indexOf('el.customThemeBackgroundInput.addEventListener("change"');
  const inputEnd = audioSource.indexOf('document.querySelectorAll("[data-theme-bg-rotation]")', inputStart);
  assert.ok(inputStart >= 0 && inputEnd > inputStart);
  const inputSource = audioSource.slice(inputStart, inputEnd);
  assert.ok(inputSource.includes("previewReady"));
  assert.ok(inputSource.includes(".catch(error =>"));

  const saveStart = audioSource.indexOf('saveCustomThemeBackgroundButton.addEventListener("click"');
  const saveEnd = audioSource.indexOf("const cancelCustomThemeBackgroundButton", saveStart);
  assert.ok(saveStart >= 0 && saveEnd > saveStart);
  const saveSource = audioSource.slice(saveStart, saveEnd);
  assert.ok(saveSource.includes("await initDB()"));
  assert.ok(saveSource.includes('saveCustomThemeBackgroundButton.dataset.saving === "true"'));
  assert.ok(saveSource.includes("finally"));
});


test("app background and buttons support horizontal navigation swipes without confusing taps", () => {
  const start = uiSource.indexOf("function isNavigationSwipeGesture(");
  const end = uiSource.indexOf("function activateNavigationTab", start);
  assert.ok(start >= 0 && end > start, "navigation swipe helpers must exist");
  const helperSource = uiSource.slice(start, end);
  const sandbox = {};
  vm.runInNewContext(helperSource + "; this.isNavigationSwipeGesture = isNavigationSwipeGesture; this.getNavigationSwipeIndex = getNavigationSwipeIndex;", sandbox);
  assert.equal(sandbox.isNavigationSwipeGesture(100, 8), true);
  assert.equal(sandbox.isNavigationSwipeGesture(10, 2), false, "a tap must not count as a swipe");
  assert.equal(sandbox.isNavigationSwipeGesture(100, 90), false, "vertical/diagonal gestures must not count as a swipe");
  assert.equal(sandbox.getNavigationSwipeIndex(0, -100, 8, 4), 1);
  assert.equal(sandbox.getNavigationSwipeIndex(2, 100, 4, 4), 1);
  assert.equal(sandbox.getNavigationSwipeIndex(1, -100, 5, 4), 2);
  assert.equal(sandbox.getNavigationSwipeIndex(0, 100, 4, 4), -1);
  assert.equal(sandbox.getNavigationSwipeIndex(1, -40, 0, 4), -1);
  assert.equal(sandbox.getNavigationSwipeIndex(1, -100, 90, 4), -1);
  assert.match(uiSource, /navigationSwipeRoot\.addEventListener\("touchstart"/);
  assert.match(uiSource, /navigationSwipeRoot\.addEventListener\("touchend"/);
  assert.match(uiSource, /navigationSwipeRoot\.addEventListener\("touchcancel"/);
  assert.match(uiSource, /document\.getElementById\("shell"\) \|\| document\.querySelector\("\.shell"\)/);
  assert.ok(uiSource.includes('const swipeIgnoreSelector = "input, textarea, select, a, video, iframe, canvas,'));
  assert.equal(uiSource.includes('const swipeIgnoreSelector = "input, textarea, select, button,'), false, "buttons must not be excluded");
  assert.match(uiSource, /target\?\.closest\("\.song"\) && !target\.closest\("button"\)/);
  assert.match(uiSource, /navigationSwipeClickSuppression/);
  assert.match(uiSource, /event\.stopImmediatePropagation\(\)/);
  assert.ok(librarySource.includes('row.className = "song"'));
  assert.ok(librarySource.includes("playSong(song);"));
  assert.ok(youtubeSource.includes('row.className = "song"'));
  assert.ok(youtubeSource.includes('row.addEventListener("click", () => playSong(song))'));
  assert.match(uiSource, /isNavigationSwipeBlocked\(\)/);
});
test("swipe navigation uses directional slide animations and respects reduced motion", () => {
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  assert.match(uiSource, /swipeDirection > 0 \? "tabSwipeInFromRight" : "tabSwipeInFromLeft"/);
  assert.match(styleSource, /\.tabSwipeInFromRight[\s\S]*?animation: tabSwipeInFromRight/);
  assert.match(styleSource, /\.tabSwipeInFromLeft[\s\S]*?animation: tabSwipeInFromLeft/);
  assert.match(styleSource, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.tabSwipeInFromRight,[\s\S]*?\.tabSwipeInFromLeft/);
});

test("bottom navigation separators are intentionally low contrast", () => {
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  assert.match(styleSource, /border-top-color: color-mix\(in srgb, var\(--line\) 90%, var\(--text\) 10%\)/);
  assert.match(styleSource, /border-right: 1px solid color-mix\(in srgb, var\(--line\) 90%, var\(--text\) 10%\)/);
  assert.match(styleSource, /border-top-color: rgba\(24, 32, 44, \.12\)/);
  assert.match(styleSource, /border-right-color: rgba\(24, 32, 44, \.08\)/);
});


test("main content keeps vertical scrolling and clears swipe animation on button navigation", () => {
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  assert.match(uiSource, /activePanel\?\.classList\.remove\("tabSwipeInFromLeft", "tabSwipeInFromRight"\)/);
  assert.match(styleSource, /\.mainContent\s*\{\s*touch-action:\s*pan-y;\s*\}/);
  assert.match(styleSource, /#shell\s*\{\s*touch-action:\s*pan-y;\s*\}/);
});


test("manual dynamic-range compression control is persisted and inserted in the shared output path", () => {
  assert.match(stateSource, /loudnessCompression: Math\.max\(0, Math\.min\(100, Math\.round\(loadNum\(STORAGE\.loudnessCompression, 0\)\)\)\)/);
  assert.match(stateSource, /loudnessCompressionNumber: document\.getElementById\("loudnessCompressionNumber"\)/);
  assert.match(indexSource, /id="loudnessCompression" min="0" max="100" step="1"/);
  assert.match(indexSource, /id="loudnessCompressionNumber" min="0" max="100" step="1"/);
  assert.match(audioSource, /function applyLoudnessCompression\(value, persist = true\)/);
  assert.match(audioSource, /loudnessCompressorNode\.ratio\.setTargetAtTime\(1 \+ intensity \* 7/);
  assert.match(audioSource, /const makeupDb = intensity \* 6/);
  assert.match(audioSource, /localStorage\.setItem\(STORAGE\.loudnessCompression, String\(state\.loudnessCompression\)\)/);
  assert.match(audioSource, /outputLevelGainNode\.connect\(loudnessCompressorNode\);[\s\S]*?loudnessCompressorNode\.connect\(loudnessMakeupGainNode\);[\s\S]*?loudnessMakeupGainNode\.connect\(speakerBusNode\);/);
  assert.match(audioSource, /STORAGE\.loudnessCompression,/);
});


test("persisted output routes clamp gains and reject non-boolean enabled flags", () => {
  assert.match(stateSource, /enabled: route\.enabled === true/);
  assert.match(stateSource, /left: normalizeStoredNumber\(route\.left, 1, 0, 2\)/);
  assert.match(stateSource, /right: normalizeStoredNumber\(route\.right, 1, 0, 2\)/);
  assert.match(stateSource, /delayMs: normalizeStoredNumber\(route\.delayMs, 0, 0, 1000\)/);
  assert.match(stateSource, /currentLeftVolumeTarget = .*Math\.max\(0, Math\.min\(2,/);
  assert.match(stateSource, /currentRightVolumeTarget = .*Math\.max\(0, Math\.min\(2,/);
});

test("ZIP expanded-size thresholds warn before extraction and continue on confirmation", () => {
  assert.ok(librarySource.includes("const MAX_EXTRACTED_BYTES = 128 * 1024 * 1024"));
  assert.ok(librarySource.includes("const MAX_SINGLE_EXTRACTED_BYTES = 64 * 1024 * 1024"));
  assert.ok(librarySource.includes("oversizedEntryCount"));
  assert.ok(librarySource.includes("archiveWarnings.push("));
  assert.ok(librarySource.indexOf("window.confirm(message)") < librarySource.indexOf("delete activeZip.files[item.entryName]"));
  assert.ok(librarySource.includes("delete activeZip.files[item.entryName]"));
  assert.ok(!librarySource.includes("actualExtractedBytes + blob.size > MAX_EXTRACTED_BYTES"));
});

test("ZIP parse-memory thresholds warn before JSZip parsing and permit continuation", () => {
  const preflight = librarySource.indexOf("parseBudgetZipFiles");
  const confirm = librarySource.indexOf("window.confirm", preflight);
  const load = librarySource.indexOf("JSZip.loadAsync(zipFile)");
  assert.ok(preflight >= 0 && confirm > preflight && load > confirm, "memory warning must appear before JSZip parses the archive");
  assert.ok(librarySource.includes("Math.ceil(Number(file.size) * 2) + 24 * 1024 * 1024 > IMPORT_MEMORY_BUDGET_BYTES"));
});

test("nested output route storage is normalized to a strict schema and safe gain range", () => {
  const start = stateSource.indexOf("  function normalizeStoredNumber(");
  const end = stateSource.indexOf("\n  function loadStringArray(", start);
  assert.ok(start >= 0 && end > start, "output route normalization helpers must exist");
  const helperSource = stateSource.slice(start, end);
  const sandbox = { isPlainObject(value) { return value !== null && typeof value === "object" && !Array.isArray(value); } };
  vm.runInNewContext(helperSource + "\nthis.normalizeOutputRoute = normalizeOutputRoute;", sandbox);
  const route = sandbox.normalizeOutputRoute({
    deviceId: "speaker-id", label: "  Living Room  ", enabled: "false",
    left: 99, right: -8, delayMs: 5000, channelMode: "unexpected",
    leftChannel: "invalid", rightChannel: null, groupId: {}, addedAt: -1
  });
  assert.equal(route.enabled, false);
  assert.equal(route.left, 2);
  assert.equal(route.right, 0);
  assert.equal(route.delayMs, 1000);
  assert.equal(route.channelMode, "stereo");
  assert.equal(route.leftChannel, "left");
  assert.equal(route.rightChannel, "right");
  assert.equal(route.label, "Living Room");
  assert.equal(route.groupId, "");
  assert.equal(route.addedAt, 0);
  assert.equal(sandbox.normalizeOutputRoute({ deviceId: "id", label: "" }), null);
});

test("ZIP import queues metadata and extracts one file at a time within estimated memory budget", () => {
  assert.match(librarySource, /const IMPORT_MEMORY_BUDGET_BYTES = \(\(\) =>/);
  assert.match(librarySource, /const MAX_DIRECT_FILE_BYTES = IMPORT_MEMORY_BUDGET_BYTES - 32 \* 1024 \* 1024/);
  assert.match(librarySource, /const estimatedPeakBytes = Math\.ceil\(zipFile\.size \* 1\.25\)[\s\S]*?largestEntryBytes \+ 24 \* 1024 \* 1024/);
  assert.match(librarySource, /incoming\.push\(\{[\s\S]*?file:null,[\s\S]*?entryName:filename,[\s\S]*?declaredSize/);
  assert.match(librarySource, /const chosen=await chooseDuplicateFiles\(conflicts\);[\s\S]*?activeZip = await JSZip\.loadAsync\(activeZipFile\);/);
  assert.match(librarySource, /blob = await entry\.async\("blob"\)/);
  assert.doesNotMatch(librarySource, /incoming\.push\(\{file:new File\(\[blob\]/);
});

test("OGA files are accepted and imported as Ogg audio", () => {
  assert.equal((indexSource.match(/accept="audio\/\*,video\/\*,\.zip,\.opus,\.oga"/g) || []).length, 2);
  assert.match(librarySource, /directMediaFiles=files\.filter\([\s\S]*?\\\.\(mp3\|m4a\|wav\|ogg\|oga\|opus/);
  assert.match(librarySource, /mediaEntries=entries\.filter\([\s\S]*?\\\.\(mp3\|m4a\|wav\|ogg\|oga\|opus/);
  assert.match(librarySource, /\\\.\(ogg\|oga\|opus\)\$\/i/);

  const helperStart = librarySource.indexOf("  function isVideoMediaFile(");
  const helperEnd = librarySource.indexOf("\n  async function chooseDuplicateFiles", helperStart);
  const sandbox = {};
  vm.runInNewContext(librarySource.slice(helperStart, helperEnd) +
    "\nthis.getMediaInfo = getMediaInfo;", sandbox);
  const mediaInfo = sandbox.getMediaInfo({ name: "track.oga", type: "" });
  assert.equal(mediaInfo.mediaType, "audio");
  assert.equal(mediaInfo.mimeType, "audio/ogg");
});

test("folder imports group media into playlists by the first nested folder", () => {
  const helperStart = librarySource.indexOf("  function getFolderPlaylistName(file) {");
  const helperEnd = librarySource.indexOf("\n  function readAudioDuration", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart, "folder playlist path helper must exist");
  const sandbox = {};
  vm.runInNewContext(librarySource.slice(helperStart, helperEnd) +
    "\nthis.getFolderPlaylistName = getFolderPlaylistName;", sandbox);
  assert.equal(sandbox.getFolderPlaylistName({ webkitRelativePath: "Library/Album/song.mp3" }), "Album");
  assert.equal(sandbox.getFolderPlaylistName({ webkitRelativePath: "Library/Album/Disc 2/song.mp3" }), "Album");
  assert.equal(sandbox.getFolderPlaylistName({ webkitRelativePath: "Library/song.mp3" }), "");
  assert.equal(sandbox.getFolderPlaylistName({ name: "song.mp3" }), "");
  assert.match(librarySource, /folderPlaylistName:getFolderPlaylistName\(f\)/);
  assert.match(librarySource, /else if \(item\.folderPlaylistName\)[\s\S]*importedPlaylistTracks\.get\(item\.folderPlaylistName\)\.push\(saveName\)/);
});

test("output devicechange processing is serialized and ignores stale events", () => {
  assert.match(outputSource, /let outputDeviceChangeSequence = 0/);
  assert.match(outputSource, /outputDeviceChangeQueue = outputDeviceChangeQueue\.then\(async \(\) =>/);
  assert.match(outputSource, /sequence !== outputDeviceChangeSequence/);
  assert.doesNotMatch(outputSource, /selectedMainOutputDeviceIdBeforeChange/);
  assert.equal(outputSource.includes("muteAllAppOutputsForRoutingFailure(state.mainOutputDeviceId"), false);
});

test("Pitch Worklet becomes inactive and clears stale grain state when input channels disappear", () => {
  let ProcessorClass = null;
  class MockAudioWorkletProcessor {
    constructor() {
      this.port = { onmessage: null };
    }
  }
  const workletScope = {
    AudioWorkletProcessor: MockAudioWorkletProcessor,
    sampleRate: 48000,
    Float32Array,
    Math,
    Number,
    registerProcessor: (name, processorClass) => {
      assert.equal(name, "music-player-pitch-shifter");
      ProcessorClass = processorClass;
    }
  };
  vm.runInNewContext(pitchWorkletSource, workletScope);
  assert.throws(() => new ProcessorClass(), /protocol version mismatch/);
  const processor = new ProcessorClass({ processorOptions: { protocolVersion: 1 } });
  let readyMessage = null;
  processor.port.postMessage = message => { readyMessage = message; };
  processor.port.onmessage({ data: { type: "hello", protocolVersion: 1 } });
  assert.equal(readyMessage.type, "ready");
  assert.equal(readyMessage.protocolVersion, 1);
  processor.hasInputState = true;
  processor.buffers[0][0] = 0.5;
  processor.grains[0].active = true;
  processor.grains[0].phase = 0.4;
  const outputLeft = new Float32Array(128);
  const outputRight = new Float32Array(128);
  outputLeft.fill(1);
  outputRight.fill(1);
  assert.equal(processor.process([[]], [[outputLeft, outputRight]]), false);
  assert.equal(outputLeft[0], 0);
  assert.equal(outputRight[0], 0);
  assert.equal(processor.buffers[0][0], 0);
  assert.equal(processor.grains[0].active, false);
  assert.equal(processor.hasInputState, false);

  const inputLeft = new Float32Array(128);
  const inputRight = new Float32Array(128);
  inputLeft.fill(0.25);
  inputRight.fill(-0.25);
  assert.equal(processor.process([[inputLeft, inputRight]], [[outputLeft, outputRight]]), true);
  assert.equal(outputLeft[0], 0.25);
  assert.equal(outputRight[0], -0.25);
});

test("AudioContext error listener flag is set only after successful registration", () => {
  const registrationIndex = audioSource.indexOf('audioCtx.addEventListener("error", event =>');
  const installedFlagIndex = audioSource.indexOf("audioCtx._musicPlayerAudioContextErrorListenerInstalled = true", registrationIndex);
  assert.ok(registrationIndex >= 0);
  assert.ok(installedFlagIndex > registrationIndex, "listener-installed flag must follow successful registration");
  assert.match(audioSource, /__musicPlayerAudioContextErrorDiagnostics/);
  assert.match(audioSource, /lastErrorName/);
  assert.match(audioSource, /lastErrorMessage/);
  assert.match(outputSource, /audioContextErrorDiagnostics,/);
  assert.match(outputSource, /audioContextErrorListener:/);
  assert.match(outputSource, /count: 0, lastAtMs: null, lastErrorName: null, lastErrorMessage: null/);
});

test("Worker and Worklet assets enforce matching versioned protocols", () => {
  const pcmWorkerCacheTags = [...engineSource.matchAll(/js\/10\. pcm-processing-worker\.js\?v=([^"]+)/g)].map(match => match[1]);
  assert.ok(pcmWorkerCacheTags.length > 0);
  assert.ok(pcmWorkerCacheTags.every(tag => tag === releaseTag), "every PCM worker URL must use the current cache revision");
  assert.match(engineSource, /PCM_WORKER_PROTOCOL_VERSION = 1/);
  assert.match(engineSource, /protocolVersion: PCM_WORKER_PROTOCOL_VERSION/);
  assert.match(workerSource, /message\.protocolVersion !== PCM_WORKER_PROTOCOL_VERSION/);
  assert.match(workerSource, /protocolVersion: PCM_WORKER_PROTOCOL_VERSION/);
  assert.ok(audioSource.includes(`js/8. pitch-worklet.js?v=${releaseTag}`));
  assert.match(audioSource, /processorOptions: \{ protocolVersion: PITCH_WORKLET_PROTOCOL_VERSION \}/);
  assert.match(audioSource, /type: "hello", protocolVersion: PITCH_WORKLET_PROTOCOL_VERSION/);
  assert.match(pitchWorkletSource, /Pitch Worklet protocol version mismatch/);
  assert.ok(outputSource.includes(`js/12. speaker-delay-worklet.js?v=${releaseTag}`));
  assert.match(outputSource, /processorOptions: \{ protocolVersion: SPEAKER_DELAY_WORKLET_PROTOCOL_VERSION \}/);
  assert.match(outputSource, /type: "hello",[\s\S]*?protocolVersion: SPEAKER_DELAY_WORKLET_PROTOCOL_VERSION/);
  assert.match(delayWorkletSource, /Speaker delay Worklet protocol version mismatch/);
  assert.ok(audioSource.includes(`js/14. true-peak-worklet.js?v=${releaseTag}`));
  assert.match(audioSource, /processorOptions:\s*\{\s*protocolVersion: TRUE_PEAK_WORKLET_PROTOCOL_VERSION/);
  assert.match(truePeakWorkletSource, /True Peak Worklet protocol version mismatch/);
});

test("PCM worker rejects an incompatible protocol version", () => {
  let response;
  const self = createWorkerScope({ onmessage: event => { response = event.data; } });
  self.onmessage({ data: { type: "init", id: 1, protocolVersion: 99, sampleRate: 48000, eqGains: [0, 0, 0, 0, 0], pitch: 1 } });
  assert.equal(response.type, "error");
  assert.match(response.message, /protocol version mismatch/);
});

test("AudioWorklet processorerror restores the ScriptProcessor pitch path", () => {
  assert.match(audioSource, /addEventListener\("processorerror"/);
  assert.match(audioSource, /_musicPlayerPitchFallbackShifter = oldShifter/);
  assert.match(audioSource, /sourceNode\.connect\(oldShifter\)/);
  assert.match(audioSource, /oldShifter\.connect\(oldGain\)/);
  assert.match(audioSource, /oldGain\.connect\(routeNode\)/);
  assert.match(audioSource, /_musicPlayerPitchWorkletFailed = true/);
  assert.match(audioSource, /if \(!ctx\._musicPlayerPitchWorkletReady\) return/);
});

 
test("main progress scrub clears sliding state on cancellation and page interruption", () => {
  assert.match(uiSource, /let mainProgressPointerId = null/);
  assert.match(uiSource, /const finishMainProgressScrub = event =>/);
  assert.match(uiSource, /window\.addEventListener\("pointercancel", finishMainProgressScrub, true\)/);
  assert.match(uiSource, /el\.progress\.addEventListener\("lostpointercapture", finishMainProgressScrub\)/);
  assert.match(uiSource, /window\.addEventListener\("blur", finishMainProgressScrub\)/);
  assert.match(uiSource, /document\.addEventListener\("visibilitychange"/);
});

test("artwork image load cannot draw over a newer track cover", () => {
  assert.match(audioSource, /let artworkRenderGeneration = 0/);
  assert.match(audioSource, /const renderGeneration = \+\+artworkRenderGeneration/);
  assert.match(audioSource, /renderGeneration !== artworkRenderGeneration \|\| song\.coverUrl !== coverUrl/);
  assert.match(audioSource, /img\.src = coverUrl/);
});

test("full file reset clears playback history and statistics", () => {
  assert.match(audioSource, /state\.playCounts = \{\};[\s\S]*?state\.playHistory = \{\};[\s\S]*?state\.playStats = \{\};[\s\S]*?state\.playbackMonthly = \{\};/);
  assert.match(audioSource, /state\.playbackMonthly = \{\};[\s\S]*?saveState\(\)/);
});

test("Service Worker cache writes are attached to fetch event lifetime", () => {
  assert.match(serviceWorkerSource, /function cacheNetworkResponseForEvent\(event, networkPromise, cacheKey, shouldCache\)/);
  assert.match(serviceWorkerSource, /event\.waitUntil\(cacheUpdate\)/);
  assert.match(serviceWorkerSource, /cache\.put\(cacheKey, response\.clone\(\)\)/);
  assert.equal((serviceWorkerSource.match(/cacheNetworkResponseForEvent\(event, networkPromise/g) || []).length, 3);
  assert.match(serviceWorkerSource, /cacheNetworkResponseForEvent\(\s*event,\s*networkPromise,\s*request,/);
});

test("C6-05 primitive storage loaders handle storage exceptions and empty numeric values", () => {
  assert.match(stateSource, /function readStoredPrimitive\(k\)[\s\S]*?localStorage\.getItem\(k\)[\s\S]*?catch/);
  assert.match(stateSource, /function loadNum\(k, f\)[\s\S]*?r === null \|\| String\(r\)\.trim\(\) === ""/);
  assert.match(stateSource, /function loadBool\(k, f\)[\s\S]*?r === "false"[\s\S]*?return f/);
});
test("C6-01 default-only output and hidden device refresh are handled conservatively", () => {
  assert.match(outputSource, /return physical\.length === 0 \|\|/);
  assert.ok(outputSource.includes("window.__musicPlayerRefreshOutputRoutingAfterForeground = refreshOutputRoutingAfterForeground"));
});
test("C6-07 song rows support keyboard play and visible focus", () => {
  assert.match(librarySource, /row\.setAttribute\("role", "group"\)/);
  assert.match(librarySource, /row\.setAttribute\("tabindex", "0"\)/);
  assert.match(librarySource, /row\.addEventListener\("keydown"[\s\S]*?event\.key !== "Enter"[\s\S]*?playSong\(song\)/);
  assert.match(styleSource, /\[tabindex="0"\]\):focus-visible[\s\S]*?outline: 2px solid var\(--accent\)/);
});
test("C6-03 ZIP partial import reports successful and failed item counts", () => {
  assert.match(librarySource, /ZIP読み込み結果：追加 \$\{savedCount\} 曲／失敗 \$\{failedSaveCount\} 曲/);
});
test("C6-12 sinkchange listener installation and event observation are distinguished", () => {
  const listenerRegistrationIndex = audioSource.indexOf('audioCtx.addEventListener("sinkchange"');
  const listenerInstalledIndex = audioSource.indexOf("audioCtx._musicPlayerSinkChangeListenerInstalled = true", listenerRegistrationIndex);
  assert.ok(listenerRegistrationIndex >= 0);
  assert.ok(listenerInstalledIndex > listenerRegistrationIndex, "listener-installed flag must be set after successful registration");
  assert.match(audioSource, /diagnostics\.eventObserved = true/);
  assert.match(outputSource, /audioContextSinkChangeListenerInstalled: !!audioCtx\?\._musicPlayerSinkChangeListenerInstalled/);
  assert.match(outputSource, /eventObserved: false/);
});
test("C6-14 Vercel config sets Permissions-Policy response header", () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));
  assert.ok(config.headers.some(rule => rule.headers.some(header =>
    header.key.toLowerCase() === "permissions-policy" && header.value.includes("speaker-selection=(self)")
  )));
});


test("True Peak limiting runs in an AudioWorklet with ScriptProcessor compatibility fallback", () => {
  assert.match(audioSource, /new AudioWorkletNode\(state\.ctx, "music-player-true-peak-limiter"/);
  assert.match(audioSource, /addModule\(new URL\("js\/14\. true-peak-worklet\.js/);
  assert.match(audioSource, /createScriptProcessor\(callbackFrames, 2, 2\)/);
  assert.match(truePeakWorkletSource, /this\.lookaheadFrames = 128/);
  assert.match(truePeakWorkletSource, /registerProcessor\("music-player-true-peak-limiter"/);
  assert.ok(indexSource.includes(`window.__musicPlayerBuildRevision = BUILD_REVISION;`));
  assert.match(audioSource, /no image #\$\{window\.__musicPlayerBuildRevision \?\? "\?"\}/);
});

test("True Peak Worklet uses linked-channel lookahead and smooth gain transitions", () => {
  const registrations = new Map();
  class MockAudioWorkletProcessor {
    constructor() {
      this.port = { messages: [], postMessage(message) { this.messages.push(message); } };
    }
  }
  const sandbox = {
    AudioWorkletProcessor: MockAudioWorkletProcessor,
    sampleRate: 48000,
    registerProcessor(name, processor) { registrations.set(name, processor); },
    Float32Array,
    Math,
    Number
  };
  vm.runInNewContext(truePeakWorkletSource, sandbox);
  const Processor = registrations.get("music-player-true-peak-limiter");
  const processor = new Processor({
    processorOptions: { protocolVersion: 1, enabled: true, ceiling: 0.89 }
  });
  const block = value => new Float32Array(128).fill(value);
  const outputs = [];
  for (const [left, right] of [[0.1, 0.1], [2, 0], [0, 0]]) {
    const outputLeft = new Float32Array(128);
    const outputRight = new Float32Array(128);
    processor.process([[block(left), block(right)]], [[outputLeft, outputRight]]);
    outputs.push([outputLeft, outputRight]);
  }
  assert.equal(outputs[0][0].every(sample => sample === 0), true);
  assert.ok(Math.max(...outputs[2][0]) <= 0.89 + 1e-4);
  assert.ok(Math.max(...outputs[2][1]) <= 0.89 + 1e-4);
  assert.equal(processor.port.messages.length, 0);
  processor.port.onmessage({ data: { type: "settings", enabled: false, ceiling: 0.89 } });
  const bypassInput = block(0.4);
  const bypassOutput = new Float32Array(128);
  processor.process([[bypassInput, bypassInput]], [[bypassOutput, new Float32Array(128)]]);
  assert.deepEqual(Array.from(bypassOutput), Array.from(bypassInput));
});

test("button-origin vertical touch gestures retain browser pan behavior", () => {
  assert.match(styleSource, /button \{ cursor: pointer; touch-action: pan-y; \}/);
  assert.match(styleSource, /#shell \{ touch-action: pan-y; \}/);
});

test("BR49 startup watchdog offers retry and continue actions", () => {
  assert.ok(indexSource.includes("startupRecoveryActions"));
  assert.ok(indexSource.includes("再読み込みして再試行"));
  assert.ok(indexSource.includes("読み込み済みの画面を表示"));
  assert.ok(indexSource.includes(`const APP_VERSION = "${appVersion}";`));
  assert.ok(indexSource.includes(`const BUILD_REVISION = ${buildRevision}`));
});

test("BR46 Integrated LUFS measurement and optional normalization are wired", () => {
  assert.ok(audioSource.includes("updateIntegratedLufsMeasurement"));
  assert.ok(audioSource.includes("integratedLufsHighShelf.connect(integratedLufsHighPass)"));
  assert.ok(audioSource.includes("integratedLufsEnabled"));
  assert.ok(indexSource.includes('id="integratedLufsEnabled"'));
  assert.ok(stateSource.includes('integratedLufsEnabled: loadBool(STORAGE.integratedLufsEnabled, false)'));
});

test("BR47 True Peak estimate limiter is wired to main and additional output", () => {
  assert.ok(audioSource.includes("createTruePeakLimiterNode"));
  assert.ok(truePeakWorkletSource.includes("for (let step = 1; step < 4; step++)"));
  assert.ok(truePeakWorkletSource.includes("this.lookaheadFrames = 128"));
  assert.ok(audioSource.includes("connectTruePeakLimiterOutput(truePeakLimiterNode, outputSplitter)"));
  assert.ok(outputSource.includes("truePeakLimiterNode: routeTruePeakLimiterNode"));
  assert.ok(outputSource.includes("connectTruePeakLimiterOutput(runtime.truePeakLimiterNode, target)"));
  assert.ok(indexSource.includes('id="truePeakLimiterEnabled"'));
  assert.ok(stateSource.includes('truePeakLimiterEnabled: loadBool(STORAGE.truePeakLimiterEnabled, false)'));
});

test("devicechange pauses playback synchronously before output enumeration", () => {
  const handlerStart = outputSource.indexOf('navigator.mediaDevices.addEventListener("devicechange"');
  const handlerEnd = outputSource.indexOf("enumerateAudioOutputs().then(outputs => {", handlerStart);
  const handlerSource = outputSource.slice(handlerStart, handlerEnd);
  const pauseIndex = handlerSource.indexOf("pausePlaybackForOutputDeviceChange();");
  const enumerateIndex = handlerSource.indexOf("const outputs = await enumerateAudioOutputs();");
  assert.ok(pauseIndex >= 0 && enumerateIndex > pauseIndex);
  assert.match(handlerSource, /playback-paused-devicechange-event/);
  const pauseHelperStart = outputSource.indexOf("function pausePlaybackForOutputDeviceChange()");
  const pauseHelperEnd = outputSource.indexOf("function muteAllAppOutputsForRoutingFailure", pauseHelperStart);
  const pauseHelper = outputSource.slice(pauseHelperStart, pauseHelperEnd);
  assert.match(pauseHelper, /__musicPlayerPauseYoutubeForOutputDeviceChange/);
  assert.match(pauseHelper, /setPlaybackIntent\(false\)/);
  assert.match(pauseHelper, /audio\.pause\(\)/);
  assert.match(pauseHelper, /updatePlayPauseUI\(false\)/);
  assert.doesNotMatch(pauseHelper, /audio\.(?:src|currentTime)\s*=/);
  assert.ok(outputSource.includes("disconnectedSelectedMainOutputId ||") && outputSource.includes('setMainOutputDevice("", { failClosed: false })'));
  const helperStart = outputSource.indexOf("function muteAllAppOutputsForRoutingFailure");
  const helperEnd = outputSource.indexOf("async function switchToExclusiveOutputDevice", helperStart);
  const muteSource = outputSource.slice(helperStart, helperEnd);
  assert.match(muteSource, /const bluetoothSafetyBlocked = state\.speakerSettings\.bluetoothOutputSafetyBlocked === true/);
  assert.match(muteSource, /outputRoutingBlocked = bluetoothSafetyBlocked/);
  assert.match(muteSource, /if \(bluetoothSafetyBlocked\) \{[\s\S]*?stopAllAdditionalOutputRuntimes\(\);[\s\S]*?return;/);
  assert.equal((muteSource.match(/stopAllAdditionalOutputRuntimes\(\);/g) || []).length, 1);
  assert.match(muteSource, /mainOutputDirectGainNode\.gain\.setTargetAtTime\(targetGain/);
});

test("BR58 Android default sinkchange only recovers an identified external default output", () => {
  assert.match(audioSource, /isDefaultSink = sinkId === "" \|\| sinkId === "default"/);
  assert.match(audioSource, /__musicPlayerAppSinkChangeRequestPending === true[\s\S]*?Date\.now\(\) - appSinkChangeAtMs < 1500/);
  assert.match(audioSource, /__musicPlayerDefaultSinkChangePending = true[\s\S]*?dispatchEvent\(new Event\("devicechange"\)\)/);
  assert.match(outputSource, /const defaultSinkChangePending = window\.__musicPlayerDefaultSinkChangePending === true/);
  assert.match(outputSource, /audioContextDefaultSinkConfirmed = defaultSinkChangePending[\s\S]*?!isMultipleOutputEnabled\(\)[\s\S]*?audioCtx\?\.sinkId === ""/);
  assert.match(outputSource, /canRecoverDefaultOutputRoute\(/);
  assert.doesNotMatch(outputSource, /\(!wasBlockedBeforeChange \|\| audioContextDefaultSinkConfirmed\)/);
  assert.ok(outputSource.includes('setMainOutputDevice("", { failClosed: false })'));
  assert.match(outputSource, /Default output identity changed during routing recovery/);
  assert.match(outputSource, /window\.__musicPlayerDefaultSinkChangePending = false/);
  assert.match(outputSource, /__musicPlayerAppSinkChangeRequestPending = true[\s\S]*?finally[\s\S]*?__musicPlayerAppSinkChangeRequestPending = false/);
});

test("BR58 default-route recovery policy rejects internal, unknown, unresolved, and explicitly selected outputs", () => {
  const start = outputSource.indexOf("  function getOutputDevicePriority(");
  const end = outputSource.indexOf("\n  async function renderOutputDevicePicker", start);
  assert.ok(start >= 0 && end > start, "default-output recovery policy must exist");
  const helperSource = outputSource.slice(start, end);
  const sandbox = {};
  vm.runInNewContext(helperSource + "\nthis.canRecoverDefaultOutputRoute = canRecoverDefaultOutputRoute;", sandbox);
  const base = {
    defaultChanged: true,
    disconnectedSelectedMainOutputId: "",
    unresolvedDefaultDeviceChange: false,
    selectedMainOutputIdBeforeChange: "",
    multipleOutputEnabled: false,
    wasBlockedBeforeChange: false,
    audioContextDefaultSinkConfirmed: false
  };
  const bluetooth = { kind: "audiooutput", deviceId: "bt-1", label: "Bluetooth Headset" };
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: bluetooth }), true);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: { kind: "audiooutput", deviceId: "hdmi-1", label: "HDMI Display Audio" } }), true);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: { kind: "audiooutput", deviceId: "speaker-1", label: "Built-in Speaker" } }), false);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: { kind: "audiooutput", deviceId: "unknown-1", label: "Speaker" } }), false);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: null }), false);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: { kind: "audiooutput", deviceId: "default", label: "Bluetooth" } }), false);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: { kind: "audioinput", deviceId: "bt-mouse", label: "Bluetooth Mouse" } }), false);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: bluetooth, multipleOutputEnabled: true }), false);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: bluetooth, selectedMainOutputIdBeforeChange: "explicit-1" }), false);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: bluetooth, disconnectedSelectedMainOutputId: "old-1" }), false);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: bluetooth, unresolvedDefaultDeviceChange: true }), false);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: bluetooth, defaultChanged: false }), false);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: bluetooth, wasBlockedBeforeChange: true }), false);
  assert.equal(sandbox.canRecoverDefaultOutputRoute({ ...base, defaultPhysicalOutput: bluetooth, wasBlockedBeforeChange: true, audioContextDefaultSinkConfirmed: true }), true);
  const guard = outputSource.indexOf("if (options?.expectedDefaultOutputDeviceId)");
  const unblock = outputSource.indexOf("state.speakerSettings.outputRoutingBlocked = false", guard);
  assert.ok(guard >= 0 && unblock > guard, "post-switch default identity must be checked before unblocking");
});

test("Bluetooth input devices are never classified as external audio outputs", () => {
  const start = outputSource.indexOf("  function getOutputDevicePriority(device)");
  const end = outputSource.indexOf("\n  function canRecoverDefaultOutputRoute", start);
  assert.ok(start >= 0 && end > start);
  const sandbox = {};
  vm.runInNewContext(outputSource.slice(start, end) + "\nthis.getOutputDevicePriority = getOutputDevicePriority;", sandbox);
  assert.equal(sandbox.getOutputDevicePriority({
    kind: "audioinput", deviceId: "bluetooth-mouse", label: "Bluetooth Mouse"
  }), 1);
  assert.equal(sandbox.getOutputDevicePriority({
    kind: "audiooutput", deviceId: "bluetooth-headphones", label: "Bluetooth Headphones"
  }), 0);
  assert.equal(sandbox.getOutputDevicePriority({
    kind: "audiooutput", deviceId: "internal-speaker", label: "Built-in Speaker"
  }), 1);
});

test("Android standalone PWA keeps the native OS default output without enumerated sinks", () => {
  const start = outputSource.indexOf("  function isAndroidStandalonePwa()");
  const end = outputSource.indexOf("\n  function ensureOutputBridge", start);
  assert.ok(start >= 0 && end > start);
  const sandbox = {
    navigator: { userAgent: "Mozilla/5.0 (Linux; Android 14)" },
    window: { matchMedia: query => ({ matches: query === "(display-mode: standalone)" }) }
  };
  vm.runInNewContext(outputSource.slice(start, end) +
    "\nthis.isAndroidStandalonePwa = isAndroidStandalonePwa;", sandbox);
  assert.equal(sandbox.isAndroidStandalonePwa(), true);
  assert.match(audioSource, /else if \(isAndroidStandalonePwa\(\) && !state\.mainOutputDeviceId\) \{\s*mainOutputUsesDirectSink = false;\s*mainOutputUsesNativeDestination = true;\s*analyser\.connect\(mainOutputDirectGainNode\);\s*mainOutputDirectGainNode\.connect\(audioCtx\.destination\);/);
});

test("AudioContext is initialized once and reused for playback and sink switches", () => {
  const start = audioSource.indexOf("  function ensureGraph(){");
  const end = audioSource.indexOf("\n  async function resumeAudioCtx", start);
  assert.ok(start >= 0 && end > start);
  const ensureGraphSource = audioSource.slice(start, end);
  assert.match(ensureGraphSource, /if\(audioGraphReady\) return/);
  assert.match(ensureGraphSource, /if \(!audioCtx\) \{\s*audioCtx = new \(window\.AudioContext \|\| window\.webkitAudioContext\)/);
  assert.equal((audioSource.match(/new \(window\.AudioContext \|\| window\.webkitAudioContext\)/g) || []).length, 1);
  assert.doesNotMatch(outputSource.slice(
    outputSource.indexOf("async function setMainOutputDevice("),
    outputSource.indexOf("\n  function getUnifiedSpeakerEntries", outputSource.indexOf("async function setMainOutputDevice("))
  ), /new (?:window\.)?(?:AudioContext|webkitAudioContext)/);
});

test("BR57 file import uses timer-task yields instead of animation-frame waits", () => {
  const start = librarySource.indexOf("async function loadFiles(fileList)");
  const end = librarySource.indexOf("\n  const folderDirectoryInput", start);
  assert.ok(start >= 0 && end > start, "file import routine must exist");
  const importSource = librarySource.slice(start, end);
  assert.match(importSource, /setTimeout\(resolve, 0\)/);
  assert.doesNotMatch(importSource, /requestAnimationFrame\(resolve\)/);
});

test("BR60 output routing diagnostics record privacy-safe sink, policy, enumeration, recovery, and switch outcomes", () => {
  assert.match(outputSource, /function getAudioSinkKind\(target\)/);
  assert.match(outputSource, /function getSpeakerSelectionPolicyState\(\)/);
  assert.match(outputSource, /function recordOutputRoutingDiagnostic\(eventName, details = \{\}\)/);
  assert.match(outputSource, /function summarizeOutputEnumeration\(outputs\)/);
  assert.match(outputSource, /defaultIdentityResolved: !!defaultPhysical/);
  assert.match(outputSource, /permissionsPolicy: getSpeakerSelectionPolicyState\(\)/);
  assert.match(outputSource, /lastSetMainResult: "success"/);
  assert.match(outputSource, /lastSetMainResult: "failure"/);
  assert.match(outputSource, /lastSetMainErrorName/);
  assert.match(outputSource, /canRecoverDefaultOutput/);
  assert.match(outputSource, /deviceChangeEventCount/);
  assert.match(outputSource, /deviceChangeProcessedCount/);
  assert.match(outputSource, /outputRouteEnvironment/);
  assert.match(outputSource, /audioContextSinkKind: getAudioSinkKind\(audioCtx\)/);
  assert.match(outputSource, /bridgeSinkKind: getAudioSinkKind\(outputBridgeAudio\)/);
  const start = outputSource.indexOf("  function getAudioSinkKind(target)");
  const end = outputSource.indexOf("  function summarizeOutputEnumeration", start);
  assert.ok(start >= 0 && end > start);
  const helperSource = outputSource.slice(start, end);
  const sandbox = {
    window: {},
    document: { permissionsPolicy: { allowsFeature: name => name === "speaker-selection" } },
    Date
  };
  vm.runInNewContext(helperSource + "\nthis.getAudioSinkKind = getAudioSinkKind; this.getSpeakerSelectionPolicyState = getSpeakerSelectionPolicyState; this.recordOutputRoutingDiagnostic = recordOutputRoutingDiagnostic;", sandbox);
  assert.equal(sandbox.getAudioSinkKind(null), "unavailable");
  assert.equal(sandbox.getAudioSinkKind({}), "unsupported");
  assert.equal(sandbox.getAudioSinkKind({ sinkId: "" }), "default");
  assert.equal(sandbox.getAudioSinkKind({ sinkId: "default" }), "default");
  assert.equal(sandbox.getAudioSinkKind({ sinkId: "private-device-id" }), "explicit");
  assert.equal(sandbox.getAudioSinkKind({ sinkId: { type: "none" } }), "none");
  assert.equal(sandbox.getSpeakerSelectionPolicyState(), "allowed");
  sandbox.recordOutputRoutingDiagnostic("devicechange-event", { outputRoutingBlockedAtEvent: true });
  assert.equal(sandbox.window.__musicPlayerOutputRoutingDiagnostics.deviceChangeEventCount, 1);
  assert.equal(sandbox.window.__musicPlayerOutputRoutingDiagnostics.outputRoutingBlockedAtEvent, true);
  assert.equal(JSON.stringify(sandbox.window.__musicPlayerOutputRoutingDiagnostics).includes("private-device-id"), false);
});

test("starting the next local song after YouTube playback does not force navigation to Home", () => {
  assert.ok(youtubeSource.includes("const originalPlaySong = playSong;"));
  assert.ok(!youtubeSource.includes("homeTab.click()"));
  assert.ok(!youtubeSource.includes('data-target="home"'));
});


test("playback speed slider centers 1x and range controls share consistent styling", () => {
  assert.match(indexSource, /id="playbackRate" min="0\.1" max="1\.9" step="0\.05" value="1\.0"/);
  assert.match(indexSource, /id="pitchShift" min="-12" max="12" step="1" value="0"/);
  assert.match(uiSource, /currentRate = Math\.max\(0\.1, Math\.min\(1\.9, snapToDefault\(Number\(e\.target\.value\), 1, 0\.08\)\)\)/);
  assert.equal((0.1 + 1.9) / 2, 1);
  assert.match(uiSource, /Math\.min\(1\.9, Math\.max\(0\.1, currentRate\)\)/);
  assert.ok(styleSource.includes("/* 共通レンジスライダー：設定・音量・調整バーの寸法と描画を統一 */"));
  assert.ok(styleSource.includes('input[type="range"]:not(.vSlider):not(.channelSlider)::-webkit-slider-runnable-track'));
  assert.ok(styleSource.includes('input[type="range"]::-moz-range-thumb'));
  assert.ok(styleSource.includes("height: 16px;"));
});


test("no image placeholder uses the same current BR as app diagnostics", () => {
  assert.match(indexSource, /const BUILD_REVISION = (\d+);[\s\S]*?window\.__musicPlayerBuildRevision = BUILD_REVISION;/);
  assert.match(audioSource, /no image #\$\{window\.__musicPlayerBuildRevision \?\? "\?"\}/);
});

test("no image placeholder uses theme-aware high-contrast colors without changing embedded cover rendering", () => {
  const start = audioSource.indexOf("function updateArtwork(song)");
  const end = audioSource.indexOf("// 同じ再生要素の映像データ", start);
  assert.ok(start >= 0 && end > start, "artwork renderer must exist");
  const source = audioSource.slice(start, end);
  assert.match(source, /if \(useCover && song\?\.coverUrl\)[\s\S]*?img\.src = coverUrl;[\s\S]*?return;/);
  assert.match(source, /getComputedStyle\(document\.body\)\.getPropertyValue\("--text"\)/);
  assert.match(source, /const lightForeground = textLuminance > 0\.45/);
  assert.match(source, /lightForeground \? "#202630" : "#eef2f6"/);
  assert.match(source, /lightForeground \? "#f7f9fc" : "#26313d"/);
});

test("2D waveform resets track-local analysis and rejects frequency-only broadband anomalies", () => {
  const helperStart = uiSource.indexOf("function isInconsistentBroadbandSpectrum");
  const helperEnd = uiSource.indexOf("\n  function getWaveAnalysisTrackKey", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart, "broadband consistency helper must exist");
  const sandbox = {};
  vm.runInNewContext(uiSource.slice(helperStart, helperEnd) +
    "\nthis.check = isInconsistentBroadbandSpectrum;", sandbox);
  const falseSpectrum = new Uint8Array(128).fill(20);
  const silence = new Float32Array(256);
  assert.equal(sandbox.check(falseSpectrum, silence), true,
    "broadband frequency data with a silent time-domain buffer must be rejected");
  const coherentSignal = new Float32Array(256).fill(0.01);
  assert.equal(sandbox.check(falseSpectrum, coherentSignal), false,
    "broadband data supported by time-domain energy must remain visible");
  const narrowBand = new Uint8Array(128);
  narrowBand[12] = 200;
  assert.equal(sandbox.check(narrowBand, silence), false,
    "a narrow-band signal must not be classified as a broadband anomaly");

  const spikeSandbox = { window: {}, Date, Math, Number };
  vm.runInNewContext(uiSource.slice(helperStart, helperEnd) +
    "\nthis.rejectSpike = isTransientWaveSpectrumSpike;", spikeSandbox);
  const spikeGuard = {};
  const normalSpectrum = new Uint8Array(128).fill(20);
  const normalTime = new Float32Array(256).fill(0.01);
  assert.equal(spikeSandbox.rejectSpike(normalSpectrum, normalTime, spikeGuard), false,
    "the first coherent spectrum frame must establish a baseline");
  const isolatedSpectrumSpike = new Uint8Array(128).fill(100);
  assert.equal(spikeSandbox.rejectSpike(isolatedSpectrumSpike, normalTime, spikeGuard), true,
    "a spectrum-only surge without a matching time-domain rise must be rejected");
  const realTransientTime = new Float32Array(256).fill(0.2);
  assert.equal(spikeSandbox.rejectSpike(isolatedSpectrumSpike, realTransientTime, spikeGuard), false,
    "a genuine time-domain transient must remain visible");
  assert.equal(spikeSandbox.window.__musicPlayerWaveformDiagnostics.rejectedSpikeFrames, 1);

  const resetStart = uiSource.indexOf("function getWaveAnalysisTrackKey");
  const resetEnd = uiSource.indexOf("\n  const visualizerPerformanceStats", resetStart);
  assert.ok(resetStart >= 0 && resetEnd > resetStart, "track reset helper must exist");
  const resetSandbox = {
    state: { currentSong: { id: "one", name: "one", url: "blob:one" } },
    audio: { currentSrc: "blob:one", src: "blob:one" },
    waveSmoothData: new Float32Array(4).fill(0.8),
    analyserData: new Uint8Array(4).fill(90),
    waveTimeData: new Uint8Array(4).fill(200),
    waveTimeFloatData: new Float32Array(4).fill(0.2),
    waveTimeTargetData: new Uint8Array(4).fill(220),
    waveBandBaseline: [1], leftDisplayLevel: 0.8, rightDisplayLevel: 0.7,
    analyser: { smoothingTimeConstant: 0.8 },
    drawWave: Object.assign(function(){}, { _visualizerAnalysis: { lastUpdate: 123 } }),
    visualizerLastRenderedAt: 50, waveDecayActive: true,
    Math, String, Number
  };
  vm.runInNewContext("let waveAnalysisTrackKey = null;\n" +
    uiSource.slice(resetStart, resetEnd) +
    "\nthis.reset = resetWaveAnalysisForTrack;", resetSandbox);
  assert.equal(resetSandbox.reset(), true);
  assert.deepEqual(Array.from(resetSandbox.waveSmoothData), [0, 0, 0, 0]);
  assert.deepEqual(Array.from(resetSandbox.analyserData), [0, 0, 0, 0]);
  assert.deepEqual(Array.from(resetSandbox.waveTimeData), [128, 128, 128, 128]);
  assert.equal(resetSandbox.analyser.smoothingTimeConstant, 0);
  assert.equal(resetSandbox.waveDecayActive, false);
  assert.equal(resetSandbox.drawWave._visualizerAnalysis.lastUpdate, -Infinity);
  assert.equal(resetSandbox.reset(), false, "same-track frames must not repeatedly reset the analysis");
  resetSandbox.state.currentSong = { id: "two", name: "two", url: "blob:two" };
  assert.equal(resetSandbox.reset(), true, "new track identity must reset analysis state");

  assert.match(uiSource, /audio\.addEventListener\("loadstart"[\s\S]*?resetWaveAnalysisForTrack\(true\)/);
  assert.match(uiSource, /audio\.addEventListener\("play"[\s\S]*?resetWaveAnalysisForTrack\(\)/);
  assert.match(uiSource, /if \(!isPlaying && waveDecayActive && state\.waveMode === "2d"\)/);
  assert.match(audioSource, /analyser\.smoothingTimeConstant = 0/);
  assert.match(audioSource, /waveTimeFloatData = new Float32Array\(analyser\.fftSize\)/);
  assert.match(audioSource, /waveformDiagnostics: window\.__musicPlayerWaveformDiagnostics/);
  assert.match(indexSource, /waveformDiagnostics/);
});

test("rapid track changes invalidate delayed and in-flight stale playback starts", () => {
  assert.match(librarySource, /let trackStartGeneration = 0;/);
  assert.match(librarySource, /let pendingTrackStartTimer = null;/);
  assert.match(librarySource, /clearTimeout\(pendingTrackStartTimer\)/);
  assert.match(librarySource, /if \(requestId !== trackStartGeneration\) return;/);
  assert.match(librarySource, /requestId !== trackStartGeneration \|\| state\.currentSong !== song/);
});


test("PageSpeed accessibility, SEO, contrast, and browser API findings are addressed", () => {
  assert.match(indexSource, /<meta name="description" content="Music Player Beta/);
  assert.ok(indexSource.includes('<link rel="icon" type="image/png" sizes="192x192" href="./icon-192.png">'));
  assert.ok(indexSource.includes(`<script defer src="js/1. ctrl.js?v=${releaseTag}"></script>`));
  assert.match(indexSource, /id="progress"[^>]*aria-label="再生位置"/);
  assert.match(indexSource, /id="volume"[^>]*aria-label="音量"/);
  assert.match(indexSource, /class="mainContent" role="main"/);
  assert.doesNotMatch(indexSource, /cdnjs\.cloudflare\.com\/ajax\/libs\/jszip/);
  assert.match(uiSource, /mode: "no-cors", cache: "no-store",[\s\S]*?redirect: "follow"/);
  assert.doesNotMatch(uiSource, /redirect: "error"/);
  assert.doesNotMatch(styleSource, /appearance:\s*slider-vertical/);
  assert.match(styleSource, /#pillSongs,[\s\S]*?#miniTimeAll \{ color: var\(--text\); \}/);
  assert.match(styleSource, /\.networkStatus\.isOnline \{ color: #22c55e; \}/);
  assert.match(styleSource, /#waveModeBtns \.btn \{[\s\S]*?transition:[^}]*border-color/);
  assert.doesNotMatch(styleSource.match(/#waveModeBtns \.btn \{([^}]*)\}/)?.[1] || "", /box-shadow/);
});

test("ZIP library is loaded only when a ZIP import is requested", () => {
  assert.match(librarySource, /function ensureJSZipLoaded\(\)/);
  assert.match(librarySource, /if \(zipFiles\.length && !zipLibraryAvailable\)/);
  assert.match(librarySource, /await ensureJSZipLoaded\(\)/);
  assert.match(librarySource, /if \(!zipLibraryAvailable\) continue;/);
});


test("Bluetooth output detection distinguishes a confirmed Bluetooth default from a merely connected headset", () => {
  const start = outputSource.indexOf("  function isBluetoothAudioOutput(device) {");
  const end = outputSource.indexOf("\n  async function runOutputTransition", start);
  assert.ok(start >= 0 && end > start, "Bluetooth output detection helpers must exist");
  const helperSource = outputSource.slice(start, end);
  const sandbox = {
    getCurrentMainOutputSinkId() { return ""; },
    normalizeDefaultOutputLabel(label) {
      return String(label || "").replace(/^default\s*[-:]\s*/i, "").trim();
    },
    getDefaultPhysicalOutput(outputs) {
      const alias = outputs.find(device => device.deviceId === "default");
      return outputs.find(device => device.deviceId !== "default" && device.groupId && device.groupId === alias?.groupId) || null;
    },
    areSameOutputDevice(a, b) {
      return !!a && !!b && ((a.deviceId && a.deviceId === b.deviceId) || (a.groupId && a.groupId === b.groupId));
    }
  };
  vm.runInNewContext(helperSource + "\nthis.getBluetoothOutputState = getBluetoothOutputState;", sandbox);
  const bluetoothDefault = [
    { kind: "audiooutput", deviceId: "default", label: "Default - WH-1000XM5", groupId: "bt" },
    { kind: "audiooutput", deviceId: "bt-1", label: "WH-1000XM5", groupId: "bt" },
    { kind: "audiooutput", deviceId: "speaker-1", label: "Built-in Speaker", groupId: "internal" }
  ];
  const bluetoothNotDefault = [
    { kind: "audiooutput", deviceId: "default", label: "Default - Built-in Speaker", groupId: "internal" },
    { kind: "audiooutput", deviceId: "speaker-1", label: "Built-in Speaker", groupId: "internal" },
    { kind: "audiooutput", deviceId: "bt-1", label: "Bluetooth Earbuds", groupId: "bt" }
  ];
  assert.deepEqual(
    JSON.parse(JSON.stringify(sandbox.getBluetoothOutputState(bluetoothDefault))),
    { connected: true, defaultIsBluetooth: true, selectedMainIsBluetooth: false, defaultPhysical: bluetoothDefault[1], defaultAlias: bluetoothDefault[0] }
  );
  const notDefault = sandbox.getBluetoothOutputState(bluetoothNotDefault);
  assert.equal(notDefault.connected, false,
    "a merely enumerated headset must not be treated as the active output");
  assert.equal(notDefault.defaultIsBluetooth, false,
    "a confirmed built-in OS default must not be mistaken for Bluetooth");

  const bluetoothDefaultWithoutPhysicalIdentity = [
    { kind: "audiooutput", deviceId: "default", label: "Default - External Audio" },
    { kind: "audiooutput", deviceId: "bt-2", label: "Bluetooth Earbuds", groupId: "bt-2" }
  ];
  const unresolvedDefault = sandbox.getBluetoothOutputState(bluetoothDefaultWithoutPhysicalIdentity);
  assert.equal(unresolvedDefault.connected, false);
  assert.equal(unresolvedDefault.defaultIsBluetooth, false,
    "an unidentified OS default must not be inferred as Bluetooth from another listed device");
});

test("Bluetooth output safety mutes every app output until the OS default is confirmed", async () => {
  const start = outputSource.indexOf("  function blockBluetoothOutputUntilDefaultConfirmed");
  const end = outputSource.indexOf("\n  function pausePlaybackForOutputDeviceChange", start);
  assert.ok(start >= 0 && end > start, "Bluetooth output safety helpers must exist");
  const helperSource = outputSource.slice(start, end);
  const directGain = { value: 1, setTargetAtTime(value) { this.value = value; } };
  const bridge = { volume: 1, paused: false, pause() { this.paused = true; } };
  let stopped = 0, saved = 0, youtubeBlocked = false, routeAttempts = 0;
  const sandbox = {
    state: {
      mainOutputDeviceId: "internal-speaker",
      speakerSettings: { multipleOutputEnabled: true, outputRoutingBlocked: false, bluetoothOutputSafetyBlocked: false, mainEnabled: true }
    },
    audioCtx: { currentTime: 1 },
    pausePlaybackForOutputDeviceChange() {
      directGain.setTargetAtTime(0);
      bridge.volume = 0;
      bridge.pause();
    },
    mainOutputDirectGainNode: { gain: directGain },
    outputBridgeAudio: bridge,
    audio: { paused: false, pause() { this.paused = true; } },
    window: { setYouTubeOutputRoutingBlocked(value) { youtubeBlocked = value; } },
    getBluetoothOutputState() { return { connected: true, defaultIsBluetooth: false }; },
    setPlaybackIntent() {},
    updatePlayPauseUI() {},
    releaseWakeLock() {},
    stopAllAdditionalOutputRuntimes() { stopped++; },
    syncExternalOutputSafety() { youtubeBlocked = sandbox.state.speakerSettings.outputRoutingBlocked || sandbox.state.speakerSettings.bluetoothOutputSafetyBlocked; },
    saveState() { saved++; },
    recordOutputRoutingDiagnostic() {},
    async setMainOutputDevice() { routeAttempts++; return true; },
    async syncAdditionalOutputRuntimes() {},
    updateMultipleOutputToggleUI() {},
    renderAdditionalOutputSpeakers() {}
  };
  vm.runInNewContext(helperSource + "\nthis.enforceBluetoothOutputSafety = enforceBluetoothOutputSafety;", sandbox);
  assert.equal(await sandbox.enforceBluetoothOutputSafety([], "test"), true);
  assert.equal(sandbox.state.speakerSettings.multipleOutputEnabled, false);
  assert.equal(sandbox.state.speakerSettings.outputRoutingBlocked, true);
  assert.equal(sandbox.state.speakerSettings.bluetoothOutputSafetyBlocked, true);
  assert.equal(sandbox.state.mainOutputDeviceId, "");
  assert.equal(directGain.value, 0);
  assert.equal(bridge.volume, 0);
  assert.equal(bridge.paused, true);
  assert.equal(youtubeBlocked, true);
  assert.equal(stopped, 2);
  assert.equal(routeAttempts, 0);
  assert.ok(saved >= 1);
});

test("Bluetooth default confirmation disables multi-output and routes exclusively through the OS default", async () => {
  const start = outputSource.indexOf("  function blockBluetoothOutputUntilDefaultConfirmed");
  const end = outputSource.indexOf("\n  async function switchToExclusiveOutputDevice", start);
  assert.ok(start >= 0 && end > start);
  const helperSource = outputSource.slice(start, end);
  const calls = [];
  const sandbox = {
    state: {
      mainOutputDeviceId: "internal-speaker",
      speakerSettings: { multipleOutputEnabled: true, outputRoutingBlocked: true, bluetoothOutputSafetyBlocked: true, mainEnabled: true }
    },
    audioCtx: {},
    mainOutputDirectGainNode: { gain: { setTargetAtTime() {} } },
    outputBridgeAudio: null,
    audio: { paused: true, pause() {} },
    window: {},
    setPlaybackIntent() {},
    updatePlayPauseUI() {},
    releaseWakeLock() {},
    getBluetoothOutputState() { return { connected: true, defaultIsBluetooth: true }; },
    stopAllAdditionalOutputRuntimes() { calls.push("stop-additional"); },
    saveState() {},
    syncExternalOutputSafety() {},
    recordOutputRoutingDiagnostic() {},
    async setMainOutputDevice(id, options) {
      calls.push([id, options.failClosed, options.bluetoothSafetyOverride]);
      sandbox.state.speakerSettings.outputRoutingBlocked = false;
      sandbox.state.speakerSettings.bluetoothOutputSafetyBlocked = false;
      return true;
    },
    async syncAdditionalOutputRuntimes() { calls.push("sync-additional"); },
    updateMultipleOutputToggleUI() {},
    renderAdditionalOutputSpeakers() {}
  };
  vm.runInNewContext(helperSource + "\nthis.enforceBluetoothOutputSafety = enforceBluetoothOutputSafety;", sandbox);
  assert.equal(await sandbox.enforceBluetoothOutputSafety([], "test"), true);
  assert.deepEqual(calls, ["stop-additional", ["", true, true], "sync-additional"]);
  assert.equal(sandbox.state.speakerSettings.multipleOutputEnabled, false);
  assert.equal(sandbox.state.speakerSettings.outputRoutingBlocked, false);
  assert.equal(sandbox.state.speakerSettings.bluetoothOutputSafetyBlocked, false);
  assert.equal(sandbox.state.mainOutputDeviceId, "");
});

test("startup, foreground, devicechange, and manual playback paths honor Bluetooth output safety", () => {
  assert.match(outputSource, /__musicPlayerInitialOutputSafetyPromise = enumerateAudioOutputs\(\)\.then\(async outputs => \{\s*await enforceBluetoothOutputSafety\(outputs, "startup"\)/);
  assert.match(outputSource, /enforceBluetoothOutputSafety\(outputs, "foreground"\)/);
  assert.match(outputSource, /enforceBluetoothOutputSafety\(outputs, "devicechange"\)/);
  assert.match(outputSource, /bluetoothState\.connected \|\| state\.speakerSettings\?\.bluetoothOutputSafetyBlocked === true/);
  assert.match(outputSource, /getBluetoothOutputState\(outputs\)\.connected/);
  assert.match(outputSource, /isMultipleOutputEnabled\(\) &&\s*\(defaultChanged \|\| newlyConnectedOutput\)/);
  assert.match(outputSource, /if \(newlyConnectedOutput\) blockBluetoothOutputUntilDefaultConfirmed/);
  assert.match(audioSource, /__musicPlayerInitialOutputSafetyPromise/);
  assert.match(youtubeSource, /async function playYoutubeItem\(item\)[\s\S]*?__musicPlayerInitialOutputSafetyPromise[\s\S]*?bluetoothOutputSafetyBlocked === true/);
  assert.match(audioSource, /Audio output remains blocked until the Bluetooth route is confirmed/);
  assert.match(audioSource, /bluetoothOutputSafetyBlocked === true/);
  assert.match(stateSource, /settings\.bluetoothOutputSafetyBlocked !== "boolean"/);
});



test("confirmed OS-default playback avoids a redundant asynchronous device enumeration", () => {
  const start = outputSource.indexOf("  function isMainOutputUsingSystemDefaultRoute()");
  const end = outputSource.indexOf("  async function verifyOutputSafetyBeforePlayback", start);
  assert.ok(start >= 0 && end > start);
  const fastPathSource = outputSource.slice(start, end);
  assert.match(fastPathSource, /outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence/);
  assert.match(fastPathSource, /!isMultipleOutputEnabled\(\)/);
  assert.match(fastPathSource, /const routeState = getBluetoothOutputState\(latestEnumeratedOutputDevices\)/);
  assert.match(fastPathSource, /return !routeState.connected \|\| routeState.defaultIsBluetooth/);
  assert.match(outputSource, /if \(canSkipPlaybackOutputSafetyRefresh\(\)\) return true/);
});

test("playback revalidates output safety immediately before manual, background, and YouTube playback", () => {
  assert.match(outputSource, /async function verifyOutputSafetyBeforePlayback\(reason = "playback-start"\)/);
  assert.match(outputSource, /latestOutputEnumerationSucceeded/);
  assert.match(outputSource, /window\.__musicPlayerVerifyOutputSafetyBeforePlayback = verifyOutputSafetyBeforePlayback/);
  assert.match(outputSource, /outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence[\s\S]*?pending-devicechange/);
  assert.match(audioSource, /verifyOutputSafety\("manual-playback"\)/);
  assert.match(audioSource, /verifyOutputSafety\("background-resume"\)/);
  assert.match(youtubeSource, /verifyOutputSafety\("youtube-playback"\)/);
  assert.match(outputSource, /\["background-resume", "manual-playback", "media-element-playback"\]\.includes\(reason\)[\s\S]*?setMainOutputDevice\("", \{/);
});

test("Bluetooth safety block cannot be bypassed by route failure recovery, main toggle, or multi-output sync", () => {
  const muteStart = outputSource.indexOf("  function muteAllAppOutputsForRoutingFailure(");
  const muteEnd = outputSource.indexOf("\n  async function switchToExclusiveOutputDevice", muteStart);
  assert.ok(muteStart >= 0 && muteEnd > muteStart);
  const muteSource = outputSource.slice(muteStart, muteEnd);
  assert.match(muteSource, /bluetoothOutputSafetyBlocked === true/);
  assert.match(muteSource, /if \(bluetoothSafetyBlocked\)[\s\S]*?mainOutputDirectGainNode[\s\S]*?setTargetAtTime\(0/);
  assert.match(muteSource, /if \(bluetoothSafetyBlocked\)[\s\S]*?stopAllAdditionalOutputRuntimes\(\)/);
  const mainOutputApplyStart = outputSource.indexOf("  function applyMainOutputEnabled(enabled)");
  const mainOutputApplyEnd = outputSource.indexOf("\n  function toggleMainOutput()", mainOutputApplyStart);
  assert.ok(mainOutputApplyStart >= 0 && mainOutputApplyEnd > mainOutputApplyStart);
  assert.match(outputSource.slice(mainOutputApplyStart, mainOutputApplyEnd), /const outputEnabled = !!enabled[\s\S]*?bluetoothOutputSafetyBlocked !== true/);
  assert.match(outputSource, /if \(!isMultipleOutputEnabled\(\) \|\|[\s\S]*?bluetoothOutputSafetyBlocked === true\)/);
});

test("Bluetooth output is muted before switching to the confirmed OS default route", () => {
  const start = outputSource.indexOf("  async function enforceBluetoothOutputSafety(");
  const end = outputSource.indexOf("\n  async function verifyOutputSafetyBeforePlayback", start);
  assert.ok(start >= 0 && end > start);
  const safetySource = outputSource.slice(start, end);
  assert.match(safetySource, /pausePlaybackForOutputDeviceChange\(\)[\s\S]*?bluetoothOutputSafetyBlocked = true[\s\S]*?setMainOutputDevice\("", \{ failClosed: true, bluetoothSafetyOverride: true \}\)/);
});



test("HTML media-element playback and PCM fallback cannot bypass output safety verification", () => {
  assert.match(stateSource, /property === "play"[\s\S]*?__musicPlayerVerifyOutputSafetyBeforePlayback[\s\S]*?media-element-playback/);
  assert.match(stateSource, /await resumeAudioCtx\(\);[\s\S]*?return audio\.play\(\)/);
  assert.match(audioSource, /if \(shouldResume\) \{\s*await resumeAudioCtx\(\);\s*await audio\.play\(\)/);
});

test("main output bridge never autoplays before its selected sink is confirmed", () => {
  const start = outputSource.indexOf("  function ensureOutputBridge()");
  const end = outputSource.indexOf("\n  function getActiveSpeakerPair", start);
  assert.ok(start >= 0 && end > start);
  const bridgeSource = outputSource.slice(start, end);
  assert.match(bridgeSource, /outputBridgeAudio\.autoplay = false/);
});

test("additional output creation and synchronization stop when Bluetooth safety activates mid-await", () => {
  const createStart = outputSource.indexOf("  async function createAdditionalOutputRuntime(");
  const createEnd = outputSource.indexOf("\n  async function rebindStoredOutputRoutes", createStart);
  assert.ok(createStart >= 0 && createEnd > createStart);
  const createSource = outputSource.slice(createStart, createEnd);
  assert.match(createSource, /await waitForTruePeakLimiterWorklets\(audioCtx\)[\s\S]*?bluetoothOutputSafetyBlocked === true/);
  assert.match(createSource, /await setOutputSinkId\(media, route\.deviceId[\s\S]*?bluetoothOutputSafetyBlocked === true[\s\S]*?disposeAdditionalOutputRuntime\(runtime\)/);
  assert.match(createSource, /media\.autoplay = false/);
  assert.match(createSource, /deviceChangeSequenceAtStart = outputDeviceChangeSequence/);
  assert.match(createSource, /outputDeviceChangeSequence !== deviceChangeSequenceAtStart/);
  const sinkConfirmationIndex = createSource.indexOf('await setOutputSinkId(media, route.deviceId');
  const busConnectIndex = createSource.indexOf('speakerBusNode.connect(splitter)');
  assert.ok(sinkConfirmationIndex >= 0 && busConnectIndex > sinkConfirmationIndex,
    "additional output graph must not connect until its sink is confirmed");

  const syncStart = outputSource.indexOf("  async function syncAdditionalOutputRuntimes()");
  const syncEnd = outputSource.indexOf("\n  async function startOutputBridge()", syncStart);
  assert.ok(syncStart >= 0 && syncEnd > syncStart);
  const syncSource = outputSource.slice(syncStart, syncEnd);
  assert.match(syncSource, /syncDeviceChangeSequence = outputDeviceChangeSequence/);
  assert.match(syncSource, /outputDeviceChangeSequence !== syncDeviceChangeSequence/);
  assert.match(syncSource, /await enumerateAudioOutputs\(\)[\s\S]*?bluetoothOutputSafetyBlocked === true[\s\S]*?stopAllAdditionalOutputRuntimes\(\)/);
  assert.match(syncSource, /await createAdditionalOutputRuntime\(route\)[\s\S]*?bluetoothOutputSafetyBlocked === true[\s\S]*?stopAllAdditionalOutputRuntimes\(\)/);
  const bridgeStart = outputSource.indexOf("  async function startOutputBridge()");
  const bridgeEnd = outputSource.indexOf("\n  async function addAdditionalOutputSpeaker", bridgeStart);
  assert.match(outputSource.slice(bridgeStart, bridgeEnd), /bridgeDeviceChangeSequence = outputDeviceChangeSequence/);
});



test("YouTube delayed readiness and direct playPause resume revalidate output safety", () => {
  assert.match(youtubeSource, /onReady: async event =>[\s\S]*?verifyOutputSafety\("youtube-playback"\)[\s\S]*?event\.target\.loadVideoById/);
  const overrideStart = youtubeSource.indexOf("playPause = async function()");
  const overrideEnd = youtubeSource.indexOf("\n  const originalUpdatePlayPauseUI", overrideStart);
  assert.ok(overrideStart >= 0 && overrideEnd > overrideStart);
  const overrideSource = youtubeSource.slice(overrideStart, overrideEnd);
  assert.match(overrideSource, /youtubeOutputRoutingBlocked \|\|[\s\S]*?verifyOutputSafety\("youtube-playback"\)[\s\S]*?youtubePlayer\.playVideo\(\)/);
  assert.match(overrideSource, /youtubeOutputRoutingBlocked \|\|[\s\S]*?verifyOutputSafety\("youtube-playback"\)[\s\S]*?youtubePlayer\.loadVideoById/);
});

test("main route changes recheck Bluetooth after asynchronous sink switching before unmuting", () => {
  const start = outputSource.indexOf("  async function setMainOutputDevice(");
  const end = outputSource.indexOf("\n  function getUnifiedSpeakerEntries", start);
  const routeSource = outputSource.slice(start, end);
  assert.match(routeSource, /await runOutputTransition\([\s\S]*?const outputsAfterSwitch = await enumerateAudioOutputs\(\)/);
  assert.match(routeSource, /bluetoothAfterSwitch\.connected && !bluetoothAfterSwitch\.defaultIsBluetooth[\s\S]*?blockBluetoothOutputUntilDefaultConfirmed/);
  assert.match(routeSource, /bluetoothAfterSwitch\.connected && normalized[\s\S]*?enforceBluetoothOutputSafety/);
  assert.match(routeSource, /nativeDefaultRouteConfirmed = isAndroidStandalonePwa\(\)[\s\S]*?mainOutputUsesNativeDestination[\s\S]*?audioCtx\?\.state === "running"/);
  assert.match(routeSource, /defaultIdentityRequired && !defaultPhysicalAfterSwitch && !nativeDefaultRouteConfirmed/);
  assert.match(routeSource, /state\.speakerSettings\?\.bluetoothOutputSafetyBlocked === true[\s\S]*?options\.bluetoothSafetyOverride !== true/);
});

test("previously blocked Android PWA output can recover through the native OS default without a visible alias or physical id", () => {
  const start = outputSource.indexOf("  async function enforceBluetoothOutputSafety(");
  const end = outputSource.indexOf("\n  async function verifyOutputSafetyBeforePlayback", start);
  const safetySource = outputSource.slice(start, end);
  assert.match(safetySource, /safetyWasBlocked && isAndroidStandalonePwa\(\)[\s\S]*?if \(!latestOutputEnumerationSucceeded\)[\s\S]*?output-enumeration-failed/);
  assert.doesNotMatch(safetySource, /!latestOutputEnumerationSucceeded \|\| !defaultAlias/);
  assert.match(safetySource, /await setMainOutputDevice\("", \{ failClosed: true, bluetoothSafetyOverride: true \}\)/);
  const verifyStart = outputSource.indexOf("  async function verifyOutputSafetyBeforePlayback(");
  const verifyEnd = outputSource.indexOf("\n  window.__musicPlayerVerifyOutputSafetyBeforePlayback", verifyStart);
  const verifySource = outputSource.slice(verifyStart, verifyEnd);
  assert.match(verifySource, /isAndroidStandalonePwa\(\) && !latestOutputEnumerationSucceeded/);
  assert.doesNotMatch(verifySource, /!outputs\.some\(device => device\?\.kind === "audiooutput" && device\.deviceId === "default"\)/);
  assert.match(outputSource, /nativeDefaultRouteConfirmed[\s\S]*?audioCtx\?\.state === "running"/);
});



test("input and output device changes both pause playback until the user presses play", () => {
  const listenerStart = outputSource.indexOf('navigator.mediaDevices.addEventListener("devicechange"');
  const listenerEnd = outputSource.indexOf("\n  window.__musicPlayerInitialOutputSafetyPromise", listenerStart);
  assert.ok(listenerStart >= 0 && listenerEnd > listenerStart, "devicechange listener must exist");
  const listenerSource = outputSource.slice(listenerStart, listenerEnd);
  assert.match(listenerSource, /pausePlaybackForOutputDeviceChange\(\)/);
  assert.doesNotMatch(listenerSource, /(?:audio|outputBridgeAudio)\.play\s*\(/);
  assert.doesNotMatch(listenerSource, /setPlaybackIntent\(true\)/);
  const pauseStart = outputSource.indexOf("  function pausePlaybackForOutputDeviceChange()");
  const pauseEnd = outputSource.indexOf("\n  function muteAllAppOutputsForRoutingFailure", pauseStart);
  const pauseSource = outputSource.slice(pauseStart, pauseEnd);
  assert.match(pauseSource, /__musicPlayerPauseYoutubeForOutputDeviceChange/);
  assert.match(pauseSource, /setPlaybackIntent\(false\)/);
  assert.match(pauseSource, /audio\.pause\(\)/);
  assert.match(pauseSource, /updatePlayPauseUI\(false\)/);
});

test("PCM scheduler warps to the newest buffered frame after a long background stall at normal speed", async () => {
  const { PcmOutputScheduler } = createEngineClass();
  const context = createMockOutputContext();
  let nextReadFrame = 0;
  const ringBuffer = { readFrame: 0, writeFrame: 4096 };
  const queue = {
    maxChunkFrames: 1024, ringBuffer,
    async readAsync() {
      const startFrame = nextReadFrame;
      nextReadFrame += 1024;
      ringBuffer.readFrame = nextReadFrame;
      return makePcmChunk(startFrame, Array.from({ length: 1024 }, (_, i) => i));
    },
    skipToFrame(frame) { ringBuffer.readFrame = frame; nextReadFrame = frame; return frame; },
    cancel() {}
  };
  const warps = [];
  const scheduler = new PcmOutputScheduler(context, { connect() {} }, {
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05,
    onWarp: detail => warps.push(detail)
  });
  await scheduler.start(queue, {
    startFrame: 0, sampleRate: 8000, playbackRate: 1,
    blockFrames: 1024, startBufferFrames: 1024,
    lookAheadSeconds: 0.1, minimumLeadSeconds: 0.05
  });
  context.currentTime = 10.7;
  await scheduler.pump();
  assert.equal(warps.length, 1);
  assert.equal(warps[0].toFrame, 4096);
  assert.equal(scheduler.nextFrame, 5120);
  assert.equal(scheduler.playbackRate, 1);
  assert.equal(context.sources.at(-1).startAt, 10.75);
  scheduler.stop();
});

test("foreground browsers detect output changes when Bluetooth devicechange events are missing", () => {
  assert.match(outputSource, /function getOutputDeviceSnapshotSignature\(outputs\)/);
  assert.match(outputSource, /async function checkOutputDeviceSnapshot\(reason = "poll"\)/);
  assert.match(outputSource, /if \(document\.visibilityState !== "visible"/);
  assert.match(outputSource, /setInterval\(\(\) => \{ void checkOutputDeviceSnapshot\("poll"\); \}, 2000\)/);
  assert.match(outputSource, /visibilitychange[\s\S]*?checkOutputDeviceSnapshot\("visible"\)/);
  assert.match(outputSource, /lastOutputDeviceSnapshotSignature = signature[\s\S]*?dispatchEvent\(new Event\("devicechange"\)\)/);
  assert.match(outputSource, /lastOutputDeviceSnapshotSignature = getOutputDeviceSnapshotSignature\(outputs\)/);
  const snapshotSource = outputSource.slice(
    outputSource.indexOf("async function checkOutputDeviceSnapshot"),
    outputSource.indexOf('if (navigator.mediaDevices?.addEventListener', outputSource.indexOf("async function checkOutputDeviceSnapshot"))
  );
  assert.doesNotMatch(snapshotSource, /\.play\s*\(|setPlaybackIntent\(true\)/);
});

test("file import warns against cumulative saved media and recovers after an interrupted import", () => {
  assert.match(storageSource, /function getTrackStorageSummaryFromDB\(\)[\s\S]*?openCursor\(\)[\s\S]*?track\.blob\?\.size[\s\S]*?track\.coverBlob\?\.size/);
  assert.match(librarySource, /getTrackStorageSummaryFromDB\(\)/);
  assert.match(librarySource, /storedMediaBytes \+ directMediaBytes/);
  assert.match(librarySource, /projectedLibraryMediaBytes = storedMediaBytes \+ directMediaBytes \+ extractedBytes \+ zipExpandedBytes/);
  assert.match(librarySource, /FILE_IMPORT_RECOVERY_KEY[\s\S]*?localStorage\.setItem\(FILE_IMPORT_RECOVERY_KEY[\s\S]*?await loadFilesInternal\(files\)[\s\S]*?finally[\s\S]*?fileImportInProgress = false/);
  assert.match(librarySource, /前回のファイル読み込みは途中で終了しました/);
  assert.match(librarySource, /cleanupImportProgress[\s\S]*?progressResizeObserver\?\.disconnect\(\)[\s\S]*?removeEventListener\("resize", syncProgressPosition\)/);
});


test("settings search control fills remaining width in horizontal mobile layout", () => {
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  const mobileSearchRule = styleSource.match(/\.settingsTitleRow \.settingsSearchControl\s*\{([^}]*)\}/g)?.find(rule => rule.includes("max-width: none")) || "";
  assert.match(mobileSearchRule, /flex:\s*1 1 0/);
  assert.match(mobileSearchRule, /min-width:\s*0/);
  assert.match(mobileSearchRule, /max-width:\s*none/);
});


test("settings search input fills the control on narrow screens", () => {
  const styleSource = fs.readFileSync(path.join(root, "style.css"), "utf8");
  const narrowRule = styleSource.match(/@media \(max-width: 420px\) \{([\s\S]*?)\n\}/g)?.at(-1) || "";
  assert.match(narrowRule, /\.settingsTitleRow #settingsSearch\s*\{\s*width:\s*100%/);
});


test("published code updates are applied through an explicit state-preserving update action", () => {
  assert.match(controllerSource, /checkPublishedBuild\(\)/);
  assert.match(controllerSource, /cache:\s*"no-store"/);
  assert.match(controllerSource, /appApplyUpdateButton\.addEventListener\("click", applyPublishedUpdate\)/);
  assert.match(controllerSource, /preparePublishedServiceWorker\(publishedBuild\)/);
  assert.match(controllerSource, /window\.__musicPlayerCreateUpdateSnapshot\(\)/);
  assert.match(controllerSource, /location\.reload\(\)/);
  assert.match(indexSource, /id="appApplyUpdateButton"/);
  assert.match(indexSource, /window\.__musicPlayerBuildCommitId = BUILD_COMMIT_ID/);
  assert.match(serviceWorkerSource, /MP_GET_CACHE_VERSION/);
  assert.match(uiSource, /window\.__musicPlayerCreateUpdateSnapshot = \(\) =>/);
  assert.match(uiSource, /settingsDetailId:/);
  assert.match(uiSource, /settingsSidebarScrollTop:/);
  assert.match(uiSource, /await restoreInPageUpdateSnapshot\(\)/);
  assert.match(librarySource, /mp_in_page_update_restore_v1/);
  assert.match(librarySource, /updatePosition !== null/);
  assert.match(librarySource, /!options\.skipCrossfade/);
  assert.match(librarySource, /requestedStartPosition/);
  assert.match(librarySource, /async function startNewSong\(song, pushHistory, requestId, options = \{\}\)/);
  assert.match(uiSource, /await playSong\(state\.currentSong, false/);
});

test("ordinary page startup does not create an in-page update snapshot", () => {
  assert.match(controllerSource, /UPDATE_RESTORE_KEY/);
  assert.match(controllerSource, /window\.__musicPlayerCreateUpdateSnapshot\(\)/);
  assert.doesNotMatch(controllerSource, /window\.__musicPlayerCreateUpdateSnapshot\(\);\s*\/\/ ordinary reload/);
  assert.match(uiSource, /sessionStorage\.removeItem\(IN_PAGE_UPDATE_RESTORE_KEY\)/);
});


test("published updates refresh cached app-shell files even when the cache name is unchanged", () => {
  assert.match(controllerSource, /function refreshWorkerAppShell/);
  assert.match(controllerSource, /await refreshWorkerAppShell\(activeWorker, expectedCacheName\)/);
  assert.match(serviceWorkerSource, /MP_REFRESH_APP_SHELL/);
  assert.match(serviceWorkerSource, /cache:\s*"reload"/);
  assert.match(serviceWorkerSource, /cache\.put\(path, response\)/);
  assert.match(serviceWorkerSource, /event\.waitUntil\(refreshPromise\)/);
});
