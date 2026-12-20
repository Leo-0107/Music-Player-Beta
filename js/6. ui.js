      showInSiteConfirm("再生履歴を削除しますか？", "再生履歴と再生回数のデータを削除します。", () => {
        state.playCounts = {};
        state.playHistory = {};
        state.playStats = {};
        saveState();
        renderStats();
        renderSongList();
        toast("再生履歴を削除しました");
      });
    });
  }

  const networkStatusElement = document.getElementById("networkStatus");
  let networkProbeSequence = 0;
  let activeNetworkProbeController = null;
  const NETWORK_PROBE_TIMEOUT_MS = 3000;
  const NETWORK_PROBE_INTERVAL_MS = 5000;
  const NETWORK_PROBE_URLS = [
    "https://www.gstatic.com/generate_204",
    "https://www.google.com/generate_204",
    "https://cloudflare.com/cdn-cgi/trace",
    "https://1.1.1.1/cdn-cgi/trace"
  ];

  async function probeInternetConnection(signal) {
    const checks = NETWORK_PROBE_URLS.map(async endpoint => {
      const probeUrl = new URL(endpoint);
      probeUrl.searchParams.set("mp-network-check", String(Date.now()));
      const response = await fetch(probeUrl.href, {
        method: "GET", mode: "no-cors", cache: "no-store",
        credentials: "omit", redirect: "follow", signal
      });
      if (response.type === "opaque" || (response.ok && response.status === 204)) return true;
      throw new Error("Internet connectivity probe did not receive a valid response");
    });
    return Promise.any(checks);
  }

  // range thumbの中心位置は両端からthumb半径分だけ内側になるため、
  // 背景gradientの終端も実際のthumb中心座標へ合わせる。
  function updateMiniProgressVisual(value) {
    const range = el.miniProgress;
    if (!range) return;
    const width = range.getBoundingClientRect().width;
    const wrap = range.closest(".miniProgressWrap");
    if (!wrap) return;
    const thumbSize = wrap.classList.contains("is-scrubbing") ? 6 : 3;
    const progress = Math.min(100, Math.max(0, Number(value) || 0));
    const position = thumbSize / 2 + (progress / 100) * Math.max(0, width - thumbSize);
    // バーの終端と独立したつまみを同一のCSS座標で描画する。
    wrap.style.setProperty("--mini-progress-position", `${position}px`);
    wrap.style.setProperty("--mini-progress-size", `${thumbSize}px`);
  }

  function updateRangeProgressVisual(input) {
    if (!input || input.type !== "range" || input.id === "miniProgress") return;
    const min = input.min === "" ? 0 : Number(input.min);
    const max = input.max === "" ? 100 : Number(input.max);
    if (!Number.isFinite(min) || !Number.isFinite(max)) return;
    const value = Number(input.value);
    if (!Number.isFinite(value) || max <= min) return;
    const percent = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
    input.style?.setProperty("--range-progress", `${percent}%`);
  }

  window.__musicPlayerUpdateRangeProgress = updateRangeProgressVisual;
  document.querySelectorAll('input[type="range"]').forEach(updateRangeProgressVisual);
  document.addEventListener("input", event => updateRangeProgressVisual(event.target));

  function renderNetworkStatus(status) {
    if (!networkStatusElement) return;
    const labels = { online: "オンライン", offline: "オフライン", uncertain: "接続確認できず", checking: "接続確認中" };
    networkStatusElement.textContent = labels[status] || labels.checking;
    networkStatusElement.classList.toggle("isOnline", status === "online");
    networkStatusElement.classList.toggle("isOffline", status === "offline");
    networkStatusElement.classList.toggle("isChecking", status === "checking");
    networkStatusElement.classList.toggle("isUncertain", status === "uncertain");
    window.__musicPlayerNetworkStatus = status;
    networkStatusElement.title = status === "online" ? "インターネットへ接続できます" :
      status === "offline" ? "端末がオフライン状態を報告しています" :
      status === "uncertain" ? "外部接続先へ到達できず、インターネット接続を確定できません" : "インターネット接続を確認しています";
  }
  function markNetworkStatusOffline() {
    networkProbeSequence++;
    if (activeNetworkProbeController) {
      activeNetworkProbeController.abort();
      activeNetworkProbeController = null;
    }
    renderNetworkStatus("offline");
  }
  async function updateNetworkStatus() {
    const sequence = ++networkProbeSequence;
    if (activeNetworkProbeController) {
      activeNetworkProbeController.abort();
      activeNetworkProbeController = null;
    }
    if (navigator.onLine === false) { renderNetworkStatus("offline"); return; }
    if (document.visibilityState === "hidden") return;
    const controller = new AbortController();
    activeNetworkProbeController = controller;
    if (!networkStatusElement?.classList.contains("isOnline")) renderNetworkStatus("checking");
    const timeoutId = window.setTimeout(() => controller.abort(), NETWORK_PROBE_TIMEOUT_MS);
    try {
      // アプリ配信元の到達性ではなく、外部ネットワークへの実通信で判定する。
      // 2つの独立した接続確認先のうち、どちらか一方に到達できればオンライン。
      const reachable = await probeInternetConnection(controller.signal);
      controller.abort();
      if (sequence === networkProbeSequence && activeNetworkProbeController === controller) {
        renderNetworkStatus(reachable ? "online" : "uncertain");
      }
    } catch {
      if (sequence === networkProbeSequence && activeNetworkProbeController === controller) {
        if (navigator.onLine === false) renderNetworkStatus("offline");
        else if (navigator.onLine === true) renderNetworkStatus("online");
        else renderNetworkStatus("uncertain");
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (activeNetworkProbeController === controller) activeNetworkProbeController = null;
    }
  }
  updateNetworkStatus();
  window.addEventListener("online", updateNetworkStatus);
  window.addEventListener("offline", markNetworkStatusOffline);
  window.addEventListener("focus", updateNetworkStatus);
  window.addEventListener("pageshow", updateNetworkStatus);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") updateNetworkStatus();
    else {
      networkProbeSequence++;
      if (activeNetworkProbeController) {
        activeNetworkProbeController.abort();
        activeNetworkProbeController = null;
      }
    }
  });
  window.setInterval(updateNetworkStatus, NETWORK_PROBE_INTERVAL_MS);

  function renderAll(){
    renderSongList();
    renderQueue();
    renderPlaylists();
    renderStats();
  }

  audio.addEventListener("loadstart", () => {
    resetWaveAnalysisForTrack(true);
    requestWaveStaticFrame();
  });

  audio.addEventListener("emptied", () => {
    resetWaveAnalysisForTrack(true);
    requestWaveStaticFrame();
  });

  audio.addEventListener("play", () => {
    resetWaveAnalysisForTrack();
    trackPlaybackEvent("play");
    updatePlayPauseUI();
    if (typeof startOutputBridge === "function") {
      startOutputBridge().catch(() => {});
    }
    if (typeof drawWave === "function" && drawWave._wave3DHistory) {
      // 曲が変わっても3D波形の履歴は継続させる。
      // 実際の曲変更・シーク判定はdrawWave側で行う。
      drawWave._wave3DSampleElapsed = 0;
      drawWave._wave3DLastAudioTime = -1;
      drawWave._wave3DLastSampleTime = -1;
    }
    lastFrameTime = performance.now();
    if (typeof drawWave === "function") drawWave._lastSpatialAudioTime = audioCtx?.currentTime;
    waveTimeDisplayElapsed = WAVE_TIME_UPDATE_INTERVAL;
    if (typeof drawWave === "function") drawWave._wave3DPauseFade = 1;
    startWaveAnimation();
  });

  audio.addEventListener("pause", () => {
    trackPlaybackEvent("pause");
    recordPartialPlayIfNeeded?.();
    updatePlayPauseUI();
    if (typeof drawWave === "function" && drawWave._wave3DHistory) {
      drawWave._wave3DSampleElapsed = 0;
      drawWave._wave3DLastAudioTime = Number(audio.currentTime) || 0;
      drawWave._wave3DLastSampleTime = -1;
      drawWave._wave3DPauseFade = 1;
    }
    waveTimeDisplayElapsed = 0;
    requestWaveVisualDecay?.();
  });

  audio.addEventListener("playing", () => {
    trackPlaybackEvent("playing");
    updatePlayPauseUI();
  });

  audio.addEventListener("waiting", () => {
    trackPlaybackEvent("waiting");
    updatePlayPauseUI();
  });

  let lastStatsTime = 0;
  const playbackStats = {
    sessionStartedAt: Date.now(), playCount: 0, waitingCount: 0, stalledCount: 0,
    bufferingTotalMs: 0, bufferingStartedAt: 0, timeUpdateCount: 0,
    maxTimeUpdateGapMs: 0, longGapCount: 0, lastTimeUpdateAt: 0,
    visibilityChangeResetCount: 0,
    seekInProgress: false, errorCount: 0, lastErrorCode: 0,
    lastEvent: "initialized", lastEventAt: Date.now(), recentEvents: []
  };

  function trackPlaybackEvent(name) {
    const now = performance.now();
    playbackStats.lastEvent = name;
    playbackStats.lastEventAt = Date.now();
    playbackStats.recentEvents.push({ event: name, at: Date.now() });
    if (playbackStats.recentEvents.length > 16) playbackStats.recentEvents.shift();
    if (name === "play") {
      playbackStats.playCount++;
      playbackStats.lastTimeUpdateAt = 0;
    }
    if (name === "waiting") playbackStats.waitingCount++;
    if (name === "stalled") playbackStats.stalledCount++;
    if (name === "error") {
      playbackStats.errorCount++;
      playbackStats.lastErrorCode = Number(audio.error?.code) || 0;
    }
    if (name === "seeking") {
      playbackStats.seekInProgress = true;
      playbackStats.lastTimeUpdateAt = 0;
    }
    if (name === "seeked") {
      playbackStats.seekInProgress = false;
      playbackStats.lastTimeUpdateAt = 0;
    }
    if (name === "pause" || name === "ended") playbackStats.lastTimeUpdateAt = 0;
    if (name === "waiting" || name === "stalled") {
      if (!playbackStats.bufferingStartedAt) playbackStats.bufferingStartedAt = now;
    } else if (name === "playing" || name === "canplay" || name === "canplaythrough" || name === "pause" || name === "ended") {
      if (playbackStats.bufferingStartedAt) {
        playbackStats.bufferingTotalMs += Math.max(0, now - playbackStats.bufferingStartedAt);
        playbackStats.bufferingStartedAt = 0;
      }
    }
  }

  function getPlaybackStatsSnapshot() {
    const bufferingNow = playbackStats.bufferingStartedAt
      ? Math.max(0, performance.now() - playbackStats.bufferingStartedAt)
      : 0;
    return {
      source: "HTMLAudioElement",
      contentType: state.currentSong?.mediaType === "youtube" ? "YouTube (別診断)" : "local media",
      activeLocalPlayback: !audio.paused && state.currentSong?.mediaType !== "youtube",
      visibilityState: document.visibilityState,
      sessionStartedAt: new Date(playbackStats.sessionStartedAt).toISOString(),
      playCount: playbackStats.playCount,
      waitingCount: playbackStats.waitingCount,
      stalledCount: playbackStats.stalledCount,
      bufferingTotalMs: Math.round(playbackStats.bufferingTotalMs + bufferingNow),
      timeUpdateCount: playbackStats.timeUpdateCount,
      maxTimeUpdateGapMs: Math.round(playbackStats.maxTimeUpdateGapMs),
      longGapCount: playbackStats.longGapCount,
      visibilityChangeResetCount: playbackStats.visibilityChangeResetCount,
      errorCount: playbackStats.errorCount,
      lastErrorCode: playbackStats.lastErrorCode,
      currentTime: Number(audio.currentTime) || 0,
      readyState: Number(audio.readyState) || 0,
      networkState: Number(audio.networkState) || 0,
      paused: !!audio.paused,
      lastEvent: playbackStats.lastEvent,
      recentEvents: playbackStats.recentEvents.slice(-10)
    };
  }
  window.__musicPlayerGetPlaybackStats = getPlaybackStatsSnapshot;

  document.addEventListener("visibilitychange", () => {
    playbackStats.lastTimeUpdateAt = 0;
    playbackStats.visibilityChangeResetCount++;
    playbackStats.lastEvent = document.visibilityState === "hidden" ? "page-hidden" : "page-visible";
    playbackStats.lastEventAt = Date.now();
  });

  audio.addEventListener("stalled", () => trackPlaybackEvent("stalled"));
  audio.addEventListener("canplay", () => trackPlaybackEvent("canplay"));
  audio.addEventListener("canplaythrough", () => trackPlaybackEvent("canplaythrough"));
  audio.addEventListener("error", () => trackPlaybackEvent("error"));
  audio.addEventListener("seeking", () => trackPlaybackEvent("seeking"));
  audio.addEventListener("seeked", () => trackPlaybackEvent("seeked"));
  audio.addEventListener("seeked", () => savePlaybackMemory(true));

  const syncProgressBars = (value, source = null) => {
    const safeValue = Math.max(0, Math.min(100, Number(value) || 0));
    if (source !== "main" && el.progress) {
      el.progress.value = safeValue;
      updateRangeProgressVisual(el.progress);
    }
    if (source !== "mini" && el.miniProgress) {
      el.miniProgress.value = safeValue;
      updateMiniProgressVisual(safeValue);
    }
  };

  audio.addEventListener("timeupdate", () => {
    updateTrackLoudnessNormalization();
    if (!audio.paused && state.currentSong) savePlaybackMemory();
    const statsNow = performance.now();
    if (playbackStats.lastTimeUpdateAt && !playbackStats.seekInProgress &&
        document.visibilityState === "visible" && !audio.paused) {
      const gap = statsNow - playbackStats.lastTimeUpdateAt;
      playbackStats.maxTimeUpdateGapMs = Math.max(playbackStats.maxTimeUpdateGapMs, gap);
      // timeupdateはブラウザが発火頻度を調整するため、表示中かつ再生中の長い間隔だけを参考値として記録する。
      if (gap > 1500 && audio.readyState >= 3) playbackStats.longGapCount++;
    }
    playbackStats.lastTimeUpdateAt = document.visibilityState === "visible" ? statsNow : 0;
    playbackStats.timeUpdateCount++;
    const dur = Number(audio.duration);
    const cur = Number(audio.currentTime) || 0;
    if (!audio.paused && state.currentSong && lastStatsTime > 0) {
      recordPlaybackTime(Math.min(1.5, Math.max(0, cur - lastStatsTime)));
    }
    lastStatsTime = cur;

    if (el.timeNow) el.timeNow.textContent = fmtTime(cur);
    if (el.timeAll) el.timeAll.textContent = Number.isFinite(dur) && dur > 0 ? fmtTime(dur) : "0:00";
    if (el.miniTimeNow) el.miniTimeNow.textContent = fmtTime(cur);
    if (el.miniTimeAll) el.miniTimeAll.textContent = Number.isFinite(dur) && dur > 0 ? fmtTime(dur) : "0:00";

    if(!audio.duration) return;
    if(!isSlidingRange) {
      syncProgressBars((cur / dur) * 100);
    }
    if (cur > 30 || (dur > 0 && cur / dur > 0.5)) {
      recordPlayCount();
    }

    updateMediaSessionPosition();
  });

  audio.addEventListener("pause", () => {
    if (Number(audio.currentTime) > 0) savePlaybackMemory(true);
  });
  audio.addEventListener("ended", () => savePlaybackMemory(true));

  audio.addEventListener("loadedmetadata", () => {
    const dur = Number(audio.duration);
    const text = Number.isFinite(dur) && dur > 0 ? fmtTime(dur) : "0:00";
    if (el.timeAll) el.timeAll.textContent = text;
    if (el.miniTimeNow) el.miniTimeNow.textContent = fmtTime(audio.currentTime || 0);
    if (el.miniTimeAll) el.miniTimeAll.textContent = text;
    const progress = Number.isFinite(dur) && dur > 0 ? (Number(audio.currentTime) / dur) * 100 : 0;
    syncProgressBars(progress);
  });

  audio.addEventListener("ended", () => {
    trackPlaybackEvent("ended");
    recordPlaybackTime(Math.min(1.5, Math.max(0, (Number(audio.duration) || 0) - (Number(lastStatsTime) || 0))));
    lastStatsTime = 0;
    releaseWakeLock();
    if (sleepTimerPendingStop && sleepTimerPendingSongName === state.currentSong?.name) {
      sleepTimerPendingStop = false;
      sleepTimerPendingSongName = null;
      setPlaybackIntent(false);
      audio.pause();
      if (sleepIntervalId) clearInterval(sleepIntervalId);
      sleepIntervalId = null;
      if (sleepTimerId) clearTimeout(sleepTimerId);
      sleepTimerId = null;
      sleepTimerEnd = null;
      if (el.timerStatus) el.timerStatus.textContent = "タイマーOFF";
      toast("現在の曲が終了したため再生を停止しました");
      return;
    }
    if (state.activePlaylistName) {
      advanceTrackPreservingNavigation();
      return;
    }
    if(state.repeat) {
      audio.currentTime = 0;
      audio.play().then(() => requestWakeLock()).catch(()=>{});
    } else {
      advanceTrackPreservingNavigation();
    }
  });

  if (el.progress) {
    let mainProgressPointerId = null;
    const finishMainProgressScrub = event => {
      if (mainProgressPointerId === null) return;
      if (Number.isFinite(event?.pointerId) && event.pointerId !== mainProgressPointerId) return;
      mainProgressPointerId = null;
      isSlidingRange = false;
    };
    el.progress.addEventListener("pointerdown", event => {
      mainProgressPointerId = event.pointerId;
      isSlidingRange = true;
    });
    window.addEventListener("pointerup", finishMainProgressScrub, true);
    window.addEventListener("pointercancel", finishMainProgressScrub, true);
    el.progress.addEventListener("lostpointercapture", finishMainProgressScrub);
    window.addEventListener("blur", finishMainProgressScrub);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") finishMainProgressScrub();
    });
    el.progress.addEventListener("input", () => {
      const value = Number(el.progress.value) || 0;
      syncProgressBars(value, "main");
      if (Number.isFinite(Number(audio.duration)) && audio.duration > 0) {
        audio.currentTime = (value / 100) * audio.duration;
      }
    });
  }

  if (el.miniProgress) {
    const miniProgressWrap = el.miniProgress.closest(".miniProgressWrap");
    let miniProgressPointerId = null;
    let miniProgressSeekFrame = 0;
    let miniProgressPendingValue = null;
    const flushMiniProgressSeek = () => {
      if (miniProgressSeekFrame) {
        cancelAnimationFrame(miniProgressSeekFrame);
        miniProgressSeekFrame = 0;
      }
      if (miniProgressPendingValue === null) return;
      const value = miniProgressPendingValue;
      miniProgressPendingValue = null;
      if (window.__musicPlayerSeekYoutubeProgress?.(value)) return;
      const duration = Number(audio.duration);
      if (Number.isFinite(duration) && duration > 0) {
        audio.currentTime = (value / 100) * duration;
      }
    };
    const scheduleMiniProgressSeek = () => {
      if (miniProgressSeekFrame) return;
      miniProgressSeekFrame = requestAnimationFrame(() => {
        miniProgressSeekFrame = 0;
        const value = miniProgressPendingValue;
        miniProgressPendingValue = null;
        if (value !== null && window.__musicPlayerSeekYoutubeProgress?.(value)) return;
        const duration = Number(audio.duration);
        if (value !== null && Number.isFinite(duration) && duration > 0) {
          audio.currentTime = (value / 100) * duration;
        }
      });
    };
    const finishMiniProgressScrub = event => {
      if (miniProgressPointerId === null) return;
      if (Number.isFinite(event?.pointerId) && event.pointerId !== miniProgressPointerId) return;
      flushMiniProgressSeek();
      miniProgressPointerId = null;
      isSlidingRange = false;
      miniProgressWrap?.classList.remove("is-scrubbing");
      updateMiniProgressVisual(Number(el.miniProgress.value));
    };
    el.miniProgress.addEventListener("pointerdown", event => {
      miniProgressPointerId = event.pointerId;
      isSlidingRange = true;
      miniProgressWrap?.classList.add("is-scrubbing");
      updateMiniProgressVisual(Number(el.miniProgress.value));
    });
    window.addEventListener("pointerup", finishMiniProgressScrub, true);
    window.addEventListener("pointercancel", finishMiniProgressScrub, true);
    el.miniProgress.addEventListener("lostpointercapture", finishMiniProgressScrub);
    window.addEventListener("blur", finishMiniProgressScrub);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") finishMiniProgressScrub();
    });
    el.miniProgress.addEventListener("input", () => {
      const miniProgressValue = Number(el.miniProgress.value) || 0;
      syncProgressBars(miniProgressValue, "mini");
      miniProgressPendingValue = miniProgressValue;
      scheduleMiniProgressSeek();
    });
  }

  if (el.btnPlay) el.btnPlay.addEventListener("click", playPause);
  if (el.miniPlay) el.miniPlay.addEventListener("click", playPause);
  if (el.btnPrev) el.btnPrev.addEventListener("click", prevTrack);
  if (el.miniPrev) el.miniPrev.addEventListener("click", prevTrack);
  if (el.btnNext) el.btnNext.addEventListener("click", () => nextTrack(false));
  if (el.miniNext) el.miniNext.addEventListener("click", () => nextTrack(false));

  if (el.btnRewind10) el.btnRewind10.addEventListener("click", () => { audio.currentTime = Math.max(0, audio.currentTime - 10); });
  if (el.btnForward10) el.btnForward10.addEventListener("click", () => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 10); });

  if (el.btnFav) {
    el.btnFav.addEventListener("click", () => {
      if(state.currentSong) toggleFav(state.currentSong.name);
    });
  }

  if (el.btnMainShuffle) {
    el.btnMainShuffle.addEventListener("click", () => {
      state.shuffle = !state.shuffle;
      resetHomeCycle();
      saveState();
      el.btnMainShuffle.classList.toggle("active", state.shuffle);
      renderQueue();
      toast(`シャッフル: ${state.shuffle ? "ON" : "OFF"}`);
    });
    el.btnMainShuffle.classList.toggle("active", state.shuffle);
  }

  if (el.btnMainRepeat) {
    el.btnMainRepeat.addEventListener("click", () => {
      state.repeat = !state.repeat;
      saveState();
      el.btnMainRepeat.classList.toggle("active", state.repeat);
      toast(`リピート: ${state.repeat ? "ON" : "OFF"}`);
    });
    el.btnMainRepeat.classList.toggle("active", state.repeat);
  }

  if (el.pillFavs) {
    el.pillFavs.addEventListener("click", () => {
      state.favOnly = !state.favOnly;
      el.pillFavs.classList.toggle("active", state.favOnly);
      renderSongList();
    });
  }

  if (el.search) {
    el.search.addEventListener("input", e => {
      state.search = e.target.value;
      resetHomeCycle();
      renderSongList();
    });
  }

  if (el.playbackRate) {
    el.playbackRate.addEventListener("input", e => {
      currentRate = Math.max(0.1, Math.min(1.9, snapToDefault(Number(e.target.value), 1, 0.08)));
      e.target.value = currentRate;
      if (el.customRateInput) el.customRateInput.value = currentRate.toFixed(2);
      applyPitchAndRate();
    });
  }

  if (el.customRateInput) {
    el.customRateInput.addEventListener("change", e => {
      let v = Number(e.target.value);
      if (v < 0.1) v = 0.1;
      if (v > 10) v = 10;
      currentRate = snapToDefault(v, 1, 0.08);
      if (el.playbackRate) el.playbackRate.value = Math.min(1.9, Math.max(0.1, currentRate));
      applyPitchAndRate();
    });
  }

  if (el.pitchShift) {
    el.pitchShift.addEventListener("input", e => {
      state.pitchSemitones = Math.max(-12, Math.min(12, snapToDefault(Number(e.target.value), 0, 0.75)));
      e.target.value = state.pitchSemitones;
      saveState();
      applyPitchAndRate();
    });
  }

  if (el.btnCrossfade) {
    el.btnCrossfade.addEventListener("click", () => {
      state.crossfade = !state.crossfade;
      saveState();
      el.btnCrossfade.textContent = `クロスフェード: ${state.crossfade ? "ON" : "OFF"}`;
      el.btnCrossfade.classList.toggle("active", state.crossfade);
    });
    el.btnCrossfade.textContent = `クロスフェード: ${state.crossfade ? "ON" : "OFF"}`;
    el.btnCrossfade.classList.toggle("active", state.crossfade);
  }

  const resumePositionToggle = document.getElementById("resumePosition");
  if (resumePositionToggle) {
    resumePositionToggle.checked = state.resumePosition === true;
    resumePositionToggle.addEventListener("change", () => {
      state.resumePosition = resumePositionToggle.checked;
      saveState();
      if (state.resumePosition) {
        savePlaybackMemory(true);
      } else {
        try { localStorage.removeItem(STORAGE.lastPosition); } catch (e) {}
      }
    });
  }

  if (el.btnSilenceSkip) {
    el.btnSilenceSkip.addEventListener("click", () => {
      state.silenceSkip = !state.silenceSkip;
      silenceTimer = 0;
      saveState();
      el.btnSilenceSkip.textContent = `無音スキップ: ${state.silenceSkip ? "ON" : "OFF"}`;
      el.btnSilenceSkip.classList.toggle("active", state.silenceSkip);
    });
    el.btnSilenceSkip.textContent = `無音スキップ: ${state.silenceSkip ? "ON" : "OFF"}`;
    el.btnSilenceSkip.classList.toggle("active", state.silenceSkip);
  }

  if (el.pannerSlider) {
    el.pannerSlider.addEventListener("input", e => {
      state.panValue = Math.max(-1, Math.min(1, snapToDefault(Number(e.target.value), 0, 0.08)));
      e.target.value = state.panValue;
      if (pannerNode) pannerNode.pan.value = state.panValue;
      if (el.pannerValText) {
        if (state.panValue === 0) el.pannerValText.textContent = "中央";
        else if (state.panValue < 0) el.pannerValText.textContent = `左 (${Math.abs(Math.round(state.panValue * 100))}%)`;
        else el.pannerValText.textContent = `右 (${Math.round(state.panValue * 100)}%)`;
      }
    });
  }

  if (el.btnThemeSystem) el.btnThemeSystem.addEventListener("click", () => { state.themeMode = "system"; saveState(); applyTheme(); });
  if (el.btnThemeDark) el.btnThemeDark.addEventListener("click", () => { state.themeMode = "dark"; saveState(); applyTheme(); });
  if (el.btnThemeLight) el.btnThemeLight.addEventListener("click", () => { state.themeMode = "light"; saveState(); applyTheme(); });
  if (el.btnThemeCustom) el.btnThemeCustom.addEventListener("click", () => { state.themeMode = "custom"; saveState(); applyTheme(); renderColorPickers(); });

  let sleepTimerPendingSongName = null;

  function setSleepTimer(minutes) {
    if (sleepTimerId) clearTimeout(sleepTimerId);
    if (sleepIntervalId) clearInterval(sleepIntervalId);
    sleepTimerId = null;
    sleepIntervalId = null;
    sleepTimerPendingStop = false;
    sleepTimerPendingSongName = null;

    if (minutes === "off" || minutes <= 0) {
      sleepTimerEnd = null;
      if (el.timerStatus) el.timerStatus.textContent = "タイマーOFF";
      toast("スリープタイマーを解除しました");
      return;
    }

    const ms = minutes * 60 * 1000;
    sleepTimerEnd = Date.now() + ms;

    const updateTimerText = () => {
      const remain = Math.max(0, Math.ceil((sleepTimerEnd - Date.now()) / 1000));
      if (remain <= 0) {
        if (el.timerStatus) el.timerStatus.textContent = "現在の曲の終了待ち";
        if (sleepIntervalId) clearInterval(sleepIntervalId);
        sleepIntervalId = null;
        return;
      }
      const m = Math.floor(remain / 60);
      const s = remain % 60;
      if (el.timerStatus) el.timerStatus.textContent = `自動停止まで: ${m}分${s}秒`;
    };

    updateTimerText();
    sleepIntervalId = setInterval(updateTimerText, 1000);

    sleepTimerId = setTimeout(() => {
      sleepTimerId = null;
      if (!audio.paused && state.currentSong) {
        sleepTimerPendingStop = true;
        sleepTimerPendingSongName = state.currentSong?.name || null;
        if (el.timerStatus) el.timerStatus.textContent = "現在の曲の終了待ち";
        toast("タイマー時間になりました。現在の曲の終了後に停止します");
        return;
      }
      setPlaybackIntent(false);
      audio.pause();
      releaseWakeLock();
      if (sleepIntervalId) clearInterval(sleepIntervalId);
      sleepIntervalId = null;
      sleepTimerEnd = null;
      toast("スリープタイマーにより再生を停止しました");
      if (el.timerStatus) el.timerStatus.textContent = "タイマーOFF";
    }, ms);

    toast(`${minutes}分後に自動停止します`);
  }

  document.querySelectorAll("[data-timer]").forEach(btn => {
    btn.addEventListener("click", () => {
      const t = btn.dataset.timer;
      if (t === "off") setSleepTimer("off");
      else setSleepTimer(Number(t));
    });
  });

  if (el.btnSetCustomTimer && el.customTimerInput) {
    const applyCustomTimer = () => {
      const v = Number(el.customTimerInput.value);
      if (v > 0) setSleepTimer(v);
    };
    el.btnSetCustomTimer.addEventListener("click", applyCustomTimer);
    el.customTimerInput.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        applyCustomTimer();
      }
    });
  }

  let waveViewYaw = 0;
  let waveViewPitch = 0;
  let waveViewDragging = false;
  let waveViewPointerId = null;
  let waveViewLastX = 0;
  let waveViewLastY = 0;
  let visualizerFrameTime = 16.67;
  let visualizerLastRenderedAt = 0;
  let visualizerDisplayUpdateAt = 0;
  let waveAnalysisTrackKey = null;

  function isInconsistentBroadbandSpectrum(frequencyData, timeData) {
    if (!frequencyData?.length || !timeData?.length) return false;
    let activeBins = 0;
    for (let i = 0; i < frequencyData.length; i++) {
      if ((Number(frequencyData[i]) || 0) >= 12) activeBins++;
    }
    // 全帯域に値があるのに時間波形が実質ゼロなら、周波数解析だけの異常値として扱う。
    if (activeBins < Math.ceil(frequencyData.length * 0.8)) return false;
    let sumSquares = 0;
    for (let i = 0; i < timeData.length; i++) {
      const sample = Number(timeData[i]);
      if (Number.isFinite(sample)) sumSquares += sample * sample;
    }
    const rms = Math.sqrt(sumSquares / timeData.length);
    return Number.isFinite(rms) && rms < 1e-6;
  }

  function getWaveAnalysisTrackKey() {
    const song = state.currentSong;
    if (song) {
      return [song.id ?? song.name ?? song.title ?? "", song.url ?? ""].map(value => String(value)).join("|");
    }
    return String(audio.currentSrc || audio.src || "");
  }

  function resetWaveAnalysisForTrack(force = false) {
    const trackKey = getWaveAnalysisTrackKey();
    if (!force && trackKey === waveAnalysisTrackKey) return false;
    waveAnalysisTrackKey = trackKey;
    waveSmoothData?.fill(0);
    analyserData?.fill(0);
    waveTimeData?.fill(128);
    waveTimeFloatData?.fill(0);
    waveTimeTargetData?.fill(128);
    waveBandBaseline = null;
    leftDisplayLevel = 0;
    rightDisplayLevel = 0;
    if (analyser) analyser.smoothingTimeConstant = 0;
    if (drawWave._visualizerAnalysis) drawWave._visualizerAnalysis.lastUpdate = -Infinity;
    visualizerLastRenderedAt = 0;
    waveDecayActive = false;
    return true;
  }

  const visualizerPerformanceStats = {
    windowStartedAt: 0,
    frames: 0,
    totalFrameDurationMs: 0,
    maxFrameDurationMs: 0,
    lastFrameDurationMs: 0,
    lastCompletedWindow: null
  };

  function recordVisualizerFramePerformance(startedAt) {
    const endedAt = performance.now();
    const duration = Math.max(0, endedAt - startedAt);
    const stats = visualizerPerformanceStats;
    if (!stats.windowStartedAt) stats.windowStartedAt = startedAt;
    stats.frames++;
    stats.totalFrameDurationMs += duration;
    stats.maxFrameDurationMs = Math.max(stats.maxFrameDurationMs, duration);
    stats.lastFrameDurationMs = duration;
    const elapsed = Math.max(1, endedAt - stats.windowStartedAt);
    if (elapsed >= 5000) {
      stats.lastCompletedWindow = {
        durationMs: Math.round(elapsed),
        frameCount: stats.frames,
        fps: Math.round(stats.frames * 1000 / elapsed * 10) / 10,
        avgFrameDurationMs: Math.round(stats.totalFrameDurationMs / stats.frames * 100) / 100,
        maxFrameDurationMs: Math.round(stats.maxFrameDurationMs * 100) / 100
      };
      stats.windowStartedAt = endedAt;
      stats.frames = 0;
      stats.totalFrameDurationMs = 0;
      stats.maxFrameDurationMs = 0;
    }
  }

  window.__musicPlayerGetVisualizerPerformanceStats = function() {
    const stats = visualizerPerformanceStats;
    const elapsed = stats.windowStartedAt ? Math.max(1, performance.now() - stats.windowStartedAt) : 0;
    const memory = performance.memory;
    return {
      source: "Canvas 2D drawWave",
      visibilityState: document.visibilityState,
      lowPerformanceMode: !!state.visualizerSettings?.lowPerformanceMode,
      currentWindowMs: Math.round(elapsed),
      currentFrameCount: stats.frames,
      currentFps: stats.frames && elapsed >= 1000 ? Math.round(stats.frames * 1000 / elapsed * 10) / 10 : null,
      averageFrameDurationMs: stats.frames ? Math.round(stats.totalFrameDurationMs / stats.frames * 100) / 100 : null,
      maxFrameDurationMs: Math.round(stats.maxFrameDurationMs * 100) / 100,
      lastFrameDurationMs: Math.round(stats.lastFrameDurationMs * 100) / 100,
      lastCompletedWindow: stats.lastCompletedWindow,
      deviceMemoryGiB: Number.isFinite(navigator.deviceMemory) ? navigator.deviceMemory : null,
      logicalProcessors: Number.isFinite(navigator.hardwareConcurrency) ? navigator.hardwareConcurrency : null,
      jsHeapUsedMB: Number.isFinite(memory?.usedJSHeapSize) ? Math.round(memory.usedJSHeapSize / 1048576 * 10) / 10 : null,
      jsHeapLimitMB: Number.isFinite(memory?.jsHeapSizeLimit) ? Math.round(memory.jsHeapSizeLimit / 1048576 * 10) / 10 : null
    };
  };

  // 3D波形は「時間 × 周波数」の1枚の面として扱い、カメラだけが面の中心を回る。
  // 高さ（俯角）は固定し、手動操作では水平方向の周回だけを変更する。
  function applyWaveView(point, width, height) {
    const cx = width * 0.5;
    const cy = height * 0.56;
    const x = point.x - cx;
    const z = point.depth || 0;
    const y = point.y;
    const yaw = waveViewYaw;
    const cameraElevation = 0.62;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const horizontal = x * cosY + z * sinY;
    const depth = -x * sinY + z * cosY;
    const cosE = Math.cos(cameraElevation);
    const sinE = Math.sin(cameraElevation);
    const fitScale = Number.isFinite(point.fitScale) ? point.fitScale : 1;
    return {
      x: cx + horizontal * fitScale,
      y: cy + (-y * cosE + depth * sinE) * fitScale,
      age: point.age
    };
  }

  function resetWaveView() {
    waveViewYaw = 0;
    waveViewPitch = 0;
    requestWaveStaticFrame();
  }

  function updateVisualizerDetailUI() {
    const cfg = state.visualizerSettings || {};
    if (el.visualizerLowPerformance) el.visualizerLowPerformance.checked = !!cfg.lowPerformanceMode;
    if (el.visualizerShowFps) el.visualizerShowFps.checked = !!cfg.showFps;
    if (el.visualizerShowLoad) el.visualizerShowLoad.checked = !!cfg.showLoad;
    if (el.visualizerFps) el.visualizerFps.hidden = !cfg.showFps;
    if (el.visualizerLoad) el.visualizerLoad.hidden = !cfg.showLoad;
  }

  function saveVisualizerSettings() {
    saveState();
    updateVisualizerDetailUI();
  }

  if (el.visualizerLowPerformance) el.visualizerLowPerformance.addEventListener("change", e => {
    state.visualizerSettings.lowPerformanceMode = !!e.target.checked;
    saveVisualizerSettings();
  });
  if (el.visualizerShowFps) el.visualizerShowFps.addEventListener("change", e => {
    state.visualizerSettings.showFps = !!e.target.checked;
    saveVisualizerSettings();
  });
  if (el.visualizerShowLoad) el.visualizerShowLoad.addEventListener("change", e => {
    state.visualizerSettings.showLoad = !!e.target.checked;
    saveVisualizerSettings();
  });
  updateVisualizerDetailUI();

  function setupWaveViewGesture() {
    if (!el.wave || el.wave._viewGestureBound) return;
    el.wave._viewGestureBound = true;
    el.wave.style.touchAction = "none";
    el.wave.addEventListener("pointerdown", e => {
      if (state.waveMode !== "3d") return;
      waveViewDragging = true;
      waveViewPointerId = e.pointerId;
      waveViewLastX = e.clientX;
      waveViewLastY = e.clientY;
      try { el.wave.setPointerCapture(e.pointerId); } catch {}
    });
    el.wave.addEventListener("pointermove", e => {
      if (!waveViewDragging || e.pointerId !== waveViewPointerId) return;
      e.preventDefault();
      waveViewYaw += (e.clientX - waveViewLastX) * 0.004;
      waveViewPitch = 0;
      waveViewLastX = e.clientX;
      waveViewLastY = e.clientY;
      requestWaveStaticFrame();
    });
    const end = e => {
      if (e.pointerId !== waveViewPointerId) return;
      waveViewDragging = false;
      try { el.wave.releasePointerCapture(e.pointerId); } catch {}
    };
    el.wave.addEventListener("pointerup", end);
    el.wave.addEventListener("pointercancel", end);
  }

  setupWaveViewGesture();
  const waveResetBtn = document.getElementById("btnWaveViewReset");
  if (waveResetBtn) waveResetBtn.addEventListener("click", resetWaveView);



  function updateWaveParticleCount(value) {
    const n = Math.max(0, Math.min(1200, Math.round(Number(value) || 0)));
    state.waveParticleCount = n;
    if (!state.visualizerModeSettings) state.visualizerModeSettings = {};
    if (!state.visualizerModeSettings[state.waveMode]) state.visualizerModeSettings[state.waveMode] = {};
    state.visualizerModeSettings[state.waveMode].particleCount = n;
    if (el.waveParticleCount) el.waveParticleCount.value = n;
    if (el.waveParticleCountText) el.waveParticleCountText.textContent = String(n);
    saveState();
    requestWaveStaticFrame();
  }

  if (el.waveParticleCount) {
    el.waveParticleCount.value = state.waveParticleCount;
    el.waveParticleCount.addEventListener("input", e => updateWaveParticleCount(e.target.value));
  }
  if (el.waveParticleCountText) el.waveParticleCountText.textContent = String(state.waveParticleCount);

  // --- 描画ループ & 連続無音判定 ---
    function updateWaveVisualizerAnalysis(isPlaying, now, lowPerformance) {
    const analysis = drawWave._visualizerAnalysis || (drawWave._visualizerAnalysis = { lastUpdate: -Infinity });
    const interval = lowPerformance ? 50 : 33;
    if (now - analysis.lastUpdate < interval) return analysis;
    analysis.lastUpdate = now;
    if (analyser && waveTimeData) {
      if (isPlaying) analyser.getByteTimeDomainData(waveTimeData);
      else for (let i = 0; i < waveTimeData.length; i++) waveTimeData[i] += (128 - waveTimeData[i]) * 0.12;
    }
    if (waveLeftOutputAnalyser && waveLeftOutputData) {
      if (isPlaying) waveLeftOutputAnalyser.getByteFrequencyData(waveLeftOutputData);
      else for (let i = 0; i < waveLeftOutputData.length; i++) waveLeftOutputData[i] *= 0.9;
    }
    if (waveRightOutputAnalyser && waveRightOutputData) {
      if (isPlaying) waveRightOutputAnalyser.getByteFrequencyData(waveRightOutputData);
      else for (let i = 0; i < waveRightOutputData.length; i++) waveRightOutputData[i] *= 0.9;
    }
    if (leftLevelAnalyser && leftLevelData) {
      if (isPlaying) leftLevelAnalyser.getByteTimeDomainData(leftLevelData);
      else for (let i = 0; i < leftLevelData.length; i++) leftLevelData[i] += (128 - leftLevelData[i]) * 0.12;
    }
    if (rightLevelAnalyser && rightLevelData) {
      if (isPlaying) rightLevelAnalyser.getByteTimeDomainData(rightLevelData);
      else for (let i = 0; i < rightLevelData.length; i++) rightLevelData[i] += (128 - rightLevelData[i]) * 0.12;
    }
    analysis.sampledAt = now;
    analysis.isPlaying = !!isPlaying;
    return analysis;
  }



