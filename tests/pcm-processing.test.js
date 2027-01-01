  assert.doesNotMatch(controllerSource, /window\.__musicPlayerCreateUpdateSnapshot\(\);\s*\/\/ ordinary reload/);
  assert.match(uiSource, /sessionStorage\.removeItem\(IN_PAGE_UPDATE_RESTORE_KEY\)/);
});


test("published updates refresh cached app-shell files even when the cache name is unchanged", () => {
  assert.match(controllerSource, /async function refreshWorkerAppShell/);
  assert.match(controllerSource, /await refreshWorkerAppShell\(activeWorker, expectedCacheName\)/);
  assert.match(serviceWorkerSource, /MP_REFRESH_APP_SHELL/);
  assert.match(serviceWorkerSource, /cache:\\s*"reload"/);
  assert.match(serviceWorkerSource, /cache\\.put\\(path, response\\)/);
  assert.match(serviceWorkerSource, /event\\.waitUntil\\(refreshPromise\\)/);
});