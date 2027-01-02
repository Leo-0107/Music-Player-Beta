  const PITCH_WORKLET_PROTOCOL_VERSION = 1;

  const titleObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      const container = entry.target;
      container._isIntersecting = entry.isIntersecting;
      const textEl = container.querySelector(".scroll-text");
      if (textEl && textEl.classList.contains("scrolling")) {
        if (entry.isIntersecting && document.visibilityState === "visible") {
          textEl.style.animationPlayState = "running";
        } else {
          textEl.style.animationPlayState = "paused";
        }
      }
    });
  }, { threshold: 0.1 });

  document.querySelectorAll(".scroll-container").forEach(c => titleObserver.observe(c));

  let waveSmoothData = null;
  let waveTimeData = null;
  let waveTimeFloatData = null;
  let waveTimeTargetData = null;
  const WAVE_TIME_UPDATE_INTERVAL = 0.1;
  const WAVE_TIME_SMOOTHING = 0.24;
  let waveTimeDisplayElapsed = 0;
  let waveBandBaseline = null;
  let leftDisplayLevel = 0;
  let rightDisplayLevel = 0;
  let waveDecayActive = false;
  let disconnectedOutputDeviceIds = new Set();
  // OS既定出力IDは js/11. audio-output.js 側で一元管理する。
  let knownPhysicalOutputDeviceIds = new Set();
  let pendingOutputDeviceRefresh = false;
  let playbackIntent = loadStr(STORAGE.lastPlayback, "") === "playing";
  let backgroundAudioShouldContinue = false;
  let backgroundPlaybackRecovery = false;
  let backgroundPlaybackRecoverySong = null;
  let backgroundPlaybackRecoveryPending = false;
  let backgroundPlaybackRecoveryPendingSong = null;
  const truePeakLimiterStates = new WeakMap();
  const activeTruePeakLimiterStates = new Set();
  const TRUE_PEAK_WORKLET_PROTOCOL_VERSION = 1;

  function loadTruePeakLimiterWorklet(ctx) {
    if (!ctx?.audioWorklet || typeof AudioWorkletNode !== "function") return Promise.resolve(false);
    if (!ctx._musicPlayerTruePeakWorkletPromise) {
      ctx._musicPlayerTruePeakWorkletPromise = ctx.audioWorklet
        .addModule(new URL("js/14. true-peak-worklet.js?v=7.7.23-r23", document.baseURI).href)
        .then(() => true)
        .catch(error => {
          console.warn("Music Player True Peak AudioWorklet unavailable; using compatibility path:", error);
          return false;
        });
    }
    return ctx._musicPlayerTruePeakWorkletPromise;
  }

  function installTruePeakWorklet(state) {
    if (state.worklet || state.ctx !== audioCtx) return !!state.worklet;
    let worklet;
    try {
      worklet = new AudioWorkletNode(state.ctx, "music-player-true-peak-limiter", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: "explicit",
        channelInterpretation: "speakers",
        processorOptions: {
          protocolVersion: TRUE_PEAK_WORKLET_PROTOCOL_VERSION,
          enabled: state.truePeakLimiterEnabled,
          ceiling: state.ceiling
        }
      });
    } catch (error) {
      console.warn("Music Player True Peak AudioWorklet could not be created; using compatibility path:", error);
      return false;
    }

    state.worklet = worklet;
    worklet.port.onmessage = event => {
      if (event.data?.type !== "meter" || !Number.isFinite(Number(event.data.peak))) return;
      truePeakMeterValue = Number(event.data.peak) > 0
        ? 20 * Math.log10(Number(event.data.peak))
        : -120;
      if (++truePeakMeterUpdateCount % 8 === 0 && el.truePeakMeter) {
        const label = truePeakMeterValue <= -120 ? "−∞" : truePeakMeterValue.toFixed(1);
        el.truePeakMeter.textContent = label + " dBTP";
      }
    };
    worklet.addEventListener("processorerror", () => {
      if (state.worklet !== worklet) return;
      for (const source of state.sources) {
        try { source.disconnect(worklet); } catch (error) {}
        try { source.connect(state.fallback); } catch (error) {}
      }
      for (const destination of state.destinations) {
        try { worklet.disconnect(destination); } catch (error) {}
        try { state.fallback.connect(destination); } catch (error) {}
      }
      state.worklet = null;
      console.error("Music Player True Peak AudioWorklet failed; restored compatibility path.");
    }, { once: true });

    worklet.port.postMessage({
      type: "settings",
      enabled: state.truePeakLimiterEnabled,
      ceiling: state.ceiling
    });
    try {
      for (const source of state.sources) {
        try { source.disconnect(state.fallback); } catch (error) {}
        source.connect(worklet);
      }
      for (const destination of state.destinations) {
        try { state.fallback.disconnect(destination); } catch (error) {}
        worklet.connect(destination);
      }
    } catch (error) {
      for (const source of state.sources) {
        try { source.disconnect(worklet); } catch (ignore) {}
        try { source.connect(state.fallback); } catch (ignore) {}
      }
      for (const destination of state.destinations) {
        try { worklet.disconnect(destination); } catch (ignore) {}
        try { state.fallback.connect(destination); } catch (ignore) {}
      }
      state.worklet = null;
      try { worklet.disconnect(); } catch (ignore) {}
      console.warn("Music Player True Peak AudioWorklet routing failed; using compatibility path:", error);
      return false;
    }
    return true;
  }

  function connectTruePeakLimiterInput(source, limiterNode) {
    const state = truePeakLimiterStates.get(limiterNode);
    if (!state) return source.connect(limiterNode);
    state.sources.add(source);
    return source.connect(state.worklet || state.fallback);
  }

  function connectTruePeakLimiterOutput(limiterNode, destination) {
    const state = truePeakLimiterStates.get(limiterNode);
    if (!state) return limiterNode.connect(destination);
    state.destinations.add(destination);
    return (state.worklet || state.fallback).connect(destination);
  }

  function disconnectTruePeakLimiterInput(source, limiterNode) {
    const state = truePeakLimiterStates.get(limiterNode);
    if (!state) return source.disconnect(limiterNode);
    state.sources.delete(source);
    return source.disconnect(state.worklet || state.fallback);
  }

  function disconnectTruePeakLimiterOutput(limiterNode, destination) {
    const state = truePeakLimiterStates.get(limiterNode);
    if (!state) return limiterNode.disconnect(destination);
    state.destinations.delete(destination);
    return (state.worklet || state.fallback).disconnect(destination);
  }

  function waitForTruePeakLimiterWorklets(ctx = audioCtx) {
    return Promise.all(Array.from(activeTruePeakLimiterStates)
      .filter(state => state.ctx === ctx)
      .map(state => state.ready));
  }

  function releaseTruePeakLimiterNode(limiterNode) {
    const state = truePeakLimiterStates.get(limiterNode);
    if (!state) return;
    activeTruePeakLimiterStates.delete(state);
    try { state.worklet?.disconnect(); } catch (error) {}
    try { state.fallback.disconnect(); } catch (error) {}
    state.sources.clear();
    state.destinations.clear();
  }

  function trackTruePeakLimiterNode(ctx, node) {
    const limiterState = {
      ctx,
      fallback: node,
      worklet: null,
      sources: new Set(),
      destinations: new Set(),
      truePeakLimiterEnabled: state.truePeakLimiterEnabled !== false,
      ceiling: Math.pow(10, Math.max(-6, Math.min(-0.1, Number(state.truePeakCeiling) || -1)) / 20),
      ready: null
    };
    truePeakLimiterStates.set(node, limiterState);
    activeTruePeakLimiterStates.add(limiterState);
    limiterState.ready = loadTruePeakLimiterWorklet(ctx).then(loaded =>
      loaded ? installTruePeakWorklet(limiterState) : false
    ).catch(error => {
      console.warn("Music Player True Peak AudioWorklet setup failed; using compatibility path:", error);
      return false;
    });
    return node;
  }

  function setPlaybackIntent(playing) {
    playbackIntent = !!playing;
    if (!playbackIntent) backgroundAudioShouldContinue = false;
    try {
      localStorage.setItem(STORAGE.lastPlayback, playbackIntent ? "playing" : "paused");
    } catch (e) {}
    if ("mediaSession" in navigator) {
      try {
        navigator.mediaSession.playbackState = playbackIntent ? "playing" : "paused";
        window.__musicPlayerMediaSessionDiagnostics = {
          ...(window.__musicPlayerMediaSessionDiagnostics || {}),
          playbackStateSet: true,
          updatedAt: Date.now()
        };
      } catch (error) {
        window.__musicPlayerMediaSessionDiagnostics = {
          ...(window.__musicPlayerMediaSessionDiagnostics || {}),
          playbackStateSet: false,
          playbackStateError: String(error?.name || "MediaSessionError").slice(0, 64),
          updatedAt: Date.now()
        };
      }
    }
  }

  async function recoverBackgroundPlayback(forceRetry = false) {
    // YouTubeはIFrame Playerが再生を担当するため、Audio要素の自動復帰対象から除外する。
    if (state.currentSong?.mediaType === "youtube" || String(state.currentSong?.name || "").startsWith("yt:")) return false;
    if (!playbackIntent || !state.currentSong) return false;
    if (backgroundPlaybackRecovery) {
      // 現在の復旧対象が変わった場合や、曲開始失敗から明示的に再要求された場合は保留する。
      const requestedSong = state.currentSong;
      if (forceRetry || document.visibilityState === "visible" || requestedSong !== backgroundPlaybackRecoverySong) {
        backgroundPlaybackRecoveryPending = true;
        backgroundPlaybackRecoveryPendingSong = requestedSong;
      }
      return false;
    }
    backgroundPlaybackRecovery = true;
    const recoverySong = state.currentSong;
    backgroundPlaybackRecoverySong = recoverySong;
    const recoveryStillWanted = () => playbackIntent && state.currentSong === recoverySong &&
      state.speakerSettings?.outputRoutingBlocked !== true &&
      state.speakerSettings?.bluetoothOutputSafetyBlocked !== true;
    try {
      const outputRefresh = window.__musicPlayerOutputRoutingRefreshPromise;
      if (outputRefresh) await outputRefresh;
      if (!recoveryStillWanted()) return false;
      const initialOutputSafety = window.__musicPlayerInitialOutputSafetyPromise;
      if (initialOutputSafety) await initialOutputSafety;
      if (!recoveryStillWanted()) return false;
      ensureGraph();
      if (mainOutputSinkInitializationPromise) await mainOutputSinkInitializationPromise;
      if (!recoveryStillWanted()) return false;

      if (audio.paused || audioCtx?.state === "suspended" || audioCtx?.state === "interrupted") {
        const verifyOutputSafety = window.__musicPlayerVerifyOutputSafetyBeforePlayback;
        if (typeof verifyOutputSafety !== "function" || !await verifyOutputSafety("background-resume")) return false;
        if (!recoveryStillWanted()) return false;
      }

      // 画面切り替え・スリープ復帰時はAudioContextの状態も即座に戻す。
      await waitForTruePeakLimiterWorklets();
      if (!recoveryStillWanted()) return false;
      if (audioCtx && (audioCtx.state === "suspended" || audioCtx.state === "interrupted")) {
        try { await audioCtx.resume(); } catch (error) { return false; }
        if (!recoveryStillWanted()) return false;
      }
      // A resolved resume() is not sufficient: some browsers keep the context suspended.
      // Freeze the media element too, so notification time cannot advance without audible output.
      if (audioCtx && audioCtx.state !== "running") {
        try { if (!audio.paused) audio.pause(); } catch (pauseError) {}
        try {
          if (navigator.mediaSession) navigator.mediaSession.playbackState = "paused";
        } catch (mediaSessionError) {}
        updateMediaSessionPosition(true);
        return false;
      }

      // The source media element must not advance until the actual main output
      // route (including a MediaStream bridge, when used) is playing.
      if (!recoveryStillWanted()) return false;
      try {
        await ensureMainOutputBridgeReady();
      } catch (bridgeError) {
        if (!recoveryStillWanted()) return false;
        try { if (!audio.paused) audio.pause(); } catch (pauseError) {}
        try {
          if (navigator.mediaSession) navigator.mediaSession.playbackState = "paused";
        } catch (mediaSessionError) {}
        updateMediaSessionPosition(true);
        return false;
      }

      // 復帰時は本体の再生再開を最優先にする。
      if (!recoveryStillWanted()) return false;
      if (audio.paused) {
        try {
          await audio.play();
        } catch (e) {
          return false;
        }
        // play()待機中に無線pause／stopが届いた場合は、その停止を優先する。
        if (!recoveryStillWanted()) {
          audio.pause();
          return false;
        }
      }

      // paused=falseだけでは実際の再生継続を保証しない。
      // foregroundへ戻った後だけ、音源時刻が進むか短時間確認する。
      // hidden中のtimerには依存せず、通常再生中の常時監視も行わない。
      const waitForPlaybackAdvance = async (fromTime, waitMs = 1400) => {
        await new Promise(resolve => setTimeout(resolve, waitMs));
        if (document.visibilityState !== "visible" || state.currentSong !== recoverySong ||
            !playbackIntent || audio.paused || audio.seeking) return null;
        const currentTime = Number(audio.currentTime);
        if (!Number.isFinite(currentTime)) return null;
        return currentTime - fromTime;
      };

      if (document.visibilityState === "visible" && !audio.paused &&
          !audio.seeking && Number(audio.readyState) >= 2) {
        const probeStart = Number(audio.currentTime);
        if (Number.isFinite(probeStart)) {
          const firstAdvance = await waitForPlaybackAdvance(probeStart);
          if (firstAdvance !== null && firstAdvance < 0.12 &&
              Number(audio.readyState) >= 2 && !audio.seeking) {
            // 音源時刻が停止している場合のみ、出力安全確認後に同じ位置から再始動する。
            const verifyOutputSafety = window.__musicPlayerVerifyOutputSafetyBeforePlayback;
            if (typeof verifyOutputSafety !== "function" ||
                !await verifyOutputSafety("stalled-playback-recovery") ||
                !recoveryStillWanted() || document.visibilityState !== "visible") {
              return false;
            }
            try {
              audio.pause();
              // HTMLMediaElementのpause/playは通常currentTimeを保持するため、不要なseekは行わない。
              await audio.play();
            } catch (error) {
              if (recoveryStillWanted()) setPlaybackIntent(false);
              return false;
            }
            if (!recoveryStillWanted()) {
              audio.pause();
              return false;
            }

            const retryStart = Number(audio.currentTime);
            const retryAdvance = Number.isFinite(retryStart)
              ? await waitForPlaybackAdvance(retryStart, 1600)
              : null;
            if (retryAdvance !== null && retryAdvance < 0.12) {
              // 復旧できないのに通知だけplayingを維持しない。
              audio.pause();
              setPlaybackIntent(false);
              return false;
            }
          }
        }
      }

      if (!recoveryStillWanted() || audio.paused) return false;

      // 追加スピーカーの復帰は本体再生を待たせない。
      startOutputBridge?.().catch(() => {});

      if ("mediaSession" in navigator) {
        try { navigator.mediaSession.playbackState = "playing"; } catch (e) {}
      }
      return !audio.paused;
    } finally {
      backgroundPlaybackRecovery = false;
      if (backgroundPlaybackRecoverySong === recoverySong) backgroundPlaybackRecoverySong = null;
      if (backgroundPlaybackRecoveryPending) {
        const pendingSong = backgroundPlaybackRecoveryPendingSong;
        backgroundPlaybackRecoveryPending = false;
        backgroundPlaybackRecoveryPendingSong = null;
        if (playbackIntent && pendingSong && state.currentSong === pendingSong) {
          Promise.resolve().then(() => recoverBackgroundPlayback().catch(() => {}));
        }
      }
    }
  }

  window.__musicPlayerRecoverBackgroundPlayback = recoverBackgroundPlayback;

  audio.addEventListener("play", () => {
    // Recovery中に届いたremote pauseを、遅れて発火したplayイベントで上書きしない。
    if (backgroundPlaybackRecovery && !playbackIntent) {
      audio.pause();
      return;
    }
    backgroundAudioShouldContinue = false;
    setPlaybackIntent(true);
    // Androidのメディア通知が再生開始時にも最新の曲情報を受け取れるよう再同期する。
    try { window.__musicPlayerRefreshMediaSessionMetadata?.(state.currentSong); } catch (error) {}
    try {
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
    } catch (error) {}
  });

  audio.addEventListener("pause", () => {
    // ユーザー操作ではなくバックグラウンド移行で一時停止された場合は、
    // タイマーを挟まず直ちに復帰を試みる。
    if ((playbackIntent || backgroundAudioShouldContinue) && document.visibilityState === "hidden" && !backgroundPlaybackRecovery) {
      if (backgroundAudioShouldContinue && !playbackIntent) setPlaybackIntent(true);
      recoverBackgroundPlayback().catch(() => {});
      return;
    }

    // 一時停止中もAndroidのメディア通知に正確な曲情報と停止位置を保持する。
    try { window.__musicPlayerRefreshMediaSessionMetadata?.(state.currentSong); } catch (error) {}
    updateMediaSessionPosition(true);
  });





  document.addEventListener("visibilitychange", () => {
    document.querySelectorAll(".scroll-container").forEach(container => {
      const textEl = container.querySelector(".scroll-text");
      if (textEl && textEl.classList.contains("scrolling")) {
        if (document.visibilityState === "visible" && container._isIntersecting) {
          textEl.style.animationPlayState = "running";
        } else {
          textEl.style.animationPlayState = "paused";
        }
      }
    });
    if (document.visibilityState === "hidden") {
      savePlaybackMemory?.(true);
      const currentIsYoutube = state.currentSong?.mediaType === "youtube" || String(state.currentSong?.name || "").startsWith("yt:");
      // hiddenへ移る直前に実際に鳴っていた通常曲を記録し、OS側のpauseにも備える。
      backgroundAudioShouldContinue = !currentIsYoutube && !audio.paused;
      if (backgroundAudioShouldContinue && !playbackIntent) setPlaybackIntent(true);
      if (playbackIntent || backgroundAudioShouldContinue) {
        recoverBackgroundPlayback().catch(() => {});
      }
    } else if (document.visibilityState === "visible") {
      if (playbackIntent && !audio.paused) void requestWakeLock();
      const deferredOutputChange = pendingOutputDeviceRefresh;
      pendingOutputDeviceRefresh = false;
      const outputRefresh = window.__musicPlayerRefreshOutputRoutingAfterForeground?.(deferredOutputChange);
      if (playbackIntent || backgroundAudioShouldContinue) {
        Promise.resolve(outputRefresh).then(() => {
          if (backgroundAudioShouldContinue && !playbackIntent) setPlaybackIntent(true);
          recoverBackgroundPlayback().catch(() => {});
        }).catch(() => recoverBackgroundPlayback().catch(() => {}));
      }
    }

    if (document.visibilityState === "visible" && !audio.paused) {
      lastFrameTime = performance.now();
      startWaveAnimation();
    }
  });

  window.addEventListener("pageshow", event => {
    const deferredOutputChange = pendingOutputDeviceRefresh;
    pendingOutputDeviceRefresh = false;
    // Initial page load already initializes the current route; refresh only on
    // BFCache restoration or when a device change was deferred while hidden.
    const outputRefresh = event.persisted || deferredOutputChange
      ? window.__musicPlayerRefreshOutputRoutingAfterForeground?.(event.persisted || deferredOutputChange)
      : Promise.resolve();
    if (playbackIntent || backgroundAudioShouldContinue) {
      Promise.resolve(outputRefresh).then(() => {
        if (backgroundAudioShouldContinue && !playbackIntent) setPlaybackIntent(true);
        recoverBackgroundPlayback().catch(() => {});
      }).catch(() => recoverBackgroundPlayback().catch(() => {}));
    }
  });

  function updateTitleTextAndScroll(element, text) {
    if (!element) return;
    const container = element.closest(".scroll-container");
    element.classList.remove("scrolling");
    element.style.animationPlayState = "paused";
    element.textContent = text;

    // #nowTitleはCSSの固定font-sizeを使用し、JSによる自動縮小・再計測を行わない。
    // 長い曲名は安定したサイズのままmarqueeで表示する。
    requestAnimationFrame(() => {
      if (!container) return;
      const overflow = element.scrollWidth - container.clientWidth;
      if (overflow <= 6) {
        element.style.removeProperty("--scroll-dist");
        return;
      }
      element.style.setProperty("--scroll-dist", `-${overflow + 12}px`);
      element.classList.add("scrolling");
      if (container._isIntersecting && document.visibilityState === "visible") {
        element.style.animationPlayState = "running";
      }
    });
  }

  // 上部曲名の表示領域が変わったときも、同じ曲名を再計測してサイズを合わせる。
  if (el.nowTitle) {
    const nowTitleContainer = el.nowTitle.closest(".scroll-container");
    let nowTitleResizeFrame = 0;
    let lastNowTitleRefitText = null;
    let lastNowTitleRefitWidth = -1;
    const refitNowTitle = () => {
      const currentText = el.nowTitle.textContent || "";
      const currentWidth = nowTitleContainer?.clientWidth || 0;
      // ResizeObserver may fire after child style updates; don't restart marquee if neither input changed.
      if (currentText === lastNowTitleRefitText && currentWidth === lastNowTitleRefitWidth) return;
      lastNowTitleRefitText = currentText;
      lastNowTitleRefitWidth = currentWidth;
      if (nowTitleResizeFrame) cancelAnimationFrame(nowTitleResizeFrame);
      nowTitleResizeFrame = requestAnimationFrame(() => {
        nowTitleResizeFrame = 0;
        updateTitleTextAndScroll(el.nowTitle, currentText);
      });
    };
    if (nowTitleContainer && typeof ResizeObserver !== "undefined") {
      const nowTitleResizeObserver = new ResizeObserver(refitNowTitle);
      nowTitleResizeObserver.observe(nowTitleContainer);
    }
    window.addEventListener("resize", refitNowTitle, { passive: true });
    window.addEventListener("orientationchange", refitNowTitle, { passive: true });
  }


  // 設定のみを端末内に記録。曲・プレイリスト・出力端末情報は含めない。
  const settingsHistoryKey = "mp_settings_change_history_v1";
  const settingsHistoryLabels = {"volume":"音量","pitch":"ピッチ","shuffle":"シャッフル","repeat":"リピート","favOnly":"お気に入りのみ","themeMode":"テーマ","accentColor":"アクセント色","crossfade":"クロスフェード","silenceSkip":"無音スキップ","resumePosition":"再生位置の記憶","dMode":"空間音響","clippingProtection":"クリッピング保護","channelLeft":"左音量","channelRight":"右音量","micMonitorVolume":"マイク音量","micFeedbackStrength":"ハウリング抑制","normalizeTrackVolume":"曲音量の正規化","outputLevelDb":"出力レベル","loudnessCompression":"ラウドネス圧縮","integratedLufsEnabled":"音圧調整","integratedLufsTarget":"目標音圧","truePeakLimiterEnabled":"ピーク制限","truePeakCeiling":"ピーク上限","eqState":"イコライザー","visualizerSettings":"波形表示設定"};
  const readSettingsSnapshot = () => Object.fromEntries(Object.keys(settingsHistoryLabels).map(k => [k, localStorage.getItem(STORAGE[k])]));
  let settingsSnapshot = readSettingsSnapshot();
  function appendSettingsHistory(changes) {
    try {
      let entries = JSON.parse(localStorage.getItem(settingsHistoryKey) || "[]");
      if (!Array.isArray(entries)) entries = [];
      entries.unshift({time: Date.now(), changes});
      localStorage.setItem(settingsHistoryKey, JSON.stringify(entries.slice(0, 100)));
    } catch {}
  }
  function trackSettingsHistory() {
    const next = readSettingsSnapshot(), changes = [];
    for (const k of Object.keys(settingsHistoryLabels)) {
      if (settingsSnapshot[k] !== next[k]) changes.push({name:settingsHistoryLabels[k], before:settingsSnapshot[k], after:next[k]});
    }
    settingsSnapshot = next;
    if (changes.length) appendSettingsHistory(changes);
  }
  const historyPanel = document.getElementById("settingsHistory");
  if (historyPanel) historyPanel.addEventListener("toggle", () => {
    if (!historyPanel.open) return;
    const list = document.getElementById("settingsHistoryList");
    if (!list) return;
    list.replaceChildren();
    let entries = [];
    try { entries = JSON.parse(localStorage.getItem(settingsHistoryKey) || "[]"); } catch {}
    if (!Array.isArray(entries) || !entries.length) { list.textContent = "変更履歴はまだありません。"; return; }
    for (const entry of entries) {
      const item = document.createElement("p");
      const format = v => v == null ? "初期値" : String(v).slice(0, 180);
      item.textContent = new Date(entry.time).toLocaleString("ja-JP") + "  " + entry.changes.map(c =>
        c.name + (c.before === undefined ? "" : " (" + format(c.before) + " → " + format(c.after) + ")")).join(" / ");
      list.appendChild(item);
    }
  });

  function saveState(){
    localStorage.setItem(STORAGE.favorites, JSON.stringify(state.favorites));
    localStorage.setItem(STORAGE.queue, JSON.stringify(state.queue));
    localStorage.setItem(STORAGE.playCounts, JSON.stringify(state.playCounts));
    localStorage.setItem(STORAGE.playHistory, JSON.stringify(state.playHistory));
    localStorage.setItem(STORAGE.playStats, JSON.stringify(state.playStats || {}));
    localStorage.setItem(STORAGE.playbackMonthly, JSON.stringify(state.playbackMonthly || {}));
    localStorage.setItem(STORAGE.playbackDaily, JSON.stringify(state.playbackDaily || {}));
    localStorage.setItem(STORAGE.playbackEvents, JSON.stringify((state.playbackEvents || []).slice(-3000)));
    localStorage.setItem(STORAGE.bookmarks, JSON.stringify(state.bookmarks || {}));
    localStorage.setItem(STORAGE.eqState, JSON.stringify(state.eqState));
    localStorage.setItem(STORAGE.volume, String(currentVolumeTarget));
    localStorage.setItem(STORAGE.pitch, String(state.pitchSemitones));
    localStorage.setItem(STORAGE.shuffle, String(state.shuffle));
    localStorage.setItem(STORAGE.repeat, String(state.repeat));
    localStorage.setItem(STORAGE.favOnly, String(state.favOnly));
    localStorage.setItem(STORAGE.themeMode, state.themeMode);
    localStorage.setItem(STORAGE.customTheme, JSON.stringify(state.customTheme));
    localStorage.setItem(STORAGE.accentColor, state.accentColor || "#35D977");
    localStorage.setItem(STORAGE.playlists, JSON.stringify(state.playlists));
    localStorage.setItem(STORAGE.smartPlaylistRules, JSON.stringify(state.smartPlaylistRules || []));
    localStorage.setItem(STORAGE.playlistOrder, JSON.stringify(state.playlistOrder || []));
    localStorage.setItem(STORAGE.crossfade, String(state.crossfade));
    localStorage.setItem(STORAGE.crossfadeDuration, String(state.crossfadeDurationMs));
    localStorage.setItem(STORAGE.silenceSkip, String(state.silenceSkip));
    localStorage.setItem(STORAGE.silenceSkipThresholdDb, String(state.silenceSkipThresholdDb));
    localStorage.setItem(STORAGE.clippingProtectionStrength, String(state.clippingProtectionStrength));
    localStorage.setItem(STORAGE.resumePosition, String(state.resumePosition === true));
    localStorage.setItem(STORAGE.dMode, state.dMode);
    localStorage.setItem(STORAGE.waveMode, state.waveMode);
    localStorage.setItem(STORAGE.waveParticleCount, String(state.waveParticleCount));
    localStorage.setItem(STORAGE.clippingProtection, String(state.clippingProtection));
    localStorage.setItem(STORAGE.channelLeft, String(currentLeftVolumeTarget));
    localStorage.setItem(STORAGE.channelRight, String(currentRightVolumeTarget));
    localStorage.setItem(STORAGE.micMonitorVolume, String(currentMicMonitorVolumeTarget));
    localStorage.setItem(STORAGE.micFeedbackProtection, "true");
    localStorage.setItem(STORAGE.micFeedbackStrength, String(state.micFeedbackStrength));
    localStorage.setItem(STORAGE.normalizeTrackVolume, String(state.normalizeTrackVolume !== false));
    localStorage.setItem(STORAGE.outputLevelDb, String(state.outputLevelDb));
    localStorage.setItem(STORAGE.loudnessCompression, String(state.loudnessCompression));
    localStorage.setItem(STORAGE.integratedLufsEnabled, String(state.integratedLufsEnabled === true));
    localStorage.setItem(STORAGE.integratedLufsTarget, String(state.integratedLufsTarget));
    localStorage.setItem(STORAGE.truePeakLimiterEnabled, String(state.truePeakLimiterEnabled !== false));
    localStorage.setItem(STORAGE.truePeakCeiling, String(state.truePeakCeiling));
    localStorage.setItem(STORAGE.speakerPairSwap, "false");
    localStorage.setItem(STORAGE.visualizerSettings, JSON.stringify(state.visualizerSettings || {}));
    localStorage.setItem(STORAGE.visualizerModeSettings, JSON.stringify(state.visualizerModeSettings || {}));
    localStorage.setItem(STORAGE.outputRoutes, JSON.stringify(state.outputRoutes || []));
    localStorage.setItem(STORAGE.mainOutputDevice, state.mainOutputDeviceId || "");
    localStorage.setItem(STORAGE.speakerSettings, JSON.stringify(state.speakerSettings || {}));
    localStorage.setItem(STORAGE.playlistSettings, JSON.stringify(state.playlistSettings || {}));
    trackSettingsHistory();
  }

  function outputLevelDbToGain(value) {
    const db = Math.max(-12, Math.min(0, Number(value) || 0));
    return Math.pow(10, db / 20);
  }
  function applyOutputLevelDb(value, persist = true) {
    const parsed = Number(value);
    state.outputLevelDb = Math.max(-12, Math.min(0, Number.isFinite(parsed) ? parsed : 0));
    if (el.outputLevelDb) el.outputLevelDb.value = String(state.outputLevelDb);
    if (el.outputLevelDbText) {
      const db = state.outputLevelDb;
      el.outputLevelDbText.textContent = (db > 0 ? "+" : "") + db.toFixed(1) + " dB";
    }
    if (outputLevelGainNode && audioCtx) outputLevelGainNode.gain.setTargetAtTime(outputLevelDbToGain(state.outputLevelDb), audioCtx.currentTime, 0.08);
    if (persist) saveState();
  }
  function applyLoudnessCompression(value, persist = true) {
    const parsed = Number(value);
    state.loudnessCompression = Math.max(0, Math.min(100, Math.round(Number.isFinite(parsed) ? parsed : 0)));
    const intensity = state.loudnessCompression / 100;
    if (el.loudnessCompression) el.loudnessCompression.value = String(state.loudnessCompression);
    if (el.loudnessCompressionNumber) el.loudnessCompressionNumber.value = String(state.loudnessCompression);
    if (el.loudnessCompressionText) {
      el.loudnessCompressionText.textContent = state.loudnessCompression === 0 ? "OFF" : `${state.loudnessCompression}%`;
    }
    if (audioCtx) {
      const now = audioCtx.currentTime;
      if (loudnessCompressorNode) {
        loudnessCompressorNode.threshold.setTargetAtTime(-24, now, 0.04);
        loudnessCompressorNode.knee.setTargetAtTime(24, now, 0.04);
        loudnessCompressorNode.ratio.setTargetAtTime(1 + intensity * 7, now, 0.04);
        loudnessCompressorNode.attack.setTargetAtTime(0.003, now, 0.04);
        loudnessCompressorNode.release.setTargetAtTime(0.25, now, 0.04);
      }
      if (loudnessMakeupGainNode) {
        const makeupDb = intensity * 6;
        loudnessMakeupGainNode.gain.setTargetAtTime(Math.pow(10, makeupDb / 20), now, 0.08);
      }
    }
    if (persist) saveState();
  }
  function resetTrackLoudnessNormalization() {
    trackLoudnessRms = 0;
    lastTrackLoudnessUpdateAt = 0;
    if (trackLoudnessGainNode && audioCtx) {
      const now = audioCtx.currentTime;
      trackLoudnessGainNode.gain.cancelScheduledValues(now);
      trackLoudnessGainNode.gain.setTargetAtTime(1, now, 0.12);
    }
  }
  function resetIntegratedLufsMeasurement() {
    integratedLufsBlockEnergies = [];
    integratedLufsLastSampleAt = 0;
    integratedLufsLastMediaTime = 0;
    integratedLufsValue = null;
    if (el.integratedLufsMeter) el.integratedLufsMeter.textContent = "測定中...";
  }
  function updateIntegratedLufsMeasurement() {
    if (!integratedLufsAnalyser || !integratedLufsRightAnalyser || !integratedLufsData || !integratedLufsRightData || !audioCtx || audio.paused || !state.currentSong) return;
    const trackKey = String(state.currentSong?.id || state.currentSong?.name || state.currentSong?.title || "");
    if (trackKey && trackKey !== integratedLufsTrackKey) {
      integratedLufsTrackKey = trackKey;
      resetIntegratedLufsMeasurement();
    }
    const mediaTime = Number(audio.currentTime) || 0;
    if (integratedLufsLastMediaTime > mediaTime + 1) resetIntegratedLufsMeasurement();
    integratedLufsLastMediaTime = mediaTime;
    const now = audioCtx.currentTime;
    if (now - integratedLufsLastSampleAt < 0.38) return;
    integratedLufsLastSampleAt = now;
    integratedLufsAnalyser.getFloatTimeDomainData(integratedLufsData);
    integratedLufsRightAnalyser.getFloatTimeDomainData(integratedLufsRightData);
    let energy = 0;
    for (let i = 0; i < integratedLufsData.length; i++) {
      const left = integratedLufsData[i] || 0;
      const right = integratedLufsRightData[i] || 0;
      energy += left * left + right * right;
    }
    energy /= integratedLufsData.length;
    if (!Number.isFinite(energy) || energy <= 1e-12) return;
    const blockLufs = -0.691 + 10 * Math.log10(energy);
    if (blockLufs > -70) integratedLufsBlockEnergies.push(energy);
    if (integratedLufsBlockEnergies.length > 36000) integratedLufsBlockEnergies.splice(0, 1800);
    if (!integratedLufsBlockEnergies.length) return;
    const mean = integratedLufsBlockEnergies.reduce((sum, value) => sum + value, 0) / integratedLufsBlockEnergies.length;
    const relativeGateLufs = -0.691 + 10 * Math.log10(mean) - 10;
    const gateLufs = Math.max(-70, relativeGateLufs);
    let gatedEnergy = 0;
    let gatedCount = 0;
    for (const value of integratedLufsBlockEnergies) {
      if (-0.691 + 10 * Math.log10(value) >= gateLufs) {
        gatedEnergy += value;
        gatedCount++;
      }
    }
    if (!gatedCount || gatedEnergy <= 0) return;
    integratedLufsValue = -0.691 + 10 * Math.log10(gatedEnergy / gatedCount);
    if (el.integratedLufsMeter) el.integratedLufsMeter.textContent = integratedLufsValue.toFixed(1) + " LUFS";
  }
  function updateTrackLoudnessNormalization() {
    updateIntegratedLufsMeasurement();
    if (state.integratedLufsEnabled === true) {
      if (integratedLufsValue !== null && trackLoudnessGainNode && audioCtx) {
        const target = Math.max(-24, Math.min(-8, Number(state.integratedLufsTarget) || -16));
        const correctionDb = Math.max(-12, Math.min(6, target - integratedLufsValue));
        const gain = Math.max(0.25, Math.min(2, Math.pow(10, correctionDb / 20)));
        trackLoudnessGainNode.gain.setTargetAtTime(gain, audioCtx.currentTime, 1.2);
      }
      return;
    }
    if (state.normalizeTrackVolume === false) {
      if (trackLoudnessGainNode && audioCtx && Math.abs(trackLoudnessGainNode.gain.value - 1) > 0.01) resetTrackLoudnessNormalization();
      return;
    }
    if (!trackLoudnessAnalyser || !trackLoudnessData || !trackLoudnessGainNode || !audioCtx || audio.paused || !state.currentSong || Number(audio.currentTime) < 1.5) return;
    const now = audioCtx.currentTime;
    if (now - lastTrackLoudnessUpdateAt < 0.45) return;
    lastTrackLoudnessUpdateAt = now;
    trackLoudnessAnalyser.getFloatTimeDomainData(trackLoudnessData);
    let energy = 0;
    for (let i = 0; i < trackLoudnessData.length; i++) {
      const sample = trackLoudnessData[i] || 0;
      energy += sample * sample;
    }
    const rms = Math.sqrt(energy / trackLoudnessData.length);
    if (!Number.isFinite(rms) || rms < 0.008) return;
    trackLoudnessRms = trackLoudnessRms > 0 ? trackLoudnessRms * 0.82 + rms * 0.18 : rms;
    const canBoost = state.clippingProtection !== false && state.speakerSettings?.multipleOutputEnabled !== true;
    const maxGain = canBoost ? 1.8 : 1;
    const targetGain = Math.max(0.5, Math.min(maxGain, 0.12 / trackLoudnessRms));
    trackLoudnessGainNode.gain.setTargetAtTime(targetGain, now, 1.6);
  }
  function createTruePeakLimiterNode(ctx) {
    if (typeof ctx.createScriptProcessor !== "function") {
      if ((!ctx.audioWorklet || typeof AudioWorkletNode !== "function") && el.truePeakMeter) {
        el.truePeakMeter.textContent = "ブラウザ非対応";
      }
      return trackTruePeakLimiterNode(ctx, ctx.createGain());
    }
    // Larger blocks give the main-thread ScriptProcessor more time to finish on busy devices.
    const mobileOrLowCore = navigator.userAgentData?.mobile === true ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (Number(navigator.hardwareConcurrency) > 0 && Number(navigator.hardwareConcurrency) <= 4);
    const callbackFrames = mobileOrLowCore ? 2048 : 1024;
    const node = ctx.createScriptProcessor(callbackFrames, 2, 2);
    node.channelCount = 2;
    node.channelCountMode = "explicit";
    node.channelInterpretation = "speakers";
    const lookaheadFrames = 128;
    const lookaheadBuffer = [new Float32Array(lookaheadFrames), new Float32Array(lookaheadFrames)];
    let releaseGain = 1;
    node.onaudioprocess = event => {
      const input = event.inputBuffer;
      const output = event.outputBuffer;
      const frames = output.length;
      if (!input.numberOfChannels) {
        for (let channel = 0; channel < output.numberOfChannels; channel++) output.getChannelData(channel).fill(0);
        return;
      }

      // Limiter OFF時は重いoversampling scanとlookahead delayを通さず、
      // 入力をそのまま出力する。低性能端末の不要なmain-thread負荷と遅延を避ける。
      if (state.truePeakLimiterEnabled === false) {
        let samplePeak = 0;
        for (let channel = 0; channel < output.numberOfChannels; channel++) {
          const source = input.getChannelData(Math.min(channel, input.numberOfChannels - 1));
          const destination = output.getChannelData(channel);
          destination.set(source);
          for (let i = 0; i < source.length; i++) samplePeak = Math.max(samplePeak, Math.abs(source[i]));
        }
        truePeakMeterValue = samplePeak > 0 ? 20 * Math.log10(samplePeak) : -120;
        if (++truePeakMeterUpdateCount % 8 === 0 && el.truePeakMeter) {
          el.truePeakMeter.textContent = (truePeakMeterValue <= -120 ? "−∞" : truePeakMeterValue.toFixed(1)) + " dBTP (sample)";
        }
        return;
      }

      let estimatedPeak = 0;
      for (let channel = 0; channel < output.numberOfChannels; channel++) {
        const source = input.getChannelData(Math.min(channel, input.numberOfChannels - 1));
        const ring = lookaheadBuffer[channel];
        const sampleAt = index => index < lookaheadFrames ? ring[index] : (source[index - lookaheadFrames] || 0);
        const scanLength = lookaheadFrames + frames;
        for (let i = 0; i < scanLength; i++) {
          const current = sampleAt(i);
          estimatedPeak = Math.max(estimatedPeak, Math.abs(current));
          if (i + 1 < scanLength) {
            const next = sampleAt(i + 1);
            for (let step = 1; step < 3; step++) {
              const interpolated = current + (next - current) * (step / 4);
              estimatedPeak = Math.max(estimatedPeak, Math.abs(interpolated));
            }
          }
        }
      }
      truePeakMeterValue = estimatedPeak > 0 ? 20 * Math.log10(estimatedPeak) : -120;
      const ceilingDb = Math.max(-6, Math.min(-0.1, Number(state.truePeakCeiling) || -1));
      const ceiling = Math.pow(10, ceilingDb / 20);
      const desiredGain = state.truePeakLimiterEnabled === false || estimatedPeak <= ceiling
        ? 1
        : ceiling / estimatedPeak;
      if (desiredGain < releaseGain) releaseGain = desiredGain;
      else releaseGain += (1 - releaseGain) * (1 - Math.exp(-frames / (ctx.sampleRate * 0.08)));
      const blockGain = state.truePeakLimiterEnabled === false ? 1 : Math.min(releaseGain, desiredGain);
      for (let channel = 0; channel < output.numberOfChannels; channel++) {
        const source = input.getChannelData(Math.min(channel, input.numberOfChannels - 1));
        const ring = lookaheadBuffer[channel];
        const destination = output.getChannelData(channel);
        for (let i = 0; i < frames; i++) {
          const delayed = i < lookaheadFrames ? ring[i] : (source[i - lookaheadFrames] || 0);
          destination[i] = delayed * blockGain;
        }
        for (let i = 0; i < lookaheadFrames; i++) {
          ring[i] = source[Math.max(0, frames - lookaheadFrames) + i] || 0;
        }
      }
      if (++truePeakMeterUpdateCount % 8 === 0 && el.truePeakMeter) {
        el.truePeakMeter.textContent = (truePeakMeterValue <= -120 ? "−∞" : truePeakMeterValue.toFixed(1)) + " dBTP";
      }
    };
    return trackTruePeakLimiterNode(ctx, node);
  }
  function applyIntegratedLufsSettings(persist = true) {
    state.integratedLufsEnabled = !!el.integratedLufsEnabled?.checked;
    state.integratedLufsTarget = Math.max(-24, Math.min(-8, Number(el.integratedLufsTarget?.value) || -16));
    if (el.integratedLufsTarget) el.integratedLufsTarget.value = String(state.integratedLufsTarget);
    if (el.integratedLufsTargetText) el.integratedLufsTargetText.textContent = "−" + Math.abs(state.integratedLufsTarget) + " LUFS";
    if (el.normalizeTrackVolume) el.normalizeTrackVolume.disabled = state.integratedLufsEnabled === true;
    if (state.integratedLufsEnabled) resetTrackLoudnessNormalization();
    if (persist) saveState();
  }
  function applyTruePeakSettings(persist = true) {
    state.truePeakLimiterEnabled = !!el.truePeakLimiterEnabled?.checked;
    state.truePeakCeiling = Math.max(-6, Math.min(-0.1, Number(el.truePeakCeiling?.value) || -1));
    if (el.truePeakCeiling) el.truePeakCeiling.value = String(state.truePeakCeiling);
    if (el.truePeakCeilingText) el.truePeakCeilingText.textContent = "−" + Math.abs(state.truePeakCeiling).toFixed(1) + " dBTP";
    for (const limiter of activeTruePeakLimiterStates) {
      limiter.truePeakLimiterEnabled = state.truePeakLimiterEnabled !== false;
      limiter.ceiling = Math.pow(10, state.truePeakCeiling / 20);
      limiter.worklet?.port.postMessage({
        type: "settings",
        enabled: limiter.truePeakLimiterEnabled,
        ceiling: limiter.ceiling
      });
    }
    if (persist) saveState();
  }
  if (el.integratedLufsEnabled || el.integratedLufsTarget) {
    if (el.integratedLufsEnabled) el.integratedLufsEnabled.checked = state.integratedLufsEnabled === true;
    if (el.integratedLufsTarget) el.integratedLufsTarget.value = String(state.integratedLufsTarget);
    applyIntegratedLufsSettings(false);
    el.integratedLufsEnabled?.addEventListener("change", () => applyIntegratedLufsSettings());
    el.integratedLufsTarget?.addEventListener("input", () => applyIntegratedLufsSettings());
  }
  if (el.truePeakLimiterEnabled || el.truePeakCeiling) {
    if (el.truePeakLimiterEnabled) el.truePeakLimiterEnabled.checked = state.truePeakLimiterEnabled !== false;
    if (el.truePeakCeiling) el.truePeakCeiling.value = String(state.truePeakCeiling);
    applyTruePeakSettings(false);
    el.truePeakLimiterEnabled?.addEventListener("change", () => applyTruePeakSettings());
    el.truePeakCeiling?.addEventListener("input", () => applyTruePeakSettings());
  }

  if (el.outputLevelDb) {
    applyOutputLevelDb(state.outputLevelDb, false);
    el.outputLevelDb.addEventListener("input", () => applyOutputLevelDb(el.outputLevelDb.value));
  }
  if (el.loudnessCompression || el.loudnessCompressionNumber) {
    applyLoudnessCompression(state.loudnessCompression, false);
    el.loudnessCompression?.addEventListener("input", () => applyLoudnessCompression(el.loudnessCompression.value));
    el.loudnessCompressionNumber?.addEventListener("input", () => applyLoudnessCompression(el.loudnessCompressionNumber.value));
    el.loudnessCompressionNumber?.addEventListener("change", () => applyLoudnessCompression(el.loudnessCompressionNumber.value));
  }
  if (el.normalizeTrackVolume) {
    el.normalizeTrackVolume.checked = state.normalizeTrackVolume !== false;
    el.normalizeTrackVolume.addEventListener("change", () => {
      if (state.integratedLufsEnabled === true) {
        el.normalizeTrackVolume.checked = false;
        toast("Integrated LUFS補正中はRMS補正を同時に使えません");
        return;
      }
      state.normalizeTrackVolume = !!el.normalizeTrackVolume.checked;
      resetTrackLoudnessNormalization();
      saveState();
    });
  }

  function setWaveMode() {
    state.waveMode = "2d";
    localStorage.setItem(STORAGE.waveMode, "2d");
    [el.waveModeBtns, el.waveModeSettingsBtns].forEach(group => {
      if (group) group.querySelectorAll("button").forEach(btn =>
        btn.classList.toggle("active", btn.dataset.wave === "2d"));
    });
    if (typeof requestWaveStaticFrame === "function") requestWaveStaticFrame();
  }
  [el.waveModeBtns, el.waveModeSettingsBtns].forEach(group => {
    if (group) group.querySelectorAll("button").forEach(btn =>
      btn.addEventListener("click", setWaveMode));
  });

  function requestWaveVisualDecay() {
    waveDecayActive = true;
    if (!isWaveAnimating) {
      isWaveAnimating = true;
      lastFrameTime = performance.now();
      requestAnimationFrame(drawWave);
    }
  }

  function fmtTime(sec){
    if(!Number.isFinite(sec) || sec < 0) return "0:00";
    const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function toast(msg){
    if (!el.toast) return;
    const message = String(msg ?? "");
    el.toast.textContent = message;
    el.toast.classList.add("show");
    clearTimeout(toast._t);
    // 長い通知ほど読む時間を確保する。連続通知ではタイマーを更新する。
    const duration = Math.min(30000, Math.max(4000, 2500 + message.length * 150));
    toast._t = setTimeout(() => el.toast.classList.remove("show"), duration);
  }

  let wakeLockRequest = null;
  async function requestWakeLock() {
    if (!("wakeLock" in navigator) || document.visibilityState !== "visible" ||
        !playbackIntent || (wakeLock && !wakeLock.released)) return;
    if (wakeLockRequest) return wakeLockRequest;
    wakeLockRequest = (async () => {
      try {
        const sentinel = await navigator.wakeLock.request("screen");
        if (!playbackIntent || document.visibilityState !== "visible") {
          await sentinel.release();
          return;
        }
        wakeLock = sentinel;
        sentinel.addEventListener("release", () => {
          if (wakeLock === sentinel) wakeLock = null;
        }, { once: true });
      } catch (err) {}
    })();
    try { await wakeLockRequest; } finally { wakeLockRequest = null; }
  }

  function releaseWakeLock() {
    const sentinel = wakeLock;
    wakeLock = null;
    if (sentinel) sentinel.release().catch(() => {});
  }

  function updateMediaSessionPosition(isPaused = !playbackIntent) {
    if ('mediaSession' in navigator && 'setPositionState' in navigator.mediaSession) {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        try {
          navigator.mediaSession.setPositionState({
            duration: audio.duration,
            playbackRate: isPaused ? 0 : (audio.playbackRate || 1.0),
            position: Math.min(audio.currentTime || 0, audio.duration)
          });
        } catch(e) {}
      }
    }
  }

  function setupMediaSessionRemoteControls() {
    if (!('mediaSession' in navigator)) return;

    const bindAction = (action, handler) => {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch (e) {}
    };

    bindAction('play', () => {
      if (!playbackIntent) return playPause();
      if (audio.paused && state.currentSong?.mediaType !== "youtube" &&
          !String(state.currentSong?.name || "").startsWith("yt:")) {
        recoverBackgroundPlayback().catch(() => {});
      }
    });
    bindAction('pause', () => {
      if (!playbackIntent) return;
      if (state.currentSong?.mediaType === "youtube" ||
          String(state.currentSong?.name || "").startsWith("yt:")) return playPause();
      setPlaybackIntent(false);
      audio.pause();
      releaseWakeLock();
      updatePlayPauseUI(false);
    });
    bindAction('previoustrack', () => { prevTrack(); });
    bindAction('nexttrack', () => { nextTrack(); });
    bindAction('stop', () => {
      if (window.__musicPlayerStopYoutube?.()) return;
      setPlaybackIntent(false);
      audio.pause();
      audio.currentTime = 0;
      savePlaybackMemory?.(true);
      updatePlayPauseUI();
    });
    bindAction('seekbackward', details => {
      const skip = Number(details?.seekOffset) || 10;
      if (window.__musicPlayerSeekMediaSession?.("relative", -skip)) return;
      audio.currentTime = Math.max(0, audio.currentTime - skip);
      savePlaybackMemory?.(true);
      updateMediaSessionPosition();
    });
    bindAction('seekforward', details => {
      const skip = Number(details?.seekOffset) || 10;
      if (window.__musicPlayerSeekMediaSession?.("relative", skip)) return;
      audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + skip);
      savePlaybackMemory?.(true);
      updateMediaSessionPosition();
    });
    bindAction('seekto', details => {
      const seekTime = Number(details?.seekTime);
      if (!Number.isFinite(seekTime)) return;
      if (window.__musicPlayerSeekMediaSession?.("absolute", seekTime)) return;
      if (details?.fastSeek && ('fastSeek' in audio)) audio.fastSeek(details.seekTime);
      else audio.currentTime = seekTime;
      savePlaybackMemory?.(true);
      updateMediaSessionPosition();
    });
  }
  setupMediaSessionRemoteControls();

  function adjustColorLightness(hex, percent) {
    let num = parseInt(hex.replace("#",""), 16);
    if (isNaN(num)) return hex;
    let r = (num >> 16), g = ((num >> 8) & 0x00FF), b = (num & 0x0000FF);
    if (percent > 100) {
      let p = (percent - 100) / 100;
      r = Math.round(r + (255 - r) * p);
      g = Math.round(g + (255 - g) * p);
      b = Math.round(b + (255 - b) * p);
    } else {
      let p = percent / 100;
      r = Math.round(r * p);
      g = Math.round(g * p);
      b = Math.round(b * p);
    }
    return `rgb(${Math.min(255, Math.max(0, r))}, ${Math.min(255, Math.max(0, g))}, ${Math.min(255, Math.max(0, b))})`;
  }


