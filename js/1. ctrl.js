// ctrl.js
(() => {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js?v=7.7.12-r12', { updateViaCache: 'none' }).catch(err => { console.error('Service Worker registration failed:', err); window.__musicPlayerReportError?.('SW', 'registration', err); });
  }

  const base = new URL('.', document.currentScript?.src || 'js/1.%20ctrl.js');
  const files = [
    '3. storage.js?v=7.7.12-r12',
    '2. state.js?v=7.7.12-r12',
    '7. audio.js?v=7.7.12-r12',
    '11. audio-output.js?v=7.7.12-r12',
    '9. buffered-playback-engine.js?v=7.7.12-r12',
    '4. library.js?v=7.7.12-r12',
    '6. ui.js?v=7.7.12-r12',
    '5. youtube.js?v=7.7.12-r12'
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
          const cache = await caches.open('music-player-app-v7.7.12-r12');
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
        const cached = await caches.open('music-player-app-v7.7.12-r12').then(cache => cache.match(url, { ignoreSearch: true }));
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
