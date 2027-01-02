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
    const wrap = range.closest(".miniProgressWrap");
    if (!wrap) return;
    const thumbSize = wrap.classList.contains("is-scrubbing") ? 6 : 3;
    const progress = Math.min(100, Math.max(0, Number(value) || 0));
    // DOM幅の計測値に依存せず、停止時も現在位置を維持する。
    wrap.style.setProperty("--mini-progress-percent", `${progress}%`);
    wrap.style.setProperty("--mini-progress-size", `${thumbSize}px`);
  }

  function updateRangeProgressVisual(input) {
    if (!input || input.type !== "range" || input.id === "miniProgress" ||
        input.classList?.contains("vSlider") || input.classList?.contains("channelSlider")) return;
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
    renderTrackMetadataManager();
    renderAudioInfo();
    renderPlaybackBookmarks();
    updateAbRepeatStatus();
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
    const duration = Number(audio.duration);
    const current = Number(audio.currentTime) || 0;
    if (Number.isFinite(duration) && duration > 0) {
      syncProgressBars((Math.max(0, Math.min(duration, current)) / duration) * 100);
    }
    if (current > 0) savePlaybackMemory(true);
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
    if(state.repeat) {
      setPlaybackIntent(true);
      audio.currentTime = 0;
      audio.play().then(() => requestWakeLock()).catch(() => {
        setPlaybackIntent(false);
        updatePlayPauseUI(false);
      });
    } else {
      advanceEndedTrack();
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
      el.pillFavs.setAttribute("aria-pressed", String(state.favOnly));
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
    el.btnCrossfade.checked = !!state.crossfade;
    el.btnCrossfade.addEventListener("change", () => {
      state.crossfade = el.btnCrossfade.checked;
      updateCrossfadeDurationAvailability();
      saveState();
      toast(state.crossfade
        ? "曲の切り替え時にフェードを適用します。"
        : "クロスフェードをOFFにしました");
    });
  }

  const crossfadeDurationInput = document.getElementById("crossfadeDuration");
  const crossfadeDurationValue = document.getElementById("crossfadeDurationValue");
  function updateCrossfadeDurationAvailability() {
    if (!crossfadeDurationInput) return;
    const enabled = state.crossfade === true;
    crossfadeDurationInput.disabled = !enabled;
    crossfadeDurationInput.closest(".crossfadeDurationField")?.classList.toggle("is-disabled", !enabled);
    crossfadeDurationInput.closest(".crossfadeDurationField")?.setAttribute("aria-disabled", String(!enabled));
  }
  if (crossfadeDurationInput) {
    crossfadeDurationInput.value = String(state.crossfadeDurationMs);
    updateCrossfadeDurationAvailability();
    const updateCrossfadeDurationLabel = () => {
      const value = Math.max(50, Math.min(5000, Number(crossfadeDurationInput.value) || 200));
      if (crossfadeDurationValue) crossfadeDurationValue.textContent = value >= 1000
        ? (value / 1000).toFixed(value % 1000 === 0 ? 0 : 1) + "秒"
        : value + "ms";
    };
    updateCrossfadeDurationLabel();
    crossfadeDurationInput.addEventListener("input", () => {
      state.crossfadeDurationMs = Math.max(50, Math.min(5000, Number(crossfadeDurationInput.value) || 200));
      updateCrossfadeDurationLabel();
    });
    crossfadeDurationInput.addEventListener("change", () => {
      saveState();
      toast("曲切替時のフェード時間を更新しました");
    });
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
    el.btnSilenceSkip.checked = !!state.silenceSkip;
    el.btnSilenceSkip.addEventListener("change", () => {
      state.silenceSkip = el.btnSilenceSkip.checked;
      updateSilenceSkipThresholdAvailability();
      silenceTimer = 0;
      saveState();
    });
  }

  function updateSilenceSkipThresholdAvailability() {
    const enabled = state.silenceSkip === true;
    if (el.silenceSkipThresholdDb) {
      el.silenceSkipThresholdDb.disabled = !enabled;
      el.silenceSkipThresholdDb.closest("#silenceSkipThresholdField")?.classList.toggle("is-disabled", !enabled);
      el.silenceSkipThresholdDb.closest("#silenceSkipThresholdField")?.setAttribute("aria-disabled", String(!enabled));
    }
  }
  if (el.silenceSkipThresholdDb) {
    state.silenceSkipThresholdDb = Math.max(-90, Math.min(-20, Math.round(Number(state.silenceSkipThresholdDb) || -60)));
    el.silenceSkipThresholdDb.value = String(state.silenceSkipThresholdDb);
    if (el.silenceSkipThresholdDbText) el.silenceSkipThresholdDbText.textContent = state.silenceSkipThresholdDb + " dBFS";
    updateSilenceSkipThresholdAvailability();
    el.silenceSkipThresholdDb.addEventListener("input", () => {
      state.silenceSkipThresholdDb = Math.max(-90, Math.min(-20, Number(el.silenceSkipThresholdDb.value) || -60));
      if (el.silenceSkipThresholdDbText) el.silenceSkipThresholdDbText.textContent = state.silenceSkipThresholdDb + " dBFS";
      silenceTimer = 0;
    });
    el.silenceSkipThresholdDb.addEventListener("change", saveState);
  }

  const clippingProtectionStrengthInput = document.getElementById("clippingProtectionStrength");
  const clippingProtectionStrengthText = document.getElementById("clippingProtectionStrengthText");
  if (clippingProtectionStrengthInput) {
    clippingProtectionStrengthInput.value = String(state.clippingProtectionStrength);
    if (clippingProtectionStrengthText) clippingProtectionStrengthText.textContent = state.clippingProtectionStrength + "%";
    clippingProtectionStrengthInput.disabled = state.clippingProtection !== true;
    clippingProtectionStrengthInput.closest("#clippingProtectionStrengthField")?.classList.toggle("is-disabled", state.clippingProtection !== true);
    clippingProtectionStrengthInput.addEventListener("input", () => {
      const value = Math.max(0, Math.min(100, Math.round(Number(clippingProtectionStrengthInput.value) || 0)));
      state.clippingProtectionStrength = value;
      if (clippingProtectionStrengthText) clippingProtectionStrengthText.textContent = value + "%";
      window.__musicPlayerSetClippingProtectionStrength?.(value, false);
    });
    clippingProtectionStrengthInput.addEventListener("change", () => {
      window.__musicPlayerSetClippingProtectionStrength?.(state.clippingProtectionStrength, true);
    });
  }
  el.btnClippingProtection?.addEventListener("change", () => {
    const enabled = el.btnClippingProtection.checked;
    if (clippingProtectionStrengthInput) {
      clippingProtectionStrengthInput.disabled = !enabled;
      clippingProtectionStrengthInput.closest("#clippingProtectionStrengthField")?.classList.toggle("is-disabled", !enabled);
      clippingProtectionStrengthInput.closest("#clippingProtectionStrengthField")?.setAttribute("aria-disabled", String(!enabled));
    }
  });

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

  // 設定の切り替えが完了したときだけ上部に通知する。
  el.settingsTabContainer?.addEventListener("change", event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "checkbox" || input.id === "btnCrossfade") return;
    const name = input.getAttribute("aria-label");
    if (name) toast(name + "を" + (input.checked ? "オン" : "オフ") + "にしました");
  });

  if (el.btnThemeSystem) el.btnThemeSystem.addEventListener("click", () => { state.themeMode = "system"; saveState(); applyTheme(); toast("テーマをシステムに変更しました"); });
  if (el.btnThemeDark) el.btnThemeDark.addEventListener("click", () => { state.themeMode = "dark"; saveState(); applyTheme(); toast("テーマをダークに変更しました"); });
  if (el.btnThemeLight) el.btnThemeLight.addEventListener("click", () => { state.themeMode = "light"; saveState(); applyTheme(); toast("テーマをライトに変更しました"); });
  if (el.btnThemeCustom) el.btnThemeCustom.addEventListener("click", () => { state.themeMode = "custom"; saveState(); applyTheme(); toast("テーマをカスタムに変更しました"); renderColorPickers(); });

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

  let visualizerFrameTime = 16.67;
  let silenceSkipTimeData = null;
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

  function isTransientWaveSpectrumSpike(frequencyData, timeData, guard) {
    if (!frequencyData?.length || !timeData?.length || !guard) return false;
    let spectrumSquares = 0;
    let spectrumPeak = 0;
    for (let i = 0; i < frequencyData.length; i++) {
      const value = Math.max(0, Math.min(255, Number(frequencyData[i]) || 0)) / 255;
      spectrumSquares += value * value;
      spectrumPeak = Math.max(spectrumPeak, value);
    }
    let timeSquares = 0;
    let timePeak = 0;
    for (let i = 0; i < timeData.length; i++) {
      const value = Number(timeData[i]);
      const sample = Number.isFinite(value) ? value : 0;
      timeSquares += sample * sample;
      timePeak = Math.max(timePeak, Math.abs(sample));
    }
    const spectrumRms = Math.sqrt(spectrumSquares / frequencyData.length);
    const timeRms = Math.sqrt(timeSquares / timeData.length);
    if (![spectrumRms, spectrumPeak, timeRms, timePeak].every(Number.isFinite)) return false;
    if (!guard.initialized) {
      guard.spectrumRms = spectrumRms;
      guard.spectrumPeak = spectrumPeak;
      guard.timeRms = timeRms;
      guard.timePeak = timePeak;
      guard.initialized = true;
      return false;
    }
    const spectrumRmsRise = spectrumRms / Math.max(0.025, guard.spectrumRms);
    const spectrumPeakRise = spectrumPeak / Math.max(0.025, guard.spectrumPeak);
    const timeRmsRise = timeRms / Math.max(0.003, guard.timeRms);
    const timePeakRise = timePeak / Math.max(0.01, guard.timePeak);
    const spectrumJump = spectrumRmsRise >= 2.5 || spectrumPeakRise >= 3;
    const timeDomainSupportsJump = timeRmsRise >= 1.7 || timePeakRise >= 1.8;
    if (spectrumJump && !timeDomainSupportsJump && timeRms >= 0.003) {
      const diagnostics = window.__musicPlayerWaveformDiagnostics ||
        (window.__musicPlayerWaveformDiagnostics = { rejectedSpikeFrames: 0 });
      diagnostics.rejectedSpikeFrames = (Number(diagnostics.rejectedSpikeFrames) || 0) + 1;
      diagnostics.lastSpectrumPeakRatio = Math.round(spectrumPeakRise * 100) / 100;
      diagnostics.lastSpectrumRmsRatio = Math.round(spectrumRmsRise * 100) / 100;
      diagnostics.lastTimeRms = Math.round(timeRms * 1000000) / 1000000;
      diagnostics.lastTimePeak = Math.round(timePeak * 1000000) / 1000000;
      return true;
    }
    const smoothing = 0.08;
    guard.spectrumRms += (spectrumRms - guard.spectrumRms) * smoothing;
    guard.spectrumPeak += (spectrumPeak - guard.spectrumPeak) * smoothing;
    guard.timeRms += (timeRms - guard.timeRms) * smoothing;
    guard.timePeak += (timePeak - guard.timePeak) * smoothing;
    return false;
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
    drawWave._waveSpectrumGuard = null;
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

  function updateWaveVisualizerAnalysis(isPlaying, now, lowPerformance) {
    const analysis = drawWave._visualizerAnalysis || (drawWave._visualizerAnalysis = { lastUpdate: -Infinity });
    const interval = lowPerformance ? 100 : 66;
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
          const spectrumGuard = drawWave._waveSpectrumGuard || (drawWave._waveSpectrumGuard = {
            initialized: false,
            lastAcceptedSpectrum: new Uint8Array(dataLen)
          });
          if (!spectrumGuard.lastAcceptedSpectrum || spectrumGuard.lastAcceptedSpectrum.length !== dataLen) {
            spectrumGuard.lastAcceptedSpectrum = new Uint8Array(dataLen);
            spectrumGuard.initialized = false;
          }
          if (isInconsistentBroadbandSpectrum(analyserData, waveTimeFloatData)) {
            analyserData.fill(0);
          } else if (isTransientWaveSpectrumSpike(analyserData, waveTimeFloatData, spectrumGuard)) {
            analyserData.set(spectrumGuard.lastAcceptedSpectrum);
          } else {
            spectrumGuard.lastAcceptedSpectrum.set(analyserData);
          }
        }
      } else {
        analyserData.fill(0);
      }

      // フレームレートによらず、約120msで滑らかに追従する。
      const smoothing = 1 - Math.exp(-renderedFrameDeltaMs / (isPlaying ? 120 : 180));
      for (let i = 0; i < dataLen; i++) {
        const target = (analyserData[i] || 0) / 255;
        waveSmoothData[i] += (target - waveSmoothData[i]) * smoothing;
      }

      if (state.silenceSkip && isPlaying) {
        let rmsDbfs = 0;
        if (analyser && typeof analyser.getFloatTimeDomainData === "function") {
          if (!silenceSkipTimeData || silenceSkipTimeData.length !== analyser.fftSize) {
            silenceSkipTimeData = new Float32Array(analyser.fftSize);
          }
          analyser.getFloatTimeDomainData(silenceSkipTimeData);
          let sumSquares = 0;
          for (let i = 0; i < silenceSkipTimeData.length; i++) {
            const sample = Number(silenceSkipTimeData[i]);
            if (Number.isFinite(sample)) sumSquares += sample * sample;
          }
          const rms = Math.sqrt(sumSquares / Math.max(1, silenceSkipTimeData.length));
          rmsDbfs = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
        }
        const thresholdDbfs = Math.max(-90, Math.min(-20, Number(state.silenceSkipThresholdDb) || -60));
        const cur = audio.currentTime, dur = audio.duration;
        if (rmsDbfs <= thresholdDbfs && cur > 2 && dur - cur > 3) {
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
        // 2D以外の表示モードは廃止。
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
  let settingsReturnTarget = "home";

  function openSidebar() {
    if (el.settingsTabContainer) el.settingsTabContainer.style.display = "none";
    if (el.sideTitle) el.sideTitle.textContent = "メニュー";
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
    if (el.sidebar) el.sidebar.classList.remove("open", "menuLevelTwo");
    if (el.overlay) el.overlay.classList.remove("open");
    document.body.classList.remove("menu-open");
    if (el.settingsTabContainer) el.settingsTabContainer.style.display = "none";
    resetSidebarView();
    resetSettingsNavigation();
  }

  function resetSidebarView() {
    if (el.mainMenuList) el.mainMenuList.style.display = "flex";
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
        ["playbackToolsSection", "🔁", "区間リピート・ブックマーク", "A-Bリピートと再生位置の保存"],
        ["eqSection", "🎚️", "音質調整", "イコライザー・周波数帯を調整"],
        ["timerSection", "⏱️", "スリープタイマー", "再生を自動停止する時間を設定"]
      ]
    },
    audio: {
      icon: "🔊",
      title: "音声",
      items: [
        ["speakerSection", "🔊", "出力設定", "スピーカー・出力先・左右音量など"],
        ["inputSection", "🎤", "入力設定", "マイク・モニター・ハウリング防止など", true],
        ["delaySection", "⏱️", "遅延", "スピーカーの遅延測定・自動補正", true],
        ["audioInfoSection", "ℹ️", "音声情報", "再生形式・AudioContext・出力経路・音声処理", true]
      ]
    },
    display: {
      icon: "🖥️",
      title: "表示",
      items: [
        ["waveSection", "〰️", "波形", "3D・2Dを含む全10種類の波形表示から選択"],
        ["visualizerDetailSection", "📈", "ビジュアライザー詳細", "モード別設定・FPS・描画負荷", true],
        ["layoutSection", "▦", "ホームレイアウト", "デフォルトまたはシンプルを選択"],
        ["themeSection", "🎨", "テーマ", "システム・ダーク・ライト・カスタムを選択"]
      ]
    },
    library: {
      icon: "🎵",
      title: "ライブラリ",
      items: [
        ["metadataSection", "🏷️", "タグ・ジャケット編集", "曲情報・アルバム・ジャンル・ジャケットの編集とMP3書き出し"]
      ]
    },
    history: {
      icon: "📊",
      title: "履歴",
      items: [
        ["statsSection", "📊", "再生履歴・統計", "再生回数・よく聴く曲・月間統計など"],
        ["diagnosticsSection", "📋", "診断情報の履歴", "アプリで記録されたエラー・診断ログを確認", true]
      ]
    },
    other: {
      icon: "⚙️",
      title: "その他",
      items: [
        ["queueSection", "⏭️", "再生キュー", "次に再生する曲の確認・並べ替え"]
      ]
    },
    data: {
      icon: "💾",
      title: "データ管理",
      items: [
        ["dataManagementSection", "💾", "データ管理", "音楽データと設定の追加・リセット"]
      ]
    }
  };

  const settingsCategoryHome = document.getElementById("settingsCategoryHome");
  const settingsCategoryView = document.getElementById("settingsCategoryView");
  const settingsCategoryTitle = document.getElementById("settingsCategoryTitle");
  const settingsSectionHost = document.getElementById("settingsSectionHost");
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
    const box = document.getElementById("settingsSearchSuggestions");
    if (!box || !settingsCategoryHome) return;
    const query = String(rawQuery || "").trim().toLocaleLowerCase("ja");
    box.replaceChildren();
    box.hidden = !query;
    if (!query) return;
    const matches = [...settingsCategoryHome.querySelectorAll(".settingsSectionNav")]
      .filter(card => !card.hidden && card.dataset.search.includes(query));
    if (!matches.length) {
      const empty = document.createElement("div");
      empty.className = "settingsSuggestionEmpty";
      empty.textContent = "一致する設定項目がありません";
      box.appendChild(empty);
    }
    matches.forEach(card => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "settingsSuggestion";
      item.textContent = card.querySelector("strong")?.textContent || "";
      item.addEventListener("click", () => {
        box.hidden = true;
        if (el.settingsSearch) el.settingsSearch.value = "";
        updateSettingsSearchClearButton();
        card.click();
      });
      box.appendChild(item);
    });
  }
  if (el.settingsSearch) {
    const hideSuggestions = () => {
      const box = document.getElementById("settingsSearchSuggestions");
      if (box) box.hidden = true;
    };
    el.settingsSearch.addEventListener("focus", () => applySettingsSearch(el.settingsSearch.value));
    el.settingsSearch.addEventListener("keydown", event => {
      if (event.key === "Escape") hideSuggestions();
      if (event.key === "Enter") {
        const first = document.querySelector("#settingsSearchSuggestions:not([hidden]) button");
        if (first) { event.preventDefault(); first.click(); }
      }
      if (event.key === "ArrowDown") {
        const first = document.querySelector("#settingsSearchSuggestions:not([hidden]) button");
        if (first) { event.preventDefault(); first.focus(); }
      }
    });
    document.addEventListener("pointerdown", event => {
      if (!event.target.closest(".settingsSearchControl")) hideSuggestions();
    });
  }

  const menuCategoryHome = document.getElementById("menuCategoryHome");
  const menuCategoryView = document.getElementById("menuCategoryView");
  const menuCategoryTitle = document.getElementById("menuCategoryTitle");
  const menuCategoryCards = document.getElementById("menuCategoryCards");
  const btnMenuCategoryBack = document.getElementById("btnMenuCategoryBack");

  function renderSettingsStructure() {
    if (settingsCategoryHome) {
      settingsCategoryHome.innerHTML = "";
      Object.entries(SETTINGS_CATEGORIES).forEach(([, category]) => {
        const group = document.createElement("div");
        group.className = "settingsNavGroup";
        const groupTitle = document.createElement("div");
        groupTitle.className = "settingsNavGroupTitle";
        groupTitle.textContent = category.title;
        group.appendChild(groupTitle);
        category.items.forEach(([sectionId, icon, title, description = "", isAdvanced = false]) => {
          const card = document.createElement("button");
          card.type = "button";
          card.className = "settingsCategoryCard settingsSectionNav";
          card.dataset.settingsSection = sectionId;
          card.dataset.settingsAdvanced = isAdvanced ? "true" : "false";
          card.setAttribute("aria-current", "false");
          card.dataset.search = [category.title, title, description, sectionId]
            .join(" ").toLocaleLowerCase("ja");
          card.innerHTML = `
            <span class="settingsIcon">${icon}</span>
            <span class="settingsCardText"><strong>${title}</strong></span>
          `;
          card.addEventListener("click", () => openSettingsDetail(sectionId, title));
          group.appendChild(card);

          const section = document.getElementById(sectionId);
          if (!settingsSectionHost || !section) {
            throw new Error("設定セクションを表示できません: " + sectionId);
          }
          section.classList.add("settingsInlineDetail");
          settingsSectionHost.appendChild(section);
        });
        settingsCategoryHome.appendChild(group);
      });
    }

    if (menuCategoryHome) {
      menuCategoryHome.innerHTML = "";
      const userCard = document.createElement("button");
      userCard.type = "button";
      userCard.className = "menuQuickCategoryCard";
      userCard.innerHTML = `
        <span class="settingsIcon">👤</span>
        <span class="settingsCardText"><strong>ユーザー</strong></span>
        <span class="settingsArrow">›</span>
      `;
      userCard.addEventListener("click", openUserProfile);
      menuCategoryHome.appendChild(userCard);

      const settingsCard = document.createElement("button");
      settingsCard.type = "button";
      settingsCard.className = "menuQuickCategoryCard";
      settingsCard.innerHTML = `
        <span class="settingsIcon">⚙️</span>
        <span class="settingsCardText"><strong>設定</strong></span>
        <span class="settingsArrow">›</span>
      `;
      settingsCard.addEventListener("click", openSettingsFromMenu);
      menuCategoryHome.appendChild(settingsCard);


    }
  }

  function openUserProfile() {
    if (!menuCategoryHome || !menuCategoryView || !menuCategoryCards) return;
    menuCategoryHome.hidden = true;
    menuCategoryView.hidden = false;
    menuCategoryTitle.textContent = "プロフィール";
    menuCategoryCards.hidden = false;
    menuCategoryCards.innerHTML = `
      <div class="userProfilePlaceholder">
        <span class="settingsIcon" aria-hidden="true">👤</span>
        <strong>プロフィール</strong>
        <span>プロフィール機能は今後追加予定です。</span>
      </div>
    `;
    activeMenuCategoryTitle = "ユーザー";
    menuDetailOpen = true;
    if (btnMenuCategoryBack) btnMenuCategoryBack.textContent = "← メニュー";
    animateUiEntry(menuCategoryView);
  }

  function openSettingsFromMenu() {
    document.body.classList.add("settings-page-open");
    settingsReturnTarget = navigationTabs.find(tab => tab.classList.contains("active"))?.dataset.target || "home";
    closeSidebar();
    if (el.settingsTabContainer) el.settingsTabContainer.style.display = "block";
    ["homeElements", "youtubeElements", "playlistElements"].forEach(id => {
      const panel = document.getElementById(id);
      if (panel) panel.style.display = "none";
    });
    openSettingsDetail("optionsSection", "再生設定");
    el.settingsTabContainer?.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  let activeSettingsDetail = null;
  const advancedSettingsToggle = document.getElementById("btnAdvancedSettingsToggle");
  let advancedSettingsEnabled = false;
  try {
    advancedSettingsEnabled = localStorage.getItem(STORAGE.advancedSettings) === "true";
  } catch {}

  function applyAdvancedSettingsVisibility(enabled, persist = true) {
    advancedSettingsEnabled = enabled === true;
    if (!advancedSettingsEnabled && activeSettingsDetail?.dataset.settingsAdvanced === "true") {
      restoreSettingsDetail();
    }

    settingsCategoryHome?.querySelectorAll(".settingsNavGroup").forEach(group => {
      const cards = [...group.querySelectorAll(".settingsSectionNav")];
      // Keep every setting discoverable in both modes for now. The toggle is
      // retained as a preference control; category-level filtering will be
      // introduced only after the detailed-setting groups are finalized.
      cards.forEach(card => { card.hidden = false; });
      group.hidden = cards.length === 0;
    });

    if (advancedSettingsToggle) {
      const label = document.getElementById("advancedSettingsToggleLabel");
      advancedSettingsToggle.setAttribute("aria-pressed", String(advancedSettingsEnabled));
      advancedSettingsToggle.setAttribute("aria-label", advancedSettingsEnabled ? "設定を簡潔に表示" : "設定を詳しく表示");
      advancedSettingsToggle.title = advancedSettingsEnabled ? "設定を簡潔に表示" : "設定を詳しく表示";
      advancedSettingsToggle.classList.toggle("active", advancedSettingsEnabled);
      if (label) label.textContent = "詳細表示";
    }

    const suggestions = document.getElementById("settingsSearchSuggestions");
    if (suggestions) suggestions.hidden = true;
    if (persist) {
      try { localStorage.setItem(STORAGE.advancedSettings, advancedSettingsEnabled ? "true" : "false"); } catch {}
    }
    return advancedSettingsEnabled;
  }

  if (advancedSettingsToggle) {
    advancedSettingsToggle.addEventListener("click", () => {
      const enabled = !advancedSettingsEnabled;
      applyAdvancedSettingsVisibility(enabled, true);
      toast(enabled ? "設定を詳しく表示します" : "設定を簡潔に表示します");
    });
  }

  function restoreSettingsDetail() {
    if (!activeSettingsDetail) return;
    activeSettingsDetail.classList.remove("active");
    activeSettingsDetail = null;
    if (settingsCategoryTitle) {
      settingsCategoryTitle.textContent = String(el.settingsSearch?.value || "").trim()
        ? "検索結果を左側から選択してください"
        : "左側から設定項目を選択してください";
      settingsCategoryTitle.hidden = false;
    }
    if (btnSettingsCategoryBack) btnSettingsCategoryBack.hidden = true;
    settingsCategoryHome?.querySelectorAll(".settingsSectionNav").forEach(card => {
      card.classList.remove("active");
      card.setAttribute("aria-current", "false");
    });
  }

  function resetSettingsNavigation() {
    restoreSettingsDetail();
    if (settingsCategoryView) settingsCategoryView.hidden = false;
    if (settingsCategoryHome) settingsCategoryHome.hidden = false;
    if (el.settingsSearch) el.settingsSearch.value = "";
    updateSettingsSearchClearButton();
    settingsCategoryHome?.querySelectorAll(".settingsNavGroup").forEach(group => {
      group.hidden = false;
      group.querySelectorAll(".settingsSectionNav").forEach(card => { card.hidden = false; });
    });
    applyAdvancedSettingsVisibility(advancedSettingsEnabled, false);
    if (settingsCategoryTitle) {
      settingsCategoryTitle.textContent = "左側から設定項目を選択してください";
      settingsCategoryTitle.hidden = false;
    }
    if (btnSettingsCategoryBack) btnSettingsCategoryBack.hidden = true;
    settingsCategoryHome?.querySelectorAll(".settingsSectionNav").forEach(card => {
      card.classList.remove("active");
      card.setAttribute("aria-current", "false");
    });
    settingsSectionHost?.querySelectorAll(".panelSection").forEach(section => {
      section.classList.remove("active");
    });
  }

  function openSettingsDetail(secId, title) {
    const target = document.getElementById(secId);
    if (!target || !settingsCategoryView || target.parentElement !== settingsSectionHost) {
      console.error("設定セクションを表示できません:", secId);
      return;
    }

    restoreSettingsDetail();
    activeSettingsDetail = target;
    const activeNavCard = [...(settingsCategoryHome?.querySelectorAll(".settingsSectionNav") || [])]
      .find(card => card.dataset.settingsSection === secId);
    target.dataset.settingsAdvanced = activeNavCard?.dataset.settingsAdvanced === "true" ? "true" : "false";
    settingsSectionHost.querySelectorAll(".panelSection").forEach(section => {
      section.classList.remove("active");
    });
    if (settingsCategoryTitle) settingsCategoryTitle.hidden = true;
    if (btnSettingsCategoryBack) btnSettingsCategoryBack.hidden = true;
    settingsCategoryHome?.querySelectorAll(".settingsSectionNav").forEach(card => {
      const active = card.dataset.settingsSection === secId;
      card.classList.toggle("active", active);
      card.setAttribute("aria-current", active ? "page" : "false");
    });
    target.classList.add("active", "settingsInlineDetail");
    settingsCategoryView.scrollTop = 0;
    settingsCategoryView.scrollTop = 0;
  }

  renderSettingsStructure();
  applyAdvancedSettingsVisibility(advancedSettingsEnabled, false);

  if (btnMenuCategoryBack) {
    btnMenuCategoryBack.addEventListener("click", () => {
      if (menuDetailOpen) {
        if (activeMenuCategoryTitle === "ユーザー") {
          resetSidebarView();
          return;
        }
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
      resetSettingsNavigation();
    });
  }

  const HOME_LAYOUTS = ["default", "simple", "play-simple"];

  function normalizeHomeLayout(value) {
    const storedMode = String(value || "default");
    const mode = storedMode === "play" ? "play-simple" : storedMode;
    return HOME_LAYOUTS.includes(mode) ? mode : "default";
  }

  function applyHomeLayout(value, persist = true) {
    const home = document.getElementById("homeElements");
    const settingsButtons = document.querySelectorAll("[data-home-layout]");
    const mode = normalizeHomeLayout(value);

    if (!home) return mode;

    home.classList.toggle("home-layout-default", mode === "default");
    home.classList.toggle("home-layout-simple", mode === "simple");
    home.classList.remove("home-layout-play");
    home.classList.toggle("home-layout-play-simple", mode === "play-simple");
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
        toast("ホームレイアウトを「" + (mode === "simple" ? "シンプル" : mode === "play-simple" ? "プレイビュー" : "デフォルト") + "」に変更しました");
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

  function advanceEndedTrack() {
    const endedSong = state.currentSong;
    advanceTrackPreservingNavigation();
    // 次曲の開始処理はstate.currentSongを同期的に更新する。
    // 次曲がない場合だけ、終了した曲の再生意図を停止へ戻す。
    if (state.currentSong === endedSong && audio.paused) {
      setPlaybackIntent(false);
      updatePlayPauseUI(false);
    }
  }

  function activateNavigationTab(tab, swipeDirection = 0) {
    if (!tab) return;
    document.body.classList.remove("settings-page-open");
    if (el.settingsTabContainer?.style.display === "block") {
      el.settingsTabContainer.style.display = "none";
      resetSettingsNavigation();
    }
    navigationTabs.forEach(item => item.classList.remove("active"));
    tab.classList.add("active");
    const target = tab.dataset.target;

    const homeEl = document.getElementById("homeElements");
    const ytEl = document.getElementById("youtubeElements");
    const plEl = document.getElementById("playlistElements");

    if (homeEl) homeEl.style.display = target === "home" ? "block" : "none";
    if (ytEl) ytEl.style.display = target === "youtube" ? "flex" : "none";
    if (plEl) plEl.style.display = target === "playlist" ? "flex" : "none";
    window.__musicPlayerUpdateYoutubeMiniPlayer?.();
    const activePanel = ({ home: homeEl, youtube: ytEl, playlist: plEl })[target];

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

  const btnCloseSettingsPage = document.getElementById("btnCloseSettingsPage");
  if (btnCloseSettingsPage) {
    btnCloseSettingsPage.addEventListener("click", () => {
      const returnTab = navigationTabs.find(tab => tab.dataset.target === settingsReturnTarget) ||
        navigationTabs.find(tab => tab.dataset.target === "home");
      if (returnTab) activateNavigationTab(returnTab);
    });
  }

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

  const IN_PAGE_UPDATE_RESTORE_KEY = "mp_in_page_update_restore_v1";

  window.__musicPlayerCreateUpdateSnapshot = () => {
    try {
      if (typeof savePlaybackMemory === "function") savePlaybackMemory(true);
      const activeTab = navigationTabs.find(tab => tab.classList.contains("active"))?.dataset.target || "home";
      const settingsOpen = el.settingsTabContainer?.style.display === "block";
      const snapshot = {
        version: 1,
        savedAt: Date.now(),
        playback: {
          songName: state.currentSong?.name || "",
          mediaType: state.currentSong?.mediaType || "",
          position: Math.max(0, Number(audio.currentTime) || 0),
          shouldPlay: !!playbackIntent && !audio.paused,
          playbackRate: Math.max(0.1, Math.min(4, Number(audio.playbackRate) || currentRate || 1))
        },
        ui: {
          activeTab,
          settingsOpen,
          settingsReturnTarget,
          settingsDetailId: settingsOpen ? (activeSettingsDetail?.id || null) : null,
          settingsSearch: settingsOpen ? String(el.settingsSearch?.value || "").slice(0, 200) : "",
          settingsCategoryScrollTop: Number(settingsCategoryView?.scrollTop) || 0,
          settingsContentScrollTop: Number(document.querySelector(".settingsContent")?.scrollTop) || 0,
          settingsSidebarScrollTop: Number(document.querySelector(".settingsSidebar")?.scrollTop) || 0,
          mainContentScrollTop: Number(document.querySelector(".mainContent")?.scrollTop) || 0
        }
      };
      sessionStorage.setItem(IN_PAGE_UPDATE_RESTORE_KEY, JSON.stringify(snapshot));
      return true;
    } catch (error) {
      console.error("Music Player update state snapshot failed:", error);
      window.__musicPlayerReportError?.("UPDATE", "snapshot", error);
      return false;
    }
  };

  async function restoreInPageUpdateSnapshot() {
    let snapshot;
    try {
      const raw = sessionStorage.getItem(IN_PAGE_UPDATE_RESTORE_KEY);
      if (!raw) return false;
      snapshot = JSON.parse(raw);
      if (snapshot?.version !== 1 || !Number.isFinite(Number(snapshot.savedAt)) ||
          Date.now() - Number(snapshot.savedAt) > 10 * 60 * 1000) {
        sessionStorage.removeItem(IN_PAGE_UPDATE_RESTORE_KEY);
        sessionStorage.removeItem("mp_in_page_update_applying_v1");
        return false;
      }
    } catch (error) {
      console.warn("Music Player update state snapshot is invalid:", error);
      sessionStorage.removeItem(IN_PAGE_UPDATE_RESTORE_KEY);
      sessionStorage.removeItem("mp_in_page_update_applying_v1");
      return false;
    }

    const ui = snapshot.ui || {};
    try {
      const tab = navigationTabs.find(item => item.dataset.target === ui.activeTab) ||
        navigationTabs.find(item => item.dataset.target === "home");
      if (tab) activateNavigationTab(tab);

      if (ui.settingsOpen && el.settingsTabContainer) {
        settingsReturnTarget = navigationTabs.some(item => item.dataset.target === ui.settingsReturnTarget)
          ? ui.settingsReturnTarget : (ui.activeTab || "home");
        document.body.classList.add("settings-page-open");
        el.settingsTabContainer.style.display = "block";
        ["homeElements", "youtubeElements", "playlistElements"].forEach(id => {
          const panel = document.getElementById(id);
          if (panel) panel.style.display = "none";
        });
        if (el.settingsSearch) {
          el.settingsSearch.value = String(ui.settingsSearch || "");
          applySettingsSearch(el.settingsSearch.value);
        }
        if (ui.settingsDetailId) {
          const section = document.getElementById(String(ui.settingsDetailId));
          if (section && section.parentElement === settingsSectionHost) {
            const card = [...(settingsCategoryHome?.querySelectorAll(".settingsSectionNav") || [])]
              .find(item => item.dataset.settingsSection === section.id);
            const title = card?.querySelector("strong")?.textContent?.trim() ||
              section.querySelector(".sectionTitle")?.textContent?.trim() || section.id;
            openSettingsDetail(section.id, title);
          }
        }
      }

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (settingsCategoryView) settingsCategoryView.scrollTop = Math.max(0, Number(ui.settingsCategoryScrollTop) || 0);
          const settingsContent = document.querySelector(".settingsContent");
          if (settingsContent) settingsContent.scrollTop = Math.max(0, Number(ui.settingsContentScrollTop) || 0);
          const settingsSidebar = document.querySelector(".settingsSidebar");
          if (settingsSidebar) settingsSidebar.scrollTop = Math.max(0, Number(ui.settingsSidebarScrollTop) || 0);
          const mainContent = document.querySelector(".mainContent");
          if (mainContent) mainContent.scrollTop = Math.max(0, Number(ui.mainContentScrollTop) || 0);
        });
      });
    } catch (error) {
      console.warn("Music Player update screen state restore failed:", error);
      window.__musicPlayerReportError?.("UPDATE", "screen-restore", error);
    }

    const playback = snapshot.playback || {};
    const songName = String(playback.songName || "");
    if (songName && state.currentSong?.name === songName) {
      const position = Math.max(0, Number(playback.position) || 0);
      try {
        audio.currentTime = position;
        if (Number.isFinite(Number(playback.playbackRate)) && Number(playback.playbackRate) > 0) {
          audio.playbackRate = Math.max(0.1, Math.min(4, Number(playback.playbackRate)));
        }
      } catch (error) {
        console.warn("Music Player update playback position restore failed:", error);
      }
      if (playback.shouldPlay) {
        try {
          await playSong(state.currentSong, false, {
            preservePlaylistContext: true,
            skipCrossfade: true,
            startPosition: position
          });
          if (audio.paused || !playbackIntent) {
            throw new Error("更新後の自動再生が開始されませんでした");
          }
        } catch (error) {
          setPlaybackIntent(false);
          updatePlayPauseUI(false);
          toast("更新後の自動再生を開始できませんでした。再生位置は保持しています。再生ボタンから再開してください。");
          console.warn("Music Player update playback resume was blocked:", error);
        }
      } else {
        setPlaybackIntent(false);
        updatePlayPauseUI(false);
      }
    } else if (songName) {
      console.warn("Music Player update restore skipped: saved track is not available", songName);
      toast("更新後、保存していた曲を見つけられませんでした。曲一覧を確認してください。");
    }

    sessionStorage.removeItem(IN_PAGE_UPDATE_RESTORE_KEY);
    sessionStorage.removeItem("mp_in_page_update_applying_v1");
    return true;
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

    } catch (error) {
      console.error("Music Player initial UI setup failed:", error);
      window.__musicPlayerReportError?.("STARTUP", "initial UI", error);
    }
    try {
      updateAppLoadingProgress(82, "保存データベースを確認しています...");
      await initDB();
      await restoreCustomThemeBackground();
      updateAppLoadingProgress(92, "プレイリストと再生状態を復元しています...");
      await reloadPlaylistFromDB();
      restoreLastPlaybackMemory();
      await restoreInPageUpdateSnapshot();
      renderEqualizer();

      updateAppLoadingProgress(98, "ホーム画面の表示を仕上げています...");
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

/* Settings touch sliders: defer native value changes until intent is known. */
(() => {
  let gesture = null;
  const selector = '#settingsTabContainer input[type="range"]:not(:disabled)';
  const setAt = (input, x) => {
    const rect = input.getBoundingClientRect();
    const vertical = input.classList.contains('vSlider');
    const length = vertical ? rect.height : rect.width;
    if (!length) return;
    const min = Number(input.min || 0), max = Number(input.max || 100);
    const step = Number(input.step) || 1;
    const inset = Math.min(vertical ? 7 : 8, length / 2);
    const distance = vertical ? rect.bottom - x : x - rect.left;
    const fraction = Math.max(0, Math.min(1, (distance - inset) / Math.max(1, length - 2 * inset)));
    const value = Math.max(min, Math.min(max, min + Math.round((min + fraction * (max - min) - min) / step) * step));
    const old = input.value;
    input.value = String(Number(value.toFixed(6)));
    if (input.value !== old) input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  document.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch' || !e.isPrimary || !e.target.matches?.(selector)) return;
    e.preventDefault();
    gesture = { id: e.pointerId, input: e.target, x: e.clientX, y: e.clientY, mode: 'pending', initial: e.target.value };
    e.target.setPointerCapture(e.pointerId);
  }, true);
  document.addEventListener('pointermove', e => {
    const g = gesture;
    if (!g || e.pointerId !== g.id) return;
    const dx = Math.abs(e.clientX - g.x), dy = Math.abs(e.clientY - g.y);
    if (g.mode === 'pending' && Math.max(dx, dy) >= 8) {
      g.mode = g.input.classList.contains('vSlider') ? 'adjust' : dx > dy * 1.25 ? 'adjust' : dy > dx ? 'scroll' : 'pending';
    }
    if (g.mode === 'adjust') { e.preventDefault(); setAt(g.input, g.input.classList.contains('vSlider') ? e.clientY : e.clientX); }
  }, { capture: true, passive: false });
  const finish = (e, cancelled) => {
    const g = gesture;
    if (!g || e.pointerId !== g.id) return;
    gesture = null;
    if (!cancelled && g.mode === 'pending' && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 8) setAt(g.input, e.clientX);
    if (g.mode !== 'scroll' && g.input.value !== g.initial) g.input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  document.addEventListener('pointerup', e => finish(e, false), true);
  document.addEventListener('pointercancel', e => finish(e, true), true);
  document.addEventListener('lostpointercapture', e => finish(e, true), true);
})();