function updateSpatialAudioFromClock(isPlaying) {
    const currentAudioTime = audioCtx?.currentTime;
    if (!Number.isFinite(currentAudioTime)) return;

    const previousAudioTime = drawWave._lastSpatialAudioTime;
    drawWave._lastSpatialAudioTime = currentAudioTime;
    const deltaSeconds = isPlaying && Number.isFinite(previousAudioTime)
      ? Math.max(0, currentAudioTime - previousAudioTime)
      : 0;
    updateSpatialAudio(deltaSeconds);
  }

  function drawWave() {
    const pageVisible = document.visibilityState === "visible";
    const isPlaying = !audio.paused && pageVisible;
    if (!pageVisible) {
      isWaveAnimating = false;
      return;
    }
    resetWaveAnalysisForTrack();

    const now = performance.now();
    if (isPlaying || waveDecayActive) {
      requestAnimationFrame(drawWave);
    } else {
      isWaveAnimating = false;
    }
    const visualizerCfg = state.visualizerSettings || {};
    const lowPerformance = !!visualizerCfg.lowPerformanceMode;
    if (lowPerformance) {
      const lastLowPerfFrame = drawWave._lastLowPerfFrame || 0;
      if (now - lastLowPerfFrame < 33) return;
      drawWave._lastLowPerfFrame = now;
    }
    const renderedFrameDeltaMs = visualizerLastRenderedAt ? Math.max(1, now - visualizerLastRenderedAt) : 16.67;
    visualizerLastRenderedAt = now;
    const dt = Math.min(renderedFrameDeltaMs / 1000, 0.1);
    lastFrameTime = now;

    // 空間音響は描画FPSではなくAudioContextの時計で進める。
    // 低負荷モードや描画キャンバスの状態に左右されないよう、描画処理より先に更新する。
    updateSpatialAudioFromClock(isPlaying);

    if (visualizerCfg.showFps || visualizerCfg.showLoad) {
      visualizerFrameTime = visualizerFrameTime * 0.8 + renderedFrameDeltaMs * 0.2;
      if (!visualizerDisplayUpdateAt || now - visualizerDisplayUpdateAt >= 2000) {
        visualizerDisplayUpdateAt = now;
        if (visualizerCfg.showFps && el.visualizerFps) el.visualizerFps.textContent = "FPS: " + Math.max(1, Math.round(1000 / visualizerFrameTime));
        if (visualizerCfg.showLoad && el.visualizerLoad) {
          const load = Math.max(0, Math.min(100, Math.round((visualizerFrameTime / 16.67) * 100)));
          el.visualizerLoad.textContent = "描画負荷: " + (load < 45 ? "低" : load < 80 ? "中" : "高");
        }
      }
    }

    if (!el.wave) return;
    const frameStartedAt = performance.now();
    const canvas = el.wave;
    const ctx = canvas.getContext("2d");
    const dpr = lowPerformance ? 1 : Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    const width = canvas.parentElement.clientWidth;
    const height = canvas.parentElement.clientHeight;
    if (!width || !height) {
      recordVisualizerFramePerformance(frameStartedAt);
      return;
    }

    if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
      canvas.width = width * dpr;
      canvas.height = height * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (!analyser || !analyserData) {
      if (state.waveMode === "2d") {
        const meterW = Math.min(18, Math.max(12, width * 0.022));
        const trackTop = 18;
        const trackBottom = height - 18;
        const trackH = Math.max(1, trackBottom - trackTop);
        const drawStaticMeter = (x, label) => {
          ctx.fillStyle = "rgba(255,255,255,.08)";
          ctx.fillRect(x, trackTop, meterW, trackH);
          if (document.body.classList.contains("theme-light")) {
            ctx.strokeStyle = "rgba(255,255,255,.52)";
            ctx.lineWidth = 1;
            ctx.strokeRect(x + 0.5, trackTop + 0.5, Math.max(0, meterW - 1), Math.max(0, trackH - 1));
          }
          ctx.fillStyle = "rgba(255,255,255,.72)";
          ctx.font = "9px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(label, x + meterW / 2, Math.max(11, trackTop - 5));
        };
        drawStaticMeter(0, "L");
        drawStaticMeter(width - meterW, "R");
      } else {
        ctx.fillStyle = "rgba(255,255,255,0.72)";
        ctx.font = "10px sans-serif";
        ctx.textAlign = "left";
        ctx.fillText("L", 8, Math.max(12, height * 0.28));
        ctx.fillText("R", 8, Math.min(height - 8, height * 0.76));
      }
      recordVisualizerFramePerformance(frameStartedAt);
      return;
    }

    if (analyser && analyserData) {
      const dataLen = analyserData.length;
      if (!waveSmoothData || waveSmoothData.length !== dataLen) waveSmoothData = new Float32Array(dataLen);
      if (isPlaying) {
        analyser.getByteFrequencyData(analyserData);
        if (waveTimeFloatData?.length === analyser.fftSize && typeof analyser.getFloatTimeDomainData === "function") {
          analyser.getFloatTimeDomainData(waveTimeFloatData);
          if (isInconsistentBroadbandSpectrum(analyserData, waveTimeFloatData)) analyserData.fill(0);
        }
      } else {
        analyserData.fill(0);
      }

      const smoothing = isPlaying ? 0.24 : 0.16;
      for (let i = 0; i < dataLen; i++) {
        const target = (analyserData[i] || 0) / 255;
        waveSmoothData[i] += (target - waveSmoothData[i]) * smoothing;
      }

      if (state.silenceSkip && isPlaying) {
        let sum = 0;
        for (let i = 0; i < analyserData.length; i++) sum += analyserData[i];
        const avg = sum / analyserData.length;
        const cur = audio.currentTime, dur = audio.duration;
        if (avg < 2 && cur > 2 && dur - cur > 3) {
          silenceTimer += dt;
          if (silenceTimer >= 2.0) {
            audio.currentTime += 0.5;
            silenceTimer = 0;
          }
        } else {
          silenceTimer = 0;
        }
      } else if (isPlaying) {
        silenceTimer = 0;
      }

      if (state.waveMode === "2d") {
        const meterW = Math.min(18, Math.max(12, width * 0.022));
        const meterGap = 8;
        const waveLeft = meterW + meterGap;
        const waveRight = width - meterW - meterGap;
        const waveWidth = Math.max(1, waveRight - waveLeft);
        const bars = Math.min(72, dataLen);
        const step = dataLen / bars;
        const barGap = 2;
        const barWidth = Math.max(1, waveWidth / bars - barGap);
        for (let i = 0; i < bars; i++) {
          const begin = Math.floor(i * step);
          const finish = Math.max(begin + 1, Math.floor((i + 1) * step));
          let level = 0;
          for (let j = begin; j < finish && j < dataLen; j++) level = Math.max(level, waveSmoothData[j]);
          const x = waveLeft + i * (waveWidth / bars);
          const barHeight = Math.max(1, height * level);
          const y = height - barHeight;
          const hue = (i / Math.max(1, bars - 1)) * 280 + 120;
          ctx.fillStyle = `hsla(${hue}, 85%, 55%, 0.8)`;
          ctx.fillRect(x, y, barWidth, barHeight);
          ctx.fillStyle = `hsla(${hue}, 100%, 75%, 0.25)`;
          ctx.fillRect(x, Math.max(0, y - 4), barWidth, 3);
        }
        const calcRms = (data) => {
          if (!data || !data.length) return 0;
          let sum = 0;
          for (let i = 0; i < data.length; i++) {
            const sample = (data[i] - 128) / 128;
            sum += sample * sample;
          }
          // フルスケール正弦波でも常時MAXになりにくい表示スケール。
          return Math.min(1, Math.sqrt(sum / data.length) * 1.25);
        };
        let leftTarget = 0, rightTarget = 0;
        if (isPlaying && leftLevelAnalyser && rightLevelAnalyser && leftLevelData && rightLevelData) {
          leftLevelAnalyser.getByteTimeDomainData(leftLevelData);
          rightLevelAnalyser.getByteTimeDomainData(rightLevelData);
          leftTarget = calcRms(leftLevelData);
          rightTarget = calcRms(rightLevelData);
        }
        const meterSmoothing = isPlaying ? 0.105 : 1;
        leftDisplayLevel += (leftTarget - leftDisplayLevel) * meterSmoothing;
        rightDisplayLevel += (rightTarget - rightDisplayLevel) * meterSmoothing;

        const drawLevelMeter = (x, level, label) => {
          const trackTop = 18;
          const trackBottom = height - 18;
          const trackH = Math.max(1, trackBottom - trackTop);
          const fillH = trackH * Math.min(1, Math.max(0, level));
          const meterGradient = ctx.createLinearGradient(0, trackBottom, 0, trackTop);
          meterGradient.addColorStop(0, "#35D977");
          meterGradient.addColorStop(0.58, "#d7df28");
          meterGradient.addColorStop(1, "#ff3b30");
          ctx.fillStyle = "rgba(255,255,255,.08)";
          ctx.fillRect(x, trackTop, meterW, trackH);
          if (document.body.classList.contains("theme-light")) {
            ctx.strokeStyle = "rgba(255,255,255,.52)";
            ctx.lineWidth = 1;
            ctx.strokeRect(x + 0.5, trackTop + 0.5, Math.max(0, meterW - 1), Math.max(0, trackH - 1));
          }
          ctx.fillStyle = meterGradient;
          ctx.fillRect(x, trackBottom - fillH, meterW, fillH);
          ctx.fillStyle = "rgba(255,255,255,.72)";
          ctx.font = "9px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(label, x + meterW / 2, Math.max(11, trackTop - 5));
        };
        drawLevelMeter(0, leftDisplayLevel, "L");
        drawLevelMeter(width - meterW, rightDisplayLevel, "R");
      } else {
        drawNewWaveVisualizer(ctx, width, height, dt, isPlaying, lowPerformance, now);
      }
    }
    if (!isPlaying && waveDecayActive && state.waveMode === "2d") {
      let residual = Math.max(leftDisplayLevel, rightDisplayLevel);
      if (waveSmoothData) {
        for (let i = 0; i < waveSmoothData.length; i++) residual = Math.max(residual, waveSmoothData[i]);
      }
      if (residual < 0.002) waveDecayActive = false;
    }
    recordVisualizerFramePerformance(frameStartedAt);
  }

  function startWaveAnimation(force = false) {
    if (!isWaveAnimating && document.visibilityState === "visible" && (!audio.paused || force)) {
      isWaveAnimating = true;
      lastFrameTime = performance.now();
      visualizerLastRenderedAt = 0;
      visualizerDisplayUpdateAt = 0;
      requestAnimationFrame(drawWave);
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") isWaveAnimating = false;
  });

  function requestWaveStaticFrame() {
    if (document.visibilityState !== "visible" || !el.wave || isWaveAnimating) return;
    isWaveAnimating = true;
    lastFrameTime = performance.now();
    requestAnimationFrame(drawWave);
  }

  function animateUiEntry(node) {
    if (!node) return;
    node.classList.remove("uiEnter");
    void node.offsetWidth;
    node.classList.add("uiEnter");
  }

  let activeMenuCategoryTitle = "";
  let menuDetailOpen = false;
  let activeSettingsCategoryTitle = "設定";

  function openSidebar() {
    state.menuOpen = true;
    if (el.sidebar) el.sidebar.classList.add("open");
    if (el.overlay) el.overlay.classList.add("open");
    document.body.classList.add("menu-open");
  }

  function setMenuLevelTwo(enabled) {
    if (!el.sidebar) return;
    // 第2階層も第1階層と同じ左側ドロワー内で表示する。クラスは階層状態の識別にのみ使う。
    el.sidebar.classList.toggle("menuLevelTwo", Boolean(enabled));
  }

  function closeSidebar() {
    state.menuOpen = false;
    if (el.sidebar) el.sidebar.classList.remove("open", "settingsBottomSheet", "menuLevelTwo");
    if (el.overlay) el.overlay.classList.remove("open");
    document.body.classList.remove("menu-open");
    resetSidebarView();
  }

  function resetSidebarView() {
    if (el.mainMenuList) el.mainMenuList.style.display = "flex";
    document.querySelectorAll("#mainMenuList > .menuTools").forEach(node => { node.hidden = false; });
    if (menuCategoryView) menuCategoryView.hidden = true;
    if (menuCategoryHome) menuCategoryHome.hidden = false;
    activeMenuCategoryTitle = "";
    menuDetailOpen = false;
    if (menuCategoryTitle) menuCategoryTitle.textContent = "";
    if (menuCategoryCards) {
      menuCategoryCards.hidden = false;
      menuCategoryCards.innerHTML = "";
    }
    document.querySelectorAll(".panelSection").forEach(p => p.classList.remove("active"));
    if (el.btnSideBack) el.btnSideBack.style.display = "none";
    if (el.sideTitle) {
      el.sideTitle.textContent = "メニュー";
      el.sideTitle.onclick = null;
      el.sideTitle.style.cursor = "";
    }
  }
  if (el.btnMenu) el.btnMenu.addEventListener("click", openSidebar);
  if (el.btnCloseMenu) el.btnCloseMenu.addEventListener("click", closeSidebar);
  if (el.overlay) el.overlay.addEventListener("click", closeSidebar);


  if (el.btnSideBack) {
    el.btnSideBack.addEventListener("click", () => {
      if (!menuDetailOpen) {
        setMenuLevelTwo(false);
        resetSidebarView();
        return;
      }
      document.querySelectorAll(".panelSection").forEach(p => p.classList.remove("active"));
      if (el.mainMenuList) el.mainMenuList.style.display = "flex";
      document.querySelectorAll("#mainMenuList > .menuTools").forEach(node => { node.hidden = false; });
      if (menuCategoryHome) menuCategoryHome.hidden = true;
      if (menuCategoryView) menuCategoryView.hidden = false;
      if (menuCategoryCards) menuCategoryCards.hidden = false;
      menuDetailOpen = false;
      if (el.btnSideBack) el.btnSideBack.style.display = "none";
      if (el.sideTitle) el.sideTitle.textContent = "メニュー";
      animateUiEntry(menuCategoryView);
    });
  }



  if (el.settingsSearch) {
    el.settingsSearch.addEventListener("input", event => applySettingsSearch(event.target.value));
  }

  const SETTINGS_CATEGORIES = {
    playback: {
      icon: "▶️",
      title: "再生",
      items: [
        ["optionsSection", "🎛️", "再生設定", "速度・ピッチ・再生機能・立体音響"],
        ["eqSection", "🎚️", "音質調整", "イコライザー・周波数帯を調整"],
        ["timerSection", "⏱️", "スリープタイマー", "再生を自動停止する時間を設定"]
      ]
    },
    audio: {
      icon: "🔊",
      title: "音声",
      items: [
        ["speakerSection", "🔊", "出力設定", "スピーカー・出力先・左右音量など"],
        ["inputSection", "🎤", "入力設定", "マイク・モニター・ハウリング防止など"],
        ["delaySection", "⏱️", "遅延", "スピーカーの遅延測定・自動補正"]
      ]
    },
    display: {
      icon: "🖥️",
      title: "表示",
      items: [
        ["waveSection", "〰️", "波形", "3D・2Dを含む全10種類の波形表示から選択"],
        ["visualizerDetailSection", "📈", "ビジュアライザー詳細", "モード別設定・FPS・描画負荷"],
        ["layoutSection", "▦", "ホームレイアウト", "デフォルトまたはシンプルを選択"],
        ["themeSection", "🎨", "テーマ", "システム・ダーク・ライト・カスタムを選択"]
      ]
    },
    history: {
      icon: "📊",
      title: "履歴",
      items: [
        ["statsSection", "📊", "再生履歴・統計", "再生回数・よく聴く曲・月間統計など"],
        ["diagnosticsSection", "📋", "診断情報の履歴", "アプリで記録されたエラー・診断ログを確認"]
      ]
    },
    other: {
      icon: "⚙️",
      title: "その他",
      items: [
        ["queueSection", "⏭️", "再生キュー", "次に再生する曲の確認・並べ替え"]
      ]
    }
  };

  const settingsCategoryHome = document.getElementById("settingsCategoryHome");
  const settingsCategoryView = document.getElementById("settingsCategoryView");
  const settingsCategoryCards = document.getElementById("settingsCategoryCards");
  const settingsCategoryTitle = document.getElementById("settingsCategoryTitle");
  const btnSettingsCategoryBack = document.getElementById("btnSettingsCategoryBack");
  const settingsSearchClearButton = document.getElementById("settingsSearchClear");

  function updateSettingsSearchClearButton() {
    if (settingsSearchClearButton) {
      settingsSearchClearButton.hidden = !String(el.settingsSearch?.value || "").length;
    }
  }

  if (settingsSearchClearButton) {
    settingsSearchClearButton.addEventListener("click", () => {
      if (!el.settingsSearch) return;
      el.settingsSearch.value = "";
      applySettingsSearch("");
      el.settingsSearch.focus();
    });
  }

  function applySettingsSearch(rawQuery) {
    updateSettingsSearchClearButton();
    if (!settingsCategoryHome || !settingsCategoryView || !settingsCategoryCards) return;
    const query = String(rawQuery || "").trim().toLocaleLowerCase("ja");
    if (!query) {
      settingsCategoryView.hidden = true;
      settingsCategoryHome.hidden = false;
      if (settingsCategoryTitle) {
        settingsCategoryTitle.textContent = "";
        settingsCategoryTitle.hidden = false;
      }
      settingsCategoryCards.innerHTML = "";
      settingsCategoryCards.hidden = false;
      activeSettingsCategoryTitle = "設定";
      if (btnSettingsCategoryBack) btnSettingsCategoryBack.textContent = "← 設定";
      return;
    }
    const results = [];
    Object.entries(SETTINGS_CATEGORIES).forEach(([key, category]) => {
      const categoryMatches = String(category.title || "").toLocaleLowerCase("ja").includes(query);
      category.items.forEach(([sectionId, icon, title, description = ""]) => {
        const searchable = [category.title, title, description, sectionId, key].join(" ").toLocaleLowerCase("ja");
        if (categoryMatches || searchable.includes(query)) results.push({ sectionId, icon, title, description, categoryTitle: category.title });
      });
    });
    settingsCategoryHome.hidden = true;
    settingsCategoryView.hidden = false;
    if (settingsCategoryTitle) {
      settingsCategoryTitle.textContent = "検索結果（" + results.length + "件）";
      settingsCategoryTitle.hidden = false;
    }
    activeSettingsCategoryTitle = "検索結果";
    if (btnSettingsCategoryBack) {
      btnSettingsCategoryBack.hidden = false;
      btnSettingsCategoryBack.textContent = "← 設定";
    }
    settingsCategoryCards.hidden = false;
    settingsCategoryCards.innerHTML = "";
    if (!results.length) {
      const empty = document.createElement("div");
      empty.className = "settingsSearchEmpty";
      empty.textContent = "一致する設定項目がありません";
      settingsCategoryCards.appendChild(empty);
      return;
    }
    results.forEach(result => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "settingsCard settingsSearchResultCard";
      card.innerHTML = `
        <span class="settingsIcon">${result.icon}</span>
        <span class="settingsCardText">
          <strong>${result.title}</strong>
          <small>${result.categoryTitle} ・ ${result.description}</small>
        </span>
        <span class="settingsArrow">›</span>
      `;
      card.addEventListener("click", () => openSettingsDetail(result.sectionId, result.title));
      settingsCategoryCards.appendChild(card);
    });
  }

  const menuSettingsMirror = document.getElementById("menuSettingsMirror");
  const menuCategoryHome = document.getElementById("menuCategoryHome");
  const menuCategoryView = document.getElementById("menuCategoryView");
  const menuCategoryTitle = document.getElementById("menuCategoryTitle");
  const menuCategoryCards = document.getElementById("menuCategoryCards");
  const btnMenuCategoryBack = document.getElementById("btnMenuCategoryBack");

  function renderSettingsStructure() {
    if (settingsCategoryHome) {
      settingsCategoryHome.innerHTML = "";
      Object.entries(SETTINGS_CATEGORIES).forEach(([key, category]) => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "settingsCategoryCard";
        card.dataset.settingsCategory = key;
        card.innerHTML = `
          <span class="settingsIcon">${category.icon}</span>
          <span class="settingsCardText"><strong>${category.title}</strong></span>
          <span class="settingsArrow">›</span>
        `;
        settingsCategoryHome.appendChild(card);
      });
    }

    if (menuCategoryHome) {
      menuCategoryHome.innerHTML = "";
      Object.entries(MENU_CATEGORIES).forEach(([key, category]) => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "menuQuickCategoryCard";
        card.dataset.menuCategory = key;
        card.innerHTML = `
          <span class="settingsIcon">${category.icon}</span>
          <span class="settingsCardText"><strong>${category.title}</strong></span>
          <span class="settingsArrow">›</span>
        `;
        menuCategoryHome.appendChild(card);
      });

      const settingsCard = document.createElement("button");
      settingsCard.type = "button";
      settingsCard.className = "menuQuickCategoryCard";
      settingsCard.innerHTML = `
        <span class="settingsIcon">⚙️</span>
        <span class="settingsCardText"><strong>詳細設定</strong></span>
        <span class="settingsArrow">›</span>
      `;
      settingsCard.addEventListener("click", openSettingsFromMenu);
      menuCategoryHome.appendChild(settingsCard);
    }
  }

  function openMenuDetail(secId, title, categoryTitle) {
    resetSettingsNavigation();
    if (el.mainMenuList) el.mainMenuList.style.display = "flex";
    document.querySelectorAll("#mainMenuList > .menuTools").forEach(node => { node.hidden = true; });
    if (menuCategoryHome) menuCategoryHome.hidden = true;
    if (menuCategoryView) menuCategoryView.hidden = false;
    if (menuCategoryCards) menuCategoryCards.hidden = true;
    document.querySelectorAll(".panelSection").forEach(p => p.classList.remove("active"));
    const target = document.getElementById(secId);
    if (target) {
      target.classList.add("active");
      animateUiEntry(target);
    }
    activeMenuCategoryTitle = categoryTitle || activeMenuCategoryTitle;
    menuDetailOpen = true;
    if (btnMenuCategoryBack) btnMenuCategoryBack.textContent = "← " + title;
    if (el.btnSideBack) el.btnSideBack.style.display = "none";
    if (el.sideTitle) el.sideTitle.textContent = "メニュー";
    animateUiEntry(menuCategoryView);
  }

  const MENU_CATEGORIES = {
    playback: {
      icon: "▶️",
      title: "再生操作",
      
      items: [
        ["section", "optionsSection", "🎚️", "速度・ピッチ", ]
      ]
    },
    library: {
      icon: "♫",
      title: "曲操作",
      
      items: [
        ["click", "btnAddMusic", "＋", "音楽 / ZIP / フォルダを追加"],
        ["section", "queueSection", "⏭️", "再生キュー", ],
        ["section", "playlistSection", "📋", "プレイリスト", ],
      ]
    },
    audio: {
      icon: "🔊",
      title: "出力操作",
      
      items: [
        ["section", "speakerSection", "🔊", "スピーカー", ],
        ["section", "inputSection", "🎙️", "マイク", ]
      ]
    },
    display: {
      icon: "〰️",
      title: "表示操作",
      
      items: [
        ["section", "waveSection", "〰️", "波形", ],
        ["section", "visualizerDetailSection", "📈", "ビジュアライザー", ],
      ]
    }
  };

  function openSettingsFromMenu() {
    resetSettingsNavigation();
    closeSidebar();
    const settingsTab = document.querySelector('.navTab[data-target="settings"]');
    if (settingsTab) settingsTab.click();
  }

  function openMenuAction(targetId) {
    const target = document.getElementById(targetId);
    if (!target) return;
    target.click();
  }

  function showMenuCategory(key) {
    const category = MENU_CATEGORIES[key];
    if (!category || !menuCategoryHome || !menuCategoryView || !menuCategoryCards) return;
    menuCategoryHome.hidden = true;
    menuCategoryView.hidden = false;
    setMenuLevelTwo(true);
    document.querySelectorAll("#mainMenuList > .menuTools").forEach(node => { node.hidden = true; });
    menuCategoryTitle.textContent = category.title;
    menuCategoryCards.hidden = false;
    if (el.btnSideBack) el.btnSideBack.style.display = "none";
    if (el.sideTitle) el.sideTitle.textContent = "メニュー";
    const menuBack = document.getElementById("btnMenuCategoryBack");
    if (menuBack) menuBack.textContent = "← " + category.title;
    activeMenuCategoryTitle = category.title;
    menuDetailOpen = false;
    animateUiEntry(menuCategoryView);
    menuCategoryCards.innerHTML = "";

    category.items.forEach(item => {
      const type = item[0];
      const targetId = item[1];
      const icon = item[2];
      const title = item[3];

      const card = document.createElement("button");
      card.type = "button";
      card.className = "menuQuickActionCard";
      card.innerHTML = `
        <span class="settingsIcon">${icon}</span>
        <span class="settingsCardText"><strong>${title}</strong></span>
        <span class="settingsArrow">${type === "click" ? "" : "›"}</span>
      `;

      card.addEventListener("click", () => {
        if (type === "click") {
          openMenuAction(targetId);
          return;
        }
        openMenuDetail(targetId, title, category.title);
      });
      menuCategoryCards.appendChild(card);
    });
  }

  let activeSettingsDetail = null;

  function restoreSettingsDetail() {
    if (!activeSettingsDetail) return;
    const { target, parent, nextSibling } = activeSettingsDetail;
    target.classList.remove("active", "settingsInlineDetail");
    if (parent) parent.insertBefore(target, nextSibling && nextSibling.parentNode === parent ? nextSibling : null);
    activeSettingsDetail = null;
    if (settingsCategoryTitle) settingsCategoryTitle.hidden = false;
    if (settingsCategoryCards) settingsCategoryCards.hidden = false;
    if (btnSettingsCategoryBack) {
      btnSettingsCategoryBack.hidden = false;
      btnSettingsCategoryBack.textContent = "← " + activeSettingsCategoryTitle;
    }
  }

  function resetSettingsNavigation() {
    restoreSettingsDetail();
    if (settingsCategoryView) settingsCategoryView.hidden = true;
    if (settingsCategoryHome) settingsCategoryHome.hidden = false;
    if (el.settingsSearch) el.settingsSearch.value = "";
    updateSettingsSearchClearButton();
    if (settingsCategoryTitle) {
      settingsCategoryTitle.textContent = "";
      settingsCategoryTitle.hidden = false;
    }
    if (settingsCategoryCards) {
      settingsCategoryCards.innerHTML = "";
      settingsCategoryCards.hidden = false;
    }
    activeSettingsCategoryTitle = "設定";
  }

  function openSettingsDetail(secId, title) {
    const target = document.getElementById(secId);
    if (!target || !settingsCategoryView || !settingsCategoryCards) return;

    restoreSettingsDetail();
    activeSettingsDetail = {
      target,
      parent: target.parentNode,
      nextSibling: target.nextSibling
    };
    document.querySelectorAll(".panelSection").forEach(p => p.classList.remove("active"));
    settingsCategoryCards.hidden = true;
    if (settingsCategoryTitle) settingsCategoryTitle.hidden = true;
    if (btnSettingsCategoryBack) {
      btnSettingsCategoryBack.hidden = false;
      btnSettingsCategoryBack.textContent = "← " + title;
    }
    target.classList.add("active", "settingsInlineDetail");
    settingsCategoryView.appendChild(target);
    settingsCategoryView.scrollTop = 0;
  }

  function showSettingsCategory(key) {
    const category = SETTINGS_CATEGORIES[key];
    if (!category || !settingsCategoryHome || !settingsCategoryView || !settingsCategoryCards) return;

    settingsCategoryHome.hidden = true;
    settingsCategoryView.hidden = false;
    settingsCategoryTitle.textContent = category.title;
    activeSettingsCategoryTitle = category.title;
    if (btnSettingsCategoryBack) btnSettingsCategoryBack.textContent = "← " + category.title;
    animateUiEntry(settingsCategoryView);
    if (el.settingsSearch) el.settingsSearch.value = "";
    updateSettingsSearchClearButton();

    settingsCategoryCards.innerHTML = "";
    category.items.forEach(([secId, icon, title, description = ""]) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "settingsCard";
      card.dataset.settingsSection = secId;
      card.innerHTML = `
        <span class="settingsIcon">${icon}</span>
        <span class="settingsCardText"><strong>${title}</strong><small>${description}</small></span>
        <span class="settingsArrow">›</span>
      `;
      card.addEventListener("click", () => openSettingsDetail(secId, title));
      settingsCategoryCards.appendChild(card);
    });
  }

  renderSettingsStructure();

  document.querySelectorAll("[data-settings-category]").forEach(card => {
    card.addEventListener("click", () => showSettingsCategory(card.dataset.settingsCategory));
  });

  document.querySelectorAll("[data-menu-category]").forEach(card => {
    card.addEventListener("click", () => showMenuCategory(card.dataset.menuCategory));
  });

  if (btnMenuCategoryBack) {
    btnMenuCategoryBack.addEventListener("click", () => {
      if (menuDetailOpen) {
        document.querySelectorAll(".panelSection").forEach(p => p.classList.remove("active"));
        menuDetailOpen = false;
        if (menuCategoryCards) menuCategoryCards.hidden = false;
        if (btnMenuCategoryBack) btnMenuCategoryBack.textContent = "← " + activeMenuCategoryTitle;
        if (el.btnSideBack) el.btnSideBack.style.display = "none";
        if (el.sideTitle) el.sideTitle.textContent = "メニュー";
        animateUiEntry(menuCategoryView);
        return;
      }
      setMenuLevelTwo(false);
      document.querySelectorAll("#mainMenuList > .menuTools").forEach(node => { node.hidden = false; });
      if (menuCategoryView) menuCategoryView.hidden = true;
      if (menuCategoryHome) menuCategoryHome.hidden = false;
      if (menuCategoryTitle) menuCategoryTitle.textContent = "";
      if (menuCategoryCards) {
        menuCategoryCards.hidden = false;
        menuCategoryCards.innerHTML = "";
      }
      activeMenuCategoryTitle = "";
      if (el.sideTitle) el.sideTitle.textContent = "メニュー";
    });
  }

  if (btnSettingsCategoryBack) {
    btnSettingsCategoryBack.addEventListener("click", () => {
      if (activeSettingsDetail) {
        restoreSettingsDetail();
        return;
      }
      if (settingsCategoryView) settingsCategoryView.hidden = true;
      if (settingsCategoryHome) settingsCategoryHome.hidden = false;
      if (el.settingsSearch) el.settingsSearch.value = "";
      updateSettingsSearchClearButton();
      if (settingsCategoryTitle) {
        settingsCategoryTitle.textContent = "";
        settingsCategoryTitle.hidden = false;
      }
      if (settingsCategoryCards) {
        settingsCategoryCards.innerHTML = "";
        settingsCategoryCards.hidden = false;
      }
      btnSettingsCategoryBack.hidden = false;
      btnSettingsCategoryBack.textContent = "← " + activeSettingsCategoryTitle;
    });
  }

  const settingsAddMusic = document.getElementById("btnSettingsAddMusic");
  if (settingsAddMusic) {
    settingsAddMusic.addEventListener("click", () => {
      const sourceBtn = document.getElementById("btnAddMusic");
      if (sourceBtn) sourceBtn.click();
    });
  }

  const settingsResetFiles = document.getElementById("btnSettingsResetFiles");
  if (settingsResetFiles) {
    settingsResetFiles.addEventListener("click", () => {
      const sourceBtn = document.getElementById("btnResetFiles");
      if (sourceBtn) sourceBtn.click();
    });
  }

  if (el.btnSettingsResetSettings) {
    el.btnSettingsResetSettings.addEventListener("click", () => {
      if (el.btnResetSettings) el.btnResetSettings.click();
    });
  }

  const HOME_LAYOUTS = ["default", "simple"];

  function normalizeHomeLayout(value) {
    const mode = String(value || "default");
    return HOME_LAYOUTS.includes(mode) ? mode : "default";
  }

  function applyHomeLayout(value, persist = true) {
    const home = document.getElementById("homeElements");
    const settingsButtons = document.querySelectorAll("[data-home-layout]");
    const mode = normalizeHomeLayout(value);

    if (!home) return mode;

    home.classList.toggle("home-layout-default", mode === "default");
    home.classList.toggle("home-layout-simple", mode === "simple");
    settingsButtons.forEach(button => {
      const active = button.dataset.homeLayout === mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });

    state.homeLayout = mode;
    if (persist) {
      try { localStorage.setItem(STORAGE.homeLayout, mode); } catch {}
    }
    return mode;
  }

  function setupHomeLayoutSettings() {
    const container = document.getElementById("homeLayoutSettingsBtns");
    if (!container) return;

    container.querySelectorAll("[data-home-layout]").forEach(button => {
      button.addEventListener("click", () => {
        const mode = normalizeHomeLayout(button.dataset.homeLayout);
        applyHomeLayout(mode, true);
        toast("ホームレイアウトを「" + (mode === "simple" ? "シンプル" : "デフォルト") + "」に変更しました");
      });
    });

    applyHomeLayout(state.homeLayout, true);
  }

  setupHomeLayoutSettings();

  const navigationTabs = Array.from(document.querySelectorAll(".navTab"));

  function isNavigationSwipeGesture(deltaX, deltaY) {
    return Math.abs(deltaX) >= 64 && Math.abs(deltaX) >= Math.abs(deltaY) * 1.35;
  }

  function getNavigationSwipeIndex(currentIndex, deltaX, deltaY, tabCount) {
    if (!Number.isInteger(currentIndex) || !isNavigationSwipeGesture(deltaX, deltaY)) return -1;
    const nextIndex = currentIndex + (deltaX < 0 ? 1 : -1);
    return nextIndex >= 0 && nextIndex < tabCount ? nextIndex : -1;
  }

  function advanceTrackPreservingNavigation() {
    const activeTab = navigationTabs.find(item => item.classList.contains("active")) || null;
    nextTrack(true);
    // ended/next-track処理中に別処理がタブを変更しても、再生終了を理由にページを移動させない。
    if (activeTab && !activeTab.classList.contains("active")) {
      activateNavigationTab(activeTab);
    }
  }

  function activateNavigationTab(tab, swipeDirection = 0) {
    if (!tab) return;
    const previousTab = navigationTabs.find(item => item.classList.contains("active"));
    if (previousTab?.dataset.target === "settings" && tab.dataset.target !== "settings") {
      resetSettingsNavigation();
    }
    navigationTabs.forEach(item => item.classList.remove("active"));
    tab.classList.add("active");
    const target = tab.dataset.target;

    const homeEl = document.getElementById("homeElements");
    const ytEl = document.getElementById("youtubeElements");
    const plEl = document.getElementById("playlistElements");
    const setEl = document.getElementById("settingsTabContainer");

    if (homeEl) homeEl.style.display = target === "home" ? "block" : "none";
    if (ytEl) ytEl.style.display = target === "youtube" ? "flex" : "none";
    if (plEl) plEl.style.display = target === "playlist" ? "flex" : "none";
    if (setEl) setEl.style.display = target === "settings" ? "block" : "none";
    window.__musicPlayerUpdateYoutubeMiniPlayer?.();
    const activePanel = ({ home: homeEl, youtube: ytEl, playlist: plEl, settings: setEl })[target];

    if (swipeDirection && activePanel) {
      activePanel.classList.remove("uiEnter", "tabSwipeInFromLeft", "tabSwipeInFromRight");
      void activePanel.offsetWidth;
      const animationClass = swipeDirection > 0 ? "tabSwipeInFromRight" : "tabSwipeInFromLeft";
      activePanel.classList.add(animationClass);
      const finishSwipeAnimation = event => {
        if (event.target !== activePanel) return;
        activePanel.classList.remove(animationClass);
        activePanel.removeEventListener("animationend", finishSwipeAnimation);
      };
      activePanel.addEventListener("animationend", finishSwipeAnimation);
    } else {
      activePanel?.classList.remove("tabSwipeInFromLeft", "tabSwipeInFromRight");
      animateUiEntry(activePanel);
    }

    tab.classList.remove("navTap");
    void tab.offsetWidth;
    tab.classList.add("navTap");
  }

  navigationTabs.forEach(tab => {
    tab.addEventListener("click", () => activateNavigationTab(tab));
  });

  const navigationSwipeRoot = document.getElementById("shell") || document.querySelector(".shell");
  let navigationTouchStart = null;
  let navigationSwipeClickSuppression = null;
  const swipeIgnoreSelector = "input, textarea, select, a, video, iframe, canvas, [contenteditable='true'], [data-tab-swipe-ignore], .modalBackdrop, .playlistTrackSheet, .sidebar";

  function isNavigationSwipeBlocked() {
    return document.body.classList.contains("menu-open") ||
      !!document.querySelector(".modalBackdrop.show, .playlistTrackSheet.show, .plSelectSheet.show");
  }

  if (navigationSwipeRoot) {
    // 横スワイプをボタン上から開始した場合、合成clickによる誤操作だけを抑止する。
    navigationSwipeRoot.addEventListener("click", event => {
      const suppression = navigationSwipeClickSuppression;
      if (!suppression) return;
      if (Date.now() > suppression.expiresAt) {
        navigationSwipeClickSuppression = null;
        return;
      }
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      if (event.detail === 0 || target?.closest("button") !== suppression.button) return;
      navigationSwipeClickSuppression = null;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);

    navigationSwipeRoot.addEventListener("touchstart", event => {
      navigationTouchStart = null;
      if (event.touches.length !== 1 || isNavigationSwipeBlocked()) return;
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      if (target?.closest(swipeIgnoreSelector)) return;
      // 曲行の空白部分は従来どおり除外するが、曲行内のボタンはスワイプ開始を許可する。
      if (target?.closest(".song") && !target.closest("button")) return;
      const touch = event.touches[0];
      navigationTouchStart = { x: touch.clientX, y: touch.clientY, target };
    }, { passive: true });

    navigationSwipeRoot.addEventListener("touchend", event => {
      const start = navigationTouchStart;
      navigationTouchStart = null;
      if (!start || event.changedTouches.length !== 1 || isNavigationSwipeBlocked()) return;
      const touch = event.changedTouches[0];
      const deltaX = touch.clientX - start.x;
      const deltaY = touch.clientY - start.y;
      if (!isNavigationSwipeGesture(deltaX, deltaY)) return;

      const startButton = start.target?.closest("button");
      if (startButton) {
        navigationSwipeClickSuppression = {
          button: startButton,
          expiresAt: Date.now() + 900
        };
      }

      const currentIndex = navigationTabs.findIndex(tab => tab.classList.contains("active"));
      const nextIndex = getNavigationSwipeIndex(currentIndex, deltaX, deltaY, navigationTabs.length);
      if (nextIndex < 0) return;
      activateNavigationTab(navigationTabs[nextIndex], deltaX < 0 ? 1 : -1);
    }, { passive: true });

    navigationSwipeRoot.addEventListener("touchcancel", () => {
      navigationTouchStart = null;
    }, { passive: true });
  }
  if (el.shell) {
    el.shell.addEventListener("dragover", e => {
      e.preventDefault();
      el.shell.classList.add("dragover");
    });
    el.shell.addEventListener("dragleave", () => el.shell.classList.remove("dragover"));
    el.shell.addEventListener("drop", e => {
      e.preventDefault();
      el.shell.classList.remove("dragover");
      if (e.dataTransfer.files) loadFiles(e.dataTransfer.files);
    });
  }

  window.addEventListener("keydown", e => {
    if (["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) return;

    const isModalOpen = el.shortcutModal?.classList.contains("show") ||
                        el.plAlertModal?.classList.contains("show") ||
                        el.plSelectSheet?.classList.contains("show") ||
                        el.playlistTrackSheet?.classList.contains("show");

    if (e.key === "Escape") {
      if (isModalOpen) {
        hideShortcutModal();
        hidePlAlertModal();
        closePlSelectSheet();
        if (el.playlistTrackSheet?.classList.contains("show")) closePlaylistTrackSheet();
      } else if (state.menuOpen) {
        closeSidebar();
      }
      return;
    }

    if (isModalOpen) return;

    const mediaKeyMap = {
      MediaTrackNext: () => nextTrack(),
      AudioTrackNext: () => nextTrack(),
      MediaTrackPrevious: () => prevTrack(),
      AudioTrackPrevious: () => prevTrack(),
      MediaPlayPause: () => playPause(),
      MediaPlay: () => { if (audio.paused) playPause(); },
      MediaPause: () => { if (!audio.paused) playPause(); },
      MediaStop: () => { setPlaybackIntent(false); audio.pause(); audio.currentTime = 0; updatePlayPauseUI(); }
    };
    if (mediaKeyMap[e.code]) {
      e.preventDefault();
      mediaKeyMap[e.code]();
      return;
    }

    if (e.code === "Space") {
      e.preventDefault();
      playPause();
    } else if (e.code === "ArrowUp") {
      e.preventDefault();
      updateVolumeUI(currentVolumeTarget + 0.05);
    } else if (e.code === "ArrowDown") {
      e.preventDefault();
      updateVolumeUI(currentVolumeTarget - 0.05);
    } else if (e.code === "ArrowLeft") {
      e.preventDefault();
      prevTrack();
    } else if (e.code === "ArrowRight") {
      e.preventDefault();
      nextTrack();
    } else if (e.key === "m" || e.key === "M") {
      if (el.btnMuteToggle) el.btnMuteToggle.click();
    } else if (e.key === "f" || e.key === "F") {
      if (el.btnFav) el.btnFav.click();
    } else if (e.key === "?") {
      showShortcutModal();
    }
  });

  let appLoadingDisplayedProgress = Math.max(0, Number(document.getElementById("appLoadingPercent")?.textContent?.replace("%", "")) || 0);
  let appLoadingTargetProgress = appLoadingDisplayedProgress;

  // 4msタイマーによる補間を廃止し、初期化段階の進捗を即時反映する。
  function updateAppLoadingProgress(percent, message, immediate = false) {
    if (typeof window.__musicPlayerUpdateStartupProgress === "function") {
      window.__musicPlayerUpdateStartupProgress(percent, message, immediate);
      return;
    }
    appLoadingTargetProgress = Math.max(0, Math.min(100, Math.round(percent)));
    appLoadingDisplayedProgress = appLoadingTargetProgress;
    const fill = document.getElementById("appLoadingProgressFill");
    const percentText = document.getElementById("appLoadingPercent");
    const messageText = document.getElementById("appLoadingText");
    if (messageText && message) messageText.textContent = message;
    if (fill) fill.style.width = appLoadingDisplayedProgress + "%";
    if (percentText) percentText.textContent = appLoadingDisplayedProgress + "%";
  }

  function waitForStartupPaint() {
    if (document.visibilityState !== "visible") return Promise.resolve();
    return new Promise(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        document.removeEventListener("visibilitychange", onVisibilityChange);
        resolve();
      };
      const onVisibilityChange = () => {
        if (document.visibilityState !== "visible") finish();
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
      requestAnimationFrame(() => requestAnimationFrame(finish));
    });
  }

  function revealAppAfterHomeReady() {
    updateAppLoadingProgress(100, "ホーム画面を表示します...", true);
    const screen = document.getElementById("appLoadingScreen");
    if (!screen) return;
    document.body.classList.remove("app-loading");
    screen.remove();
  }

  (async () => {
    let homeRevealed = false;
    try {
      updateAppLoadingProgress(20, "ホーム画面を準備しています...");

      applyTheme();
      if (!state.currentSong && typeof updateArtwork === "function") {
        updateArtwork(null);
      }
      renderColorPickers();
      setDMode(state.dMode);
      setWaveMode(state.waveMode);
      if (el.playbackRate) el.playbackRate.value = Math.min(1.9, Math.max(0.1, currentRate));
      if (el.customRateInput) el.customRateInput.value = currentRate.toFixed(2);
      if (el.pitchShift) el.pitchShift.value = state.pitchSemitones;
      updateVolumeUI(currentVolumeTarget);
      applyPitchAndRate();
      setupMediaSessionRemoteControls();

      updateAppLoadingProgress(65, "波形と操作画面を準備しています...");
      requestWaveStaticFrame();
      await waitForStartupPaint();

      updateAppLoadingProgress(82, "保存データベースを確認しています...");
      await initDB();
      await restoreCustomThemeBackground();
      updateAppLoadingProgress(92, "プレイリストと再生状態を復元しています...");
      await reloadPlaylistFromDB();
      restoreLastPlaybackMemory();
      renderEqualizer();

      updateAppLoadingProgress(98, "ホーム画面の表示を仕上げています...");
      await waitForStartupPaint();
      revealAppAfterHomeReady();
      homeRevealed = true;
    } catch (error) {
      console.error("Music Player startup initialization failed:", error);
      updateAppLoadingProgress(100, "ホーム画面を表示します...");
    } finally {
      if (!homeRevealed) {
        revealAppAfterHomeReady();
      }
    }
  })();
