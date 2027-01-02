// ctrl.js
(() => {
  const UPDATE_RESTORE_KEY = "mp_in_page_update_restore_v1";
  const UPDATE_APPLYING_KEY = "mp_in_page_update_applying_v1";
  const CURRENT_BUILD_ID = String(window.__musicPlayerBuildCommitId || "");
  const CURRENT_BUILD_VERSION = String(window.__musicPlayerBuildVersion || "");
  const CURRENT_BUILD_REVISION = Number(window.__musicPlayerBuildRevision) || 0;
  const base = new URL('.', document.currentScript?.src || 'js/1.%20ctrl.js');
  const serviceWorkerRegistrationPromise = 'serviceWorker' in navigator
    ? navigator.serviceWorker.register('./sw.js?v=7.7.21-r21', { updateViaCache: 'none' }).catch(err => {
        console.error('Service Worker registration failed:', err);
        window.__musicPlayerReportError?.('SW', 'registration', err);
        return null;
      })
    : Promise.resolve(null);

  const appUpdateNotice = document.getElementById("appUpdateNotice");
  const appApplyUpdateButton = document.getElementById("appApplyUpdateButton");
  const appUpdateVersion = document.getElementById("appUpdateVersion");
  let publishedBuild = null;
  let updateCheckRunning = false;
  let updateApplyRunning = false;

  if (sessionStorage.getItem(UPDATE_APPLYING_KEY) === "1") {
    const loadingText = document.getElementById("appLoadingText");
    if (loadingText) loadingText.textContent = "最新版を反映しています...";
  }

  function showPublishedUpdate(build) {
    publishedBuild = build;
    if (appUpdateVersion) appUpdateVersion.textContent = build.version + " / BR" + build.revision;
    if (appUpdateNotice) appUpdateNotice.hidden = false;
  }

  async function checkPublishedBuild() {
    if (updateCheckRunning || !CURRENT_BUILD_ID) return;
    updateCheckRunning = true;
    try {
      const checkUrl = new URL("./index.html", base);
      checkUrl.searchParams.set("mp-update-check", String(Date.now()));
      const response = await fetch(checkUrl.href, { cache: "no-store", credentials: "same-origin" });
      if (!response.ok) throw new Error("公開バージョンの確認に失敗しました: " + response.status);
      const html = await response.text();
      const buildId = html.match(/const BUILD_COMMIT_ID = ["']([^"']+)["']/)?.[1] || "";
      const version = html.match(/const APP_VERSION = ["']([^"']+)["']/)?.[1] || "";
      const revision = Number(html.match(/const BUILD_REVISION = (\d+)/)?.[1]) || 0;
      if (buildId && buildId !== CURRENT_BUILD_ID && version && revision > 0) {
        showPublishedUpdate({ buildId, version, revision });
      }
    } catch (error) {
      console.warn("Music Player published update check failed:", error);
    } finally {
      updateCheckRunning = false;
    }
  }

  function waitForWorkerActivation(worker, timeoutMs = 30000) {
    if (!worker) return Promise.reject(new Error("更新Service Workerが見つかりません"));
    if (worker.state === "activated") return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error("最新版の準備がタイムアウトしました")), timeoutMs);
      const onStateChange = () => {
        if (worker.state === "activated") finish();
        else if (worker.state === "redundant") finish(new Error("最新版のService Workerを有効化できませんでした"));
      };
      const finish = error => {
        clearTimeout(timer);
        worker.removeEventListener("statechange", onStateChange);
        if (error) reject(error); else resolve();
      };
      worker.addEventListener("statechange", onStateChange);
      onStateChange();
    });
  }

  function getWorkerCacheName(worker, timeoutMs = 4000) {
    if (!worker || typeof MessageChannel !== "function") return Promise.resolve("");
    return new Promise(resolve => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => { channel.port1.close(); resolve(""); }, timeoutMs);
      channel.port1.onmessage = event => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(String(event.data?.cacheName || ""));
      };
      try { worker.postMessage({ type: "MP_GET_CACHE_VERSION" }, [channel.port2]); }
      catch { clearTimeout(timer); channel.port1.close(); resolve(""); }
    });
  }

  function refreshWorkerAppShell(worker, expectedCacheName, timeoutMs = 45000) {
    if (!worker || typeof MessageChannel !== "function") {
      return Promise.reject(new Error("公開ファイルを再取得するための通信機能を利用できません"));
    }
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      let settled = false;
      const finish = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        channel.port1.close();
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(
        () => finish(new Error("公開ファイルの再取得がタイムアウトしました")),
        timeoutMs
      );
      channel.port1.onmessage = event => {
        const result = event.data || {};
        if (result.success && result.cacheName === expectedCacheName) finish();
        else finish(new Error(result.message || "公開ファイルの再取得を確認できませんでした"));
      };
      try {
        worker.postMessage({ type: "MP_REFRESH_APP_SHELL" }, [channel.port2]);
      } catch (error) {
        channel.port2.close();
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async function preparePublishedServiceWorker(build) {
    const registration = await serviceWorkerRegistrationPromise;
    if (!registration) throw new Error("Service Workerを利用できないため、更新を安全に適用できません");
    const expectedCacheName = "music-player-app-v" + build.version + "-r" + build.revision;
    let activeCacheName = await getWorkerCacheName(registration.active);
    if (activeCacheName !== expectedCacheName) {
      let updateFoundResolve;
      const updateFound = new Promise(resolve => { updateFoundResolve = resolve; });
      const onUpdateFound = () => updateFoundResolve(registration.installing);
      registration.addEventListener("updatefound", onUpdateFound, { once: true });
      await registration.update();
      let worker = registration.installing || registration.waiting;
      if (!worker) worker = await Promise.race([updateFound, new Promise(resolve => setTimeout(() => resolve(null), 8000))]);
      if (worker) await waitForWorkerActivation(worker);
      activeCacheName = await getWorkerCacheName(registration.active, 5000);
      if (activeCacheName !== expectedCacheName) {
        throw new Error("最新版のキャッシュを確認できませんでした。時間をおいて再度お試しください");
      }
    }
    const activeWorker = registration.active;
    if (navigator.serviceWorker.controller && activeWorker && navigator.serviceWorker.controller !== activeWorker) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error("最新版への切り替えを確認できませんでした")), 10000);
        const onControllerChange = () => {
          if (navigator.serviceWorker.controller === activeWorker) finish();
        };
        const finish = error => {
          clearTimeout(timer);
          navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
          if (error) reject(error); else resolve();
        };
        navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
        onControllerChange();
      });
    }
    await refreshWorkerAppShell(activeWorker, expectedCacheName);
  }

  async function applyPublishedUpdate() {
    if (updateApplyRunning || !publishedBuild) return;
    updateApplyRunning = true;
    if (appApplyUpdateButton) {
      appApplyUpdateButton.disabled = true;
      appApplyUpdateButton.textContent = "更新準備中...";
    }
    let loadingScreen = document.getElementById("appLoadingScreen");
    let createdUpdateLoadingScreen = false;
    if (!loadingScreen) {
      loadingScreen = document.createElement("div");
      loadingScreen.className = "appLoadingScreen";
      loadingScreen.id = "appLoadingScreen";
      loadingScreen.setAttribute("aria-live", "polite");
      loadingScreen.innerHTML = '<div class="appLoadingInner"><div class="appLoadingTitle">Music Player</div><div class="appLoadingText" id="appLoadingText">最新版を準備しています...</div></div><div class="appLoadingProgressArea"><div class="appLoadingProgressTrack" aria-hidden="true"><div class="appLoadingProgressFill" id="appLoadingProgressFill"></div></div><div class="appLoadingPercent" id="appLoadingPercent">0%</div></div>';
      document.body.appendChild(loadingScreen);
      createdUpdateLoadingScreen = true;
    }
    const loadingText = document.getElementById("appLoadingText");
    const loadingFill = document.getElementById("appLoadingProgressFill");
    const loadingPercent = document.getElementById("appLoadingPercent");
    loadingScreen.style.display = "flex";
    document.body.classList.add("app-loading");
    if (loadingText) loadingText.textContent = "最新版を準備しています...";
    if (loadingFill) loadingFill.style.width = "15%";
    if (loadingPercent) loadingPercent.textContent = "15%";
    try {
      await preparePublishedServiceWorker(publishedBuild);
      if (loadingText) loadingText.textContent = "再生位置と画面を保存しています...";
      if (loadingFill) loadingFill.style.width = "85%";
      if (loadingPercent) loadingPercent.textContent = "85%";
      if (typeof window.__musicPlayerCreateUpdateSnapshot !== "function" || !window.__musicPlayerCreateUpdateSnapshot()) {
        throw new Error("再生状態と画面状態を保存できなかったため、更新を中止しました");
      }
      sessionStorage.setItem(UPDATE_APPLYING_KEY, "1");
      if (loadingText) loadingText.textContent = "最新版を読み込んでいます...";
      if (loadingFill) loadingFill.style.width = "100%";
      if (loadingPercent) loadingPercent.textContent = "100%";
      location.reload();
    } catch (error) {
      console.error("Music Player update apply failed:", error);
      window.__musicPlayerReportError?.("UPDATE", "apply", error);
      sessionStorage.removeItem(UPDATE_APPLYING_KEY);
      sessionStorage.removeItem(UPDATE_RESTORE_KEY);
      document.body.classList.remove("app-loading");
      if (createdUpdateLoadingScreen) loadingScreen.remove();
      else if (loadingScreen) loadingScreen.style.display = "";
      if (appApplyUpdateButton) {
        appApplyUpdateButton.disabled = false;
        appApplyUpdateButton.textContent = "最新版を反映";
      }
      if (typeof window.__musicPlayerToast === "function") window.__musicPlayerToast("更新できませんでした: " + String(error?.message || error));
      else alert("更新できませんでした: " + String(error?.message || error));
    } finally {
      updateApplyRunning = false;
    }
  }

  if (appApplyUpdateButton) appApplyUpdateButton.addEventListener("click", applyPublishedUpdate);
  void checkPublishedBuild();
  setInterval(() => {
    if (document.visibilityState === "visible") void checkPublishedBuild();
  }, 60000);

  if (navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      // The update button is driven by the published build ID, not by a controller change alone.
      void checkPublishedBuild();
    });
  }
  const files = [
    '3. storage.js?v=7.7.21-r21',
    '2. state.js?v=7.7.21-r21',
    '7. audio.js?v=7.7.21-r21',
    '11. audio-output.js?v=7.7.21-r21',
    '9. buffered-playback-engine.js?v=7.7.21-r21',
    '4. library.js?v=7.7.21-r21',
    '6. ui.js?v=7.7.21-r21',
    '5. youtube.js?v=7.7.21-r21'
  ];

  const LOAD_TIMEOUT_MS = 20000;
  const LOAD_RETRY_COUNT = 1;
  const startupFileProgress = new Map(files.map(file => [file, 0]));
  let startupDisplayedProgress = 0;
  let startupTargetProgress = 0;
  let startupScriptsLoaded = false;

  // 実際の取得進捗を直接表示し、背景タブでのタイマー間引きに依存しない。
  function updateStartupProgress(percent, message, immediate = false) {
    startupTargetProgress = Math.max(0, Math.min(100, Math.round(percent)));
    startupDisplayedProgress = startupTargetProgress;
    const fill = document.getElementById("appLoadingProgressFill");
    const percentText = document.getElementById("appLoadingPercent");
    const messageText = document.getElementById("appLoadingText");
    if (messageText && message) messageText.textContent = message;
    if (fill) fill.style.width = startupDisplayedProgress + "%";
    if (percentText) percentText.textContent = startupDisplayedProgress + "%";
  }

  function updateScriptFetchProgress() {
    const total = Array.from(startupFileProgress.values()).reduce((sum, value) => sum + value, 0);
    updateStartupProgress(Math.floor((total / files.length) * 20), "JavaScriptを読み込んでいます...");
  }

  window.__musicPlayerUpdateStartupProgress = updateStartupProgress;
  updateStartupProgress(0, "JavaScriptを読み込んでいます...");

  async function readScriptResponse(response, file) {
    const contentLength = Number(response.headers.get("content-length"));
    if (!response.body?.getReader || !Number.isFinite(contentLength) || contentLength <= 0) {
      const text = await response.text();
      startupFileProgress.set(file, 1);
      updateScriptFetchProgress();
      return text;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      chunks.push(result.value);
      received += result.value.byteLength;
      startupFileProgress.set(file, Math.min(0.999, received / contentLength));
      updateScriptFetchProgress();
    }
    startupFileProgress.set(file, 1);
    updateScriptFetchProgress();
    return new Blob(chunks).text();
  }

  function loadScriptPart(file, attempt = 0) {
    startupFileProgress.set(file, 0);
    updateScriptFetchProgress();
    const url = new URL(file, base).href;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOAD_TIMEOUT_MS);

    // Use only this release's pre-cached shell; avoid revalidating every script on warm starts.
    const getResponse = async () => {
      try {
        if ('caches' in window) {
          const cache = await caches.open('music-player-app-v7.7.21-r21');
          const cached = await cache.match(url) || await cache.match(url, { ignoreSearch: true });
          if (cached) return cached;
        }
      } catch (error) {
        console.warn('Music Player startup cache unavailable:', error);
      }
      return fetch(url, { cache: 'no-cache', signal: controller.signal });
    };
    return getResponse()
      .then(response => {
        if (!response.ok) throw new Error(`Failed to load ${file}: ${response.status}`);
        return readScriptResponse(response, file);
      })
      .catch(async error => {
        clearTimeout(timer);
        if (attempt < LOAD_RETRY_COUNT) {
          console.warn(`Music Player JS retry: ${file} (${attempt + 1}/${LOAD_RETRY_COUNT})`, error);
          await new Promise(resolve => setTimeout(resolve, 500));
          return loadScriptPart(file, attempt + 1);
        }
        const cached = await caches.open('music-player-app-v7.7.21-r21').then(cache => cache.match(url, { ignoreSearch: true }));
        if (!cached) throw error;
        console.warn(`Music Player JS cache fallback: ${file}`);
        const text = await cached.text();
        startupFileProgress.set(file, 1);
        updateScriptFetchProgress();
        return text;
      })
      .finally(() => clearTimeout(timer));
  }

  async function loadScriptPartsWithLimitedConcurrency() {
    const parts = new Array(files.length);
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < files.length) {
        const index = nextIndex++;
        parts[index] = await loadScriptPart(files[index]);
      }
    };
    // 同時取得数を3本に抑え、低メモリ端末での一時バッファ負荷を軽減する。
    await Promise.all(Array.from({ length: Math.min(3, files.length) }, () => worker()));
    return parts;
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !startupScriptsLoaded) updateScriptFetchProgress();
  });
  window.addEventListener("pageshow", () => {
    if (!startupScriptsLoaded) updateScriptFetchProgress();
  });

  loadScriptPartsWithLimitedConcurrency()
    .then(parts => {
      startupScriptsLoaded = true;
      updateStartupProgress(20, "操作画面を準備しています...");
      const original = `(() => {
${parts.join('\n')}})();`;
      const blob = new Blob([original], { type: 'text/javascript' });
      const url = URL.createObjectURL(blob);
      const script = document.createElement('script');
      let settled = false;

      const cleanup = () => {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
      };

      script.onload = cleanup;
      script.onerror = () => {
        cleanup();
        console.error('Music Player JS execution failed');
        window.__musicPlayerReportError?.('BOOT', 'combined-script-execution', new Error('結合JavaScriptの実行に失敗しました'));
        document.body.classList.remove('app-loading');
        document.getElementById('appLoadingScreen')?.remove();
      };
      script.src = url;
      document.head.appendChild(script);
    })
    .catch(err => {
      console.error('Music Player JS load error:', err);
      window.__musicPlayerReportError?.('BOOT', 'script-load', err);
      document.body.classList.remove('app-loading');
      document.getElementById('appLoadingScreen')?.remove();
    });
})();
/* Settings sliders: distinguish scrolling from deliberate adjustment on touch. */
(() => {
  let gesture = null;
  const scrollParent = el => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p;
    }
    return document.scrollingElement;
  };
  const setValue = (g, x, y) => {
    const r = g.el.getBoundingClientRect();
    const fraction = g.vertical ? (r.bottom - y) / r.height : (x - r.left) / r.width;
    const min = Number(g.el.min || 0), max = Number(g.el.max || 100);
    const step = Number(g.el.step) || 1;
    const n = Math.max(min, Math.min(max, min + Math.round((fraction * (max - min)) / step) * step));
    if (Number(g.el.value) !== n) {
      g.el.value = String(n);
      g.el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  };
  document.addEventListener('touchstart', e => {
    const el = e.target.closest?.('.settingsContent input[type="range"]');
    if (!el || el.disabled || e.touches.length !== 1) return;
    const t = e.touches[0], r = el.getBoundingClientRect();
    const vertical = getComputedStyle(el).writingMode.startsWith('vertical');
    const min = Number(el.min || 0), max = Number(el.max || 100);
    const thumbY = r.bottom - (Number(el.value) - min) / (max - min || 1) * r.height;
    gesture = { el, vertical, x: t.clientX, y: t.clientY, lastY: t.clientY, mode: '', scroll: scrollParent(el), time: Date.now(), thumb: Math.abs(t.clientY - thumbY) < 20 };
    e.preventDefault();
  }, { capture: true, passive: false });
  document.addEventListener('touchmove', e => {
    const g = gesture;
    if (!g || e.touches.length !== 1) return;
    e.preventDefault();
    const t = e.touches[0], dx = t.clientX - g.x, dy = t.clientY - g.y;
    if (!g.mode && Math.max(Math.abs(dx), Math.abs(dy)) >= 8) {
      g.mode = g.vertical ? (g.thumb && Date.now() - g.time >= 250 ? 'adjust' : 'scroll') : (Math.abs(dx) > Math.abs(dy) ? 'adjust' : 'scroll');
    }
    if (g.mode === 'scroll' && g.scroll) g.scroll.scrollTop += g.lastY - t.clientY;
    if (g.mode === 'adjust') setValue(g, t.clientX, t.clientY);
    g.lastY = t.clientY;
  }, { capture: true, passive: false });
  document.addEventListener('touchend', e => {
    const g = gesture;
    if (!g) return;
    e.preventDefault();
    if (!g.mode && !g.vertical) {
      const t = e.changedTouches[0];
      if (t) setValue(g, t.clientX, t.clientY);
      g.mode = 'adjust';
    }
    if (g.mode === 'adjust') g.el.dispatchEvent(new Event('change', { bubbles: true }));
    gesture = null;
  }, { capture: true, passive: false });
  document.addEventListener('touchcancel', () => { gesture = null; }, true);
})();
