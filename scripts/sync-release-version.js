// Run with: node scripts/sync-release-version.js
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

function read(file) {
  return fs.readFileSync(path.join(root, file), "utf8");
}

function write(file, content) {
  fs.writeFileSync(path.join(root, file), content);
}

const indexPath = "index.html";
const indexSource = read(indexPath);
const appVersionMatch = indexSource.match(/const APP_VERSION = "(v[^"]+)";/);
const revisionMatch = indexSource.match(/const BUILD_REVISION = (\d+);/);
if (!appVersionMatch || !revisionMatch) {
  throw new Error("index.html must declare APP_VERSION and BUILD_REVISION");
}

const appVersion = appVersionMatch[1];
const revision = Number(revisionMatch[1]);
const versionRevisionMatch = appVersion.match(/^v\d+\.\d+\.(\d+)$/);
if (!versionRevisionMatch || Number(versionRevisionMatch[1]) !== revision) {
  throw new Error(`APP_VERSION (${appVersion}) and BUILD_REVISION (${revision}) must have the same numeric suffix`);
}
const numericVersion = appVersion.replace(/^v/, "");
const releaseTag = `${numericVersion}-r${revision}`;
const shortVersion = numericVersion.split(".").slice(0, 2).join(".");

const replacements = {
  "index.html": [
    [/<title>Music Player v[^<]+<\/title>/, `<title>Music Player ${appVersion}</title>`],
    [/style\.css\?v=[^"]+/g, `style.css?v=${releaseTag}`],
    [/js\/1\. ctrl\.js\?v=[^"]+/g, `js/1. ctrl.js?v=${releaseTag}`]
  ],
  "manifest.json": [
    [/"name": "Music Player v[^"]+"/, `"name": "Music Player ${appVersion}"`],
    [/"short_name": "[^"]+"/, `"short_name": "Music Player v${shortVersion}"`]
  ],
  "sw.js": [
    [/Service Worker loader v?[^ \n]+/, `Service Worker loader v${releaseTag}`],
    [/js\/13\. sw\.js\?v=[^"]+/, `js/13. sw.js?v=${releaseTag}`]
  ],
  "js/1. ctrl.js": [
    [/v\d+\.\d+\.\d+-r\d+/g, `v${releaseTag}`],
    [/\?v=[^'"]+/g, `?v=${releaseTag}`],
    [/\.\/sw\.js\?v=[^']+/, `./sw.js?v=${releaseTag}`]
  ],
  "js/7. audio.js": [
    [/const BUILD_REVISION = \d+;/, `const BUILD_REVISION = ${revision};`],
    [/js\/8\. pitch-worklet\.js\?v=[^"]+/, `js/8. pitch-worklet.js?v=${releaseTag}`],
    [/js\/14\. true-peak-worklet\.js\?v=[^"]+/, `js/14. true-peak-worklet.js?v=${releaseTag}`]
  ],
  "js/9. buffered-playback-engine.js": [
    [/js\/10\. pcm-processing-worker\.js\?v=[^"]+/g, `js/10. pcm-processing-worker.js?v=${releaseTag}`]
  ],
  "js/11. audio-output.js": [
    [/js\/12\. speaker-delay-worklet\.js\?v=[^"]+/, `js/12. speaker-delay-worklet.js?v=${releaseTag}`]
  ],
  "js/13. sw.js": [
    [/music-player-app-v?[^"]+/, `music-player-app-v${releaseTag}`]
  ]
};

for (const [file, fileReplacements] of Object.entries(replacements)) {
  let source = read(file);
  for (const [pattern, replacement] of fileReplacements) {
    source = source.replace(pattern, replacement);
  }
  write(file, source);
}

if (process.argv.includes("--check")) {
  // Check mode is intentionally the same as synchronization; CI can run this
  // and then verify the working tree remains unchanged.
  console.log(`Release metadata synchronized: ${appVersion}, revision ${revision}`);
}