let graphInputOwnership = null;

  function getGraphInputOwnership() {
    if (!graphInputOwnership) graphInputOwnership = new PcmGraphInputOwnership();
    return graphInputOwnership;
  }

  function setGraphInputNode(node, target = null) {
    if (node && !target) target = filters?.[0] || null;
    if (!node) return getGraphInputOwnership().set(null, null);
    return getGraphInputOwnership().set(node, target);
  }

  function clearGraphInputNode(expectedNode, expectedTarget = null) {
    return getGraphInputOwnership().clear(expectedNode, expectedTarget);
  }

  function canUseBufferedPlayback() {
    const rate = Number(currentRate);
    const userPitch = Math.pow(2, Number(state.pitchSemitones || 0) / 12);
    const compensatedPitch = userPitch / Math.max(0.1, rate);
    return Number.isFinite(rate) && rate >= 0.5 && rate <= 2 &&
      compensatedPitch >= 0.5 && compensatedPitch <= 2;
  }

  async function switchBufferedPlaybackToMediaElement(error, resume = false) {
    if (!bufferedPlaybackMode || !bufferedPlaybackEngine) return false;
    ensureGraph();
    const url = bufferedPlaybackEngine.sourceUrl;
    const position = bufferedPlaybackEngine.currentTime;
    const shouldResume = !!resume || !bufferedPlaybackEngine.paused;
    bufferedPlaybackEngine.releaseForFallback();
    bufferedPlaybackMode = false;
    if (!url) return false;
    console.warn("Music Player PCM playback fallback:", error || "unsupported playback settings");
    mediaElement.src = url;
    mediaElement.playbackRate = currentRate;
    mediaElement.preservesPitch = true;
    setGraphInputNode(sourceNode, filters?.[0] || null);
    updatePitchShiftNode();

    const seekPosition = Math.max(0, Number(position) || 0);
    if (seekPosition > 0) {
      const applySeek = () => {
        if (mediaElement.readyState < 1) return false;
        try {
          mediaElement.currentTime = seekPosition;
          return true;
        } catch (e) {
          return false;
        }
      };
      let seekRestored = applySeek();
      if (!seekRestored) {
        seekRestored = await new Promise(resolve => {
          let settled = false;
          let timer = null;
          const finish = result => {
            if (settled) return;
            settled = true;
            if (timer !== null) clearTimeout(timer);
            if (result) mediaElement.removeEventListener("loadedmetadata", onMetadata);
            resolve(!!result);
          };
          const onMetadata = () => {
            const restored = mediaElement.src === url && applySeek();
            mediaElement.removeEventListener("loadedmetadata", onMetadata);
            if (!settled) finish(restored);
          };
          mediaElement.addEventListener("loadedmetadata", onMetadata);
          timer = setTimeout(() => finish(applySeek()), 3000);
          if (applySeek()) finish(true);
        });
      }
      if (!seekRestored) {
        console.warn("Music Player fallback is waiting for metadata; playback remains paused until the saved position can be restored.");
        return false;
      }
    }

    if (shouldResume) {
      await resumeAudioCtx();
      await audio.play();
    }
    return true;
  }

  let outputTransitionPromise = Promise.resolve();
  let mainOutputDirectGainNode = null;
let mainOutputSinkInitializationPromise = null;
let mainOutputUsesDirectSink = false;
let mainOutputUsesNativeDestination = false;

  function failClosedMainOutputRouting(targetDeviceId = state.mainOutputDeviceId || "") {
    if (typeof muteAllAppOutputsForRoutingFailure === "function") {
      muteAllAppOutputsForRoutingFailure(targetDeviceId);
      return;
    }
    // Keep the browser default route available if the output module is not ready.
    if (!state.speakerSettings || typeof state.speakerSettings !== "object") state.speakerSettings = {};
    state.speakerSettings.outputRoutingBlocked = false;
    state.mainOutputDeviceId = "";
    try { window.setYouTubeOutputRoutingBlocked?.(false); } catch (e) {}
    const targetGain = state.speakerSettings?.mainEnabled === false ? 0 : 1;
    if (mainOutputDirectGainNode?.gain) mainOutputDirectGainNode.gain.value = targetGain;
    if (outputBridgeAudio) outputBridgeAudio.volume = targetGain;
    saveState();
  }

  function enableMainOutputAfterSinkConfirmed(expectedSinkId) {
    if (!audioCtx || !mainOutputDirectGainNode?.gain) return false;
    if (state.speakerSettings?.outputRoutingBlocked === true) return false;
    if ((state.mainOutputDeviceId || "") !== expectedSinkId) return false;
    const actualSinkId = audioCtx.sinkId;
    if (typeof actualSinkId === "string" && actualSinkId !== expectedSinkId) return false;
    const targetGain = state.speakerSettings?.mainEnabled === false ? 0 : 1;
    mainOutputDirectGainNode.gain.setTargetAtTime(targetGain, audioCtx.currentTime, 0.01);
    return true;
  }

  function ensureGraph(){
    if(audioGraphReady) return;
    try {
      // 初期化失敗後も同じ AudioContext / MediaElementAudioSourceNode を再利用する。
      // createMediaElementSource() は同じ audio 要素に対して複数回実行できないため。
      if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
        if (typeof audioCtx.addEventListener === "function") {
          audioCtx.addEventListener("sinkchange", () => {
            const diagnostics = window.__musicPlayerSinkChangeDiagnostics || {
              requestCount: 0, successCount: 0, failureCount: 0, eventCount: 0, eventObserved: false
            };
            diagnostics.eventCount = (Number(diagnostics.eventCount) || 0) + 1;
            diagnostics.eventObserved = true;
            diagnostics.lastEventAtMs = Date.now();
            const sinkId = audioCtx.sinkId;
            diagnostics.lastEventSinkKind = typeof sinkId === "object"
              ? (sinkId?.type === "none" ? "none" : "other")
              : (sinkId ? "explicit" : "default");
            const isDefaultSink = sinkId === "" || sinkId === "default";
            const appSinkChangeAtMs = Number(window.__musicPlayerAppSinkChangeSuppressionAtMs) || 0;
            const appSinkChangeRecentlyRequested = window.__musicPlayerAppSinkChangeRequestPending === true ||
              (appSinkChangeAtMs > 0 && Date.now() - appSinkChangeAtMs < 1500);
            diagnostics.lastEventRecoveryRequested = isDefaultSink && !appSinkChangeRecentlyRequested;
            window.__musicPlayerSinkChangeDiagnostics = diagnostics;
            if (isDefaultSink && !appSinkChangeRecentlyRequested) {
              // Android Chrome may emit AudioContext sinkchange without mediaDevices.devicechange.
              // Forward OS-default changes into the serialized output-routing verification path.
              window.__musicPlayerDefaultSinkChangePending = true;
              try {
                if (navigator.mediaDevices?.dispatchEvent && typeof Event === "function") {
                  navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
                }
              } catch (dispatchError) {
                console.warn("Music Player could not refresh output routing after sinkchange:", dispatchError);
              }
            }
          });
          audioCtx._musicPlayerSinkChangeListenerInstalled = true;
          if (!audioCtx._musicPlayerAudioContextErrorListenerInstalled) {
            audioCtx.addEventListener("error", event => {
              const diagnostics = window.__musicPlayerAudioContextErrorDiagnostics || {
                count: 0, lastAtMs: null, lastErrorName: null, lastErrorMessage: null
              };
              diagnostics.count = (Number(diagnostics.count) || 0) + 1;
              diagnostics.lastAtMs = Date.now();
              const error = event?.error || null;
              diagnostics.lastErrorName = error?.name ? String(error.name).slice(0, 80) : "UnknownError";
              diagnostics.lastErrorMessage = String(error?.message || event?.message || "AudioContext error")
                .replace(/https?:\/\/[^\s]+/g, "[URL]")
                .slice(0, 240);
              window.__musicPlayerAudioContextErrorDiagnostics = diagnostics;
            });
            audioCtx._musicPlayerAudioContextErrorListenerInstalled = true;
          }
        }
        // バックグラウンド移行などでAudioContextだけが停止した場合も、
        // 再生意図が残っていれば状態変化を検知して音声経路を復帰させる。
        audioCtx.addEventListener("statechange", () => {
          if (!playbackIntent) return;
          if (audioCtx.state === "suspended" || audioCtx.state === "interrupted") {
            recoverBackgroundPlayback().catch(() => {});
            return;
          }
          // A hidden track-start attempt may fail before the context later returns to running.
          // Retry that paused track on the running transition, but do not race an active startNewSong().
          if (audioCtx.state === "running" && audio.paused &&
              window.__musicPlayerTrackStartPending !== true) {
            recoverBackgroundPlayback().catch(() => {});
          }
        });
      }
      if (!sourceNode) {
        sourceNode = audioCtx.createMediaElementSource(mediaElement);
      }
      
      const freqs = [31, 60, 125, 250, 500, 1000, 2000, 4000, 8000, 12000];
      filters = freqs.map((f, i) => {
        const node = audioCtx.createBiquadFilter();
        node.type = i === 0 ? "lowshelf" : i === freqs.length - 1 ? "highshelf" : "peaking";
        node.frequency.value = f;
        node.gain.value = Number(state.eqState.gains[i] || 0);
        return node;
      });

      if (audioCtx.createStereoPanner) {
        pannerNode = audioCtx.createStereoPanner();
        pannerNode.pan.value = state.panValue;
      }

      if (audioCtx.createPanner) {
        panner3DNode = audioCtx.createPanner();
        panner3DNode.panningModel = 'HRTF';
        panner3DNode.distanceModel = 'inverse';
        panner3DNode.refDistance = 1.25;
        // HRTF移動中の距離減衰を抑え、位置変化による音量低下で定位が埋もれないようにする。
        panner3DNode.rolloffFactor = 0.18;
        panner3DNode.maxDistance = 10000;
        if (audioCtx.listener) {
          const listener = audioCtx.listener;
          if (listener.forwardX) {
            listener.forwardX.value = 0;
            listener.forwardY.value = 0;
            listener.forwardZ.value = -1;
            listener.upX.value = 0;
            listener.upY.value = 1;
            listener.upZ.value = 0;
          } else if (listener.setOrientation) {
            listener.setOrientation(0, 0, -1, 0, 1, 0);
          }
        }
        if (panner3DNode.positionX) {
          panner3DNode.positionX.value = 0;
          panner3DNode.positionY.value = 0;
          panner3DNode.positionZ.value = -1.5;
        } else {
          panner3DNode.setPosition(0, 0, -1.5);
        }
      }

      // PannerNode の3D経路は入力を明示的に1chへ整えてから渡し、出力のL/Rを安定して確保する。
      let panner3DInputGainNode = null;
      if (panner3DNode) {
        panner3DInputGainNode = audioCtx.createGain();
        panner3DInputGainNode.channelCountMode = "explicit";
        panner3DInputGainNode.channelCount = 1;
      }

      channelSplitter = audioCtx.createChannelSplitter(2);
      leftGainNode = audioCtx.createGain();
      rightGainNode = audioCtx.createGain();
      channelMerger = audioCtx.createChannelMerger(2);
      leftGainNode.gain.value = currentLeftVolumeTarget;
      rightGainNode.gain.value = currentRightVolumeTarget;

      outputSplitter = audioCtx.createChannelSplitter(2);
      leftLevelAnalyser = audioCtx.createAnalyser();
      rightLevelAnalyser = audioCtx.createAnalyser();
      waveOutputSplitter = audioCtx.createChannelSplitter(2);
      waveLeftOutputAnalyser = audioCtx.createAnalyser();
      waveRightOutputAnalyser = audioCtx.createAnalyser();
      leftLevelAnalyser.fftSize = 128;
      rightLevelAnalyser.fftSize = 128;
      // 非2Dビジュアライザー専用。2D用analyserのFFTサイズは変更しない。
      // 2048ポイントにして低音域の周波数分解能を高める。
      waveLeftOutputAnalyser.fftSize = 2048;
      waveRightOutputAnalyser.fftSize = 2048;
      waveLeftOutputAnalyser.smoothingTimeConstant = 0.42;
      waveRightOutputAnalyser.smoothingTimeConstant = 0.42;
      leftLevelData = new Uint8Array(leftLevelAnalyser.fftSize);
      rightLevelData = new Uint8Array(rightLevelAnalyser.fftSize);
      waveLeftOutputData = new Uint8Array(waveLeftOutputAnalyser.frequencyBinCount);
      waveRightOutputData = new Uint8Array(waveRightOutputAnalyser.frequencyBinCount);

      masterGain = audioCtx.createGain();
      masterGain.gain.value = currentVolumeTarget;
      trackLoudnessGainNode = audioCtx.createGain();
      trackLoudnessGainNode.gain.value = 1;
      audio.volume = Math.min(1.0, Math.max(0.0, currentVolumeTarget));

      micReferenceAnalyser = audioCtx.createAnalyser();
      micReferenceAnalyser.fftSize = 256;
      micReferenceAnalyser.smoothingTimeConstant = 0.15;
      micReferenceData = new Uint8Array(micReferenceAnalyser.frequencyBinCount);

      // マイクモニターはプレイヤー音声の最終ミックスへ入れ、マイク音量だけ別調整する
      micGainNode = audioCtx.createGain();
      micGainNode.gain.value = currentMicMonitorVolumeTarget;
      finalMixGainNode = audioCtx.createGain();
      finalMixGainNode.gain.value = 1;
      outputLevelGainNode = audioCtx.createGain();
      outputLevelGainNode.gain.value = outputLevelDbToGain(state.outputLevelDb);
      // 音圧調整：PCM・通常再生・マイクを含む共通ミックスの後段で
      // 大きな音を圧縮し、メイクアップゲインで小さな音を相対的に聞き取りやすくする。
      loudnessCompressorNode = audioCtx.createDynamicsCompressor();
      loudnessMakeupGainNode = audioCtx.createGain();
      applyLoudnessCompression(state.loudnessCompression, false);

      // --- DynamicsCompressorNode (最終クリッピング保護) ---
      // masterGain は最大2.0倍まで許可されているため、-1dB/4:1では
      // 強いピークを十分に抑え切れず、後段で0dBを超える可能性がある。
      // 余裕を持った閾値と穏やかな比率で早めに圧縮し、急激な非線形処理を避ける。
      limiterNode = audioCtx.createDynamicsCompressor();
      limiterNode.threshold.setValueAtTime(-6.0, audioCtx.currentTime);
      limiterNode.knee.setValueAtTime(24, audioCtx.currentTime);
      limiterNode.ratio.setValueAtTime(2.5, audioCtx.currentTime);
      limiterNode.attack.setValueAtTime(0.005, audioCtx.currentTime);
      limiterNode.release.setValueAtTime(0.2, audioCtx.currentTime);
      window.__musicPlayerApplyClippingProtectionStrengthToNode?.(limiterNode);

      trackLoudnessAnalyser = audioCtx.createAnalyser();
      trackLoudnessAnalyser.fftSize = 4096;
      trackLoudnessAnalyser.smoothingTimeConstant = 0;
      trackLoudnessData = new Float32Array(trackLoudnessAnalyser.fftSize);
      // BS.1770系K-weightingの近似（high-shelf + RLB high-pass）を測定専用の並列経路に置く。
      integratedLufsHighShelf = audioCtx.createBiquadFilter();
      integratedLufsHighShelf.type = "highshelf";
      integratedLufsHighShelf.frequency.value = 1681.974;
      integratedLufsHighShelf.gain.value = 3.9998;
      integratedLufsHighShelf.Q.value = 0.707;
      integratedLufsHighPass = audioCtx.createBiquadFilter();
      integratedLufsHighPass.type = "highpass";
      integratedLufsHighPass.frequency.value = 38.135;
      integratedLufsHighPass.Q.value = 0.5003;
      integratedLufsSplitter = audioCtx.createChannelSplitter(2);
      integratedLufsAnalyser = audioCtx.createAnalyser();
      integratedLufsRightAnalyser = audioCtx.createAnalyser();
      integratedLufsAnalyser.fftSize = 16384;
      integratedLufsRightAnalyser.fftSize = 16384;
      integratedLufsAnalyser.smoothingTimeConstant = 0;
      integratedLufsRightAnalyser.smoothingTimeConstant = 0;
      integratedLufsData = new Float32Array(integratedLufsAnalyser.fftSize);
      integratedLufsRightData = new Float32Array(integratedLufsRightAnalyser.fftSize);
      truePeakLimiterNode = createTruePeakLimiterNode(audioCtx);
      truePeakLimiterGain = 1;
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      // 2D表示は独自の平滑化を使い、曲切替前のスペクトルが残らないよう解析器側の履歴を無効化する。
      analyser.smoothingTimeConstant = 0;
      analyserData = new Uint8Array(analyser.frequencyBinCount);
      waveTimeData = new Uint8Array(analyser.fftSize);
      waveTimeFloatData = new Float32Array(analyser.fftSize);

      setGraphInputNode(sourceNode, filters[0]);
      for(let i=0; i<filters.length-1; i++) filters[i].connect(filters[i+1]);
      
      const pitchShiftNode = createPitchShifter(audioCtx);
      audioCtx._musicPlayerPitchShifter = pitchShiftNode;

      // 通常再生（ピッチ0）はピッチシフターを経由させず、元信号をそのまま使う。
      // ピッチ変更時だけ処理済み経路へ切り替える。
      const pitchBypassGainNode = audioCtx.createGain();
      const pitchProcessedGainNode = audioCtx.createGain();
      const pitchRouteNode = audioCtx.createGain();
      audioCtx._musicPlayerPitchRoute = pitchRouteNode;
      // Stable PCM insertion boundary: processed PCM already contains EQ/pitch,
      // so it enters here before the shared spatial and output graph.
      audioCtx._musicPlayerPostDspInputNode = pitchRouteNode;
      audioCtx._musicPlayerPitchBypassGain = pitchBypassGainNode;
      audioCtx._musicPlayerPitchProcessedGain = pitchProcessedGainNode;
      pitchBypassGainNode.gain.value = 1;
      pitchProcessedGainNode.gain.value = 0;

      const pitchRatio = Math.pow(2, Number(state.pitchSemitones || 0) / 12);
      pitchShiftNode.pitch = pitchRatio;

      let spatialSourceNode = filters[filters.length - 1];
      spatialSourceNode.connect(pitchBypassGainNode);
      pitchShiftNode.connect(pitchProcessedGainNode);
      pitchBypassGainNode.connect(pitchRouteNode);
      audioCtx._musicPlayerPitchSource = spatialSourceNode;
      if (Math.abs(pitchRatio - 1) >= 0.0001) {
        spatialSourceNode.connect(pitchShiftNode);
      }
      pitchProcessedGainNode.connect(pitchRouteNode);
      spatialSourceNode = pitchRouteNode;
      if (pannerNode) {
        spatialSourceNode.connect(pannerNode);
        spatialSourceNode = pannerNode;
      }

      spatialDirectGainNode = audioCtx.createGain();
      spatial3DGainNode = audioCtx.createGain();
      spatialSourceNode.connect(spatialDirectGainNode);
      if (panner3DNode && panner3DInputGainNode) {
        spatialSourceNode.connect(panner3DInputGainNode);
        panner3DInputGainNode.connect(panner3DNode);
        panner3DNode.connect(spatial3DGainNode);
      }

      const use3DSpatialRoute = state.dMode !== "2D" && !!panner3DNode;
      spatialDirectGainNode.gain.value = use3DSpatialRoute ? 0 : 1;
      spatial3DGainNode.gain.value = use3DSpatialRoute ? 1 : 0;

      // 空間処理の出力をここで確実に2chへ整えてからL/Rを分離する。
      // mono入力ならL/Rへ均等にアップミックスし、stereo入力なら左右をそのまま維持する。
      const channelNormalizeNode = audioCtx.createGain();
      channelNormalizeNode.channelCountMode = "explicit";
      channelNormalizeNode.channelCount = 2;
      channelNormalizeNode.channelInterpretation = "speakers";
      spatialDirectGainNode.connect(channelNormalizeNode);
      spatial3DGainNode.connect(channelNormalizeNode);

      // パイプライン: 空間処理ルート -> 2ch正規化 -> L/R個別ゲイン -> masterGain -> (limiter) -> analyser -> destination
      // マスター音量・マイクを含む2chミックスを、各スピーカーの個別L/R調整より前で分岐する。
      // メイン側のL/R音量変更が登録スピーカーへ影響しないようにする。
      channelNormalizeNode.connect(trackLoudnessAnalyser);
      channelNormalizeNode.connect(integratedLufsHighShelf);
      integratedLufsHighShelf.connect(integratedLufsHighPass);
      integratedLufsHighPass.connect(integratedLufsSplitter);
      integratedLufsSplitter.connect(integratedLufsAnalyser, 0);
      integratedLufsSplitter.connect(integratedLufsRightAnalyser, 1);
      trackLoudnessAnalyser.connect(trackLoudnessGainNode);
      trackLoudnessGainNode.connect(masterGain);
      masterGain.connect(micReferenceAnalyser);
      masterGain.connect(finalMixGainNode);

      micFeedbackGainNode = audioCtx.createGain();
      micFeedbackGainNode.gain.value = 1;
      micFeedbackAnalyser = audioCtx.createAnalyser();
      micFeedbackAnalyser.fftSize = 256;
      micFeedbackAnalyser.smoothingTimeConstant = 0.12;
      micFeedbackData = new Uint8Array(micFeedbackAnalyser.frequencyBinCount);

      micGainNode.connect(finalMixGainNode);

      speakerBusNode = audioCtx.createGain();
      // PCMエンジン側の内部バッファで音声データを先行準備する。
      // 出力経路には追加の固定遅延を挿入せず、スピーカーバスへ直接接続する。
      finalMixGainNode.connect(outputLevelGainNode);
      outputLevelGainNode.connect(loudnessCompressorNode);
      loudnessCompressorNode.connect(loudnessMakeupGainNode);
      loudnessMakeupGainNode.connect(speakerBusNode);

      speakerBusNode.connect(channelSplitter);
      channelSplitter.connect(leftGainNode, 0, 0);
      channelSplitter.connect(rightGainNode, 1, 0);
      applyPairedSpeakerRouting();
      leftGainNode.connect(channelMerger, 0, 0);
      rightGainNode.connect(channelMerger, 0, 1);

      // 最終クリッピング保護はL/R個別ゲインの「後」に置く。
      // 既存DynamicsCompressorはclip protection、4x線形補間TP推定limiterは独立して後段に置く。
      if (state.clippingProtection) {
        channelMerger.connect(limiterNode);
        connectTruePeakLimiterInput(limiterNode, truePeakLimiterNode);
      } else {
        connectTruePeakLimiterInput(channelMerger, truePeakLimiterNode);
      }
      connectTruePeakLimiterOutput(truePeakLimiterNode, outputSplitter);
      connectTruePeakLimiterOutput(truePeakLimiterNode, analyser);
      outputSplitter.connect(leftLevelAnalyser, 0);
      outputSplitter.connect(rightLevelAnalyser, 1);
      outputSplitter.connect(waveOutputSplitter);

      waveOutputSplitter.connect(waveLeftOutputAnalyser, 0);
      waveOutputSplitter.connect(waveRightOutputAnalyser, 1);

      // メイン出力は対応ブラウザではAudioContext.setSinkId()を優先する。
      // MediaStreamDestination + HTMLMediaElement はフォールバックとして残す。
      mainOutputDirectGainNode = audioCtx.createGain();
      // 保存済みの明示出力先がある場合、setSinkId成功を確認するまでdirect経路を開かない。
      mainOutputDirectGainNode.gain.value =
        state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true ||
        state.speakerSettings?.mainEnabled === false ||
        !!state.mainOutputDeviceId ? 0 : 1;

      // Androidのホーム画面追加PWAでは、AudioContext.setSinkId()を使うと
      // Chromeのスタンドアロン音声経路で出力が途切れたり音が不安定になる場合がある。
      // 明示的な出力機器を指定していない場合は、OS標準のdestinationへ直接出力する。
      if (state.speakerSettings?.outputRoutingBlocked === true || state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
        mainOutputUsesDirectSink = false;
        mainOutputUsesNativeDestination = isAndroidStandalonePwa() && !state.mainOutputDeviceId;
        if (mainOutputUsesNativeDestination) {
          analyser.connect(mainOutputDirectGainNode);
          mainOutputDirectGainNode.connect(audioCtx.destination);
        } else {
          ensureOutputBridge();
          if (outputBridgeAudio) {
            outputBridgeAudio.volume = 0;
            try { outputBridgeAudio.pause(); } catch (e) {}
          }
        }
      } else if (isAndroidStandalonePwa() && !state.mainOutputDeviceId) {
        mainOutputUsesDirectSink = false;
        mainOutputUsesNativeDestination = true;
        analyser.connect(mainOutputDirectGainNode);
        mainOutputDirectGainNode.connect(audioCtx.destination);
      } else if (typeof audioCtx.setSinkId === "function") {
        mainOutputUsesDirectSink = true;
        mainOutputUsesNativeDestination = false;
        analyser.connect(mainOutputDirectGainNode);
        // AudioContext.setSinkId() は出力先を選ぶだけなので、destination への接続も必要。
        mainOutputDirectGainNode.connect(audioCtx.destination);
        const initialMainOutputDeviceId = state.mainOutputDeviceId || "";
        mainOutputSinkInitializationPromise = audioCtx.setSinkId(initialMainOutputDeviceId).then(() => {
          if (initialMainOutputDeviceId) {
            enableMainOutputAfterSinkConfirmed(initialMainOutputDeviceId);
          }
        }).catch(async error => {
          mainOutputUsesDirectSink = false;
          mainOutputUsesNativeDestination = false;
          try { mainOutputDirectGainNode.disconnect(); } catch (e) {}
          ensureOutputBridge();
          if (outputBridgeAudio && typeof outputBridgeAudio.setSinkId === "function") {
            outputBridgeAudio.volume = 0;
            try {
              await outputBridgeAudio.setSinkId(initialMainOutputDeviceId);
              if (state.speakerSettings?.outputRoutingBlocked !== true) {
                outputBridgeAudio.volume = state.speakerSettings?.mainEnabled === false ? 0 : 1;
              }
            } catch (fallbackError) {
              failClosedMainOutputRouting(initialMainOutputDeviceId);
              console.warn("Music Player output bridge fallback unavailable:", fallbackError);
            }
          } else if (initialMainOutputDeviceId) {
            failClosedMainOutputRouting(initialMainOutputDeviceId);
          } else if (outputBridgeAudio) {
            outputBridgeAudio.volume = state.speakerSettings?.mainEnabled === false ? 0 : 1;
          }
          applyAllSpeakerDelayNodes();
          console.warn("Music Player direct AudioContext output unavailable:", error);
        }).finally(() => {
          mainOutputSinkInitializationPromise = null;
        });
      } else {
        ensureOutputBridge();
        if (state.mainOutputDeviceId) {
          if (outputBridgeAudio && typeof outputBridgeAudio.setSinkId === "function") {
            const initialMainOutputDeviceId = state.mainOutputDeviceId;
            outputBridgeAudio.volume = 0;
            mainOutputSinkInitializationPromise = outputBridgeAudio.setSinkId(initialMainOutputDeviceId).then(() => {
              if (
                state.speakerSettings?.outputRoutingBlocked !== true &&
                state.mainOutputDeviceId === initialMainOutputDeviceId
              ) {
                outputBridgeAudio.volume = state.speakerSettings?.mainEnabled === false ? 0 : 1;
              }
            }).catch(error => {
              failClosedMainOutputRouting(initialMainOutputDeviceId);
              console.warn("Music Player output device restore failed:", error);
            }).finally(() => {
              mainOutputSinkInitializationPromise = null;
            });
          } else {
            failClosedMainOutputRouting(state.mainOutputDeviceId);
          }
        }
      }

      mainDelayNode = audioCtx.createDelay(1.5);
      applyMainOutputDelayNode();

      audioGraphReady = true;
      updatePitchShiftNode();
      upgradePitchShifterToAudioWorklet(audioCtx).catch(error => {
        console.warn("Music Player AudioWorklet pitch upgrade unavailable; keeping ScriptProcessor fallback:", error);
      });
      syncAdditionalOutputRuntimes().catch(() => {});
    } catch(e) {
      audioGraphReady = false;
      graphInputOwnership?.reset();
      if (audioCtx) audioCtx._musicPlayerPostDspInputNode = null;
      // 途中まで構築した経路を切り離し、次回は同じ sourceNode から組み直す。
      // sourceNode 自体は破棄・再生成しない（同じ audio 要素への二重生成を防ぐ）。
      try { sourceNode?.disconnect(); } catch (ignore) {}
      console.error("Music Player audio graph initialization failed:", e);
      try { outputBridgeAudio?.pause(); } catch (ignore) {}
    }
  }

  function getAudioSignalDiagnostics() {
    const context = audioCtx;
    const media = mediaElement;
    let rms = null;
    let peak = null;
    let sampleCount = 0;
    if (context && analyser && typeof analyser.getFloatTimeDomainData === "function") {
      try {
        const samples = new Float32Array(analyser.fftSize || 256);
        analyser.getFloatTimeDomainData(samples);
        let sumSquares = 0;
        let absolutePeak = 0;
        for (const sample of samples) {
          const value = Number.isFinite(sample) ? sample : 0;
          sumSquares += value * value;
          absolutePeak = Math.max(absolutePeak, Math.abs(value));
        }
        sampleCount = samples.length;
        rms = sampleCount ? Math.sqrt(sumSquares / sampleCount) : null;
        peak = absolutePeak;
      } catch {}
    }
    const mediaError = media?.error;
    return {
      available: !!context,
      graphReady: audioGraphReady,
      contextState: context?.state || null,
      contextTimeSec: Number.isFinite(context?.currentTime) ? Math.round(context.currentTime * 1000) / 1000 : null,
      sampleRate: Number(context?.sampleRate) || null,
      playbackIntent: !!playbackIntent,
      playbackSource: bufferedPlaybackMode ? "buffered-pcm" : "media-element",
      mediaElement: {
        paused: media?.paused ?? null,
        ended: media?.ended ?? null,
        readyState: Number(media?.readyState) || 0,
        networkState: Number(media?.networkState) || 0,
        currentTimeSec: Number.isFinite(media?.currentTime) ? Math.round(media.currentTime * 1000) / 1000 : null,
        durationSec: Number.isFinite(media?.duration) ? Math.round(media.duration * 1000) / 1000 : null,
        volume: Number.isFinite(media?.volume) ? media.volume : null,
        muted: media?.muted ?? null,
        errorCode: Number(mediaError?.code) || null
      },
      sourceNodeCreated: !!sourceNode,
      postLimiterSignal: {
        sampleCount,
        rms: rms == null ? null : Math.round(rms * 1000000) / 1000000,
        peak: peak == null ? null : Math.round(peak * 1000000) / 1000000,
        signalDetected: rms == null ? null : rms > 0.00003
      },
      waveformDiagnostics: window.__musicPlayerWaveformDiagnostics
        ? { ...window.__musicPlayerWaveformDiagnostics }
        : { rejectedSpikeFrames: 0, lastSpectrumPeakRatio: null, lastSpectrumRmsRatio: null, lastTimeRms: null, lastTimePeak: null }
    };
  }
  window.__musicPlayerGetAudioSignalDiagnostics = getAudioSignalDiagnostics;


  async function resumeAudioCtx(){
    ensureGraph();
    const initialOutputSafety = window.__musicPlayerInitialOutputSafetyPromise;
    if (initialOutputSafety) await initialOutputSafety;
    if (mainOutputSinkInitializationPromise) await mainOutputSinkInitializationPromise;
    const outputRefresh = window.__musicPlayerOutputRoutingRefreshPromise;
    if (outputRefresh) await outputRefresh;

    if (state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
      throw new Error("Audio output remains blocked until the Bluetooth route is confirmed");
    }

    const verifyOutputSafety = window.__musicPlayerVerifyOutputSafetyBeforePlayback;
    if (typeof verifyOutputSafety !== "function" || !await verifyOutputSafety("manual-playback")) {
      throw new Error("Audio output safety could not be verified before playback");
    }

    const context = audioCtx;
    let resumePromise = Promise.resolve();
    if (context && (context.state === "suspended" || context.state === "interrupted")) {
      try {
        resumePromise = context.resume();
      } catch (error) {
        console.warn("Music Player AudioContext resume failed:", error);
        throw error;
      }
    }
    await Promise.all([
      resumePromise,
      waitForTruePeakLimiterWorklets(context)
    ]);

    if (state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
      throw new Error("Audio output remains blocked until the Bluetooth route is confirmed");
    }
    // Do not let the media element advance silently while its Web Audio graph is suspended.
    if (context && context.state !== "running") {
      throw new Error("AudioContext did not enter the running state");
    }
  }

  async function upgradePitchShifterToAudioWorklet(ctx) {
    if (!ctx || !ctx.audioWorklet || typeof AudioWorkletNode !== "function") return false;
    if (ctx._musicPlayerPitchWorkletReady) return true;
    if (ctx._musicPlayerPitchWorkletUpgradePromise) return ctx._musicPlayerPitchWorkletUpgradePromise;

    ctx._musicPlayerPitchWorkletUpgradePromise = (async () => {
      const sourceNode = ctx._musicPlayerPitchSource;
      const oldShifter = ctx._musicPlayerPitchShifter;
      const oldGain = ctx._musicPlayerPitchProcessedGain;
      const routeNode = ctx._musicPlayerPitchRoute;
      if (!sourceNode || !oldShifter || !oldGain || !routeNode) return false;

      const moduleUrl = new URL("js/8. pitch-worklet.js?v=7.7.23-r23", document.baseURI).href;
      await ctx.audioWorklet.addModule(moduleUrl);
      if (audioCtx !== ctx || !audioGraphReady) return false;

      const workletNode = new AudioWorkletNode(ctx, "music-player-pitch-shifter", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: "explicit",
        channelInterpretation: "speakers",
        processorOptions: { protocolVersion: PITCH_WORKLET_PROTOCOL_VERSION }
      });
      const userPitchRatio = Math.pow(2, Number(state.pitchSemitones || 0) / 12);
      let pitchValue = Math.max(0.5, Math.min(2, bufferedPlaybackMode
        ? userPitchRatio / Math.max(0.1, Number(currentRate) || 1)
        : userPitchRatio));
      Object.defineProperty(workletNode, "pitch", {
        configurable: false,
        enumerable: true,
        get: () => pitchValue,
        set: value => {
          const next = Math.max(0.5, Math.min(2, Number(value) || 1));
          pitchValue = next;
          workletNode.port.postMessage({ type: "pitch", value: next });
        }
      });
      // Workletがアップグレード後にprocessorerrorを起こした場合に備え、
      // 旧ScriptProcessorノードを保持して再接続可能にしておく。
      ctx._musicPlayerPitchFallbackShifter = oldShifter;
      ctx._musicPlayerPitchFallbackGain = oldGain;
      if (!workletNode._musicPlayerProcessorErrorHandlerInstalled) {
        workletNode._musicPlayerProcessorErrorHandlerInstalled = true;
        workletNode.addEventListener("processorerror", () => {
          if (ctx !== audioCtx || !ctx._musicPlayerPitchWorkletReady ||
              ctx._musicPlayerPitchFallbackActive) return;
          ctx._musicPlayerPitchFallbackActive = true;
          ctx._musicPlayerPitchWorkletReady = false;
          ctx._musicPlayerPitchWorkletFailed = true;

          const now = ctx.currentTime;
          const currentPitchRatio = Math.max(0.5, Math.min(2,
            bufferedPlaybackMode
              ? Math.pow(2, Number(state.pitchSemitones || 0) / 12) / Math.max(0.1, Number(currentRate) || 1)
              : Math.pow(2, Number(state.pitchSemitones || 0) / 12)));
          const isNeutral = Math.abs(currentPitchRatio - 1) < 0.0001;
          try { sourceNode.disconnect(workletNode); } catch (e) {}
          try { workletNode.disconnect(); } catch (e) {}
          try { nextGain.disconnect(); } catch (e) {}

          try {
            sourceNode.connect(oldShifter);
            oldShifter.connect(oldGain);
            oldGain.connect(routeNode);
            oldShifter.pitch = currentPitchRatio;
            oldGain.gain.cancelScheduledValues(now);
            oldGain.gain.setValueAtTime(0, now);
            oldGain.gain.linearRampToValueAtTime(isNeutral ? 0 : 1, now + 0.05);
            if (ctx._musicPlayerPitchBypassGain) {
              ctx._musicPlayerPitchBypassGain.gain.cancelScheduledValues(now);
              ctx._musicPlayerPitchBypassGain.gain.setValueAtTime(
                Number(ctx._musicPlayerPitchBypassGain.gain.value) || 0, now);
              ctx._musicPlayerPitchBypassGain.gain.linearRampToValueAtTime(isNeutral ? 1 : 0, now + 0.05);
            }
            if (isNeutral) {
              try { sourceNode.disconnect(oldShifter); } catch (e) {}
            } else {
              try { sourceNode.connect(oldShifter); } catch (e) {}
            }
            ctx._musicPlayerPitchShifter = oldShifter;
            ctx._musicPlayerPitchProcessedGain = oldGain;
            console.warn("Music Player AudioWorklet processor failed; restored ScriptProcessor pitch path.");
          } catch (fallbackError) {
            // 代替経路の復旧にも失敗した場合は、無音／誤出力より安全停止を優先。
            try { oldGain.gain.setValueAtTime(0, now); } catch (e) {}
            try { ctx._musicPlayerPitchBypassGain?.gain.setValueAtTime(0, now); } catch (e) {}
            console.error("Music Player ScriptProcessor pitch fallback failed:", fallbackError);
          }
        }, { once: true });
      }

      const pitchProtocolReady = new Promise((resolve, reject) => {
        let timeoutId = null;
        let settled = false;
        const finish = (callback, value) => {
          if (settled) return;
          settled = true;
          if (timeoutId !== null) clearTimeout(timeoutId);
          callback(value);
        };
        timeoutId = setTimeout(() => {
          finish(reject, new Error("Pitch Worklet protocol handshake timed out"));
        }, 1500);
        workletNode.port.onmessage = event => {
          const data = event.data || {};
          if (data.type !== "ready" && data.type !== "protocol-error") return;
          if (data.type === "ready" && data.protocolVersion === PITCH_WORKLET_PROTOCOL_VERSION) {
            finish(resolve, true);
          } else {
            finish(reject, new Error("Pitch Worklet protocol version mismatch"));
          }
        };
        try {
          workletNode.port.postMessage({ type: "hello", protocolVersion: PITCH_WORKLET_PROTOCOL_VERSION });
        } catch (error) {
          finish(reject, error);
        }
      });
      try {
        await pitchProtocolReady;
      } catch (protocolError) {
        try { workletNode.disconnect(); } catch (e) {}
        try { workletNode.port.close(); } catch (e) {}
        throw protocolError;
      }
      workletNode.pitch = pitchValue;

      const nextGain = ctx.createGain();
      nextGain.gain.value = 0;
      workletNode.connect(nextGain);
      nextGain.connect(routeNode);

      if (Math.abs(pitchValue - 1) >= 0.0001) {
        sourceNode.connect(workletNode);
      }

      const now = ctx.currentTime;
      const oldValue = Math.max(0, Number(oldGain.gain.value) || 0);
      oldGain.gain.cancelScheduledValues(now);
      oldGain.gain.setValueAtTime(oldValue, now);
      oldGain.gain.linearRampToValueAtTime(0, now + 0.045);
      nextGain.gain.setValueAtTime(0, now);
      nextGain.gain.linearRampToValueAtTime(1, now + 0.045);

      ctx._musicPlayerPitchShifter = workletNode;
      ctx._musicPlayerPitchProcessedGain = nextGain;
      ctx._musicPlayerPitchWorkletReady = true;

      setTimeout(() => {
        if (!ctx._musicPlayerPitchWorkletReady) return;
        try { sourceNode.disconnect(oldShifter); } catch (e) {}
        try { oldShifter.disconnect(oldGain); } catch (e) {}
        try { oldGain.disconnect(routeNode); } catch (e) {}
        try { oldShifter.disconnect(); } catch (e) {}
        try { oldGain.disconnect(); } catch (e) {}
      }, 80);
      return true;
    })().finally(() => {
      ctx._musicPlayerPitchWorkletUpgradePromise = null;
    });

    return ctx._musicPlayerPitchWorkletUpgradePromise;
  }

  function resetPitchShifter() {
    const shifter = audioCtx?._musicPlayerPitchShifter;
    if (!shifter) return;
    try {
      if (shifter.port?.postMessage) shifter.port.postMessage({ type: "reset" });
      else if (typeof shifter.reset === "function") shifter.reset();
    } catch (e) {}
  }

  function updatePitchShiftNode(){
    const shifter = audioCtx?._musicPlayerPitchShifter;
    const pitchSource = audioCtx?._musicPlayerPitchSource;
    const userPitchRatio = Math.pow(2, Number(state.pitchSemitones || 0) / 12);
    const pitchRatio = bufferedPlaybackMode ? userPitchRatio / Math.max(0.1, Number(currentRate) || 1) : userPitchRatio;
    const isNeutral = Math.abs(pitchRatio - 1) < 0.0001;

    if (shifter) shifter.pitch = pitchRatio;

    // ピッチ0ではピッチシフターへの音声入力そのものを外す。
    // 無音化した処理経路を裏で動かし続けることも避ける。
    if (pitchSource && shifter) {
      try { pitchSource.disconnect(shifter); } catch (e) {}
      if (!isNeutral) {
        try { pitchSource.connect(shifter); } catch (e) {}
      }
    }

    if (audioCtx?._musicPlayerPitchBypassGain && audioCtx?._musicPlayerPitchProcessedGain) {
      const now = audioCtx.currentTime;
      audioCtx._musicPlayerPitchBypassGain.gain.setTargetAtTime(isNeutral ? 1 : 0, now, 0.005);
      audioCtx._musicPlayerPitchProcessedGain.gain.setTargetAtTime(isNeutral ? 0 : 1, now, 0.005);
    }
  }

  function createPitchShifter(ctx){
    // 2グレインOLA方式を安定化したピッチシフター。
    // グレインの位相を読み出し位置から独立させ、常に50%オーバーラップで
    // クロスフェードする。これにより、旧実装で起きていた読み出し位置の
    // 不整合による「少しズレた音が重なる」症状と不規則なノイズを抑える。
    // Match the limiter's mobile/low-core callback sizing to reduce main-thread scheduling pressure.
    const mobileOrLowCore = navigator.userAgentData?.mobile === true ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (Number(navigator.hardwareConcurrency) > 0 && Number(navigator.hardwareConcurrency) <= 4);
    const callbackFrames = mobileOrLowCore ? 1024 : 512;
    const node = ctx.createScriptProcessor(callbackFrames, 2, 2);
    const grainSize = Math.max(2048, Math.round(ctx.sampleRate * 0.09));
    const hopSize = Math.floor(grainSize / 2);
    const bufferLength = grainSize * 6;
    const buffers = [new Float32Array(bufferLength), new Float32Array(bufferLength)];
    const stateRef = { pitch: 1 };

    let writeIndex = 0;
    let spawnCountdown = 0;
    let nextSlot = 0;
    const grains = [
      { active: false, readPos: 0, phase: 0 },
      { active: false, readPos: 0, phase: 0 }
    ];

    const wrap = value => {
      value %= bufferLength;
      return value < 0 ? value + bufferLength : value;
    };

    const readInterpolated = (buffer, pos) => {
      const p = wrap(pos);
      const i0 = Math.floor(p);
      const i1 = (i0 + 1) % bufferLength;
      const f = p - i0;
      return buffer[i0] * (1 - f) + buffer[i1] * f;
    };

    // Hann窓。50%オーバーラップ時の境界を滑らかにして、
    // 三角窓よりもグレイン境界の周期的な音色変化を抑える。
    const window = phase => {
      const x = Math.max(0, Math.min(1, phase));
      return 0.5 - 0.5 * Math.cos(Math.PI * x);
    };

    const getStartDelay = pitch => {
      // 高音側は読み出しが書き込み位置へ追いつきやすいため、
      // ピッチに応じて少し深い位置から読み出す。
      return grainSize * (pitch > 1 ? pitch + 0.35 : 1.35);
    };

    const spawnGrain = (pitch, writePos) => {
      const grain = grains[nextSlot];
      grain.active = true;
      grain.phase = 0;
      grain.readPos = wrap(writePos - getStartDelay(pitch));
      nextSlot = nextSlot === 0 ? 1 : 0;
    };

    const resetHeads = () => {
      const pitch = Math.max(0.5, Math.min(2, Number(stateRef.pitch) || 1));
      const startDelay = getStartDelay(pitch);
      const firstPos = wrap(writeIndex - startDelay);
      const secondPos = wrap(firstPos - hopSize * pitch);

      grains[0].active = true;
      grains[0].phase = 0;
      grains[0].readPos = firstPos;

      grains[1].active = true;
      grains[1].phase = 0.5;
      grains[1].readPos = secondPos;

      nextSlot = 0;
      spawnCountdown = hopSize;
    };

    node.reset = () => {
      buffers[0].fill(0);
      buffers[1].fill(0);
      writeIndex = 0;
      spawnCountdown = 0;
      nextSlot = 0;
      grains[0].active = false;
      grains[1].active = false;
      if (Math.abs(Number(stateRef.pitch) - 1) >= 0.0001) resetHeads();
    };

    node.onaudioprocess = e => {
      const input = e.inputBuffer;
      const output = e.outputBuffer;
      const pitch = Math.max(0.5, Math.min(2, Number(stateRef.pitch) || 1));
      const inputL = input.numberOfChannels ? input.getChannelData(0) : null;
      const inputR = input.numberOfChannels > 1 ? input.getChannelData(1) : inputL;
      const outputL = output.numberOfChannels ? output.getChannelData(0) : null;
      const outputR = output.numberOfChannels > 1 ? output.getChannelData(1) : outputL;

      for (let i = 0; i < output.length; i++) {
        // ピッチ1倍でもリングバッファには常に書き込んでおく。
        // そのためピッチ変更時にバッファを消去する必要がなく、
        // 変更直後の無音や余計な待ち時間を発生させない。
        buffers[0][writeIndex] = inputL ? inputL[i] : 0;
        buffers[1][writeIndex] = inputR ? inputR[i] : buffers[0][writeIndex];

        if (Math.abs(pitch - 1) < 0.0001) {
          if (outputL) outputL[i] = inputL ? inputL[i] : 0;
          if (outputR) outputR[i] = inputR ? inputR[i] : (inputL ? inputL[i] : 0);
          writeIndex = wrap(writeIndex + 1);
          continue;
        }

        if (spawnCountdown <= 0) {
          spawnGrain(pitch, writeIndex);
          spawnCountdown = hopSize;
        }

        let sumL = 0;
        let sumR = 0;
        let weight = 0;

        for (let g = 0; g < grains.length; g++) {
          const grain = grains[g];
          if (!grain.active) continue;

          const gain = window(grain.phase);
          if (gain > 0) {
            sumL += readInterpolated(buffers[0], grain.readPos) * gain;
            sumR += readInterpolated(buffers[1], grain.readPos) * gain;
            weight += gain;
          }

          grain.readPos = wrap(grain.readPos + pitch);
          grain.phase += 1 / grainSize;
          if (grain.phase >= 1) grain.active = false;
        }

        if (weight > 0.0001) {
          if (outputL) outputL[i] = sumL / weight;
          if (outputR) outputR[i] = sumR / weight;
        } else {
          if (outputL) outputL[i] = 0;
          if (outputR) outputR[i] = 0;
        }

        writeIndex = wrap(writeIndex + 1);
        spawnCountdown--;
      }
    };

    Object.defineProperty(node, "pitch", {
      get: () => stateRef.pitch,
      set: v => {
        const next = Math.max(0.5, Math.min(2, Number(v) || 1));
        if (Math.abs(next - stateRef.pitch) > 0.0001) {
          stateRef.pitch = next;
          if (Math.abs(next - 1) >= 0.0001) {
            resetHeads();
          } else {
            grains[0].active = false;
            grains[1].active = false;
            spawnCountdown = 0;
          }
        }
      }
    });

    return node;
  }

  function invalidateBufferedPcmProcessing() {
    // While audible PCM output is active, leave its scheduled tail intact.
    // applyPitchAndRate/applyEqGains will request a frame-aligned Worker handoff.
    if (bufferedPlaybackMode && bufferedPlaybackEngine &&
        audio.paused && !bufferedPlaybackEngine.playRequested &&
        typeof bufferedPlaybackEngine.cancelProcessedPcmQueue === "function") {
      bufferedPlaybackEngine.cancelProcessedPcmQueue();
    }
  }

  function applyPitchAndRate(){
    invalidateBufferedPcmProcessing();
    ensureGraph();
    if (bufferedPlaybackMode && !canUseBufferedPlayback()) {
      switchBufferedPlaybackToMediaElement(
        new Error("速度・ピッチの組み合わせがPCM経路の対応範囲外です"),
        !audio.paused || !!bufferedPlaybackEngine?.playRequested
      ).catch(error => {
        console.warn("Music Player playback fallback failed:", error);
      });
    } else {
      audio.playbackRate = currentRate;
      audio.preservesPitch = true;
      if (bufferedPlaybackMode && bufferedPlaybackEngine &&
          typeof bufferedPlaybackEngine.updateProcessingSettings === "function") {
        bufferedPlaybackEngine.updateProcessingSettings().catch(error => {
          switchBufferedPlaybackToMediaElement(error, !audio.paused).catch(fallbackError => {
            console.warn("Music Player playback fallback failed:", fallbackError);
          });
        });
      } else {
        updatePitchShiftNode();
      }
    }
    if (el.rateText) el.rateText.textContent = `${currentRate.toFixed(2)}x`;
    if (el.pitchText) el.pitchText.textContent = state.pitchSemitones > 0 ? `+${state.pitchSemitones}` : `${state.pitchSemitones}`;
    updateMediaSessionPosition();
  }
  // --- 経過時間（dt）ベースの空間軌道更新 ---
  function updateSpatialAudio(dt) {
    if (!audioCtx || !panner3DNode || audio.paused || state.dMode === "2D") return;
    const panOffset = Math.max(-1, Math.min(1, Number(state.panValue) || 0)) * 1.8;
    const rotationSpeed = 0.6; // ラジアン/秒：ゆっくり周回
    spatialAngle += rotationSpeed * dt;
    const t = spatialAngle;
    let x = 0, y = 0, z = 0;

    const setPos = (px, py, pz) => {
      if (panner3DNode.positionX) {
        panner3DNode.positionX.value = px;
        panner3DNode.positionY.value = py;
        panner3DNode.positionZ.value = pz;
      } else {
        panner3DNode.setPosition(px, py, pz);
      }
    };

    switch (state.dMode) {
      case "3D":
        // 前方定位を保ち、左右位置だけを連続的に変える。
        x = panOffset; y = 0; z = -1.5; setPos(x, y, z); break;
      case "4D": {
        // 4D：楕円軌道で前後左右を周回し、1周につき上下2回の起伏を作る。
        const phase = t * 0.55;
        x = Math.sin(phase) * 2.5;
        y = Math.sin(phase * 2) * 1.35;
        z = Math.cos(phase) * 2.0;
        setPos(x + panOffset, y, z);
        break;
      }
      case "8D": {
        // 8D：高さをほぼ固定し、頭の周囲を水平面で明確に一周する。
        const phase = t * 0.95;
        x = Math.sin(phase) * 2.6;
        y = 0;
        z = Math.cos(phase) * 2.6;
        setPos(x + panOffset, y, z);
        break;
      }
      case "16D": {
        // 16D：3軸を異なる周期で動かす非同期Lissajous軌道。
        const phase = t * 0.72;
        x = Math.sin(phase) * 2.45;
        y = (Math.sin(phase * 1.618) + 0.35 * Math.sin(phase * 0.5)) * 1.05;
        z = Math.cos(phase * 0.7071) * 2.45;
        setPos(x + panOffset, y, z);
        break;
      }
      case "2D":
      default:
        setPos(0, 0, 0); break;
    }
  }

  function updateSpatialAudioRouting() {
    if (!spatialDirectGainNode || !spatial3DGainNode) return;
    const use3DSpatialRoute = state.dMode !== "2D" && !!panner3DNode;
    const now = audioCtx ? audioCtx.currentTime : 0;
    const timeConstant = 0.02;

    spatialDirectGainNode.gain.cancelScheduledValues(now);
    spatial3DGainNode.gain.cancelScheduledValues(now);
    spatialDirectGainNode.gain.setTargetAtTime(use3DSpatialRoute ? 0 : 1, now, timeConstant);
    spatial3DGainNode.gain.setTargetAtTime(use3DSpatialRoute ? 1 : 0, now, timeConstant);
  }

  function setDMode(mode) {
    // 旧バージョンで保存されたBINAURALは、統合後の3Dとして扱う。
    const nextMode = mode === "BINAURAL" ? "3D" : mode;
    state.dMode = nextMode;
    saveState();
    const descriptions = {
      "2D": "2D：通常の左右ステレオで再生します。",
      "3D": "3D：HRTF方式で音源の方向を表現し、左右パンにも対応します。ヘッドホン推奨。",
      "4D": "4D：楕円軌道で前後左右を周回しながら、上下にも動きます。ヘッドホン推奨。",
      "8D": "8D：頭の周囲を水平面で一周し続けます。ヘッドホン推奨。",
      "16D": "16D：前後左右・上下を異なる周期で移動する複合的な立体軌道です。ヘッドホン推奨。"
    };
    if (el.dModeDesc) el.dModeDesc.textContent = descriptions[nextMode] || descriptions["2D"];
    if (el.dModeBtns) {
      el.dModeBtns.querySelectorAll("button").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.d === nextMode);
      });
    }
    if (mode === "2D" && panner3DNode) {
      if (panner3DNode.positionX) {
        panner3DNode.positionX.value = 0; panner3DNode.positionY.value = 0; panner3DNode.positionZ.value = 0;
      } else {
        panner3DNode.setPosition(0, 0, 0);
      }
    }
    updateSpatialAudioRouting();
  }

  if (el.dModeBtns) {
    el.dModeBtns.querySelectorAll("button").forEach(btn => {
      btn.addEventListener("click", () => setDMode(btn.dataset.d));
    });
  }

  const CUSTOM_THEME_BACKGROUND_LAYOUT_KEY = "mp_custom_theme_background_layout_v1";
  function normalizeCustomThemeBackgroundLayout(value) {
    const source = value && typeof value === "object" ? value : {};
    const validRotations = [0, 90, 180, 270];
    const rotationValue = Number(source.rotation);
    const rotation = validRotations.includes(rotationValue)
      ? rotationValue
      : validRotations.reduce((best, candidate) => Math.abs(candidate - (Number.isFinite(rotationValue) ? rotationValue : 0)) < Math.abs(best - (Number.isFinite(rotationValue) ? rotationValue : 0)) ? candidate : best, 0);
    const normalizeView = device => {
      const view = source[device] && typeof source[device] === "object" ? source[device] : {};
      const number = (candidate, fallback) => Number.isFinite(Number(candidate)) ? Number(candidate) : fallback;
      return {
        zoom: Math.max(1, Math.min(2.5, number(view.zoom, 1))),
        x: Math.max(0, Math.min(100, number(view.x, 50))),
        y: Math.max(0, Math.min(100, number(view.y, 50)))
      };
    };
    return { rotation, mobile: normalizeView("mobile"), desktop: normalizeView("desktop") };
  }
  function readCustomThemeBackgroundLayout() {
    try {
      return normalizeCustomThemeBackgroundLayout(JSON.parse(localStorage.getItem(CUSTOM_THEME_BACKGROUND_LAYOUT_KEY) || "null"));
    } catch {
      return normalizeCustomThemeBackgroundLayout(null);
    }
  }
  function saveCustomThemeBackgroundLayout(layout) {
    try {
      localStorage.setItem(CUSTOM_THEME_BACKGROUND_LAYOUT_KEY, JSON.stringify(normalizeCustomThemeBackgroundLayout(layout)));
      return true;
    } catch {
      return false;
    }
  }

  let customThemeBackgroundLayout = readCustomThemeBackgroundLayout();
  let customThemeBackgroundObjectUrl = null;
  let customThemeBackgroundPreviewObjectUrl = null;
  let customThemeBackgroundOriginalBlob = null;
  let customThemeBackgroundPendingBlob = null;
  let customThemeBackgroundDimensions = null;
  let customThemeBackgroundRenderToken = 0;
  let customThemeBackgroundPreviewToken = 0;

  function updateCustomThemeBackgroundStatus(hasImage, message = "") {
    if (el.customThemeBackgroundStatus) {
      el.customThemeBackgroundStatus.textContent = message || (hasImage ? "背景画像を保存済みです" : "背景画像は設定されていません");
    }
    if (el.btnClearCustomThemeBackground) el.btnClearCustomThemeBackground.disabled = !customThemeBackgroundOriginalBlob;
    const saveButton = document.getElementById("btnSaveCustomThemeBackground");
    if (saveButton) saveButton.disabled = !hasImage;
  }

  async function setCustomThemeBackgroundPreviewBlob(blob, prepared = null) {
    const token = ++customThemeBackgroundPreviewToken;
    if (customThemeBackgroundPreviewObjectUrl) {
      URL.revokeObjectURL(customThemeBackgroundPreviewObjectUrl);
      customThemeBackgroundPreviewObjectUrl = null;
    }
    if (!(blob instanceof Blob) || !/^image\/(png|jpeg|webp|avif)$/i.test(blob.type)) {
      updateCustomThemeBackgroundPreviews();
      return;
    }
    const rendered = prepared || await prepareCustomThemeBackground(blob, customThemeBackgroundLayout.rotation);
    if (token !== customThemeBackgroundPreviewToken || !rendered) {
      updateCustomThemeBackgroundPreviews();
      return;
    }
    customThemeBackgroundPreviewObjectUrl = URL.createObjectURL(rendered.blob);
    updateCustomThemeBackgroundPreviews();
  }

  function updateCustomThemeBackgroundPreviews() {
    const editor = document.getElementById("themeBackgroundEditor");
    if (editor) editor.hidden = !customThemeBackgroundPreviewObjectUrl;
    for (const device of ["mobile", "desktop"]) {
      const image = document.getElementById(device === "mobile" ? "themeBgPreviewMobile" : "themeBgPreviewDesktop");
      const stage = document.getElementById(device === "mobile" ? "themeBgMobileStage" : "themeBgDesktopStage");
      const view = customThemeBackgroundLayout[device];
      if (!image || !stage) continue;
      if (customThemeBackgroundPreviewObjectUrl) {
        if (image.src !== customThemeBackgroundPreviewObjectUrl) image.src = customThemeBackgroundPreviewObjectUrl;
        image.style.objectPosition = view.x + "% " + view.y + "%";
        image.style.transform = "scale(" + view.zoom + ")";
      } else {
        image.removeAttribute("src");
        image.style.transform = "";
      }
    }
    const controls = [
      ["themeBgMobileZoom", "themeBgMobileZoomValue", customThemeBackgroundLayout.mobile.zoom * 100, "%"],
      ["themeBgMobileX", "themeBgMobileXValue", customThemeBackgroundLayout.mobile.x, "%"],
      ["themeBgMobileY", "themeBgMobileYValue", customThemeBackgroundLayout.mobile.y, "%"],
      ["themeBgDesktopZoom", "themeBgDesktopZoomValue", customThemeBackgroundLayout.desktop.zoom * 100, "%"],
      ["themeBgDesktopX", "themeBgDesktopXValue", customThemeBackgroundLayout.desktop.x, "%"],
      ["themeBgDesktopY", "themeBgDesktopYValue", customThemeBackgroundLayout.desktop.y, "%"]
    ];
    controls.forEach(([inputId, outputId, value, suffix]) => {
      const input = document.getElementById(inputId);
      const output = document.getElementById(outputId);
      if (input && document.activeElement !== input) input.value = String(Math.round(value));
      if (output) output.textContent = Math.round(value) + suffix;
    });
    document.querySelectorAll("[data-theme-bg-rotation]").forEach(button => {
      const selected = Number(button.dataset.themeBgRotation) === customThemeBackgroundLayout.rotation;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
  }

  async function prepareCustomThemeBackground(blob, rotation) {
    if (!(blob instanceof Blob)) return null;
    let bitmap;
    let temporaryUrl = null;
    try {
      if (typeof createImageBitmap === "function") {
        bitmap = await createImageBitmap(blob);
      } else {
        temporaryUrl = URL.createObjectURL(blob);
        bitmap = await new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = reject;
          image.src = temporaryUrl;
        });
      }
      const downscale = Math.min(1, 3072 / Math.max(bitmap.width, bitmap.height));
      const sourceWidth = Math.max(1, Math.round(bitmap.width * downscale));
      const sourceHeight = Math.max(1, Math.round(bitmap.height * downscale));
      const swapped = rotation % 180 !== 0;
      const width = swapped ? sourceHeight : sourceWidth;
      const height = swapped ? sourceWidth : sourceHeight;
      if (rotation === 0 && downscale === 1) return { blob, width, height };
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.translate(width / 2, height / 2);
      context.rotate(rotation * Math.PI / 180);
      context.drawImage(bitmap, -sourceWidth / 2, -sourceHeight / 2, sourceWidth, sourceHeight);
      const outputType = blob.type === "image/jpeg" ? "image/jpeg" : blob.type === "image/webp" ? "image/webp" : "image/png";
      const outputBlob = await new Promise(resolve => canvas.toBlob(resolve, outputType, 0.92));
      if (!outputBlob) return null;
      return { blob: outputBlob, width, height };
    } catch {
      return null;
    } finally {
      bitmap?.close?.();
      if (temporaryUrl) URL.revokeObjectURL(temporaryUrl);
    }
  }

  async function setCustomThemeBackgroundBlob(blob, prepared = null) {
    const token = ++customThemeBackgroundRenderToken;
    customThemeBackgroundOriginalBlob = blob instanceof Blob ? blob : null;
    if (customThemeBackgroundObjectUrl) {
      URL.revokeObjectURL(customThemeBackgroundObjectUrl);
      customThemeBackgroundObjectUrl = null;
    }
    customThemeBackgroundDimensions = null;
    if (!customThemeBackgroundOriginalBlob) {
      await setCustomThemeBackgroundPreviewBlob(null);
      updateCustomThemeBackgroundStatus(false);
      return true;
    }
    const rendered = prepared || await prepareCustomThemeBackground(customThemeBackgroundOriginalBlob, customThemeBackgroundLayout.rotation);
    if (!rendered || token !== customThemeBackgroundRenderToken) {
      updateCustomThemeBackgroundStatus(true, "画像を処理できませんでした。別の画像を選択してください");
      return false;
    }
    await setCustomThemeBackgroundPreviewBlob(customThemeBackgroundOriginalBlob, rendered);
    customThemeBackgroundDimensions = { width: rendered.width, height: rendered.height };
    customThemeBackgroundObjectUrl = URL.createObjectURL(rendered.blob);
    updateCustomThemeBackgroundStatus(true);
    return true;
  }

  async function restoreCustomThemeBackground() {
    customThemeBackgroundLayout = readCustomThemeBackgroundLayout();
    const blob = await loadCustomThemeBackground();
    await setCustomThemeBackgroundBlob(blob);
    applyTheme();
  }
  function applyTheme(){
    const safeAccent = /^#[0-9a-f]{6}$/i.test(String(state.accentColor || "")) ? state.accentColor : "#35D977";
    state.accentColor = safeAccent;
    const accentRgb = safeAccent.slice(1).match(/.{2}/g).map(value => parseInt(value, 16) / 255).map(value => value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2));
    const accentLuminance = 0.2126 * accentRgb[0] + 0.7152 * accentRgb[1] + 0.0722 * accentRgb[2];
    document.body.style.setProperty("--accent", safeAccent);
    document.body.style.setProperty("--accent-contrast", accentLuminance > 0.42 ? "#07120a" : "#ffffff");
    if (el.accentColorInput && el.accentColorInput.value.toLowerCase() !== safeAccent.toLowerCase()) el.accentColorInput.value = safeAccent;
    document.body.classList.remove("theme-light");
    [el.btnThemeSystem, el.btnThemeDark, el.btnThemeLight, el.btnThemeCustom].forEach(b => b?.classList.remove("active"));
    if (el.customThemeArea) el.customThemeArea.style.display = "none";

    document.body.style.removeProperty("--text");
    document.body.style.removeProperty("--muted");
    document.body.style.removeProperty("--bottom-nav-bg");
    document.body.style.removeProperty("--bg");

    let activeMode = state.themeMode;
    if(activeMode === "system"){
      if (el.btnThemeSystem) el.btnThemeSystem.classList.add("active");
      const isSystemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      activeMode = isSystemDark ? "dark" : "light";
    }

    if(activeMode === "light"){
      document.body.classList.add("theme-light");
      document.body.style.background = "";
      document.body.style.color = "";
      if(state.themeMode === "light" && el.btnThemeLight) el.btnThemeLight.classList.add("active");
    } else if(activeMode === "custom"){
      if (el.btnThemeCustom) el.btnThemeCustom.classList.add("active");
      if (el.customThemeArea) el.customThemeArea.style.display = "block";

      const { c1, l1, c2, l2, text, lText, dir } = state.customTheme;
      const computedC1 = adjustColorLightness(c1 || "#1d3557", l1 !== undefined ? l1 : 100);
      const computedC2 = adjustColorLightness(c2 || "#121212", l2 !== undefined ? l2 : 100);
      
      const baseLText = lText !== undefined ? lText : 100;
      const computedText = adjustColorLightness(text || "#ffffff", baseLText);
      const computedMuted = adjustColorLightness(text || "#ffffff", Math.round(baseLText * 0.65));

      if (customThemeBackgroundObjectUrl) {
        document.body.style.backgroundColor = computedC2;
        document.body.style.backgroundImage =
          `linear-gradient(${dir || "180deg"}, color-mix(in srgb, ${computedC1} 48%, transparent), color-mix(in srgb, ${computedC2} 48%, transparent)), url("${customThemeBackgroundObjectUrl}")`;
        const device = window.matchMedia("(max-width: 760px)").matches ? "mobile" : "desktop";
        const view = customThemeBackgroundLayout[device];
        const viewportWidth = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1);
        const viewportHeight = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 1);
        const scale = customThemeBackgroundDimensions
          ? Math.max(viewportWidth / customThemeBackgroundDimensions.width, viewportHeight / customThemeBackgroundDimensions.height) * view.zoom
          : view.zoom;
        const imageWidth = customThemeBackgroundDimensions ? Math.round(customThemeBackgroundDimensions.width * scale) : "cover";
        const imageHeight = customThemeBackgroundDimensions ? Math.round(customThemeBackgroundDimensions.height * scale) : "cover";
        document.body.style.backgroundSize = customThemeBackgroundDimensions
          ? "cover, " + imageWidth + "px " + imageHeight + "px"
          : "cover, cover";
        document.body.style.backgroundPosition = "center, " + view.x + "% " + view.y + "%";
        document.body.style.backgroundRepeat = "no-repeat, no-repeat";
      } else {
        document.body.style.background = `linear-gradient(${dir || "180deg"}, ${computedC1} 0%, ${computedC2} 100%)`;
      }
      document.body.style.backgroundAttachment = "fixed";
      document.body.style.color = computedText;
      
      document.body.style.setProperty("--text", computedText);
      document.body.style.setProperty("--muted", computedMuted);
      document.body.style.setProperty("--bottom-nav-bg", computedC2);
      document.body.style.setProperty("--bg", computedC2);
    } else {
      document.body.style.background = "";
      document.body.style.color = "";
      if(state.themeMode === "dark" && el.btnThemeDark) el.btnThemeDark.classList.add("active");
    }

    // テーマ切替後も、ジャケット未設定時のキャンバス色を現在のテーマに合わせて再描画する。
    if (typeof updateArtwork === "function") updateArtwork(state.currentSong);
  }

  if (el.customThemeBackgroundInput) {
    el.customThemeBackgroundInput.addEventListener("change", () => {
      const file = el.customThemeBackgroundInput.files?.[0];
      el.customThemeBackgroundInput.value = "";
      if (!file) return;
      const allowedTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/avif"]);
      if (!allowedTypes.has(file.type)) { toast("PNG・JPEG・WebP・AVIF画像を選択してください"); return; }
      if (file.size > 8 * 1024 * 1024) { toast("背景画像は8MB以下にしてください"); return; }
      customThemeBackgroundPendingBlob = file;
      setCustomThemeBackgroundPreviewBlob(file).then(() => {
        const previewReady = !!customThemeBackgroundPreviewObjectUrl;
        updateCustomThemeBackgroundStatus(previewReady, previewReady
          ? "新しい画像をプレビュー中です。配置を調整して保存してください"
          : "画像のプレビューを作成できませんでした。別の画像を選択してください");
      }).catch(error => {
        console.error("Custom theme background preview failed:", error);
        updateCustomThemeBackgroundStatus(false, "画像のプレビューに失敗しました。別の画像を選択してください");
        toast("背景画像のプレビューを作成できませんでした");
      });
    });
  }
  document.querySelectorAll("[data-theme-bg-rotation]").forEach(button => {
    button.addEventListener("click", () => {
      customThemeBackgroundLayout.rotation = Number(button.dataset.themeBgRotation);
      const previewBlob = customThemeBackgroundPendingBlob || customThemeBackgroundOriginalBlob;
      setCustomThemeBackgroundPreviewBlob(previewBlob);
      updateCustomThemeBackgroundPreviews();
      updateCustomThemeBackgroundStatus(true, "画像の向き・配置はまだ保存されていません");
    });
  });
  document.querySelectorAll("[data-theme-bg-setting]").forEach(input => {
    input.addEventListener("input", () => {
      const [device, key] = String(input.dataset.themeBgSetting || "").split(".");
      if (!["mobile", "desktop"].includes(device) || !["zoom", "x", "y"].includes(key)) return;
      const value = Number(input.value);
      if (!Number.isFinite(value)) return;
      customThemeBackgroundLayout[device][key] = key === "zoom"
        ? Math.max(1, Math.min(2.5, value / 100))
        : Math.max(0, Math.min(100, value));
      updateCustomThemeBackgroundPreviews();
      updateCustomThemeBackgroundStatus(true, "画像の向き・配置はまだ保存されていません");
    });
  });
  const saveCustomThemeBackgroundButton = document.getElementById("btnSaveCustomThemeBackground");
  if (saveCustomThemeBackgroundButton) {
    saveCustomThemeBackgroundButton.addEventListener("click", async () => {
      if (saveCustomThemeBackgroundButton.dataset.saving === "true") return;
      const sourceBlob = customThemeBackgroundPendingBlob || customThemeBackgroundOriginalBlob;
      if (!sourceBlob) return;
      saveCustomThemeBackgroundButton.dataset.saving = "true";
      saveCustomThemeBackgroundButton.disabled = true;
      try {
        // 起動時のDB初期化に失敗した場合も、保存操作時に再接続を試みる。
        if (!await initDB()) {
          updateCustomThemeBackgroundStatus(true, "保存領域に接続できません。ブラウザのストレージ設定を確認してください");
          toast("背景画像を保存できませんでした。保存領域に接続できません");
          return;
        }
        const layout = normalizeCustomThemeBackgroundLayout(customThemeBackgroundLayout);
        const prepared = await prepareCustomThemeBackground(sourceBlob, layout.rotation);
        if (!prepared) {
          toast("画像を回転・変換できませんでした。このブラウザで対応する画像を選択してください");
          return;
        }
        const saved = await saveCustomThemeBackground(sourceBlob);
        if (!saved) {
          updateCustomThemeBackgroundStatus(true, "画像を端末内へ保存できませんでした。保存容量やブラウザの設定を確認してください");
          toast("背景画像を端末内へ保存できませんでした。保存容量やストレージ設定を確認してください");
          return;
        }
        if (!saveCustomThemeBackgroundLayout(layout)) {
          updateCustomThemeBackgroundStatus(true, "画像本体は保存されましたが、配置設定を保存できませんでした");
          toast("画像本体は保存されましたが、配置設定を保存できませんでした");
          return;
        }
        customThemeBackgroundLayout = layout;
        customThemeBackgroundPendingBlob = null;
        const applied = await setCustomThemeBackgroundBlob(sourceBlob, prepared);
        if (!applied) {
          toast("画像は保存されましたが、背景への適用に失敗しました");
          return;
        }
        applyTheme();
        updateCustomThemeBackgroundStatus(true, "背景画像とスマホ・PCの配置を保存しました");
        toast("カスタム背景画像と配置を保存しました");
      } catch (error) {
        console.error("Custom theme background save failed:", error);
        updateCustomThemeBackgroundStatus(true, "背景画像の保存中にエラーが発生しました。もう一度お試しください");
        toast("背景画像の保存中にエラーが発生しました");
      } finally {
        delete saveCustomThemeBackgroundButton.dataset.saving;
        saveCustomThemeBackgroundButton.disabled = !(customThemeBackgroundPendingBlob || customThemeBackgroundOriginalBlob);
      }
    });
  }
  const cancelCustomThemeBackgroundButton = document.getElementById("btnCancelCustomThemeBackground");
  if (cancelCustomThemeBackgroundButton) {
    cancelCustomThemeBackgroundButton.addEventListener("click", async () => {
      customThemeBackgroundPendingBlob = null;
      customThemeBackgroundLayout = readCustomThemeBackgroundLayout();
      const savedBlob = await loadCustomThemeBackground();
      await setCustomThemeBackgroundBlob(savedBlob);
      applyTheme();
      updateCustomThemeBackgroundStatus(!!savedBlob);
    });
  }
  if (el.btnClearCustomThemeBackground) {
    el.btnClearCustomThemeBackground.addEventListener("click", async () => {
      if (!customThemeBackgroundOriginalBlob) return;
      const removed = await deleteCustomThemeBackground();
      if (!removed) { toast("背景画像を削除できませんでした"); return; }
      try { localStorage.removeItem(CUSTOM_THEME_BACKGROUND_LAYOUT_KEY); } catch {}
      customThemeBackgroundLayout = normalizeCustomThemeBackgroundLayout(null);
      customThemeBackgroundPendingBlob = null;
      await setCustomThemeBackgroundBlob(null);
      applyTheme();
      toast("カスタム背景画像を削除しました");
    });
  }
  window.addEventListener("resize", () => {
    updateCustomThemeBackgroundPreviews();
    if (state.themeMode === "custom" && customThemeBackgroundObjectUrl) applyTheme();
  }, { passive: true });
  window.addEventListener("pagehide", event => {
    if (!event.persisted) {
      [customThemeBackgroundObjectUrl, customThemeBackgroundPreviewObjectUrl].forEach(url => {
        if (url) URL.revokeObjectURL(url);
      });
      customThemeBackgroundObjectUrl = null;
      customThemeBackgroundPreviewObjectUrl = null;
    }
  });
  if (el.accentColorInput) {
    el.accentColorInput.addEventListener("input", () => {
      const nextAccent = String(el.accentColorInput.value || "").trim();
      if (!/^#[0-9a-f]{6}$/i.test(nextAccent)) return;
      state.accentColor = nextAccent;
      saveState();
      applyTheme();
    });
  }
  if (el.btnResetAccentColor) {
    el.btnResetAccentColor.addEventListener("click", () => {
      state.accentColor = "#35D977";
      saveState();
      applyTheme();
    });
  }

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if(state.themeMode === "system") applyTheme();
  });

  function renderColorPickers(){
    const targets = [
      { grid: el.gridColor1, key: "c1" },
      { grid: el.gridColor2, key: "c2" },
      { grid: el.gridTextColor, key: "text" }
    ];

    targets.forEach(({ grid, key }) => {
      if(!grid) return;
      grid.innerHTML = "";
      const current = state.customTheme[key];
      COLOR_PALETTE_12.forEach(color => {
        const dot = document.createElement("div");
        dot.className = "colorDot" + (current === color ? " selected" : "");
        dot.style.background = color;
        dot.addEventListener("click", () => {
          state.customTheme[key] = color;
          saveState();
          applyTheme();
          renderColorPickers();
        });
        grid.appendChild(dot);
      });
    });

    if(el.sliderL1) el.sliderL1.value = state.customTheme.l1 !== undefined ? state.customTheme.l1 : 100;
    if(el.sliderL2) el.sliderL2.value = state.customTheme.l2 !== undefined ? state.customTheme.l2 : 100;
    if(el.sliderLText) el.sliderLText.value = state.customTheme.lText !== undefined ? state.customTheme.lText : 100;
    if(el.txtL1) el.txtL1.textContent = `${el.sliderL1.value}%`;
    if(el.txtL2) el.txtL2.textContent = `${el.sliderL2.value}%`;
    if(el.txtLText) el.txtLText.textContent = `${el.sliderLText.value}%`;

    const previewC1 = adjustColorLightness(state.customTheme.c1 || "#1d3557", state.customTheme.l1 !== undefined ? state.customTheme.l1 : 100);
    const previewC2 = adjustColorLightness(state.customTheme.c2 || "#121212", state.customTheme.l2 !== undefined ? state.customTheme.l2 : 100);
    document.querySelectorAll(".gradOption").forEach(opt => {
      opt.classList.toggle("selected", opt.dataset.deg === (state.customTheme.dir || "180deg"));
      const preview = opt.querySelector(".gradPreview");
      if (preview) preview.style.background = `linear-gradient(${opt.dataset.deg}, ${previewC1} 0%, ${previewC2} 100%)`;
    });
  }

  document.querySelectorAll(".gradOption").forEach(opt => {
    opt.addEventListener("click", () => {
      state.customTheme.dir = opt.dataset.deg;
      saveState();
      applyTheme();
      renderColorPickers();
    });
  });

  [{ slider: el.sliderL1, txt: el.txtL1, key: "l1" },
   { slider: el.sliderL2, txt: el.txtL2, key: "l2" },
   { slider: el.sliderLText, txt: el.txtLText, key: "lText" }].forEach(({ slider, txt, key }) => {
    if(!slider) return;
    slider.addEventListener("input", () => {
      const val = Number(slider.value);
      state.customTheme[key] = val;
      if (txt) txt.textContent = `${val}%`;
      saveState();
      applyTheme();
    });
  });

  function renderAudioInfo() {
    const container = document.getElementById("audioInfoContent");
    if (!container) return;
    const song = state.currentSong;
    const context = audioCtx;
    const extension = String(song?.name || "").match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toUpperCase();
    const mime = String(song?.mimeType || "").split(";")[0] || "不明";
    const dsp = [];
    if (state.eqState?.gains?.some(value => Math.abs(Number(value) || 0) > 0.05)) dsp.push("イコライザー");
    if (state.dMode && state.dMode !== "2D") dsp.push("立体音響 " + state.dMode);
    if (state.crossfade) dsp.push("クロスフェード");
    if (state.silenceSkip) dsp.push("無音スキップ");
    if (state.normalizeTrackVolume) dsp.push("曲音量補正");
    if (state.integratedLufsEnabled) dsp.push("Integrated LUFS");
    if (state.truePeakLimiterEnabled) dsp.push("True Peakリミッター");
    if (state.loudnessCompression > 0) dsp.push("ラウドネス圧縮");
    const routes = Array.isArray(state.outputRoutes) ? state.outputRoutes : [];
    const routeNames = routes.map(route => route?.label || route?.name || route?.deviceName).filter(Boolean);
    const sinkSpecified = !!(context?.sinkId || state.mainOutputDeviceId);
    const rows = [
      ["再生中の曲", song ? (song.title || song.name) : "再生していません"],
      ["ファイル形式", extension || mime],
      ["MIMEタイプ", mime],
      ["再生時間", song && Number.isFinite(Number(song.duration)) ? formatTrackDuration(song.duration) : "取得不可"],
      ["AudioContext状態", context?.state || "未初期化"],
      ["処理サンプルレート", context?.sampleRate ? context.sampleRate + " Hz" : "取得不可"],
      ["出力最大チャンネル数", context?.destination?.maxChannelCount ? String(context.destination.maxChannelCount) : "取得不可"],
      ["出力遅延", Number.isFinite(context?.outputLatency) ? (context.outputLatency * 1000).toFixed(1) + " ms" : (Number.isFinite(context?.baseLatency) ? (context.baseLatency * 1000).toFixed(1) + " ms（基準遅延）" : "取得不可")],
      ["出力先", sinkSpecified ? "個別出力先を指定" : "OS既定の出力先"],
      ["複数出力", state.speakerSettings?.multipleOutputEnabled ? (routeNames.length ? routeNames.join(" / ") : routes.length + "系統") : "オフ"],
      ["ビット深度", "ブラウザのデコード後は取得不可"],
      ["入力チャンネル数", "取得不可"],
      ["有効な音声処理", dsp.length ? dsp.join("・") : "追加処理なし"]
    ];
    container.replaceChildren();
    rows.forEach(([label, value]) => {
      const row = document.createElement("div");
      row.className = "audioInfoRow";
      const name = document.createElement("span");
      name.textContent = label;
      const content = document.createElement("strong");
      content.textContent = value;
      row.append(name, content);
      container.appendChild(row);
    });
  }

  document.getElementById("btnRefreshAudioInfo")?.addEventListener("click", renderAudioInfo);

  function renderEqualizer(){
    if(!el.eqPresetRow || !el.eqBands) return;
    el.eqPresetRow.innerHTML = "";
    const presetNames = Object.keys(EQ_PRESETS);
    const orderedPresetNames = presetNames;

    orderedPresetNames.forEach(pName => {
      const b = document.createElement("button");
      b.className = "btn small" + (state.eqState.preset === pName ? " active" : "");
      b.textContent = pName;
      b.addEventListener("click", () => {
        state.eqState.preset = pName;
        animateEqPreset(EQ_PRESETS[pName]);
        renderEqualizer();
      });
      el.eqPresetRow.appendChild(b);
    });

    el.eqBands.innerHTML = "";
    const labels = ["31Hz", "60Hz", "125Hz", "250Hz", "500Hz", "1kHz", "2kHz", "4kHz", "8kHz", "12kHz"];
    labels.forEach((lbl, idx) => {
      const gainVal = Math.max(-24, Math.min(24, Number(state.eqState.gains[idx]) || 0));
      state.eqState.gains[idx] = Math.round(gainVal * 10) / 10;
      const vBand = document.createElement("div");
      vBand.className = "vBand";
      vBand.innerHTML = `
        <span class="eqBandFrequency">${lbl}</span>
        <div class="vTrack">
          <span class="eqRail" aria-hidden="true"></span>
          <input type="range" class="vSlider" id="eqSlider_${idx}" min="-24" max="24" step="0.5" value="${Math.max(-24, Math.min(24, gainVal))}" aria-label="${lbl} イコライザー調整">
        </div>
        <button type="button" class="vVal eqValueButton" title="数値を手入力" id="eqVal_${idx}">${gainVal > 0 ? "+" + gainVal.toFixed(1) : gainVal.toFixed(1)}dB</button>
        <input hidden type="number" class="eqNumberInput" id="eqNumber_${idx}" min="-24" max="24" step="0.1" value="${gainVal.toFixed(1)}" inputmode="decimal" aria-label="${lbl} の手動数値（−24〜+24 dB、0.1 dB刻み）">
      `;
      const slider = vBand.querySelector(".vSlider");
      const numberInput = vBand.querySelector(".eqNumberInput");
      const valueButton = vBand.querySelector(".eqValueButton");
      valueButton.addEventListener("click", () => {
        valueButton.hidden = true;
        numberInput.hidden = false;
        numberInput.focus();
        numberInput.select();
      });
      numberInput.addEventListener("blur", () => {
        numberInput.hidden = true;
        valueButton.hidden = false;
      });
      const commitBandValue = (value, formatNumber = true, manualInput = false) => {
        const parsed = Number(value);
        if (!Number.isFinite(parsed)) return false;
        const limit = 24;
        const step = manualInput ? 10 : 2;
        const nextValue = Math.max(-limit, Math.min(limit, Math.round(parsed * step) / step));
        invalidateBufferedPcmProcessing();
        if (eqAnimId) cancelAnimationFrame(eqAnimId);
        state.eqState.preset = "Custom";
        state.eqState.gains[idx] = nextValue;
        if (slider) slider.value = String(Math.max(-24, Math.min(24, nextValue)));
        if (numberInput && formatNumber) numberInput.value = nextValue.toFixed(1);
        updatePresetButtonsUI();
        applyEqGains(0.05);
        updateEqUIValues();
        saveState();
        return true;
      };
      slider.addEventListener("input", () => commitBandValue(slider.value, true, false));
      numberInput.addEventListener("input", () => {
        if (numberInput.value.trim() === "") return;
        const parsed = Number(numberInput.value);
        if (!Number.isFinite(parsed) || parsed < -24 || parsed > 24) return;
        commitBandValue(parsed, false, true);
      });
      numberInput.addEventListener("change", () => {
        const parsed = numberInput.value.trim() === "" ? state.eqState.gains[idx] : Number(numberInput.value);
        commitBandValue(Number.isFinite(parsed) ? parsed : 0, true, true);
      });
      slider.parentElement.style.setProperty('--eq-fill', ((Number(slider.value) + 24) / 48 * 100) + '%');
      el.eqBands.appendChild(vBand);
    });
  }

  function updatePresetButtonsUI(){
    if (!el.eqPresetRow) return;
    const btns = el.eqPresetRow.querySelectorAll("button");
    btns.forEach(b => {
      b.classList.toggle("active", b.textContent === state.eqState.preset);
    });
  }

  function updateEqUIValues(){
    state.eqState.gains.forEach((g, idx) => {
      const slider = document.getElementById(`eqSlider_${idx}`);
      const numberInput = document.getElementById(`eqNumber_${idx}`);
      const valDisp = document.getElementById(`eqVal_${idx}`);
      if(slider) { slider.value = Math.max(-24, Math.min(24, g)); slider.parentElement.style.setProperty('--eq-fill', ((Number(slider.value) + 24) / 48 * 100) + '%'); }
      if(numberInput && document.activeElement !== numberInput) numberInput.value = Number(g).toFixed(1);
      if(valDisp) valDisp.textContent = (g > 0 ? "+" + g.toFixed(1) : g.toFixed(1)) + "dB";
    });
  }

  function animateEqPreset(targetGains) {
    invalidateBufferedPcmProcessing();
    if(eqAnimId) cancelAnimationFrame(eqAnimId);
    
    const startGains = [...state.eqState.gains];
    const duration = 300;
    const startTime = performance.now();

    function step(currentTime) {
      const elapsed = currentTime - startTime;
      const progress = Math.min(elapsed / duration, 1);
      const ease = 1 - Math.pow(1 - progress, 3);

      startGains.forEach((start, i) => {
        state.eqState.gains[i] = start + (targetGains[i] - start) * ease;
      });

      applyEqGains(0.05);
      updateEqUIValues();

      if (progress < 1) {
        eqAnimId = requestAnimationFrame(step);
      } else {
        state.eqState.gains = [...targetGains];
        applyEqGains(0.05);
        updateEqUIValues();
        saveState();
      }
    }

    eqAnimId = requestAnimationFrame(step);
  }

  function applyEqGains(timeConstant = 0.1){
    if(!filters.length) return;
    const now = audioCtx ? audioCtx.currentTime : 0;
    state.eqState.gains.forEach((g, i) => {
      if(filters[i]) {
        if(audioCtx) {
          filters[i].gain.setTargetAtTime(g, now, timeConstant);
        } else {
          filters[i].gain.value = g;
        }
      }
    });
    if (bufferedPlaybackMode && bufferedPlaybackEngine &&
        typeof bufferedPlaybackEngine.scheduleProcessingSettingsUpdate === "function") {
      bufferedPlaybackEngine.scheduleProcessingSettingsUpdate();
    }
  }

  if (el.btnEqReset) {
    el.btnEqReset.addEventListener("click", () => {
      state.eqState.preset = "Normal";
      animateEqPreset([0,0,0,0,0,0,0,0,0,0]);
      updatePresetButtonsUI();
    });
  }

  let artworkRenderGeneration = 0;

  function updateArtwork(song) {
    const renderGeneration = ++artworkRenderGeneration;
    const showVideo = song?.mediaType === "video" &&
      el.nowCoverBox && mediaElement instanceof HTMLVideoElement;
    if (showVideo) {
      mediaElement.classList.add("coverVideo");
      mediaElement.controls = false;
      mediaElement.playsInline = true;
      mediaElement.setAttribute("playsinline", "");
      mediaElement.setAttribute("webkit-playsinline", "");
      if (song.coverUrl) mediaElement.poster = song.coverUrl;
      else mediaElement.removeAttribute("poster");
      if (mediaElement.parentElement !== el.nowCoverBox) el.nowCoverBox.insertBefore(mediaElement, el.btnVideoFullscreen || null);
      if (el.nowCoverCanvas) el.nowCoverCanvas.hidden = mediaElement.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
      if (el.btnVideoFullscreen) el.btnVideoFullscreen.hidden = false;
    } else {
      if (mediaElement.parentElement === el.nowCoverBox) mediaElement.remove();
      mediaElement.classList.remove("coverVideo");
      mediaElement.removeAttribute("poster");
      if (el.nowCoverCanvas) el.nowCoverCanvas.hidden = false;
      if (el.btnVideoFullscreen) el.btnVideoFullscreen.hidden = true;
    }
    const drawCanvas = (canvas, size, useCover = true) => {
      if (!canvas) return;
      const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
      canvas.style.width = `${size}px`;
      canvas.style.height = `${size}px`;
      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      if (useCover && song?.coverUrl) {
        const coverUrl = song.coverUrl;
        const img = new Image();
        img.onload = () => {
          if (renderGeneration !== artworkRenderGeneration || song.coverUrl !== coverUrl) return;
          ctx.clearRect(0, 0, size, size);
          const scale = Math.max(size / img.width, size / img.height);
          const drawW = img.width * scale;
          const drawH = img.height * scale;
          const dx = (size - drawW) / 2;
          const dy = (size - drawH) / 2;
          ctx.drawImage(img, dx, dy, drawW, drawH);
        };
        img.onerror = () => {
          if (renderGeneration === artworkRenderGeneration) drawCanvas(canvas, size, false);
        };
        img.src = coverUrl;
        return;
      }
      const isLightTheme = document.body.classList.contains("theme-light");
      const themeTextColor = getComputedStyle(document.body).getPropertyValue("--text").trim();
      let themeTextRgb = null;
      const hexMatch = themeTextColor.match(/^#([0-9a-f]{6})$/i);
      const rgbMatch = themeTextColor.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
      if (hexMatch) {
        const hex = hexMatch[1];
        themeTextRgb = [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
      } else if (rgbMatch) {
        themeTextRgb = rgbMatch.slice(1, 4).map(value => Math.max(0, Math.min(255, Number(value))));
      }
      const linearize = value => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
      };
      const textLuminance = themeTextRgb
        ? 0.2126 * linearize(themeTextRgb[0]) + 0.7152 * linearize(themeTextRgb[1]) + 0.0722 * linearize(themeTextRgb[2])
        : (isLightTheme ? 0.05 : 0.9);
      const lightForeground = textLuminance > 0.45;
      // プレースホルダー自体に十分なコントラストを持たせ、カスタムテーマでも文字色の明暗に追従する。
      ctx.fillStyle = lightForeground ? "#202630" : "#eef2f6";
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = lightForeground ? "#f7f9fc" : "#26313d";
      const label = `no image #${window.__musicPlayerBuildRevision ?? "?"}`;
      // Fit the entire label to the artwork frame, including the current build number.
      const targetWidth = size * 0.88;
      ctx.font = `bold ${size}px sans-serif`;
      const labelWidth = ctx.measureText(label).width;
      const fontSize = Math.min(size * 0.22, labelWidth > 0 ? size * targetWidth / labelWidth : size * 0.1);
      ctx.font = `bold ${fontSize}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, size / 2, size / 2, size * 0.88);
    };
    drawCanvas(el.nowCoverCanvas, 160);
    drawCanvas(el.miniCoverCanvas, 32);
  }
  // 同じ再生要素の映像データが準備できたら、静止サムネイルから動画表示へ切り替える。
  mediaElement.addEventListener("loadeddata", () => {
    if (state.currentSong?.mediaType !== "video" ||
        mediaElement.currentSrc !== state.currentSong.url ||
        mediaElement.parentElement !== el.nowCoverBox) return;
    if (el.nowCoverCanvas) el.nowCoverCanvas.hidden = true;
    if (el.btnVideoFullscreen) el.btnVideoFullscreen.hidden = false;
  });

  // 動画をデコードできない場合は静止ジャケットへ戻し、黒い映像枠を残さない。
  mediaElement.addEventListener("error", () => {
    if (state.currentSong?.mediaType !== "video" ||
        mediaElement.currentSrc !== state.currentSong.url) return;
    if (mediaElement.parentElement === el.nowCoverBox) mediaElement.remove();
    mediaElement.classList.remove("coverVideo");
    if (el.nowCoverCanvas) el.nowCoverCanvas.hidden = false;
    if (el.btnVideoFullscreen) el.btnVideoFullscreen.hidden = true;
  });

  if (el.btnVideoFullscreen) {
    el.btnVideoFullscreen.addEventListener("click", async e => {
      e.stopPropagation();
      if (!(mediaElement instanceof HTMLVideoElement) ||
          state.currentSong?.mediaType !== "video" ||
          mediaElement.parentElement !== el.nowCoverBox) return;
      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen?.();
        } else if (mediaElement.requestFullscreen) {
          await mediaElement.requestFullscreen();
        } else if (mediaElement.webkitEnterFullscreen) {
          mediaElement.webkitEnterFullscreen();
        }
      } catch (err) {
        toast("映像を全画面表示できませんでした");
      }
    });
  }

  async function clearAllTracksFromDB() {
    if (!db) return false;
    return await new Promise(resolve => {
      try {
        const tx = db.transaction("tracks", "readwrite");
        tx.objectStore("tracks").clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch (e) {
        resolve(false);
      }
    });
  }

  async function resetAllFiles() {
    const cleared = await clearAllTracksFromDB();
    if (!cleared) {
      toast("保存データを消去できなかったため、リセットを中止しました。");
      return;
    }
    revokeAllObjectURLs();
    setPlaybackIntent(false);
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    state.playlist = [];
    state.playlistOrder = [];
    state.currentSong = null;
    resetTrackLoudnessNormalization();
    state.queue = [];
    state.favorites = [];
    state.playCounts = {};
    state.playHistory = {};
    state.playStats = {};
    state.playbackMonthly = {};
    state.playbackDaily = {};
    state.playbackEvents = [];
    state.bookmarks = {};
    state.playlists = {};
    state.smartPlaylistRules = [];
    state.playlistSettings = {};
    clearPlaylistContext();
    resetHomeCycle();
    try {
      localStorage.removeItem(STORAGE.lastSong);
      localStorage.removeItem(STORAGE.lastPosition);
      localStorage.removeItem(STORAGE.lastPlayback);
      localStorage.removeItem(STORAGE.savedQueues);
    } catch (e) {}
    if (el.folder) el.folder.value = "";
    const directoryInput = document.getElementById("folderDirectory");
    if (directoryInput) directoryInput.value = "";
    updateArtwork(null);
    updateTitleTextAndScroll(el.nowTitle, "未再生");
    updateTitleTextAndScroll(el.nowSub, "ファイルをドロップまたは選択してください");
    updateTitleTextAndScroll(el.miniTitle, "停止中");
    if (el.timeNow) el.timeNow.textContent = "0:00";
    if (el.timeAll) el.timeAll.textContent = "0:00";
    if (el.miniTimeNow) el.miniTimeNow.textContent = "0:00";
    if (el.miniTimeAll) el.miniTimeAll.textContent = "0:00";
    if (el.progress) el.progress.value = "0";
    if (el.miniProgress) el.miniProgress.value = "0";
    if (el.btnFav) { el.btnFav.textContent = "☆"; el.btnFav.classList.remove("active"); }
    try { if ("mediaSession" in navigator) { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = "paused"; } } catch (e) {}
    lastStatsTime = 0;
    updatePlayPauseUI();
    saveState();
    renderAll();
    toast("全ファイルをリセットしました");
  }

  if (el.btnResetFiles) {
    el.btnResetFiles.addEventListener("click", () => {
      showInSiteConfirm(
        "保存された全ファイルを削除しますか？",
        "曲ファイル、プレイリスト、キュー、お気に入りなどの音楽データをすべて削除します。設定はそのままです。",
        () => { resetAllFiles(); },
        "すべて削除"
      );
    });
  }

  if (el.btnResetSettings) {
    el.btnResetSettings.addEventListener("click", () => {
      showInSiteConfirm(
        "すべての設定を初期化しますか？",
        "音楽ファイルやプレイリストなどのデータは残したまま、設定だけを初回アクセス時の状態に戻します。",
        async () => {
          // IndexedDBの削除が成功するまでは、他の設定や保存データに触れない。
          const backgroundDeleted = await deleteCustomThemeBackground();
          if (!backgroundDeleted) {
            toast("背景画像の削除に失敗したため、設定の初期化を中止しました。時間をおいて再試行してください。");
            return;
          }

          appendSettingsHistory([{name:"すべての設定をリセット"}]);
          [
            STORAGE.eqState,
            STORAGE.volume,
            STORAGE.pitch,
            STORAGE.shuffle,
            STORAGE.repeat,
            STORAGE.favOnly,
            STORAGE.themeMode,
            STORAGE.customTheme,
            STORAGE.accentColor,
            STORAGE.crossfade,
            STORAGE.silenceSkip,
            STORAGE.dMode,
            STORAGE.waveMode,
            STORAGE.clippingProtection,
            STORAGE.channelLeft,
            STORAGE.channelRight,
            STORAGE.micMonitorVolume,
            STORAGE.micFeedbackProtection,
            STORAGE.mainOutputDevice,
            STORAGE.speakerSettings,
            STORAGE.outputRoutes,
            STORAGE.micFeedbackStrength,
            STORAGE.normalizeTrackVolume,
            STORAGE.outputLevelDb,
            STORAGE.loudnessCompression,
            STORAGE.integratedLufsEnabled,
            STORAGE.integratedLufsTarget,
            STORAGE.truePeakLimiterEnabled,
            STORAGE.truePeakCeiling,
            STORAGE.speakerPairSwap,
            STORAGE.visualizerSettings,
            STORAGE.visualizerModeSettings,
            STORAGE.playlistSettings,
            STORAGE.homeLayout,
            STORAGE.resumePosition,
            STORAGE.lastSong,
            STORAGE.lastPosition
          ].forEach(key => localStorage.removeItem(key));

          if (sleepTimerId) clearTimeout(sleepTimerId);
          if (sleepIntervalId) clearInterval(sleepIntervalId);

          try { localStorage.removeItem(CUSTOM_THEME_BACKGROUND_LAYOUT_KEY); } catch {}
          location.reload();
        },
        "初期化"
      );
    });
  }