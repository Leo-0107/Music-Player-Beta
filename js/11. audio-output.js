  const SPEAKER_DELAY_WORKLET_PROTOCOL_VERSION = 1;

  // 出力先の切替直後に発生する一時的な音声経路の不安定化を防ぐ。
  // 再生位置・再生速度・ピッチは変更せず、最終ミックスだけをごく短時間フェードアウトしてから復帰させる。

  function recordOutputSinkChange(role, result, sinkId, error = null) {
    if (typeof window === "undefined") return;
    const diagnostics = window.__musicPlayerSinkChangeDiagnostics || {
      requestCount: 0, successCount: 0, failureCount: 0, eventCount: 0, eventObserved: false
    };
    diagnostics.requestCount = (Number(diagnostics.requestCount) || 0) + 1;
    if (result === "success") diagnostics.successCount++;
    else diagnostics.failureCount++;
    diagnostics.lastAtMs = Date.now();
    diagnostics.lastRole = role;
    diagnostics.lastResult = result;
    diagnostics.lastSinkKind = sinkId === "" ? "default" : "explicit";
    diagnostics.lastErrorName = error?.name ? String(error.name) : null;
    window.__musicPlayerSinkChangeDiagnostics = diagnostics;
  }

  async function setOutputSinkId(target, sinkId, role) {
    window.__musicPlayerAppSinkChangeRequestPending = true;
    window.__musicPlayerAppSinkChangeSuppressionAtMs = Date.now();
    try {
      await target.setSinkId(sinkId);
      recordOutputSinkChange(role, "success", sinkId);
    } catch (error) {
      recordOutputSinkChange(role, "failure", sinkId, error);
      throw error;
    } finally {
      window.__musicPlayerAppSinkChangeRequestPending = false;
    }
  }

  function getAudioSinkKind(target) {
    if (!target) return "unavailable";
    try {
      if (!("sinkId" in target)) return "unsupported";
      const sinkId = target.sinkId;
      if (sinkId && typeof sinkId === "object") return sinkId.type === "none" ? "none" : "object";
      if (typeof sinkId !== "string") return "unknown";
      return !sinkId || sinkId === "default" ? "default" : "explicit";
    } catch (error) {
      return "unavailable";
    }
  }

  function getSpeakerSelectionPolicyState() {
    const policy = document.permissionsPolicy || document.featurePolicy;
    if (!policy || typeof policy.allowsFeature !== "function") return "unsupported";
    try {
      return policy.allowsFeature("speaker-selection") ? "allowed" : "blocked";
    } catch (error) {
      return "unknown";
    }
  }

  function recordOutputRoutingDiagnostic(eventName, details = {}) {
    const diagnostics = window.__musicPlayerOutputRoutingDiagnostics || {
      deviceChangeEventCount: 0,
      deviceChangeProcessedCount: 0,
      enumerationCount: 0,
      setMainAttemptCount: 0
    };
    if (eventName === "devicechange-event") diagnostics.deviceChangeEventCount++;
    if (eventName === "devicechange-processed") diagnostics.deviceChangeProcessedCount++;
    if (eventName.startsWith("enumeration")) diagnostics.enumerationCount++;
    if (eventName === "set-main-start") diagnostics.setMainAttemptCount++;
    Object.assign(diagnostics, details);
    diagnostics.lastEvent = eventName;
    diagnostics.lastAtMs = Date.now();
    window.__musicPlayerOutputRoutingDiagnostics = diagnostics;
    return diagnostics;
  }

  function summarizeOutputEnumeration(outputs) {
    const defaultAlias = outputs.find(device => device?.kind === "audiooutput" && device.deviceId === "default");
    const defaultPhysical = getDefaultPhysicalOutput(outputs);
    const physicalOutputs = outputs.filter(device =>
      device?.kind === "audiooutput" && device.deviceId && device.deviceId !== "default"
    );
    return {
      outputDeviceCount: outputs.length,
      physicalOutputCount: physicalOutputs.length,
      defaultAliasPresent: !!defaultAlias,
      defaultIdentityResolved: !!defaultPhysical,
      defaultIdentityUnresolved: isDefaultOutputIdentityUnresolved(outputs),
      defaultLabelPresent: !!String(defaultAlias?.label || "").trim(),
      defaultLooksExternal: !!defaultPhysical && getOutputDevicePriority(defaultPhysical) === 0
    };
  }

  function isMultipleOutputEnabled() {
    return state.speakerSettings?.multipleOutputEnabled === true;
  }

  function isBluetoothAudioOutput(device) {
    const label = String(device?.label || "").toLowerCase();
    return /(bluetooth|headphones?|headsets?|earphones?|earbuds?|airpods|buds|wireless|wh-|wf-|galaxy buds|pixel buds|freebuds|soundcore|jabra|jbl|beats|ワイヤレス|イヤホン|ヘッドホン|ヘッドセット)/i.test(label);
  }

  function getBluetoothOutputState(outputs = latestEnumeratedOutputDevices) {
    const defaultAlias = outputs.find(device => device?.kind === "audiooutput" && device.deviceId === "default");
    const defaultPhysical = getDefaultPhysicalOutput(outputs);
    const aliasMatchesPhysical = !defaultPhysical || areSameOutputDevice(defaultAlias, defaultPhysical);
    const physicalOutputs = outputs.filter(device =>
      device?.kind === "audiooutput" && device.deviceId && device.deviceId !== "default"
    );
    // enumerateDevices()に表示されるBluetooth機器は、ペアリング済み・利用可能な機器であって
    // 現在接続中／出力中とは限らない。実際のメイン出力先とOS既定出力だけを判定する。
    const selectedMainOutputId = getCurrentMainOutputSinkId();
    const selectedMainPhysical = selectedMainOutputId
      ? physicalOutputs.find(device => device.deviceId === selectedMainOutputId)
      : null;
    const selectedMainIsBluetooth = isBluetoothAudioOutput(selectedMainPhysical);
    // 明示sinkが選択されている場合はOS既定aliasではなく、そのsinkを実出力先として判定する。
    const defaultIsBluetooth = !selectedMainOutputId && (
      isBluetoothAudioOutput(defaultPhysical) ||
      (aliasMatchesPhysical && isBluetoothAudioOutput(defaultAlias))
    );
    const connected = defaultIsBluetooth || selectedMainIsBluetooth;
    return {
      connected,
      defaultIsBluetooth,
      selectedMainIsBluetooth,
      defaultPhysical,
      defaultAlias
    };
  }

  async function runOutputTransition(task) {
    const previous = outputTransitionPromise;
    let release;
    outputTransitionPromise = new Promise(resolve => { release = resolve; });
    await previous;
    const gainNode = finalMixGainNode;
    const now = audioCtx?.currentTime || 0;
    const currentGain = gainNode ? Math.max(0, Number(gainNode.gain.value) || 0) : 1;
    try {
      if (gainNode && audioCtx) {
        gainNode.gain.cancelScheduledValues(now);
        gainNode.gain.setValueAtTime(currentGain, now);
        gainNode.gain.linearRampToValueAtTime(0, now + 0.025);
      }
      await new Promise(resolve => setTimeout(resolve, 35));
      return await task();
    } finally {
      const restoreAt = (audioCtx?.currentTime || now) + 0.015;
      if (gainNode && audioCtx) {
        gainNode.gain.cancelScheduledValues(audioCtx.currentTime);
        gainNode.gain.setValueAtTime(0, audioCtx.currentTime);
        gainNode.gain.linearRampToValueAtTime(currentGain, restoreAt);
      }
      release();
    }
  }

  // 対応ブラウザではAudioContextを直接出力先へ接続し、MediaStreamDestinationと
  // 非表示audio要素を経由する余分な出力段を省いて、サイト側の遅延を最小化する。

  function isAndroidStandalonePwa() {
    try {
      return /Android/i.test(navigator.userAgent || "") && (
        window.matchMedia?.("(display-mode: standalone)")?.matches ||
        navigator.standalone === true
      );
    } catch (e) {
      return false;
    }
  }

  function ensureOutputBridge() {
    if (!audioCtx || outputBridgeAudio || !audioCtx.createMediaStreamDestination) return;

    outputStreamDestination = audioCtx.createMediaStreamDestination();
    outputBridgeAudio = document.createElement("audio");
    outputBridgeAudio.autoplay = false;
    outputBridgeAudio.controls = false;
    outputBridgeAudio.playsInline = true;
    outputBridgeAudio.setAttribute("aria-hidden", "true");
    outputBridgeAudio.style.position = "fixed";
    outputBridgeAudio.style.left = "-10000px";
    outputBridgeAudio.style.top = "0";
    outputBridgeAudio.style.width = "1px";
    outputBridgeAudio.style.height = "1px";
    outputBridgeAudio.style.opacity = "0";
    outputBridgeAudio.style.pointerEvents = "none";
    outputBridgeAudio.srcObject = outputStreamDestination.stream;
    outputBridgeAudio.volume = state.speakerSettings?.outputRoutingBlocked === true || state.speakerSettings?.bluetoothOutputSafetyBlocked === true || state.speakerSettings?.mainEnabled === false ? 0 : 1;
    document.body.appendChild(outputBridgeAudio);
  }

  let mainOutputBridgeStartPromise = null;

  async function ensureMainOutputBridgeReady() {
    // Direct AudioContext sinks and the native Android destination do not use the
    // MediaStream bridge. Additional-only output also does not require the main bridge.
    if (mainOutputUsesDirectSink || mainOutputUsesNativeDestination ||
        state.speakerSettings?.mainEnabled === false) return true;
    if (state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
      throw new Error("Main output is blocked");
    }
    if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence) {
      throw new Error("Main output route verification is pending");
    }
    if (!outputBridgeAudio) throw new Error("Main output bridge is unavailable");
    if (!outputBridgeAudio.paused) return true;

    if (!mainOutputBridgeStartPromise) {
      const bridge = outputBridgeAudio;
      const startSequence = outputDeviceChangeSequence;
      mainOutputBridgeStartPromise = (async () => {
        try {
          await bridge.play();
        } catch (error) {
          recordOutputRoutingDiagnostic("main-output-bridge-start-failed", {
            mainOutputBridgeStartResult: "rejected",
            mainOutputBridgeErrorName: error?.name ? String(error.name).slice(0, 80) : "UnknownError"
          });
          throw error;
        }
        if (bridge !== outputBridgeAudio || bridge.paused ||
            outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
            outputDeviceChangeSequence !== startSequence ||
            state.speakerSettings?.outputRoutingBlocked === true ||
            state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
          try { bridge.pause(); } catch (error) {}
          recordOutputRoutingDiagnostic("main-output-bridge-start-failed", {
            mainOutputBridgeStartResult: "not-playing",
            mainOutputBridgePaused: !!bridge.paused
          });
          throw new Error("Main output bridge did not enter the playing state");
        }
        recordOutputRoutingDiagnostic("main-output-bridge-started", {
          mainOutputBridgeStartResult: "success",
          mainOutputBridgePaused: false
        });
        return true;
      })().finally(() => {
        mainOutputBridgeStartPromise = null;
      });
    }
    return mainOutputBridgeStartPromise;
  }

  function getActiveSpeakerPair() {
    const mainId = getMainOutputIdentity();
    const activeAdditional = state.outputRoutes.filter(route =>
      route && route.enabled !== false && route.deviceId && route.deviceId !== mainId
    );
    return activeAdditional.length === 1 ? { mainId, additional: activeAdditional[0] } : null;
  }

  function applyPairedSpeakerRouting() {
    if (!channelSplitter || !leftGainNode || !rightGainNode) return;

    const connectRoute = (splitter, leftGain, rightGain, leftChannel = "left", rightChannel = "right") => {
      try { splitter.disconnect(leftGain); } catch (e) {}
      try { splitter.disconnect(rightGain); } catch (e) {}

      if (leftChannel === "left") splitter.connect(leftGain, 0, 0);
      else if (leftChannel === "right") splitter.connect(leftGain, 1, 0);

      if (rightChannel === "left") splitter.connect(rightGain, 0, 0);
      else if (rightChannel === "right") splitter.connect(rightGain, 1, 0);
    };

    const mainLeftChannel = ["left", "right", "off"].includes(state.speakerSettings?.leftChannel)
      ? state.speakerSettings.leftChannel
      : (state.speakerSettings?.channelMode === "right" ? "right" : "left");
    const mainRightChannel = ["left", "right", "off"].includes(state.speakerSettings?.rightChannel)
      ? state.speakerSettings.rightChannel
      : (state.speakerSettings?.channelMode === "left" ? "left" : "right");
    connectRoute(channelSplitter, leftGainNode, rightGainNode, mainLeftChannel, mainRightChannel);

    for (const [deviceId, runtime] of additionalOutputRuntimes) {
      if (!runtime?.splitter) continue;
      const route = state.outputRoutes.find(item => item.deviceId === deviceId);
      const leftChannel = ["left", "right", "off"].includes(route?.leftChannel)
        ? route.leftChannel
        : (route?.channelMode === "right" ? "right" : "left");
      const rightChannel = ["left", "right", "off"].includes(route?.rightChannel)
        ? route.rightChannel
        : (route?.channelMode === "left" ? "left" : "right");
      connectRoute(runtime.splitter, runtime.leftGain, runtime.rightGain, leftChannel, rightChannel);
    }
  }

  function clampSpeakerDelay(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.min(1000, Math.round(n * 10) / 10)) : 0;
  }

  function getMainOutputDelay() {
    return clampSpeakerDelay(state.speakerSettings?.mainDelayMs);
  }

  function getSpeakerDelayOffsets() {
    return getUnifiedSpeakerEntries().map(entry => clampSpeakerDelay(entry.delayMs));
  }

  function getEffectiveSpeakerDelay(delayMs) {
    return state.speakerSettings?.autoDelayEnabled === false ? 0 : clampSpeakerDelay(delayMs);
  }

  function getClippingProtectionDynamicsSettings(value = state.clippingProtectionStrength) {
    const strength = Math.max(0, Math.min(100, Number(value) || 0));
    return {
      threshold: -1 - strength / 9,
      knee: 24,
      ratio: 1 + strength / 30,
      attack: 0.005,
      release: 0.2
    };
  }

  function applyClippingProtectionStrengthToNode(node) {
    if (!node || !audioCtx) return;
    const settings = getClippingProtectionDynamicsSettings();
    const now = audioCtx.currentTime;
    const set = (param, value) => {
      if (typeof param?.setTargetAtTime === "function") param.setTargetAtTime(value, now, 0.04);
      else if (typeof param?.setValueAtTime === "function") param.setValueAtTime(value, now);
      else if (param) param.value = value;
    };
    set(node.threshold, settings.threshold);
    set(node.knee, settings.knee);
    set(node.ratio, settings.ratio);
    set(node.attack, settings.attack);
    set(node.release, settings.release);
  }

  function applyClippingProtectionStrength(value = state.clippingProtectionStrength, persist = true) {
    const parsed = Number(value);
    state.clippingProtectionStrength = Math.max(0, Math.min(100, Math.round(Number.isFinite(parsed) ? parsed : 45)));
    if (el.clippingProtectionStrength) el.clippingProtectionStrength.value = String(state.clippingProtectionStrength);
    if (el.clippingProtectionStrengthText) el.clippingProtectionStrengthText.textContent = state.clippingProtectionStrength + "%";
    applyClippingProtectionStrengthToNode(limiterNode);
    for (const runtime of additionalOutputRuntimes.values()) applyClippingProtectionStrengthToNode(runtime.limiterNode);
    if (persist) saveState();
  }

  window.__musicPlayerApplyClippingProtectionStrengthToNode = applyClippingProtectionStrengthToNode;
  window.__musicPlayerSetClippingProtectionStrength = applyClippingProtectionStrength;
  applyClippingProtectionStrength(state.clippingProtectionStrength, false);

  function applyAdditionalOutputRouteGraph(runtime, delayMs) {
    if (!runtime?.merger || !runtime.destination || !runtime.truePeakLimiterNode) return;
    applyClippingProtectionStrengthToNode(runtime.limiterNode);
    const effectiveDelayMs = getEffectiveSpeakerDelay(delayMs);
    const useLimiter = state.clippingProtection === true && !!runtime.limiterNode;
    const target = effectiveDelayMs > 0 && runtime.delayNode ? runtime.delayNode : runtime.destination;
    try { runtime.merger.disconnect(runtime.limiterNode); } catch (e) {}
    try { disconnectTruePeakLimiterInput(runtime.merger, runtime.truePeakLimiterNode); } catch (e) {}
    try { runtime.merger.disconnect(runtime.delayNode); } catch (e) {}
    try { runtime.merger.disconnect(runtime.destination); } catch (e) {}
    if (runtime.limiterNode) {
      try { disconnectTruePeakLimiterInput(runtime.limiterNode, runtime.truePeakLimiterNode); } catch (e) {}
      try { runtime.limiterNode.disconnect(runtime.delayNode); } catch (e) {}
      try { runtime.limiterNode.disconnect(runtime.destination); } catch (e) {}
    }
    try { disconnectTruePeakLimiterOutput(runtime.truePeakLimiterNode, runtime.delayNode); } catch (e) {}
    try { disconnectTruePeakLimiterOutput(runtime.truePeakLimiterNode, runtime.destination); } catch (e) {}
    if (runtime.delayNode) runtime.delayNode.connect(runtime.destination);
    if (useLimiter) {
      runtime.merger.connect(runtime.limiterNode);
      connectTruePeakLimiterInput(runtime.limiterNode, runtime.truePeakLimiterNode);
    } else {
      connectTruePeakLimiterInput(runtime.merger, runtime.truePeakLimiterNode);
    }
    connectTruePeakLimiterOutput(runtime.truePeakLimiterNode, target);
  }

  function applyAllSpeakerDelayNodes() {
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    if (mainDelayNode) {
      const delayMs = getEffectiveSpeakerDelay(getMainOutputDelay());
      mainDelayNode.delayTime.setValueAtTime(Math.min(1.5, delayMs / 1000), now);
      const mainOutputTarget = (mainOutputUsesDirectSink || mainOutputUsesNativeDestination)
        ? mainOutputDirectGainNode
        : outputStreamDestination;
      if (mainOutputTarget) {
        try { analyser.disconnect(mainDelayNode); } catch (e) {}
        try { mainDelayNode.disconnect(mainOutputTarget); } catch (e) {}
        try { analyser.disconnect(mainOutputTarget); } catch (e) {}
        // 測定音を遅延ノードへ直接入力できるよう、遅延ノードの出力先は常時接続する。
        // 通常音声は0msなら直結、遅延ありならDelayNode経由の片方だけを通す。
        mainDelayNode.connect(mainOutputTarget);
        if (delayMs <= 0) analyser.connect(mainOutputTarget);
        else analyser.connect(mainDelayNode);
      }
    }
    for (const route of state.outputRoutes) {
      const runtime = additionalOutputRuntimes.get(route.deviceId);
      if (runtime?.delayNode) {
        const delayMs = getEffectiveSpeakerDelay(route.delayMs);
        runtime.delayNode.delayTime.setValueAtTime(Math.min(1.5, delayMs / 1000), now);
        applyAdditionalOutputRouteGraph(runtime, route.delayMs);
      }
    }
  }

  function applyMainOutputDelayNode() {
    const delayMs = getMainOutputDelay();
    applyAllSpeakerDelayNodes();
    if (el.mainOutputDelay) el.mainOutputDelay.value = String(delayMs);
    if (el.mainOutputDelayText) el.mainOutputDelayText.textContent = String(delayMs) + " ms";
  }

  function setMainOutputDelay(value) {
    const delayMs = clampSpeakerDelay(value);
    state.speakerSettings.mainDelayMs = delayMs;
    saveState();
    applyMainOutputDelayNode();
    renderAdditionalOutputSpeakers();
  }

  function adjustMainOutputDelay(step) {
    setMainOutputDelay(getMainOutputDelay() + step);
  }

  const autoDelayEnabledToggle = document.getElementById("autoDelayEnabled");
  if (autoDelayEnabledToggle) {
    autoDelayEnabledToggle.checked = state.speakerSettings?.autoDelayEnabled !== false;
    autoDelayEnabledToggle.addEventListener("change", () => {
      state.speakerSettings.autoDelayEnabled = autoDelayEnabledToggle.checked;
      saveState();
      applyMainOutputDelayNode();
      renderAdditionalOutputSpeakers();
      toast(autoDelayEnabledToggle.checked ? "自動遅延補正を有効にしました" : "自動遅延補正を無効にしました");
    });
  }

  async function autoMeasureSpeakerDelay(targetEntry = null) {
    const modal = document.getElementById("speakerDelayMeasurementModal");
    const list = document.getElementById("speakerDelayMeasurementList");
    let status = null;
    let measurementMicGain = 1;
    let measurementOutputGain = 1;
    let originalMainVolume = null;
    let originalMainDirectGain = null;
    let originalRouteConnections = new Map();
    let routesSnapshotTaken = false;
    if (list) {
      list.innerHTML = "";
      status = document.createElement("div");
      status.className = "speakerMeasurementProgress";
      status.textContent = targetEntry
        ? targetEntry.label + " を測定中…\n複数回の測定音をマイクで検出しています。"
        : "スピーカーを測定中…\n複数回の測定音をマイクで検出しています。";
      status.style.whiteSpace = "pre-line";
      status.style.padding = "14px";
      status.style.textAlign = "center";
      status.style.color = "var(--text)";
      status.style.fontWeight = "600";
      list.appendChild(status);

      const controls = document.createElement("div");
      controls.className = "speakerMeasurementControls";
      const makeMeasurementControl = (labelText, initial, aria, onInput) => {
        const wrap = document.createElement("label");
        wrap.className = "speakerMeasurementControl";
        const title = document.createElement("span");
        title.textContent = labelText;
        const value = document.createElement("span");
        value.className = "speakerMeasurementControlValue";
        value.textContent = Math.round(initial * 100) + "%";
        const slider = document.createElement("input");
        slider.type = "range";
        slider.min = "0";
        slider.max = "2";
        slider.step = "0.01";
        slider.value = String(initial);
        slider.setAttribute("aria-label", aria);
        slider.addEventListener("input", () => {
          const n = Math.max(0, Math.min(2, Number(slider.value)));
          value.textContent = Math.round(n * 100) + "%";
          onInput(n);
        });
        wrap.append(title, value, slider);
        return wrap;
      };
      controls.append(
        makeMeasurementControl("マイク入力", measurementMicGain, "測定用マイク入力レベル", n => {
          measurementMicGain = n;
          if (window.__musicPlayerMeasurementMicGain && audioCtx) {
            window.__musicPlayerMeasurementMicGain.gain.setTargetAtTime(n, audioCtx.currentTime, 0.03);
          }
        }),
        makeMeasurementControl("スピーカー出力", measurementOutputGain, "測定用スピーカー出力レベル", n => {
          measurementOutputGain = n;
        })
      );
      list.appendChild(controls);
    }

    if (modal) modal.hidden = false;
    document.body.classList.add("output-device-modal-open");

    let micStream = null;
    let measurementMicGainNode = null;
    let captureNode = null;
    let captureMuteNode = null;
    const captureResolvers = new Map();
    let captureRequestId = 0;
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const median = values => {
      const sorted = values.slice().sort((a, b) => a - b);
      if (!sorted.length) return 0;
      const middle = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    };

    try {
      ensureGraph();
      if (!audioCtx) throw new Error("audio-context-unavailable");
      if (audioCtx.state === "suspended") await audioCtx.resume();

      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      });
      const micSource = audioCtx.createMediaStreamSource(micStream);
      measurementMicGainNode = audioCtx.createGain();
      measurementMicGainNode.gain.value = measurementMicGain;
      window.__musicPlayerMeasurementMicGain = measurementMicGainNode;
      micSource.connect(measurementMicGainNode);

      const micAnalyser = audioCtx.createAnalyser();
      micAnalyser.fftSize = 2048;
      micAnalyser.smoothingTimeConstant = 0;
      measurementMicGainNode.connect(micAnalyser);
      const micData = new Uint8Array(micAnalyser.fftSize);
      const micFrequencyData = new Uint8Array(micAnalyser.frequencyBinCount);

      // マイク波形をAudioWorkletでサンプル精度で記録し、相関計算は測定後に行う。
      if (audioCtx.audioWorklet && typeof AudioWorkletNode === "function") {
        try {
          if (!audioCtx._musicPlayerSpeakerDelayWorkletLoaded) {
            await audioCtx.audioWorklet.addModule(new URL("js/12. speaker-delay-worklet.js?v=7.7.23-r23", document.baseURI).href);
            audioCtx._musicPlayerSpeakerDelayWorkletLoaded = true;
          }
          captureNode = new AudioWorkletNode(audioCtx, "speaker-delay-capture", {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            channelCount: 1,
            channelCountMode: "explicit",
            processorOptions: { protocolVersion: SPEAKER_DELAY_WORKLET_PROTOCOL_VERSION }
          });
          captureMuteNode = audioCtx.createGain();
          captureMuteNode.gain.value = 0;
          const speakerWorkletProtocolReady = new Promise((resolve, reject) => {
            let timeoutId = null;
            let settled = false;
            const finish = (callback, value) => {
              if (settled) return;
              settled = true;
              if (timeoutId !== null) clearTimeout(timeoutId);
              callback(value);
            };
            timeoutId = setTimeout(() => {
              finish(reject, new Error("Speaker delay Worklet protocol handshake timed out"));
            }, 1200);
            captureNode.port.onmessage = event => {
              const data = event.data || {};
              if (data.type === "ready" || data.type === "protocol-error") {
                if (data.type === "ready" && data.protocolVersion === SPEAKER_DELAY_WORKLET_PROTOCOL_VERSION) {
                  finish(resolve, true);
                } else {
                  finish(reject, new Error("Speaker delay Worklet protocol version mismatch"));
                }
                return;
              }
              if (data.type !== "capture") return;
              const resolveCapture = captureResolvers.get(data.id);
              if (resolveCapture) {
                captureResolvers.delete(data.id);
                resolveCapture(data);
              }
            };
            try {
              captureNode.port.postMessage({
                type: "hello",
                protocolVersion: SPEAKER_DELAY_WORKLET_PROTOCOL_VERSION
              });
            } catch (error) {
              finish(reject, error);
            }
          });
          await speakerWorkletProtocolReady;
          measurementMicGainNode.connect(captureNode);
          captureNode.connect(captureMuteNode);
          captureMuteNode.connect(audioCtx.destination);
        } catch (workletError) {
          try { captureNode?.disconnect(); } catch {}
          try { captureMuteNode?.disconnect(); } catch {}
          captureNode = null;
          captureMuteNode = null;
          console.warn("Speaker delay AudioWorklet unavailable; using analyser fallback:", workletError);
        }
      }

      const allEntries = getUnifiedSpeakerEntries().filter(entry =>
        !entry.disconnected &&
        (entry.selected || (isMultipleOutputEnabled() && state.speakerSettings?.outputRoutingBlocked !== true && entry.route?.enabled !== false))
      );
      if (!allEntries.length) throw new Error("no-speakers");

      let entries = allEntries;
      if (targetEntry && !targetEntry.selected) {
        const mainEntry = allEntries.find(entry => entry.selected);
        const target = allEntries.find(entry => !entry.selected && entry.deviceId === targetEntry.deviceId);
        entries = [mainEntry, target].filter(Boolean);
      } else if (targetEntry?.selected) {
        entries = [allEntries.find(entry => entry.selected) || targetEntry];
      }
      if (!entries.length) throw new Error("no-target-speaker");

      originalMainVolume = outputBridgeAudio?.volume;
      originalMainDirectGain = mainOutputDirectGainNode?.gain?.value;
      originalRouteConnections = new Map(state.outputRoutes.map(route => [
        route.deviceId,
        !!additionalOutputRuntimes.get(route.deviceId)?.connected
      ]));
      routesSnapshotTaken = true;
      const measurements = [];
      const setOnlyTarget = async target => {
        if (outputBridgeAudio) outputBridgeAudio.volume = target.selected ? 1 : 0;
        if (mainOutputDirectGainNode?.gain && Number.isFinite(originalMainDirectGain)) {
          const now = audioCtx.currentTime;
          mainOutputDirectGainNode.gain.cancelScheduledValues(now);
          mainOutputDirectGainNode.gain.setTargetAtTime(target.selected ? originalMainDirectGain : 0, now, 0.015);
        }
        if (typeof speakerBusNode === "undefined" || !speakerBusNode) return;
        for (const item of state.outputRoutes) {
          const runtime = additionalOutputRuntimes.get(item.deviceId);
          const active = !target.selected && item.deviceId === target.deviceId && item.enabled !== false;
          if (!runtime) continue;
          if (active && !runtime.connected) {
            try { speakerBusNode.connect(runtime.splitter); runtime.connected = true; } catch {}
          } else if (!active && runtime.connected) {
            try { speakerBusNode.disconnect(runtime.splitter); runtime.connected = false; } catch {}
          }
        }
      };

      const createTemplate = sampleRate => {
        const stride = 4;
        const duration = 0.022;
        const attack = 0.003;
        const count = Math.floor(sampleRate * duration / stride);
        const sin = new Float32Array(count);
        const cos = new Float32Array(count);
        let energy = 0;
        for (let i = 0; i < count; i++) {
          const time = i * stride / sampleRate;
          const envelope = time < attack
            ? 0.0001 * Math.pow(0.12 / 0.0001, time / attack)
            : 0.12 * Math.pow(0.0001 / 0.12, (time - attack) / (duration - attack));
          const phase = 2 * Math.PI * 1100 * time;
          sin[i] = Math.sin(phase) * envelope;
          cos[i] = Math.cos(phase) * envelope;
          energy += envelope * envelope;
        }
        return { stride, sin, cos, energy };
      };

      const correlatePulse = (capture, pulseTime, template) => {
        if (!capture?.data || !capture.sampleRate) return null;
        const sampleRate = capture.sampleRate;
        const expected = Math.round(pulseTime * sampleRate) - Number(capture.startFrame || 0);
        if (expected < 0 || expected + template.sin.length * template.stride >= capture.data.length) return null;
        const maxLag = Math.min(
          Math.round(sampleRate * 0.9),
          capture.data.length - expected - template.sin.length * template.stride - 1
        );
        let bestScore = 0;
        let bestLag = -1;
        for (let lag = 0; lag <= maxLag; lag += 8) {
          let dotSin = 0;
          let dotCos = 0;
          let signalEnergy = 0;
          for (let i = 0; i < template.sin.length; i++) {
            const sample = capture.data[expected + lag + i * template.stride] || 0;
            dotSin += sample * template.sin[i];
            dotCos += sample * template.cos[i];
            signalEnergy += sample * sample;
          }
          const score = Math.sqrt(dotSin * dotSin + dotCos * dotCos) /
            Math.sqrt(Math.max(1e-12, template.energy * signalEnergy));
          if (score > bestScore) {
            bestScore = score;
            bestLag = lag;
          }
        }
        if (bestLag < 0 || bestScore < 0.14) return null;
        return { delayMs: bestLag / sampleRate * 1000, confidence: Math.min(1, bestScore) };
      };

      const captureMicBuffer = async () => {
        const id = ++captureRequestId;
        const result = new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            captureResolvers.delete(id);
            reject(new Error("mic-capture-timeout"));
          }, 2000);
          captureResolvers.set(id, data => {
            clearTimeout(timer);
            resolve(data);
          });
        });
        captureNode.port.postMessage({ type: "capture", id });
        return result;
      };

      const schedulePulse = (target, startAt) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(1100, startAt);
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, 0.12 * measurementOutputGain), startAt + 0.003);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.022);
        osc.connect(gain);
        gain.connect(target);
        osc.start(startAt);
        osc.stop(startAt + 0.026);
        osc.onended = () => {
          try { osc.disconnect(); gain.disconnect(); } catch {}
        };
      };

      const measureWithAnalyser = async (target, count) => {
        const values = [];
        for (let i = 0; i < count; i++) {
          const startAt = audioCtx.currentTime + 0.12;
          const startPerf = performance.now() + 120;
          schedulePulse(target, startAt);
          const deadline = startPerf + 900;
          let detected = null;
          while (performance.now() < deadline) {
            micAnalyser.getByteTimeDomainData(micData);
            micAnalyser.getByteFrequencyData(micFrequencyData);
            const binHz = audioCtx.sampleRate / micAnalyser.fftSize;
            const bandStart = Math.max(1, Math.floor(950 / binHz));
            const bandEnd = Math.min(micFrequencyData.length - 1, Math.ceil(1250 / binHz));
            let tonePeak = 0;
            let sidePeak = 0;
            for (let j = Math.max(1, bandStart - 10); j <= Math.min(micFrequencyData.length - 1, bandEnd + 10); j++) {
              if (j >= bandStart && j <= bandEnd) tonePeak = Math.max(tonePeak, micFrequencyData[j]);
              else sidePeak = Math.max(sidePeak, micFrequencyData[j]);
            }
            let waveformPeak = 0;
            for (let j = 0; j < micData.length; j++) {
              waveformPeak = Math.max(waveformPeak, Math.abs(micData[j] - 128));
            }
            if (waveformPeak > 18 && tonePeak > 24 && tonePeak >= sidePeak * 1.08) {
              detected = performance.now() - startPerf;
              break;
            }
            await new Promise(resolve => requestAnimationFrame(resolve));
          }
          if (detected != null && detected >= 0) values.push({ delayMs: detected, confidence: 0.5 });
          await wait(120);
        }
        return values;
      };

      for (const entry of entries) {
        await setOnlyTarget(entry);
        await wait(180);
        const target = entry.selected
          ? mainDelayNode
          : additionalOutputRuntimes.get(entry.deviceId)?.delayNode;
        if (!target) continue;

        let detectedValues = [];
        if (captureNode) {
          const firstPulse = audioCtx.currentTime + 0.15;
          const pulseTimes = [firstPulse, firstPulse + 1.1, firstPulse + 2.2];
          const template = createTemplate(audioCtx.sampleRate);
          pulseTimes.forEach(time => schedulePulse(target, time));
          const captureWait = Math.max(0, (pulseTimes[2] + 1.0 - audioCtx.currentTime) * 1000);
          await wait(captureWait);
          const capture = await captureMicBuffer();
          detectedValues = pulseTimes.map(time => correlatePulse(capture, time, template)).filter(Boolean);
        } else {
          detectedValues = await measureWithAnalyser(target, 3);
        }

        if (detectedValues.length < 2) throw new Error("low-confidence-measurement:" + entry.label);
        const delays = detectedValues.map(item => item.delayMs);
        const delayMs = median(delays);
        const spreadMs = Math.max(...delays) - Math.min(...delays);
        const confidence = median(detectedValues.map(item => item.confidence));
        measurements.push({ entry, delayMs, spreadMs, confidence, samples: detectedValues.length });
      }

      if (!measurements.length) throw new Error("no-measurement");
      if (measurements.some(item => item.spreadMs > 90 || item.confidence < 0.14)) {
        throw new Error("unstable-measurement");
      }

      const maxDelay = Math.max(...measurements.map(item => item.delayMs));
      const autoDelayEnabled = state.speakerSettings?.autoDelayEnabled !== false;
      const currentDelayFor = item => {
        const stored = item.entry.selected ? state.speakerSettings?.mainDelayMs : item.entry.route?.delayMs;
        return autoDelayEnabled ? clampSpeakerDelay(stored) : 0;
      };
      if (targetEntry?.selected) {
        state.speakerSettings.mainDelayMs = 0;
      } else {
        for (const item of measurements) {
          const nextDelay = currentDelayFor(item) + maxDelay - item.delayMs;
          const correction = clampSpeakerDelay(nextDelay);
          if (item.entry.selected) state.speakerSettings.mainDelayMs = correction;
          else if (item.entry.route) item.entry.route.delayMs = correction;
        }
      }

      state.speakerSettings.lastMeasuredAt = Date.now();
      state.speakerSettings.measurementMethod = captureNode ? "microphone-worklet-correlation" : "microphone-analyser-median";
      state.speakerSettings.lastMeasurementConfidence = median(measurements.map(item => item.confidence));
      state.speakerSettings.lastMeasurementSpreadMs = Math.max(...measurements.map(item => item.spreadMs));
      state.speakerSettings.lastMeasurementSampleCount = measurements.reduce((sum, item) => sum + item.samples, 0);
      state.speakerSettings.lastMeasurementScope = targetEntry ? "single-route" : "all-routes";
      state.speakerSettings.lastRouteMeasurements = measurements.map(item => {
        const routeIndex = item.entry.selected ? null : state.outputRoutes.indexOf(item.entry.route);
        return {
          isMain: item.entry.selected === true,
          routeIndex: Number.isInteger(routeIndex) && routeIndex >= 0 ? routeIndex : null,
          measuredDelayMs: Math.round(item.delayMs * 10) / 10,
          confidence: Math.round(item.confidence * 1000) / 1000,
          spreadMs: Math.round(item.spreadMs * 10) / 10,
          samples: item.samples
        };
      });
      saveState();
      applyMainOutputDelayNode();
      renderAdditionalOutputSpeakers();

      if (status) {
        status.textContent = "測定完了\n" + measurements.map(item =>
          item.entry.label + ": " + item.delayMs.toFixed(1) + "ms / 信頼度 " +
          Math.round(item.confidence * 100) + "% / ばらつき " + item.spreadMs.toFixed(1) + "ms"
        ).join("\n");
      }
      const confidencePercent = Math.round(median(measurements.map(item => item.confidence)) * 100);
      toast("複数回のマイク測定（中央値）で遅延を補正しました（信頼度 " + confidencePercent + "%）");
    } catch (e) {
      const reason = String(e?.message || "");
      if (status) {
        status.textContent = reason.startsWith("low-confidence") || reason === "unstable-measurement"
          ? "測定値が安定しませんでした。マイク入力・スピーカー出力を調整して再測定してください。"
          : "音響測定に失敗しました。マイクの許可と出力機器を確認してください。";
      }
      toast(e?.name === "NotAllowedError"
        ? "マイクの使用を許可してください"
        : reason.startsWith("low-confidence") || reason === "unstable-measurement"
          ? "測定の信頼度が不足しています。再測定してください"
          : "音響測定に失敗しました");
    } finally {
      if (modal) modal.hidden = true;
      document.body.classList.remove("output-device-modal-open");
      if (window.__musicPlayerMeasurementMicGain === measurementMicGainNode) {
        delete window.__musicPlayerMeasurementMicGain;
      }
      try { captureNode?.port?.close(); } catch {}
      try { captureNode?.disconnect(); } catch {}
      try { captureMuteNode?.disconnect(); } catch {}
      try { measurementMicGainNode?.disconnect(); } catch {}
      if (outputBridgeAudio && Number.isFinite(originalMainVolume)) outputBridgeAudio.volume = originalMainVolume;
      if (mainOutputDirectGainNode?.gain && Number.isFinite(originalMainDirectGain) && audioCtx) {
        const now = audioCtx.currentTime;
        mainOutputDirectGainNode.gain.cancelScheduledValues(now);
        mainOutputDirectGainNode.gain.setValueAtTime(originalMainDirectGain, now);
      }
      if (routesSnapshotTaken && typeof speakerBusNode !== "undefined" && speakerBusNode) {
        for (const route of state.outputRoutes) {
          const runtime = additionalOutputRuntimes.get(route.deviceId);
          if (!runtime) continue;
          const wasConnected = originalRouteConnections.get(route.deviceId) === true;
          if (wasConnected && !runtime.connected) {
            try { speakerBusNode.connect(runtime.splitter); runtime.connected = true; } catch {}
          } else if (!wasConnected && runtime.connected) {
            try { speakerBusNode.disconnect(runtime.splitter); runtime.connected = false; } catch {}
          }
        }
      }
      if (micStream) micStream.getTracks().forEach(track => track.stop());
    }
  }
  function openSpeakerDelayMeasurementModal() {
    const modal = document.getElementById("speakerDelayMeasurementModal");
    const list = document.getElementById("speakerDelayMeasurementList");
    if (!modal || !list) return;
    if (modal.parentElement !== document.body) {
      document.body.appendChild(modal);
    }
    list.innerHTML = "";
    const entries = getUnifiedSpeakerEntries().filter(entry => !entry.disconnected && (entry.selected || entry.route?.enabled !== false));
    if (!entries.length) {
      const empty = document.createElement("div");
      empty.className = "speakerSectionNote";
      empty.textContent = "測定できるスピーカーがありません。";
      list.appendChild(empty);
    } else {
      for (const entry of entries) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "outputDeviceItem";
        button.style.width = "100%";
        button.style.textAlign = "left";
        button.style.color = "var(--text)";
        const name = document.createElement("strong");
        name.style.color = "var(--text)";
        name.textContent = entry.label;
        const detail = document.createElement("small");
        detail.textContent = entry.selected ? "メイン出力" : "登録スピーカー";
        button.append(name, detail);
        button.addEventListener("click", async () => {
          modal.hidden = true;
          document.body.classList.remove("output-device-modal-open");
          await autoMeasureSpeakerDelay(entry);
        });
        list.appendChild(button);
      }
    }
    modal.hidden = false;
    document.body.classList.add("output-device-modal-open");
  }

  function closeSpeakerDelayMeasurementModal() {
    const modal = document.getElementById("speakerDelayMeasurementModal");
    if (!modal) return;
    modal.hidden = true;
    document.body.classList.remove("output-device-modal-open");
  }

  if (el.mainOutputDelay) {
    el.mainOutputDelay.value = String(getMainOutputDelay());
    el.mainOutputDelay.addEventListener("change", e => setMainOutputDelay(e.target.value));
  }
  if (el.btnMainOutputDelayDown) {
    el.btnMainOutputDelayDown.addEventListener("click", () => adjustMainOutputDelay(-0.1));
  }
  if (el.btnMainOutputDelayUp) {
    el.btnMainOutputDelayUp.addEventListener("click", () => adjustMainOutputDelay(0.1));
  }
  const btnMeasureMicLatency = document.getElementById("btnMeasureMicLatency");
  if (btnMeasureMicLatency) {
    btnMeasureMicLatency.addEventListener("click", async () => {
      if (btnMeasureMicLatency.disabled) return;
      if (!navigator.mediaDevices?.getUserMedia) {
        toast("このブラウザではマイク入力を利用できません");
        return;
      }
      btnMeasureMicLatency.disabled = true;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(track => track.stop());
      } catch (error) {
        toast(error?.name === "NotAllowedError" ? "マイクの使用を許可してください" : "マイクを利用できません");
        return;
      } finally {
        btnMeasureMicLatency.disabled = false;
      }
      openSpeakerDelayMeasurementModal();
      const status = document.getElementById("micLatencyMeasurementStatus");
      if (status) status.textContent = "マイクを使った実測を開始します。測定するスピーカーを選択してください。";
    });
  }
  const btnCloseSpeakerDelayMeasurement = document.getElementById("btnCloseSpeakerDelayMeasurement");
  const speakerDelayMeasurementModal = document.getElementById("speakerDelayMeasurementModal");
  if (btnCloseSpeakerDelayMeasurement) {
    btnCloseSpeakerDelayMeasurement.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      closeSpeakerDelayMeasurementModal();
    });
  }
  if (speakerDelayMeasurementModal) {
    speakerDelayMeasurementModal.addEventListener("click", event => {
      if (event.target === speakerDelayMeasurementModal) {
        closeSpeakerDelayMeasurementModal();
      }
    });
  }

  if (el.btnSpeakerPairSwap) el.btnSpeakerPairSwap.remove();

  function snapToDefault(value, defaultValue, threshold) {
    const n = Number(value);
    if (!Number.isFinite(n)) return defaultValue;
    return Math.abs(n - defaultValue) <= threshold ? defaultValue : n;
  }

  function snapSettingsRangeToDefault(event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "range") return;

    // 再生位置バーは設定ではないため、中央スナップの対象外。
    if (input.id === "progress" || input.id === "miniProgress") return;

    const min = Number(input.min);
    const max = Number(input.max);
    const step = Number(input.step);
    const value = Number(input.value);
    if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(value) || max <= min) return;

    const defaultValue = (min + max) / 2;
    const range = max - min;
    const stepThreshold = Number.isFinite(step) && step > 0 ? step * 1.5 : 0;
    const threshold = Math.max(stepThreshold, range * 0.04);

    input.value = String(snapToDefault(value, defaultValue, threshold));
  }

  // すべての設定用rangeを同じ基準値へ吸着させる。
  // キャプチャ段階で値を補正するため、後続の各設定ハンドラーにも補正後の値が渡る。
  document.addEventListener("input", snapSettingsRangeToDefault, true);

  function updateChannelVolumeUI(side, value) {
    const clamped = Math.max(0, Math.min(2, snapToDefault(value, 1, 0.07)));
    const isLeft = side === "left";
    if (isLeft) {
      currentLeftVolumeTarget = clamped;
      state.channelLeft = clamped;
      if (leftGainNode) leftGainNode.gain.setTargetAtTime(clamped, audioCtx ? audioCtx.currentTime : 0, 0.045);
      if (el.channelLeft) el.channelLeft.value = clamped;
      if (el.channelLeftText) el.channelLeftText.textContent = `${Math.round(clamped * 100)}%`;
    } else {
      currentRightVolumeTarget = clamped;
      state.channelRight = clamped;
      if (rightGainNode) rightGainNode.gain.setTargetAtTime(clamped, audioCtx ? audioCtx.currentTime : 0, 0.045);
      if (el.channelRight) el.channelRight.value = clamped;
      if (el.channelRightText) el.channelRightText.textContent = `${Math.round(clamped * 100)}%`;
    }
    saveState();
  }

  if (el.channelLeft) {
    el.channelLeft.value = currentLeftVolumeTarget;
    el.channelLeftText && (el.channelLeftText.textContent = `${Math.round(currentLeftVolumeTarget * 100)}%`);
    el.channelLeft.addEventListener("input", e => {
      ensureGraph();
      updateChannelVolumeUI("left", e.target.value);
    });
  }
  if (el.channelRight) {
    el.channelRight.value = currentRightVolumeTarget;
    el.channelRightText && (el.channelRightText.textContent = `${Math.round(currentRightVolumeTarget * 100)}%`);
    el.channelRight.addEventListener("input", e => {
      ensureGraph();
      updateChannelVolumeUI("right", e.target.value);
    });
  }

  function getCurrentMainOutputSinkId() {
    return state.mainOutputDeviceId || "";
  }

  let latestEnumeratedOutputDevices = [];
  let latestOutputEnumerationSucceeded = false;

  function normalizeDefaultOutputLabel(label) {
    return String(label || "").replace(/^default\s*[-:]\s*/i, "").trim();
  }

  function areSameOutputDevice(a, b) {
    if (!a || !b) return false;
    const aId = String(a.deviceId || "");
    const bId = String(b.deviceId || "");
    if (aId && bId && aId === bId) return true;
    const aGroupId = String(a.groupId || "");
    const bGroupId = String(b.groupId || "");
    return !!aGroupId && !!bGroupId && aGroupId === bGroupId;
  }

  function getDefaultPhysicalOutput(outputs = latestEnumeratedOutputDevices) {
    const defaultDevice = outputs.find(device => device?.kind === "audiooutput" && device.deviceId === "default");
    if (!defaultDevice) return null;
    const physical = outputs.filter(device =>
      device?.kind === "audiooutput" && device.deviceId && device.deviceId !== "default"
    );
    const identityMatch = physical.find(device => areSameOutputDevice(defaultDevice, device));
    if (identityMatch) return identityMatch;
    const defaultLabel = normalizeDefaultOutputLabel(defaultDevice.label);
    if (!defaultLabel) return null;
    const labelMatches = physical.filter(device => normalizeDefaultOutputLabel(device.label) === defaultLabel);
    return labelMatches.length === 1 ? labelMatches[0] : null;
  }

  function isDefaultOutputIdentityUnresolved(outputs = latestEnumeratedOutputDevices) {
    const defaultDevice = outputs.find(device => device?.kind === "audiooutput" && device.deviceId === "default");
    if (!defaultDevice) return false;
    const physical = outputs.filter(device =>
      device?.kind === "audiooutput" && device.deviceId && device.deviceId !== "default"
    );
    // default aliasだけの列挙では物理出力を特定できないため、安全側で未解決と扱う。
    return physical.length === 0 ||
      (!getDefaultPhysicalOutput(outputs) &&
        !String(defaultDevice.label || "").trim() &&
        !String(defaultDevice.groupId || "").trim());
  }

  function getDefaultOutputLabel(outputs = latestEnumeratedOutputDevices) {
    const physical = getDefaultPhysicalOutput(outputs);
    if (physical?.label?.trim()) return physical.label.trim();
    const defaultDevice = outputs.find(device => device?.kind === "audiooutput" && device.deviceId === "default");
    return normalizeDefaultOutputLabel(defaultDevice?.label) || "既定のスピーカー";
  }

  function isDefaultOutputDevice(device, outputs = latestEnumeratedOutputDevices) {
    if (!device) return false;
    if (!device.deviceId || device.deviceId === "default") return true;
    const defaultPhysical = getDefaultPhysicalOutput(outputs);
    return !!defaultPhysical && areSameOutputDevice(device, defaultPhysical);
  }

  function isCurrentMainOutputDevice(device, outputs = latestEnumeratedOutputDevices) {
    if (!device) return false;
    const mainId = getMainOutputIdentity();
    if (mainId === "default") return isDefaultOutputDevice(device, outputs);
    if (device.deviceId === mainId) return true;
    const mainDevice = outputs.find(item => item?.deviceId === mainId);
    return !!mainDevice && areSameOutputDevice(device, mainDevice);
  }

  function getNewlyConnectedOutputDevice(outputs, knownIds) {
    const newlyConnected = outputs.filter(device =>
      device?.kind === "audiooutput" && device.deviceId && device.deviceId !== "default" &&
      !knownIds.has(device.deviceId)
    );
    if (!newlyConnected.length) return null;
    const defaultPhysical = getDefaultPhysicalOutput(outputs);
    return newlyConnected.find(device => defaultPhysical && areSameOutputDevice(device, defaultPhysical)) || newlyConnected[0];
  }

  function getOutputDeviceLabel(device, fallback = "音声出力デバイス") {
    if (device?.deviceId === "default") return getDefaultOutputLabel(latestEnumeratedOutputDevices);
    return device?.label || fallback;
  }

  let recentlyGrantedOutputDevice = null;
  let recentlyGrantedOutputDeviceUntil = 0;

  async function enumerateAudioOutputs() {
    if (!navigator.mediaDevices?.enumerateDevices) {
      latestOutputEnumerationSucceeded = false;
      recordOutputRoutingDiagnostic("enumeration-unavailable", {
        outputDeviceCount: 0,
        lastEnumerationErrorName: "NotSupportedError"
      });
      return [];
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const outputs = devices.filter(d => d.kind === "audiooutput");
      latestOutputEnumerationSucceeded = true;

      if (
        recentlyGrantedOutputDevice?.deviceId &&
        Date.now() < recentlyGrantedOutputDeviceUntil &&
        !outputs.some(device => device.deviceId === recentlyGrantedOutputDevice.deviceId)
      ) {
        outputs.push(recentlyGrantedOutputDevice);
      } else if (Date.now() >= recentlyGrantedOutputDeviceUntil) {
        recentlyGrantedOutputDevice = null;
      }

      latestEnumeratedOutputDevices = outputs.slice();
      recordOutputRoutingDiagnostic("enumeration", {
        ...summarizeOutputEnumeration(outputs),
        permissionsPolicy: getSpeakerSelectionPolicyState(),
        lastEnumerationErrorName: null
      });
      return outputs;
    } catch (e) {
      latestOutputEnumerationSucceeded = false;
      const fallbackOutputs = recentlyGrantedOutputDevice?.deviceId && Date.now() < recentlyGrantedOutputDeviceUntil
        ? [recentlyGrantedOutputDevice]
        : [];
      latestEnumeratedOutputDevices = fallbackOutputs.slice();
      recordOutputRoutingDiagnostic("enumeration-failed", {
        ...summarizeOutputEnumeration(fallbackOutputs),
        permissionsPolicy: getSpeakerSelectionPolicyState(),
        lastEnumerationErrorName: e?.name ? String(e.name).slice(0, 80) : "UnknownError"
      });
      return fallbackOutputs;
    }
  }

  async function getOutputPermissionState() {
    if (!navigator.permissions?.query) return null;
    try {
      const permission = await navigator.permissions.query({ name: "speaker-selection" });
      return permission.state;
    } catch (e) {
      return null;
    }
  }

  function setOutputPermissionStatusText(textValue) {
    [el.outputDevicePermissionStatus, el.outputDevicePermissionStatusMain].forEach(node => {
      if (node) node.textContent = textValue;
    });
  }

  async function updateOutputPermissionStatus() {
    if (!el.outputDevicePermissionStatus && !el.outputDevicePermissionStatusMain) return;
    const selectSupported = typeof navigator.mediaDevices?.selectAudioOutput === "function";
    const sinkSupported = typeof HTMLMediaElement?.prototype?.setSinkId === "function";
    if (!selectSupported && sinkSupported) {
      setOutputPermissionStatusText(
        "機器選択の状態: Chromeでは機器名の取得にマイクの許可が必要になる場合があります"
      );
      return;
    }
    if (!selectSupported) {
      setOutputPermissionStatusText(
        "機器選択の状態: このブラウザでは出力機器の切り替えに対応していません"
      );
      return;
    }

    const permissionState = await getOutputPermissionState();
    if (permissionState === "granted") {
      setOutputPermissionStatusText("機器選択の状態: 許可済み");
    } else if (permissionState === "denied") {
      setOutputPermissionStatusText("機器選択の状態: ブラウザでブロックされています");
    } else if (permissionState === "prompt") {
      setOutputPermissionStatusText("機器選択の状態: 未許可（許可ボタンから機器を選択してください）");
    } else {
      setOutputPermissionStatusText("機器選択の状態: 状態を確認できません");
    }
  }


  async function ensureOutputDeviceAccess() {
    const outputs = await enumerateAudioOutputs();
    const hasUsableOutput = outputs.some(d => d.deviceId && d.deviceId !== "default");
    if (hasUsableOutput) return outputs;

    if (navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(track => track.stop());
      } catch (e) {}
    }

    return await enumerateAudioOutputs();
  }
  async function restoreStoredMainOutputIfAvailable() {
    const deviceId = state.mainOutputDeviceId || "";
    if (!deviceId) return true;

    const outputs = await enumerateAudioOutputs();
    const connected = outputs.some(device =>
      device.kind === "audiooutput" &&
      device.deviceId === deviceId
    );
    if (!connected) {
      await updateDisconnectedOutputDeviceIds();
      await updateOutputDeviceName();
      renderOutputDevicePicker();
      return false;
    }

    try {
      ensureGraph();
      ensureOutputBridge();
      if (outputBridgeAudio && typeof outputBridgeAudio.setSinkId === "function") {
        await setOutputSinkId(outputBridgeAudio, deviceId, "main-media-element-picker");
        await startOutputBridge();
      }
      await updateOutputDeviceName();
      return true;
    } catch (e) {
      if (e?.name === "NotAllowedError" || e?.name === "NotFoundError") {
        toast("保存していたスピーカーを再接続するには、スピーカーを選び直してください");
      }
      await updateOutputDeviceName();
      renderOutputDevicePicker();
      return false;
    }
  }

  async function updateOutputDeviceName() {
    if (!el.outputDeviceName) return;
    try {
      const outputs = await enumerateAudioOutputs();
      const sinkId = state.mainOutputDeviceId || "";
      const current = outputs.find(device => device.deviceId === sinkId);
      if (!sinkId) {
        const label = getDefaultOutputLabel(outputs);
        state.speakerSettings.mainOutputLabel = label;
        el.outputDeviceName.textContent = label;
        saveState();
      } else if (current?.label) {
        state.speakerSettings.mainOutputLabel = current.label;
        el.outputDeviceName.textContent = current.label;
        saveState();
      } else if (state.speakerSettings.mainOutputLabel) {
        el.outputDeviceName.textContent = state.speakerSettings.mainOutputLabel + "（未接続）";
      } else {
        el.outputDeviceName.textContent = "選択したスピーカー（未接続）";
      }
    } catch (e) {
      el.outputDeviceName.textContent = state.speakerSettings.mainOutputLabel || "既定のスピーカー";
    }
  }

  function moveOutputDeviceModalsToBody() {
    [el.outputDeviceModal, el.outputDeviceAddModal].forEach(modal => {
      if (modal && modal.parentElement !== document.body) {
        document.body.appendChild(modal);
      }
    });
  }

  function closeOutputDeviceModal() {
    if (el.outputDeviceModal) el.outputDeviceModal.hidden = true;
    document.body.classList.remove("output-device-modal-open");
  }

  function closeOutputDeviceAddModal() {
    if (el.outputDeviceAddModal) el.outputDeviceAddModal.hidden = true;
    document.body.classList.remove("output-device-modal-open");
  }

  async function refreshNativeDefaultAudioContextRoute() {
    const context = audioCtx;
    if (!mainOutputUsesNativeDestination || !context || context.state === "closed") return false;

    const stateBefore = context.state || "unknown";
    let stateAfter = stateBefore;
    let recoveryErrorName = null;
    try {
      // Android standalone PWA uses the OS-owned default destination. Releasing
      // and reacquiring the existing AudioContext hardware stream asks the
      // browser to bind that destination to the current OS route without
      // rebuilding MediaElementAudioSourceNode or the shared audio graph.
      if (context.state === "running") await context.suspend();
      if (context.state === "suspended" || context.state === "interrupted") {
        await context.resume();
      }
      stateAfter = context.state || "unknown";
      const succeeded = stateAfter === "running";
      recordOutputRoutingDiagnostic("native-default-context-refresh", {
        nativeDefaultContextRefreshResult: succeeded ? "success" : "incomplete",
        nativeDefaultContextStateBefore: stateBefore,
        nativeDefaultContextStateAfter: stateAfter
      });
      return succeeded;
    } catch (error) {
      stateAfter = context.state || "unknown";
      if (stateAfter === "suspended" || stateAfter === "interrupted") {
        try {
          await context.resume();
          stateAfter = context.state || "unknown";
        } catch (recoveryError) {
          recoveryErrorName = recoveryError?.name ? String(recoveryError.name).slice(0, 80) : "UnknownError";
        }
      }
      recordOutputRoutingDiagnostic("native-default-context-refresh-failed", {
        nativeDefaultContextRefreshResult: "failure",
        nativeDefaultContextStateBefore: stateBefore,
        nativeDefaultContextStateAfter: stateAfter,
        nativeDefaultContextErrorName: error?.name ? String(error.name).slice(0, 80) : "UnknownError",
        nativeDefaultContextRecoveryErrorName: recoveryErrorName
      });
      return false;
    }
  }

  async function setMainOutputDevice(deviceId, options = {}) {
    ensureGraph();
    // 起動時の保存済みsink復元が完了してから、ユーザーの新しい選択を適用する。
    if (mainOutputSinkInitializationPromise) {
      try { await mainOutputSinkInitializationPromise; } catch (e) {}
    }
    const requestedId = deviceId || "";
    if (options.bluetoothSafetyOverride !== true) {
      const outputsForBluetoothSafety = await enumerateAudioOutputs();
      const bluetoothState = getBluetoothOutputState(outputsForBluetoothSafety);
      if (bluetoothState.connected || state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
        const handled = await enforceBluetoothOutputSafety(outputsForBluetoothSafety, "manual-route-selection");
        if (bluetoothState.connected) {
          if (requestedId) toast("Bluetoothイヤホン接続中は既定のBluetooth出力を優先します");
          return !requestedId && !state.speakerSettings?.outputRoutingBlocked;
        }
        if (handled && !requestedId) return !state.speakerSettings?.outputRoutingBlocked;
      }
    }
    const normalized = isMultipleOutputEnabled() ? requestedId : "";
    if (requestedId && !isMultipleOutputEnabled()) {
      toast("複数出力がOFFのため、デバイスの既定スピーカーを使用します");
    }
    const previousId = mainOutputUsesDirectSink
      ? (audioCtx?.sinkId || state.mainOutputDeviceId || "")
      : (outputBridgeAudio?.sinkId || state.mainOutputDeviceId || "");
    const wasPlaying = !audio.paused;
    const selectedRouteIndex = normalized
      ? state.outputRoutes.findIndex(route => route.deviceId === normalized)
      : -1;
    const selectedRoute = selectedRouteIndex >= 0 ? state.outputRoutes[selectedRouteIndex] : null;

    const oldMain = {
      deviceId: previousId,
      label: state.speakerSettings?.mainOutputLabel || "",
      left: currentLeftVolumeTarget,
      right: currentRightVolumeTarget,
      delayMs: getMainOutputDelay()
    };
    const routeAttempt = mainOutputUsesNativeDestination && !normalized
      ? "native-default"
      : typeof audioCtx?.setSinkId === "function"
        ? "audio-context-setSinkId"
        : outputBridgeAudio && typeof outputBridgeAudio.setSinkId === "function"
          ? "media-element-setSinkId"
          : "unsupported";
    recordOutputRoutingDiagnostic("set-main-start", {
      requestedSinkKind: normalized ? "explicit" : "default",
      previousSinkKind: mainOutputUsesDirectSink ? getAudioSinkKind(audioCtx) : getAudioSinkKind(outputBridgeAudio),
      routeAttempt,
      wasBlockedBeforeAttempt: state.speakerSettings?.outputRoutingBlocked === true,
      audioContextStateBeforeAttempt: audioCtx?.state || "unavailable"
    });

    try {
      await runOutputTransition(async () => {
        if (mainOutputUsesNativeDestination && !normalized) {
          // Android PWAの既定出力はAudioContext.destinationを維持する。
          mainOutputUsesDirectSink = false;
          mainOutputUsesNativeDestination = true;
          const routeRefreshSucceeded = await refreshNativeDefaultAudioContextRoute();
          if (!routeRefreshSucceeded) {
            throw new Error("Native default AudioContext route refresh did not reach the running state");
          }
          applyAllSpeakerDelayNodes();
          return;
        }
        if (typeof audioCtx?.setSinkId === "function") {
          mainOutputUsesNativeDestination = false;
          await setOutputSinkId(audioCtx, normalized, "main-audio-context");
          mainOutputUsesDirectSink = true;
          if (wasPlaying && (audioCtx.state === "suspended" || audioCtx.state === "interrupted")) {
            try { await audioCtx.resume(); } catch (resumeError) {
              console.warn("Music Player AudioContext resume after output switch failed:", resumeError);
            }
          }
          if (outputBridgeAudio && !outputBridgeAudio.paused) {
            try { outputBridgeAudio.pause(); } catch (ignore) {}
          }
          applyAllSpeakerDelayNodes();
          return;
        }

        ensureOutputBridge();
        if (!normalized && outputBridgeAudio && typeof outputBridgeAudio.setSinkId !== "function") {
          mainOutputUsesDirectSink = false;
          mainOutputUsesNativeDestination = false;
          if (wasPlaying && !audio.paused &&
              state.speakerSettings?.outputRoutingBlocked !== true &&
              state.speakerSettings?.bluetoothOutputSafetyBlocked !== true) {
            try { await audioCtx?.resume(); } catch (ignore) {}
            await outputBridgeAudio.play();
            if (state.speakerSettings?.outputRoutingBlocked === true ||
                state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
              outputBridgeAudio.volume = 0;
              try { outputBridgeAudio.pause(); } catch (error) {}
            }
          }
          applyAllSpeakerDelayNodes();
          return;
        }
        if (!outputBridgeAudio || typeof outputBridgeAudio.setSinkId !== "function") {
          throw new Error("No supported audio output routing API");
        }

        mainOutputUsesDirectSink = false;
        if (wasPlaying && outputBridgeAudio && !outputBridgeAudio.paused) {
          try { outputBridgeAudio.pause(); } catch (ignore) {}
        }
        await setOutputSinkId(outputBridgeAudio, normalized, "main-media-element");
        if (wasPlaying && !audio.paused &&
            state.speakerSettings?.outputRoutingBlocked !== true &&
            state.speakerSettings?.bluetoothOutputSafetyBlocked !== true) {
          try { await audioCtx?.resume(); } catch (ignore) {}
          if (!audio.paused &&
              state.speakerSettings?.outputRoutingBlocked !== true &&
              state.speakerSettings?.bluetoothOutputSafetyBlocked !== true) {
            await outputBridgeAudio.play();
          }
          if (outputBridgeAudio.paused && !audio.paused) throw new Error("Output bridge did not resume");
        }
        applyAllSpeakerDelayNodes();
      });

      // A device can connect while setSinkId/native-route switching is awaiting the OS.
      // Re-enumerate before committing the route or restoring any gain.
      const outputsAfterSwitch = await enumerateAudioOutputs();
      const bluetoothAfterSwitch = getBluetoothOutputState(outputsAfterSwitch);
      const defaultAliasAfterSwitch = outputsAfterSwitch.find(device =>
        device?.kind === "audiooutput" && device.deviceId === "default"
      );
      const defaultPhysicalAfterSwitch = getDefaultPhysicalOutput(outputsAfterSwitch);
      const defaultIdentityRequired = state.speakerSettings?.bluetoothOutputSafetyBlocked === true ||
        options.bluetoothSafetyOverride === true;
      // native AudioContext.destinationはOS既定出力そのもの。Androidが物理deviceIdを
      // 公開しなくても、native route再バインド成功＋running状態なら既定経路を確認できる。
      const nativeDefaultRouteConfirmed = isAndroidStandalonePwa() && mainOutputUsesNativeDestination &&
        !normalized && audioCtx?.state === "running";
      if (isAndroidStandalonePwa() &&
          (!latestOutputEnumerationSucceeded ||
            (!defaultAliasAfterSwitch && !nativeDefaultRouteConfirmed) ||
            (defaultIdentityRequired && !defaultPhysicalAfterSwitch && !nativeDefaultRouteConfirmed))) {
        blockBluetoothOutputUntilDefaultConfirmed("post-route-switch:default-route-unconfirmed");
        return false;
      }
      if (bluetoothAfterSwitch.connected && !bluetoothAfterSwitch.defaultIsBluetooth) {
        blockBluetoothOutputUntilDefaultConfirmed("post-route-switch:bluetooth-not-default");
        return false;
      }
      if (bluetoothAfterSwitch.connected && normalized) {
        await enforceBluetoothOutputSafety(outputsAfterSwitch, "post-route-switch");
        return false;
      }
      if ((state.speakerSettings?.outputRoutingBlocked === true ||
           state.speakerSettings?.bluetoothOutputSafetyBlocked === true) &&
          options.bluetoothSafetyOverride !== true) {
        await enforceBluetoothOutputSafety(outputsAfterSwitch, "post-route-switch");
        return false;
      }

      let newMain;

      if (selectedRoute) {
        newMain = {
          deviceId: selectedRoute.deviceId,
          label: selectedRoute.label,
          groupId: selectedRoute.groupId || "",
          left: Number.isFinite(Number(selectedRoute.left)) ? Number(selectedRoute.left) : 1,
          right: Number.isFinite(Number(selectedRoute.right)) ? Number(selectedRoute.right) : 1,
          delayMs: clampSpeakerDelay(selectedRoute.delayMs),
          channelMode: selectedRoute.channelMode || state.speakerSettings?.channelMode || "stereo"
        };

        const selectedRuntime = additionalOutputRuntimes.get(selectedRoute.deviceId);
        if (selectedRuntime) {
          disposeAdditionalOutputRuntime(selectedRuntime);
          additionalOutputRuntimes.delete(selectedRoute.deviceId);
        }

        state.outputRoutes.splice(selectedRouteIndex, 1);
      } else {
        const outputs = await enumerateAudioOutputs();
        if (options?.expectedDefaultOutputDeviceId) {
          const confirmedDefaultPhysical = getDefaultPhysicalOutput(outputs);
          if (!confirmedDefaultPhysical || confirmedDefaultPhysical.deviceId !== options.expectedDefaultOutputDeviceId) {
            throw new Error("Default output identity changed during routing recovery");
          }
        }
        const current = outputs.find(device => device.deviceId === normalized);
        const defaultPhysical = getDefaultPhysicalOutput(outputs);
        newMain = {
          deviceId: normalized,
          label: current?.label || (normalized ? state.speakerSettings.mainOutputLabel || "選択したスピーカー" : getDefaultOutputLabel(outputs)),
          groupId: current?.groupId || (!normalized ? defaultPhysical?.groupId || "" : ""),
          left: currentLeftVolumeTarget,
          right: currentRightVolumeTarget,
          delayMs: getMainOutputDelay(),
          channelMode: state.speakerSettings?.channelMode || "stereo"
        };
      }

      // メイン出力を切り替えても、以前のメインを自動で追加出力へ移さない。
      // 複数出力はユーザーが明示的に追加したルートだけを維持する。
      state.outputRoutes = state.outputRoutes.filter(route => route.deviceId !== newMain.deviceId);

      currentLeftVolumeTarget = Number.isFinite(Number(newMain.left)) ? Number(newMain.left) : 1;
      currentRightVolumeTarget = Number.isFinite(Number(newMain.right)) ? Number(newMain.right) : 1;
      state.channelLeft = currentLeftVolumeTarget;
      state.channelRight = currentRightVolumeTarget;
      if (leftGainNode) leftGainNode.gain.setTargetAtTime(currentLeftVolumeTarget, audioCtx.currentTime, 0.045);
      if (rightGainNode) rightGainNode.gain.setTargetAtTime(currentRightVolumeTarget, audioCtx.currentTime, 0.045);

      state.speakerSettings.mainDelayMs = clampSpeakerDelay(newMain.delayMs);
      if (mainDelayNode) {
        mainDelayNode.delayTime.setTargetAtTime(state.speakerSettings.mainDelayMs / 1000, audioCtx.currentTime, 0.01);
      }
      state.speakerSettings.mainOutputLabel = newMain.label;
      state.speakerSettings.mainOutputGroupId = newMain.groupId || "";

      state.mainOutputDeviceId = normalized;
      state.speakerSettings.outputRoutingBlocked = false;
      state.speakerSettings.bluetoothOutputSafetyBlocked = false;
      syncExternalOutputSafety();
      if (mainOutputDirectGainNode?.gain) {
        mainOutputDirectGainNode.gain.setTargetAtTime(state.speakerSettings?.mainEnabled === false ? 0 : 1, audioCtx?.currentTime || 0, 0.01);
      }
      if (outputBridgeAudio) outputBridgeAudio.volume = state.speakerSettings?.mainEnabled === false ? 0 : 1;
      applyPairedSpeakerRouting();
      saveState();
      await syncAdditionalOutputRuntimes();
      if (wasPlaying) {
        await startOutputBridge?.();
      }
      await updateOutputDeviceName();
      renderAdditionalOutputSpeakers();
      renderOutputDevicePicker();
      recordOutputRoutingDiagnostic("set-main-success", {
        lastSetMainResult: "success",
        lastSetMainRoute: routeAttempt,
        outputRoutingBlockedAfterAttempt: state.speakerSettings?.outputRoutingBlocked === true,
        audioContextSinkKindAfterAttempt: getAudioSinkKind(audioCtx),
        bridgeSinkKindAfterAttempt: getAudioSinkKind(outputBridgeAudio),
        directGainAfterAttempt: Number.isFinite(Number(mainOutputDirectGainNode?.gain?.value))
          ? Number(mainOutputDirectGainNode.gain.value) : null,
        bridgePausedAfterAttempt: outputBridgeAudio ? !!outputBridgeAudio.paused : null,
        audioContextStateAfterAttempt: audioCtx?.state || "unavailable"
      });
      return true;
    } catch (e) {
      if (options?.failClosed === true) {
        recordOutputRoutingDiagnostic("set-main-failure", {
          lastSetMainResult: "failure",
          lastSetMainRoute: routeAttempt,
          lastSetMainErrorName: e?.name ? String(e.name).slice(0, 80) : "UnknownError",
          failClosedRequested: true,
          outputRoutingBlockedAfterAttempt: state.speakerSettings?.outputRoutingBlocked === true
        });
        muteAllAppOutputsForRoutingFailure(normalized);
        toast("出力先を確定できなかったため、音漏れ防止のためアプリの音声出力を停止しました");
        renderAdditionalOutputSpeakers();
        return false;
      }
      try {
        if (mainOutputUsesDirectSink && typeof audioCtx?.setSinkId === "function") {
          await setOutputSinkId(audioCtx, previousId, "restore-audio-context");
        } else if (outputBridgeAudio && outputBridgeAudio.sinkId !== previousId) {
          await setOutputSinkId(outputBridgeAudio, previousId, "restore-main-media-element");
          if (wasPlaying && !audio.paused &&
              state.speakerSettings?.outputRoutingBlocked !== true &&
              state.speakerSettings?.bluetoothOutputSafetyBlocked !== true) await outputBridgeAudio.play();
        }
        applyAllSpeakerDelayNodes();
      } catch (restoreError) {
        try {
          if (outputBridgeAudio) {
            await setOutputSinkId(outputBridgeAudio, "", "fallback-main-media-element");
            if (wasPlaying && !audio.paused &&
              state.speakerSettings?.outputRoutingBlocked !== true &&
              state.speakerSettings?.bluetoothOutputSafetyBlocked !== true) await outputBridgeAudio.play();
          }
        } catch (ignore) {}
        state.mainOutputDeviceId = "";
      }
      if (
        (mainOutputUsesDirectSink && audioCtx?.sinkId === previousId) ||
        outputBridgeAudio?.sinkId === previousId
      ) {
        state.mainOutputDeviceId = previousId;
      } else if (outputBridgeAudio?.sinkId === "") {
        state.mainOutputDeviceId = "";
      }
      recordOutputRoutingDiagnostic("set-main-failure", {
        lastSetMainResult: "failure",
        lastSetMainRoute: routeAttempt,
        lastSetMainErrorName: e?.name ? String(e.name).slice(0, 80) : "UnknownError",
        failClosedRequested: false,
        outputRoutingBlockedAfterAttempt: state.speakerSettings?.outputRoutingBlocked === true,
        audioContextSinkKindAfterAttempt: getAudioSinkKind(audioCtx),
        bridgeSinkKindAfterAttempt: getAudioSinkKind(outputBridgeAudio)
      });
      if (e?.name === "NotAllowedError") {
        toast("この出力機器を選ぶには、ブラウザの機器選択許可が必要です。「ブラウザの機器選択を許可」を押してください。");
      } else if (e?.name === "NotFoundError") {
        toast("接続中の出力機器が見つかりません。機器を接続してから一覧を再読み込みしてください。");
      } else if (e?.name === "AbortError") {
        toast("出力機器の切り替えに失敗しました。元のスピーカーへ戻しました");
      } else {
        toast("スピーカーの切り替えに失敗しました。元のスピーカーへ戻しました");
      }
      return false;
    }
  }

  function getUnifiedSpeakerEntries() {
    const mainId = getMainOutputIdentity();
    const visibleRoutes = [...state.outputRoutes]
      .map((route, index) => ({ route, index }))
      .filter(({ route }) => {
        if (!route?.deviceId || isCurrentMainOutputDevice(route, latestEnumeratedOutputDevices)) return false;
        return true;
      })
      .sort((a, b) => {
        const aDisconnected = !!a.route?.deviceId && disconnectedOutputDeviceIds.has(a.route.deviceId);
        const bDisconnected = !!b.route?.deviceId && disconnectedOutputDeviceIds.has(b.route.deviceId);
        if (aDisconnected !== bDisconnected) return aDisconnected ? 1 : -1;
        if (!aDisconnected && !bDisconnected) {
          const aAdded = Number(a.route?.addedAt) || 0;
          const bAdded = Number(b.route?.addedAt) || 0;
          if (aAdded !== bAdded) return bAdded - aAdded;
        }
        return a.index - b.index;
      });
    return [
      {
        selected: true,
        deviceId: mainId === "default" ? "" : mainId,
        label: mainId === "default" ? getDefaultOutputLabel(latestEnumeratedOutputDevices) : (state.speakerSettings?.mainOutputLabel || "選択したスピーカー"),
        disconnected: mainId !== "default" && disconnectedOutputDeviceIds.has(mainId),
        left: currentLeftVolumeTarget,
        right: currentRightVolumeTarget,
        delayMs: getMainOutputDelay(),
        leftChannel: ["left", "right", "off"].includes(state.speakerSettings?.leftChannel)
          ? state.speakerSettings.leftChannel
          : (state.speakerSettings?.channelMode === "right" ? "right" : "left"),
        rightChannel: ["left", "right", "off"].includes(state.speakerSettings?.rightChannel)
          ? state.speakerSettings.rightChannel
          : (state.speakerSettings?.channelMode === "left" ? "left" : "right")
      },
      ...visibleRoutes.map(({ route, index }) => ({
        selected: false, route, index, deviceId: route.deviceId, label: route.label,
        disconnected: !!route.deviceId && disconnectedOutputDeviceIds.has(route.deviceId),
        left: Number.isFinite(Number(route.left)) ? Number(route.left) : 1,
        right: Number.isFinite(Number(route.right)) ? Number(route.right) : 1,
        delayMs: clampSpeakerDelay(route.delayMs),
        leftChannel: ["left", "right", "off"].includes(route.leftChannel) ? route.leftChannel : (route.channelMode === "right" ? "right" : "left"),
        rightChannel: ["left", "right", "off"].includes(route.rightChannel) ? route.rightChannel : (route.channelMode === "left" ? "left" : "right")
      }))
    ];
  }

  function getAdditionalOutputStatus(route) {
    if (state.speakerSettings?.outputRoutingBlocked === true) return "出力先未確定・停止中";
    if (!isMultipleOutputEnabled()) return "複数出力OFF";
    if (route?.enabled === false) return "停止中";
    const runtime = additionalOutputRuntimes.get(route?.deviceId);
    if (!runtime) return "接続待ち";
    if (runtime.playError) {
      return runtime.playError === "NotAllowedError" ? "再生許可待ち" : "再生失敗";
    }
    return "使用中";
  }

  function renameAdditionalOutputSpeaker(index) {
    const route = state.outputRoutes?.[index];
    if (!route) return;
    const current = String(route.label || "").trim();
    const next = window.prompt("スピーカーの名前を入力してください", current);
    if (next === null) return;
    const label = next.trim();
    if (!label) {
      toast("スピーカー名を空にはできません");
      return;
    }
    route.label = label;
    saveState();
    renderAdditionalOutputSpeakers();
    renderOutputDevicePicker();
    toast("スピーカー名を変更しました");
  }

  function setSpeakerChannelRoute(entry, side, mode) {
    const normalized = ["left", "right", "off"].includes(mode) ? mode : "off";
    const key = side === "left" ? "leftChannel" : "rightChannel";
    if (entry.selected) {
      if (!state.speakerSettings || typeof state.speakerSettings !== "object") state.speakerSettings = {};
      state.speakerSettings[key] = normalized;
    } else if (entry.route) {
      entry.route[key] = normalized;
    }
    saveState();
    applyPairedSpeakerRouting();
    renderAdditionalOutputSpeakers();
  }

  function cycleSpeakerChannelRoute(entry, side) {
    const current = side === "left" ? entry.leftChannel : entry.rightChannel;
    const next = current === "left" ? "right" : current === "right" ? "off" : "left";
    setSpeakerChannelRoute(entry, side, next);
  }

  async function testSpeakerOutput(entry) {
    if (!entry || entry.disconnected) return false;
    if (!entry.selected && (!isMultipleOutputEnabled() || state.speakerSettings?.outputRoutingBlocked === true)) {
      toast("複数出力が有効なときだけ追加スピーカーをテストできます");
      return false;
    }
    if (state.speakerSettings?.outputRoutingBlocked === true) {
      toast("出力先が未確定のため、音声出力を停止しています");
      return false;
    }
    try {
      ensureGraph();
      if (!audioCtx) return;
      if (audioCtx.state === "suspended") await audioCtx.resume();

      let target = null;
      if (entry.selected) {
        target = mainDelayNode;
      } else {
        let runtime = additionalOutputRuntimes.get(entry.deviceId);
        if (!runtime && entry.route) runtime = await createAdditionalOutputRuntime(entry.route);
        if (runtime) target = runtime.delayNode;
      }

      if (!target) {
        toast("このスピーカーをテストできません");
        return;
      }

      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const now = audioCtx.currentTime;
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.045, now + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);
      osc.connect(gain);
      gain.connect(target);
      osc.start(now);
      osc.stop(now + 0.4);
      osc.addEventListener("ended", () => {
        try { osc.disconnect(); } catch {}
        try { gain.disconnect(); } catch {}
      }, { once: true });
      toast(entry.label + " をテスト中");
    } catch {
      toast("スピーカーのテストに失敗しました");
    }
  }

  function appendSpeakerNameContent(nameEl, label, disconnected = false) {
    nameEl.classList.add("speakerNameScroll");
    const viewport = document.createElement("span");
    viewport.className = "speakerNameScrollViewport";
    const textEl = document.createElement("span");
    textEl.className = "speakerNameScrollText";
    textEl.textContent = String(label || "");
    viewport.appendChild(textEl);
    nameEl.appendChild(viewport);
    if (disconnected) {
      const disconnectedMark = document.createElement("span");
      disconnectedMark.className = "speakerDisconnectedMark";
      disconnectedMark.textContent = "⚠ 未接続";
      disconnectedMark.title = "この出力機器は現在接続されていません";
      nameEl.appendChild(disconnectedMark);
    }
    requestAnimationFrame(() => {
      const overflow = textEl.scrollWidth > viewport.clientWidth + 1;
      nameEl.classList.toggle("speakerNameIsLong", overflow);
      if (overflow) {
        const distance = Math.max(20, textEl.scrollWidth - viewport.clientWidth);
        const duration = Math.max(3.5, Math.min(12, distance / 24 + 2.5));
        nameEl.style.setProperty("--speaker-name-scroll-distance", distance + "px");
        nameEl.style.setProperty("--speaker-name-scroll-duration", duration + "s");
      }
    });
  }

  function renderAdditionalOutputSpeakers() {
    if (!el.additionalOutputSpeakers) return;
    el.additionalOutputSpeakers.innerHTML = "";

    for (const entry of getUnifiedSpeakerEntries()) {
      if (!String(entry.label || "").trim()) continue;

      const card = document.createElement("div");
      card.className = "additionalOutputSpeakerCard";
      if (entry.selected) card.classList.add("selectedSpeakerCard");

      const head = document.createElement("div");
      head.className = "additionalOutputSpeakerHead";

      const name = document.createElement("strong");
      name.className = "additionalOutputSpeakerName";
      appendSpeakerNameContent(name, entry.label, entry.disconnected);

      const actions = document.createElement("div");
      actions.className = "additionalOutputSpeakerActions";

      const nameRow = document.createElement("label");
      nameRow.className = "settingCheckRow settingToggleRow additionalOutputSpeakerNameRow";
      nameRow.appendChild(name);

      const status = document.createElement("small");
      status.className = "speakerRuntimeStatus";
      status.textContent = entry.selected
        ? (state.speakerSettings?.outputRoutingBlocked === true ? "出力停止中" : (state.speakerSettings?.mainEnabled !== false ? "出力中" : "出力OFF"))
        : getAdditionalOutputStatus(entry.route);
      status.style.marginRight = "8px";

      if (entry.selected) {
        const mainToggle = document.createElement("input");
        mainToggle.className = "additionalOutputSpeakerToggle";
        mainToggle.type = "checkbox";
        mainToggle.setAttribute("role", "switch");
        const mainEnabled = state.speakerSettings?.mainEnabled !== false;
        mainToggle.checked = mainEnabled;
        mainToggle.setAttribute("aria-label", entry.label + "の出力状態を切り替える");
        mainToggle.addEventListener("change", () => {
          toggleMainOutput();
        });
        nameRow.appendChild(mainToggle);
        actions.appendChild(status);
      }

      if (!entry.selected) {
        const toggle = document.createElement("input");
        toggle.className = "additionalOutputSpeakerToggle";
        toggle.type = "checkbox";
        toggle.setAttribute("role", "switch");
        const isEnabled = entry.route.enabled !== false;
        toggle.checked = isEnabled;
        toggle.setAttribute("aria-label", entry.label + "の使用状態を切り替える");
        toggle.addEventListener("change", () => toggleAdditionalOutputSpeaker(entry.index));
        nameRow.appendChild(toggle);

        const edit = document.createElement("button");
        edit.className = "btn small ghost";
        edit.type = "button";
        edit.textContent = "名前を編集";
        edit.addEventListener("click", e => {
          e.stopPropagation();
          renameAdditionalOutputSpeaker(entry.index);
        });

        const remove = document.createElement("button");
        remove.className = "btn small ghost";
        remove.type = "button";
        remove.textContent = "削除";
        remove.addEventListener("click", () => removeAdditionalOutputSpeaker(entry.index));

        actions.append(status, edit, remove);
      }

      const actionRow = document.createElement("div");
      actionRow.className = "additionalOutputSpeakerActionRow";
      actionRow.append(actions);
      head.append(nameRow, actionRow);

      const wrap = document.createElement("div");
      wrap.className = "channelVolumeWrap additionalChannelVolumeWrap";

      const makeChannel = (side, value) => {
        const item = document.createElement("div");
        item.className = "channelVolume";

        // 0 は有効な値なので || 1 を使わず、明示的に有限値を確認する。
        const safeValue = Number.isFinite(Number(value))
          ? Math.max(0, Math.min(2, Number(value)))
          : 1;

        const routeMode = side === "left" ? entry.leftChannel : entry.rightChannel;
        const routeModeButton = document.createElement("button");
        routeModeButton.type = "button";
        routeModeButton.className = "btn small ghost speakerChannelRouteButton";
        routeModeButton.textContent = routeMode === "off" ? "停止" : routeMode === "left" ? "L" : "R";
        routeModeButton.setAttribute("aria-label", entry.label + "の" + (side === "left" ? "L" : "R") + "出力を切り替える");
        routeModeButton.addEventListener("click", () => cycleSpeakerChannelRoute(entry, side));

        const valueEl = document.createElement("span");
        valueEl.className = "channelValue";
        valueEl.textContent = Math.round(safeValue * 100) + "%";

        const slider = document.createElement("input");
        slider.className = "channelSlider";
        slider.type = "range";
        slider.min = "0";
        slider.max = "2";
        slider.step = "0.01";
        slider.value = String(safeValue);
        slider.setAttribute("aria-label", entry.label + " " + (side === "left" ? "左" : "右") + "チャンネル音量");
        window.__musicPlayerUpdateRangeProgress?.(slider);

        slider.addEventListener("input", e => {
          if (entry.selected) {
            updateChannelVolumeUI(side, e.target.value);
            valueEl.textContent = Math.round(
              (side === "left" ? currentLeftVolumeTarget : currentRightVolumeTarget) * 100
            ) + "%";
          } else {
            updateAdditionalOutputVolume(entry.index, side, e.target.value);
            const route = state.outputRoutes[entry.index];
            if (route) {
              valueEl.textContent = Math.round(
                (side === "left" ? route.left : route.right) * 100
              ) + "%";
            }
          }
          const visualValue = entry.selected
            ? (side === "left" ? currentLeftVolumeTarget : currentRightVolumeTarget)
            : Number(state.outputRoutes[entry.index]?.[side] ?? e.target.value);
          sliderFrame.style.setProperty("--channel-fill", (Math.max(0, Math.min(2, visualValue)) / 2 * 100) + "%");
        });

        const label = document.createElement("strong");
        label.textContent = side === "left" ? "L" : "R";
        const sliderFrame = document.createElement("div");
        sliderFrame.className = "channelSliderFrame";
        sliderFrame.style.setProperty("--channel-fill", (safeValue / 2 * 100) + "%");
        const rail = document.createElement("span");
        rail.className = "channelRail";
        rail.setAttribute("aria-hidden", "true");
        sliderFrame.append(rail, slider);
        item.append(routeModeButton, valueEl, sliderFrame, label);
        return item;
      };

      const delayWrap = document.createElement("div");
      delayWrap.className = "speakerDelayControls additionalSpeakerDelayControls";

      const delayLabel = document.createElement("span");
      delayLabel.className = "speakerDelayLabel";
      delayLabel.textContent = "遅延";

      const delayDown = document.createElement("button");
      delayDown.className = "btn small ghost";
      delayDown.type = "button";
      delayDown.textContent = "▼";

      const delayInput = document.createElement("input");
      delayInput.className = "speakerDelayInput";
      delayInput.type = "number";
      delayInput.min = "0";
      delayInput.max = "1000";
      delayInput.step = "0.1";
      delayInput.inputMode = "numeric";
      delayInput.value = String(entry.delayMs);

      const delayUnit = document.createElement("span");
      delayUnit.className = "speakerDelayUnit";
      delayUnit.textContent = "ms";

      const delayUp = document.createElement("button");
      delayUp.className = "btn small ghost";
      delayUp.type = "button";
      delayUp.textContent = "▲";

      delayDown.addEventListener("click", () => {
        if (entry.selected) setMainOutputDelay(getMainOutputDelay() - 0.1);
        else setAdditionalOutputDelay(entry.index, entry.route.delayMs - 0.1);
      });
      delayUp.addEventListener("click", () => {
        if (entry.selected) setMainOutputDelay(getMainOutputDelay() + 0.1);
        else setAdditionalOutputDelay(entry.index, entry.route.delayMs + 0.1);
      });
      delayInput.addEventListener("change", e => {
        if (entry.selected) setMainOutputDelay(e.target.value);
        else setAdditionalOutputDelay(entry.index, e.target.value);
      });

      delayWrap.append(delayLabel, delayDown, delayInput, delayUnit, delayUp);
      wrap.append(makeChannel("left", entry.left), makeChannel("right", entry.right));
      card.append(head, wrap, delayWrap);
      el.additionalOutputSpeakers.appendChild(card);
    }
  }

  function applyMainOutputEnabled(enabled) {
    const outputEnabled = !!enabled &&
      state.speakerSettings?.outputRoutingBlocked !== true &&
      state.speakerSettings?.bluetoothOutputSafetyBlocked !== true;
    if (mainOutputDirectGainNode) {
      mainOutputDirectGainNode.gain.setTargetAtTime(outputEnabled ? 1 : 0, audioCtx?.currentTime || 0, 0.005);
    }
    if (outputBridgeAudio) {
      outputBridgeAudio.volume = outputEnabled ? 1 : 0;
      if (!outputEnabled) {
        try { outputBridgeAudio.pause(); } catch (e) {}
      }
    }
    return outputEnabled;
  }

  function toggleMainOutput() {
    if (!state.speakerSettings || typeof state.speakerSettings !== "object") state.speakerSettings = {};
    state.speakerSettings.mainEnabled = state.speakerSettings.mainEnabled === false;
    const enabled = state.speakerSettings.mainEnabled;
    applyMainOutputEnabled(enabled);
    saveState();
    renderAdditionalOutputSpeakers();
    toast(enabled ? "メイン出力をONにしました" : "メイン出力をOFFにしました");
  }

  function getMainOutputIdentity() {
    return getCurrentMainOutputSinkId() || "default";
  }

  function stopAllAdditionalOutputRuntimes() {
    for (const deviceId of additionalOutputRuntimes.keys()) disconnectAdditionalOutputRuntime(deviceId);
  }

  function blockBluetoothOutputUntilDefaultConfirmed(reason = "unknown") {
    if (!state.speakerSettings || typeof state.speakerSettings !== "object") state.speakerSettings = {};
    const wasAlreadyBlocked = state.speakerSettings.bluetoothOutputSafetyBlocked === true;
    state.speakerSettings.multipleOutputEnabled = false;
    state.speakerSettings.outputRoutingBlocked = true;
    state.speakerSettings.bluetoothOutputSafetyBlocked = true;
    state.mainOutputDeviceId = "";
    try { pausePlaybackForOutputDeviceChange(); } catch (error) {}
    stopAllAdditionalOutputRuntimes();
    // pausePlaybackForOutputDeviceChange()側でフェード後に出力を遮断する。
    syncExternalOutputSafety();
    saveState();
    updateMultipleOutputToggleUI();
    renderAdditionalOutputSpeakers();
    if (!wasAlreadyBlocked) {
      try { toast("Bluetoothイヤホンの出力先を確認できないため、音声出力を停止しました。端末の出力先を確認してください"); } catch (error) {}
    }
    recordOutputRoutingDiagnostic("bluetooth-output-blocked-until-default-confirmed", {
      bluetoothOutputSafetyBlocked: true,
      bluetoothOutputSafetyReason: String(reason).slice(0, 64),
      outputRoutingBlockedAfterProcessing: true,
      multipleOutputEnabledAfterProcessing: false
    });
  }

  function isMainOutputUsingSystemDefaultRoute() {
    if (state.mainOutputDeviceId) return false;
    if (mainOutputUsesNativeDestination) return true;
    if (mainOutputUsesDirectSink && getAudioSinkKind(audioCtx) === "default") return true;
    if (!mainOutputUsesDirectSink && outputBridgeAudio && getAudioSinkKind(outputBridgeAudio) === "default") return true;
    return false;
  }

  function canSkipPlaybackOutputSafetyRefresh() {
    if (!latestOutputEnumerationSucceeded ||
        outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
        state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true ||
        isMultipleOutputEnabled() ||
        !isMainOutputUsingSystemDefaultRoute() ||
        !latestEnumeratedOutputDevices.some(device => device?.kind === "audiooutput" && device.deviceId === "default")) {
      return false;
    }
    const routeState = getBluetoothOutputState(latestEnumeratedOutputDevices);
    return !routeState.connected || routeState.defaultIsBluetooth;
  }

  async function enforceBluetoothOutputSafety(outputs, reason = "device-change") {
    const routeState = getBluetoothOutputState(outputs || []);
    const safetyWasBlocked = state.speakerSettings?.bluetoothOutputSafetyBlocked === true;
    // 既にOS既定出力を使い、Bluetooth既定ルートも確認済みなら再生を一時停止して
    // 同じdefault sinkへ再接続し直す必要はない。毎回の再生開始を妨げない。
    if (routeState.connected && routeState.defaultIsBluetooth && !safetyWasBlocked &&
        state.speakerSettings?.outputRoutingBlocked !== true &&
        state.speakerSettings?.bluetoothOutputSafetyBlocked !== true &&
        !isMultipleOutputEnabled() && isMainOutputUsingSystemDefaultRoute()) {
      return false;
    }
    if (!routeState.connected && !safetyWasBlocked) return false;
    if (!routeState.connected && safetyWasBlocked && isAndroidStandalonePwa()) {
      // Android PWAではdefault alias／物理deviceIdが公開されないことがある。
      // 列挙自体が成功しているなら、IDの有無だけで遮断を継続せずnative defaultを再確認する。
      if (!latestOutputEnumerationSucceeded) {
        blockBluetoothOutputUntilDefaultConfirmed(reason + ":output-enumeration-failed");
        return true;
      }
    }

    if (!state.speakerSettings || typeof state.speakerSettings !== "object") state.speakerSettings = {};
    state.speakerSettings.multipleOutputEnabled = false;
    state.mainOutputDeviceId = "";
    try { pausePlaybackForOutputDeviceChange(); } catch (error) {}
    stopAllAdditionalOutputRuntimes();
    if (routeState.connected) {
      // pausePlaybackForOutputDeviceChange()で共通ミックスをフェードしてから出力を遮断する。
      state.speakerSettings.outputRoutingBlocked = true;
      state.speakerSettings.bluetoothOutputSafetyBlocked = true;
      syncExternalOutputSafety();
    }
    saveState();

    if (routeState.connected && !routeState.defaultIsBluetooth) {
      blockBluetoothOutputUntilDefaultConfirmed(reason + ":default-not-bluetooth");
      return true;
    }

    if (audioCtx) {
      const switched = await setMainOutputDevice("", { failClosed: true, bluetoothSafetyOverride: true });
      if (!switched || state.speakerSettings?.outputRoutingBlocked === true) {
        blockBluetoothOutputUntilDefaultConfirmed(reason + ":default-route-failed");
        return true;
      }
    } else {
      state.speakerSettings.outputRoutingBlocked = false;
      state.speakerSettings.bluetoothOutputSafetyBlocked = false;
      syncExternalOutputSafety();
      saveState();
    }

    state.speakerSettings.multipleOutputEnabled = false;
    state.speakerSettings.outputRoutingBlocked = false;
    state.speakerSettings.bluetoothOutputSafetyBlocked = false;
    state.mainOutputDeviceId = "";
    syncExternalOutputSafety();
    saveState();
    await syncAdditionalOutputRuntimes();
    updateMultipleOutputToggleUI();
    renderAdditionalOutputSpeakers();
    recordOutputRoutingDiagnostic("bluetooth-output-exclusive-default-confirmed", {
      bluetoothOutputSafetyBlocked: false,
      bluetoothOutputDefaultConfirmed: routeState.defaultIsBluetooth,
      multipleOutputEnabledAfterProcessing: false,
      outputRoutingBlockedAfterProcessing: false,
      safetyReason: String(reason).slice(0, 64)
    });
    return true;
  }

  async function verifyOutputSafetyBeforePlayback(reason = "playback-start") {
    try {
      // 既定出力が確認済みで、明示sink／複数出力／保留中devicechangeがない場合は
      // enumerateDevices()を再実行しない。クリック直後の再生許可を非同期処理で失わない。
      if (canSkipPlaybackOutputSafetyRefresh()) return true;
      if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence) {
        if (document.visibilityState === "visible") {
          const refreshOutputRouting = window.__musicPlayerRefreshOutputRoutingAfterForeground;
          if (typeof refreshOutputRouting === "function") await refreshOutputRouting(true);
        }
        if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence &&
            document.visibilityState === "visible" && !audioCtx && !audioGraphReady) {
          // YouTube-only startup may not have an AudioContext yet; verify the current OS route
          // and settle the deferred devicechange baseline before allowing iframe playback.
          const pendingOutputs = await enumerateAudioOutputs();
          await enforceBluetoothOutputSafety(pendingOutputs, reason + ":pending-devicechange");
          if (state.speakerSettings?.outputRoutingBlocked === true ||
              state.speakerSettings?.bluetoothOutputSafetyBlocked === true) return false;
          const pendingPhysicalOutputs = pendingOutputs.filter(device =>
            device?.kind === "audiooutput" && device.deviceId && device.deviceId !== "default"
          );
          knownPhysicalOutputDeviceIds = new Set(pendingPhysicalOutputs.map(device => device.deviceId));
          hasOutputDeviceBaseline = pendingOutputs.some(device => device?.kind === "audiooutput");
          const pendingDefaultPhysical = getDefaultPhysicalOutput(pendingOutputs);
          lastSystemDefaultOutputDeviceId = pendingDefaultPhysical?.deviceId || "";
          lastSystemDefaultOutputDevice = pendingDefaultPhysical;
          lastSystemDefaultOutputIdentityUnresolved = isDefaultOutputIdentityUnresolved(pendingOutputs);
          pendingOutputDeviceRefresh = false;
          lastProcessedOutputDeviceChangeSequence = outputDeviceChangeSequence;
        }
        if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence) return false;
      }
      const outputs = await enumerateAudioOutputs();
      if (isAndroidStandalonePwa() && !latestOutputEnumerationSucceeded) {
        // default aliasがなくても、列挙成功時はnative OS既定出力の確認へ進む。
        blockBluetoothOutputUntilDefaultConfirmed(reason + ":output-enumeration-unavailable");
        return false;
      }

      const bluetoothSafetyHandled = await enforceBluetoothOutputSafety(outputs, reason);
      if (state.speakerSettings?.outputRoutingBlocked === true ||
          state.speakerSettings?.bluetoothOutputSafetyBlocked === true) return false;

      // Android standalone PWAは復帰時にnative destinationを再バインドしてから再開する。
      // devicechangeを取りこぼした場合も、古いAudioContextの物理経路を持ち越さない。
      if (["background-resume", "manual-playback", "media-element-playback"].includes(reason) &&
          isAndroidStandalonePwa() && mainOutputUsesNativeDestination && !bluetoothSafetyHandled) {
        state.speakerSettings.outputRoutingBlocked = true;
        state.speakerSettings.bluetoothOutputSafetyBlocked = true;
        if (mainOutputDirectGainNode?.gain) {
          try { mainOutputDirectGainNode.gain.setTargetAtTime(0, audioCtx?.currentTime || 0, 0.005); }
          catch { mainOutputDirectGainNode.gain.value = 0; }
        }
        if (outputBridgeAudio) {
          outputBridgeAudio.volume = 0;
          try { outputBridgeAudio.pause(); } catch (error) {}
        }
        syncExternalOutputSafety();
        saveState();
        const refreshed = await setMainOutputDevice("", {
          failClosed: true,
          bluetoothSafetyOverride: true
        });
        if (!refreshed || state.speakerSettings?.outputRoutingBlocked === true ||
            state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
          blockBluetoothOutputUntilDefaultConfirmed(reason + ":native-default-refresh-failed");
          return false;
        }
      }

      return state.speakerSettings?.outputRoutingBlocked !== true &&
        state.speakerSettings?.bluetoothOutputSafetyBlocked !== true;
    } catch (error) {
      if (isAndroidStandalonePwa()) {
        blockBluetoothOutputUntilDefaultConfirmed(reason + ":verification-failed");
      }
      recordOutputRoutingDiagnostic("playback-output-safety-verification-failed", {
        safetyReason: String(reason).slice(0, 64),
        lastVerificationErrorName: error?.name ? String(error.name).slice(0, 80) : "UnknownError"
      });
      return false;
    }
  }
  window.__musicPlayerVerifyOutputSafetyBeforePlayback = verifyOutputSafetyBeforePlayback;

  let outputDeviceTransitionMuted = false;
  let outputDeviceTransitionFadeGain = null;
  let outputDeviceTransitionMuteTimer = null;

  function muteAppOutputDuringDeviceTransition() {
    if (!outputDeviceTransitionMuted) {
      outputDeviceTransitionMuted = true;
      const now = Number(audioCtx?.currentTime) || 0;
      const fadeGain = typeof finalMixGainNode !== "undefined" ? finalMixGainNode?.gain : null;
      if (fadeGain && audioCtx) {
        const currentGain = Number(fadeGain.value);
        outputDeviceTransitionFadeGain = Number.isFinite(currentGain) ? Math.max(0, currentGain) : 1;
        try {
          fadeGain.cancelScheduledValues(now);
          fadeGain.setValueAtTime(outputDeviceTransitionFadeGain, now);
          fadeGain.linearRampToValueAtTime(0, now + 0.02);
        } catch (error) {
          outputDeviceTransitionFadeGain = null;
        }
      }
    }
    if (outputDeviceTransitionMuteTimer !== null) return;
    // 共通ミックスを8msで絞ってから物理出力を遮断し、瞬間的な波形の断絶を避ける。
    outputDeviceTransitionMuteTimer = setTimeout(() => {
      outputDeviceTransitionMuteTimer = null;
      const now = Number(audioCtx?.currentTime) || 0;
      try {
        if (mainOutputDirectGainNode?.gain) {
          mainOutputDirectGainNode.gain.cancelScheduledValues(now);
          mainOutputDirectGainNode.gain.setValueAtTime(0, now);
        }
      } catch (error) { try { mainOutputDirectGainNode.gain.value = 0; } catch (ignore) {} }
      if (outputBridgeAudio) {
        outputBridgeAudio.volume = 0;
        try { outputBridgeAudio.pause(); } catch (error) {}
      }
    }, 24);
  }

  function restoreAppOutputAfterDeviceTransition() {
    if (!outputDeviceTransitionMuted) return;
    if (outputDeviceTransitionMuteTimer !== null) {
      setTimeout(() => restoreAppOutputAfterDeviceTransition(), 4);
      return;
    }
    const blocked = state.speakerSettings?.outputRoutingBlocked === true ||
      state.speakerSettings?.bluetoothOutputSafetyBlocked === true ||
      state.speakerSettings?.mainEnabled === false;
    const targetGain = blocked ? 0 : 1;
    const now = Number(audioCtx?.currentTime) || 0;
    try {
      if (mainOutputDirectGainNode?.gain) {
        mainOutputDirectGainNode.gain.cancelScheduledValues(now);
        mainOutputDirectGainNode.gain.setTargetAtTime(targetGain, now, 0.01);
      }
    } catch (error) { try { mainOutputDirectGainNode.gain.value = targetGain; } catch (ignore) {} }
    if (outputBridgeAudio) outputBridgeAudio.volume = targetGain;
    if (finalMixGainNode?.gain && audioCtx && outputDeviceTransitionFadeGain !== null) {
      try {
        finalMixGainNode.gain.cancelScheduledValues(now);
        finalMixGainNode.gain.setValueAtTime(0, now);
        finalMixGainNode.gain.linearRampToValueAtTime(outputDeviceTransitionFadeGain, now + 0.01);
      } catch (error) {}
    }
    outputDeviceTransitionFadeGain = null;
    outputDeviceTransitionMuted = false;
  }

  function pausePlaybackForOutputDeviceChange() {
    muteAppOutputDuringDeviceTransition();
    // Stop every additional sink synchronously, before asynchronous route enumeration.
    stopAllAdditionalOutputRuntimes();
    try { window.__musicPlayerPauseYoutubeForOutputDeviceChange?.(); } catch (error) {}
    try { setPlaybackIntent(false); } catch (error) {}
    // Fadeが完了してからHTMLMediaElementをpauseし、急な波形切断を避ける。
    setTimeout(() => {
      if (!playbackIntent) {
        try { audio.pause(); } catch (error) {}
      }
    }, 24);
    try { updatePlayPauseUI(false); } catch (error) {}
    try { releaseWakeLock?.(); } catch (error) {}
  }

  function muteAllAppOutputsForRoutingFailure(targetDeviceId = state.mainOutputDeviceId || "") {
    if (!state.speakerSettings || typeof state.speakerSettings !== "object") state.speakerSettings = {};
    const bluetoothSafetyBlocked = state.speakerSettings.bluetoothOutputSafetyBlocked === true;
    state.speakerSettings.outputRoutingBlocked = bluetoothSafetyBlocked;
    state.mainOutputDeviceId = "";
    syncExternalOutputSafety();

    if (bluetoothSafetyBlocked) {
      // Bluetoothの安全遮断中は、既定出力への復旧処理でgain／bridgeを開かない。
      if (mainOutputDirectGainNode?.gain) {
        try { mainOutputDirectGainNode.gain.setTargetAtTime(0, audioCtx?.currentTime || 0, 0.005); }
        catch { mainOutputDirectGainNode.gain.value = 0; }
      }
      if (outputBridgeAudio) {
        outputBridgeAudio.volume = 0;
        try { outputBridgeAudio.pause(); } catch (error) {}
      }
      stopAllAdditionalOutputRuntimes();
      saveState();
      return;
    }

    const targetGain = state.speakerSettings?.mainEnabled === false ? 0 : 1;
    if (mainOutputDirectGainNode?.gain && audioCtx) {
      try { mainOutputDirectGainNode.gain.setTargetAtTime(targetGain, audioCtx.currentTime, 0.01); }
      catch { mainOutputDirectGainNode.gain.value = targetGain; }
    }
    if (outputBridgeAudio) outputBridgeAudio.volume = targetGain;
    const wasPlaying = !audio.paused;
    const recoverDefaultSink = async (target, role) => {
      try {
        await setOutputSinkId(target, "", role);
        if (target === audioCtx) {
          mainOutputUsesDirectSink = true;
          mainOutputUsesNativeDestination = false;
          applyAllSpeakerDelayNodes();
        } else if (wasPlaying && !audio.paused && outputBridgeAudio &&
            state.speakerSettings?.outputRoutingBlocked !== true &&
            state.speakerSettings?.bluetoothOutputSafetyBlocked !== true) {
          await outputBridgeAudio.play();
          if (state.speakerSettings?.outputRoutingBlocked === true ||
              state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
            outputBridgeAudio.volume = 0;
            try { outputBridgeAudio.pause(); } catch (pauseError) {}
          }
        }
      } catch (error) {
        recordOutputRoutingDiagnostic("default-route-recovery-failed", {
          routeRole: role,
          lastSetMainErrorName: error?.name ? String(error.name).slice(0, 80) : "UnknownError"
        });
      }
    };
    if (mainOutputUsesDirectSink && typeof audioCtx?.setSinkId === "function" && getAudioSinkKind(audioCtx) === "explicit") {
      void recoverDefaultSink(audioCtx, "main-default-recovery");
    } else if (outputBridgeAudio && typeof outputBridgeAudio.setSinkId === "function" && getAudioSinkKind(outputBridgeAudio) === "explicit") {
      void recoverDefaultSink(outputBridgeAudio, "bridge-default-recovery");
    }
    saveState();
  }
  async function switchToExclusiveOutputDevice(device, outputs = latestEnumeratedOutputDevices) {
    if (!isMultipleOutputEnabled() || !device?.deviceId) return false;
    for (const route of state.outputRoutes) route.enabled = false;
    saveState();
    const targetId = isDefaultOutputDevice(device, outputs) ? "" : device.deviceId;
    const switched = await setMainOutputDevice(targetId, { failClosed: true });
    if (!switched) return false;
    for (const route of state.outputRoutes) route.enabled = false;
    stopAllAdditionalOutputRuntimes();
    saveState();
    await syncAdditionalOutputRuntimes();
    renderAdditionalOutputSpeakers();
    return true;
  }

  function getForegroundOutputRecoveryPlan(options = {}) {
    if (options.multipleOutputEnabled !== true) {
      // Ordinary screen wake must not rebind an unchanged default sink.
      // Rebind only when a device change was deferred or the OS default actually changed.
      return options.wasDeferred === true || options.defaultChanged === true ||
        options.newlyConnectedOutput === true ? "default" : "none";
    }
    if (options.defaultChanged === true || options.newlyConnectedOutput === true) return "exclusive";
    if (options.wasDeferred === true ||
        (options.androidMobile === true && Number(options.physicalOutputCount) <= 1 && options.hasAdditionalRoutes === true)) {
      return "exclusive-default";
    }
    return "none";
  }

  async function switchToDefaultOutputExclusively() {
    let changed = false;
    for (const route of state.outputRoutes) {
      if (route && route.enabled !== false) { route.enabled = false; changed = true; }
    }
    if (changed) saveState();
    stopAllAdditionalOutputRuntimes();
    const switched = await setMainOutputDevice("", { failClosed: true });
    if (!switched) return false;
    await syncAdditionalOutputRuntimes();
    renderAdditionalOutputSpeakers();
    return true;
  }

  let foregroundOutputRefreshPromise = null;
  let lastForegroundOutputRefreshAt = 0;

  async function refreshOutputRoutingAfterForeground(wasDeferred = false) {
    if (document.visibilityState !== "visible") return false;
    // If playback has never initialized the graph, the next user-initiated
    // startup will bind directly to the current OS default route.
    if (!audioCtx && !audioGraphReady) return false;
    if (foregroundOutputRefreshPromise) return foregroundOutputRefreshPromise;
    if (Date.now() - lastForegroundOutputRefreshAt < 1200) {
      return window.__musicPlayerOutputRoutingRefreshPromise || false;
    }
    lastForegroundOutputRefreshAt = Date.now();
    const task = (async () => {
      const outputs = await enumerateAudioOutputs();
      const bluetoothSafetyHandled = await enforceBluetoothOutputSafety(outputs, "foreground");
      if (bluetoothSafetyHandled) {
        const physicalOutputs = outputs.filter(device => device?.kind === "audiooutput" && device.deviceId && device.deviceId !== "default");
        knownPhysicalOutputDeviceIds = new Set(physicalOutputs.map(device => device.deviceId));
        hasOutputDeviceBaseline = outputs.some(device => device?.kind === "audiooutput");
        const confirmedDefault = getDefaultPhysicalOutput(outputs);
        lastSystemDefaultOutputDeviceId = confirmedDefault?.deviceId || "";
        lastSystemDefaultOutputDevice = confirmedDefault;
        lastSystemDefaultOutputIdentityUnresolved = isDefaultOutputIdentityUnresolved(outputs);
        pendingOutputDeviceRefresh = false;
        lastProcessedOutputDeviceChangeSequence = outputDeviceChangeSequence;
        recordOutputRoutingDiagnostic("foreground-bluetooth-safety-refresh-complete", {
          bluetoothOutputSafetyBlocked: state.speakerSettings?.bluetoothOutputSafetyBlocked === true,
          outputRoutingBlocked: state.speakerSettings?.outputRoutingBlocked === true
        });
        return true;
      }
      const defaultPhysical = getDefaultPhysicalOutput(outputs);
      const nextDefaultId = defaultPhysical?.deviceId || "";
      const defaultChanged = lastSystemDefaultOutputDeviceId !== null && nextDefaultId !== lastSystemDefaultOutputDeviceId;
      const newlyConnectedOutput = hasOutputDeviceBaseline ? getNewlyConnectedOutputDevice(outputs, knownPhysicalOutputDeviceIds) : null;
      const androidMobile = /Android/i.test(navigator.userAgent || "") &&
        (window.matchMedia?.("(pointer: coarse)")?.matches !== false);
      const physicalOutputCount = outputs.filter(device =>
        device?.kind === "audiooutput" && device.deviceId && device.deviceId !== "default"
      ).length;
      const hasAdditionalRoutes = (state.outputRoutes || []).some(route => route && route.enabled !== false);
      const plan = getForegroundOutputRecoveryPlan({
        multipleOutputEnabled: isMultipleOutputEnabled(), wasDeferred, defaultChanged,
        newlyConnectedOutput: !!newlyConnectedOutput, androidMobile, physicalOutputCount, hasAdditionalRoutes
      });
      recordOutputRoutingDiagnostic("foreground-route-refresh-start", {
        wasDeferred, defaultChanged, newlyConnectedOutput: !!newlyConnectedOutput,
        androidMobile, physicalOutputCount, recoveryPlan: plan
      });
      if (plan === "default") {
        // Re-apply the OS default sink after sleep even if the browser still reports "default".
        // Android native-default routing fails closed if the existing AudioContext cannot be rebound.
        const recovered = await setMainOutputDevice("", {
          failClosed: mainOutputUsesNativeDestination
        });
        if (!recovered) throw new Error("Foreground default output recovery failed");
      } else if (plan === "exclusive-default") {
        if (!await switchToDefaultOutputExclusively()) {
          throw new Error("Foreground exclusive default output recovery failed");
        }
      } else if (plan === "exclusive") {
        const defaultAlias = outputs.find(device => device?.kind === "audiooutput" && device.deviceId === "default");
        const target = defaultChanged
          ? (defaultPhysical || newlyConnectedOutput || defaultAlias)
          : (newlyConnectedOutput || defaultPhysical || defaultAlias);
        let recovered = target?.deviceId
          ? await switchToExclusiveOutputDevice(target, outputs)
          : false;
        if (!recovered) recovered = await switchToDefaultOutputExclusively();
        if (!recovered) throw new Error("Foreground exclusive output recovery failed");
      }
      const physicalOutputs = outputs.filter(device =>
        device?.kind === "audiooutput" && device.deviceId && device.deviceId !== "default"
      );
      knownPhysicalOutputDeviceIds = new Set(physicalOutputs.map(device => device.deviceId));
      hasOutputDeviceBaseline = outputs.some(device => device?.kind === "audiooutput");
      lastSystemDefaultOutputDeviceId = nextDefaultId;
      lastSystemDefaultOutputDevice = defaultPhysical;
      lastSystemDefaultOutputIdentityUnresolved = isDefaultOutputIdentityUnresolved(outputs);
      pendingOutputDeviceRefresh = false;
      recordOutputRoutingDiagnostic("foreground-route-refresh-complete", {
        recoveryPlan: plan,
        lastForegroundRecoveryResult: plan === "none" ? "no-change-needed" : "success",
        audioContextSinkKind: getAudioSinkKind(audioCtx),
        bridgeSinkKind: getAudioSinkKind(outputBridgeAudio)
      });
      lastProcessedOutputDeviceChangeSequence = outputDeviceChangeSequence;
      if (isMultipleOutputEnabled()) await syncAdditionalOutputRuntimes();
      restoreAppOutputAfterDeviceTransition();
      return plan !== "none";
    })().catch(error => {
      recordOutputRoutingDiagnostic("foreground-route-refresh-failed", {
        lastForegroundRecoveryResult: "failure",
        lastForegroundRefreshErrorName: error?.name ? String(error.name).slice(0, 80) : "UnknownError"
      });
      console.warn("Music Player foreground output routing refresh failed:", error);
      return false;
    });
    foregroundOutputRefreshPromise = task.finally(() => { foregroundOutputRefreshPromise = null; });
    window.__musicPlayerOutputRoutingRefreshPromise = foregroundOutputRefreshPromise;
    return foregroundOutputRefreshPromise;
  }

  window.__musicPlayerRefreshOutputRoutingAfterForeground = refreshOutputRoutingAfterForeground;

  function syncExternalOutputSafety() {
    const mainId = state.mainOutputDeviceId || "";
    const shouldMuteYouTube = state.speakerSettings?.outputRoutingBlocked === true ||
      state.speakerSettings?.bluetoothOutputSafetyBlocked === true ||
      (!!mainId && !isDefaultOutputDevice({ deviceId: mainId }, latestEnumeratedOutputDevices));
    try { window.setYouTubeOutputRoutingBlocked?.(shouldMuteYouTube); } catch (e) {}
    return shouldMuteYouTube;
  }
  window.syncExternalOutputSafety = syncExternalOutputSafety;

  function updateMultipleOutputToggleUI() {
    const toggle = document.getElementById("multipleOutputToggle");
    if (!toggle) return;
    const enabled = isMultipleOutputEnabled();
    toggle.checked = enabled;
  }

  async function setMultipleOutputEnabled(enabled) {
    if (!state.speakerSettings || typeof state.speakerSettings !== "object") state.speakerSettings = {};
    const next = !!enabled;
    if (next) {
      const outputs = await enumerateAudioOutputs();
      if (getBluetoothOutputState(outputs).connected) {
        await enforceBluetoothOutputSafety(outputs, "multiple-output-enable-blocked");
        toast("Bluetoothイヤホン接続中は複数出力を有効にできません。イヤホン切断後に再度有効にしてください");
        return false;
      }
      if (state.speakerSettings.bluetoothOutputSafetyBlocked === true) {
        await enforceBluetoothOutputSafety(outputs, "multiple-output-enable-after-disconnect");
      }
    }
    if (next === isMultipleOutputEnabled()) {
      updateMultipleOutputToggleUI();
      return true;
    }
    const routingBlocked = state.speakerSettings.outputRoutingBlocked === true;
    if (routingBlocked && !audio.paused) pausePlaybackForOutputDeviceChange();
    if (!next) {
      resetTrackLoudnessNormalization();
      state.speakerSettings.multipleOutputEnabled = false;
      // 複数出力を終了したらOS既定のメイン出力を復帰させる。
      state.speakerSettings.mainEnabled = true;
      state.mainOutputDeviceId = "";
      syncExternalOutputSafety();
      saveState();
      // 複数出力OFFは、列挙できない端末でもOS既定出力へ戻す明示的な選択。
      // 既定出力への切り替えに失敗した場合は既存の遮断状態を維持する。
      const switched = await setMainOutputDevice("", { failClosed: false });
      await syncAdditionalOutputRuntimes();
      updateMultipleOutputToggleUI();
      renderAdditionalOutputSpeakers();
      if (!switched) return false;
      toast("複数出力をOFFにしました。デバイスの既定スピーカーだけを使用します");
      return true;
    }
    resetTrackLoudnessNormalization();
    state.speakerSettings.multipleOutputEnabled = true;
    // 登録済みの追加スピーカーが有効なら、メイン出力を重ねて鳴らさない。
    if (state.outputRoutes?.some(route => route && route.enabled !== false)) {
      state.speakerSettings.mainEnabled = false;
      applyMainOutputEnabled(false);
    }
    syncExternalOutputSafety();
    saveState();
    updateMultipleOutputToggleUI();
    if (routingBlocked && !state.mainOutputDeviceId) {
      const restored = await setMainOutputDevice("", { failClosed: false });
      if (!restored) {
        state.speakerSettings.multipleOutputEnabled = false;
        saveState();
        updateMultipleOutputToggleUI();
        renderAdditionalOutputSpeakers();
        toast("OS既定の音声出力へ切り替えできませんでした。複数出力はOFFのままです");
        return false;
      }
    }
    await syncAdditionalOutputRuntimes();
    if (state.speakerSettings.outputRoutingBlocked !== true && !audio.paused) await startOutputBridge();
    renderAdditionalOutputSpeakers();
    if (state.speakerSettings.outputRoutingBlocked === true) {
      toast("複数出力をONにしましたが、出力先が未確定のため音声出力は停止中です");
      return false;
    }
    toast("複数出力をONにしました");
    return true;
  }

  function hasAdditionalOutput(deviceId) {
    const normalized = deviceId || "default";
    return getUnifiedSpeakerEntries().some(entry =>
      !entry.selected && (entry.deviceId || "default") === normalized
    );
  }

  function disposeAdditionalOutputRuntime(runtime) {
    if (!runtime) return;
    try { speakerBusNode?.disconnect(runtime.splitter); } catch (e) {}
    releaseTruePeakLimiterNode(runtime.truePeakLimiterNode);
    for (const node of [runtime.splitter, runtime.leftGain, runtime.rightGain, runtime.merger, runtime.limiterNode, runtime.truePeakLimiterNode, runtime.delayNode]) {
      try { node?.disconnect(); } catch (e) {}
    }
    runtime.connected = false;
    try { runtime.audio.pause(); } catch (e) {}
    try { runtime.audio.srcObject = null; } catch (e) {}
    try { runtime.audio.remove(); } catch (e) {}
  }

  function disconnectAdditionalOutputRuntime(deviceId) {
    const runtime = additionalOutputRuntimes.get(deviceId);
    if (!runtime) return;
    if (runtime.connected) {
      try { speakerBusNode?.disconnect(runtime.splitter); } catch (e) {}
      runtime.connected = false;
    }
    try { runtime.audio.pause(); } catch (e) {}
  }

  async function toggleAdditionalOutputSpeaker(index) {
    const deviceChangeSequenceAtStart = outputDeviceChangeSequence;
    const route = state.outputRoutes[index];
    if (!route) return;

    route.enabled = route.enabled === false;
    saveState();
    if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
        !isMultipleOutputEnabled() ||
        state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
      renderAdditionalOutputSpeakers();
      toast("設定は保存しました。実際の出力には複数出力をONにしてください");
      return;
    }

    await runOutputTransition(async () => {
      if (route.enabled) {
        await updateDisconnectedOutputDeviceIds();
        if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
            outputDeviceChangeSequence !== deviceChangeSequenceAtStart ||
            !isMultipleOutputEnabled() ||
            state.speakerSettings?.outputRoutingBlocked === true ||
            state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
          stopAllAdditionalOutputRuntimes();
          return;
        }
        if (disconnectedOutputDeviceIds.has(route.deviceId)) {
          route.enabled = false;
          saveState();
          toast("このスピーカーは現在接続されていません");
          return;
        }
        const runtime = additionalOutputRuntimes.get(route.deviceId);
        if (runtime) {
          if (!runtime.connected) {
            try {
              speakerBusNode.connect(runtime.splitter);
              runtime.connected = true;
            } catch (e) {}
          }
          try {
            await runtime.audio.play();
            if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
                outputDeviceChangeSequence !== deviceChangeSequenceAtStart ||
                state.speakerSettings?.outputRoutingBlocked === true ||
                state.speakerSettings?.bluetoothOutputSafetyBlocked === true ||
                !isMultipleOutputEnabled()) {
              stopAllAdditionalOutputRuntimes();
              return;
            }
            runtime.playError = null;
          } catch (e) {
            runtime.playError = e?.name || "PlaybackError";
            toast("追加スピーカーの再生を開始できませんでした");
          }
        } else {
          await createAdditionalOutputRuntime(route);
        }
      } else {
        disconnectAdditionalOutputRuntime(route.deviceId);
      }
    });

    applyPairedSpeakerRouting();
    renderAdditionalOutputSpeakers();
    renderOutputDevicePicker();
  }

  function removeAdditionalOutputSpeaker(index) {
    const route = state.outputRoutes[index];
    if (!route) return;

    const runtime = additionalOutputRuntimes.get(route.deviceId);
    if (runtime) {
      disposeAdditionalOutputRuntime(runtime);
      additionalOutputRuntimes.delete(route.deviceId);
    }

    state.outputRoutes.splice(index, 1);
    applyPairedSpeakerRouting();
    saveState();
    renderAdditionalOutputSpeakers();
    renderOutputDevicePicker();
  }

  function updateAdditionalOutputVolume(index, side, value) {
    const route = state.outputRoutes[index];
    if (!route) return;
    const key = side === "left" ? "left" : "right";
    const n = Math.max(0, Math.min(2, Number(value)));
    route[key] = Number.isFinite(n) ? n : 1;

    const runtime = additionalOutputRuntimes.get(route.deviceId);
    if (runtime) {
      const gain = side === "left" ? runtime.leftGain : runtime.rightGain;
      gain.gain.setTargetAtTime(route[key], audioCtx?.currentTime || 0, 0.045);
    }
    saveState();
  }

  function setAdditionalOutputDelay(index, value) {
    const route = state.outputRoutes[index];
    if (!route) return;
    const delayMs = clampSpeakerDelay(value);
    route.delayMs = delayMs;

    const runtime = additionalOutputRuntimes.get(route.deviceId);
    saveState();
    applyPairedSpeakerRouting();
    applyAllSpeakerDelayNodes();
    renderAdditionalOutputSpeakers();
  }

  async function createAdditionalOutputRuntime(route) {
    const deviceChangeSequenceAtStart = outputDeviceChangeSequence;
    if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence || !isMultipleOutputEnabled() ||
        state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true) return null;
    if (!audioCtx || !analyser || !route?.deviceId) return null;
    if (additionalOutputRuntimes.has(route.deviceId)) return additionalOutputRuntimes.get(route.deviceId);
    if (!("setSinkId" in HTMLMediaElement.prototype) || !audioCtx.createMediaStreamDestination) return null;

    const destination = audioCtx.createMediaStreamDestination();
    const splitter = audioCtx.createChannelSplitter(2);
    const leftGain = audioCtx.createGain();
    const rightGain = audioCtx.createGain();
    const merger = audioCtx.createChannelMerger(2);
    const routeLimiterNode = audioCtx.createDynamicsCompressor();
    applyClippingProtectionStrengthToNode(routeLimiterNode);
    const routeTruePeakLimiterNode = createTruePeakLimiterNode(audioCtx);
    await waitForTruePeakLimiterWorklets(audioCtx);
    if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
        outputDeviceChangeSequence !== deviceChangeSequenceAtStart ||
        !isMultipleOutputEnabled() ||
        state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
      releaseTruePeakLimiterNode(routeTruePeakLimiterNode);
      for (const node of [splitter, leftGain, rightGain, merger, routeLimiterNode, routeTruePeakLimiterNode]) {
        try { node?.disconnect(); } catch (error) {}
      }
      return null;
    }
    const delayNode = audioCtx.createDelay(1.5);
    const media = document.createElement("audio");

    leftGain.gain.value = Number.isFinite(Number(route.left)) ? Number(route.left) : 1;
    rightGain.gain.value = Number.isFinite(Number(route.right)) ? Number(route.right) : 1;
    media.autoplay = false;
    media.controls = false;
    media.playsInline = true;
    media.setAttribute("aria-hidden", "true");
    media.style.display = "none";
    media.srcObject = destination.stream;
    delayNode.delayTime.value = Math.min(1.5, getEffectiveSpeakerDelay(route.delayMs) / 1000);

    const runtime = {
      audio: media,
      destination,
      splitter,
      leftGain,
      rightGain,
      merger,
      limiterNode: routeLimiterNode,
      truePeakLimiterNode: routeTruePeakLimiterNode,
      delayNode,
      connected: false,
      playError: null
    };
    if (!isMultipleOutputEnabled() ||
        state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
      disposeAdditionalOutputRuntime(runtime);
      return null;
    }
    splitter.connect(leftGain, 0, 0);
    splitter.connect(rightGain, 1, 0);
    applyPairedSpeakerRouting();
    leftGain.connect(merger, 0, 0);
    rightGain.connect(merger, 0, 1);
    // メイン出力と同じピーク圧縮を追加出力にも適用し、遅延補正の前段に置く。
    applyAdditionalOutputRouteGraph(runtime, route.delayMs);

    media.volume = 1;
    media.muted = false;
    document.body.appendChild(media);

    try {
      await setOutputSinkId(media, route.deviceId, "additional-route-media-element");
    } catch (e) {
      disposeAdditionalOutputRuntime(runtime);
      return null;
    }

    if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
        outputDeviceChangeSequence !== deviceChangeSequenceAtStart ||
        !isMultipleOutputEnabled() ||
        state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
      disposeAdditionalOutputRuntime(runtime);
      return null;
    }

    try {
      speakerBusNode.connect(splitter);
      runtime.connected = true;
    } catch (error) {
      disposeAdditionalOutputRuntime(runtime);
      return null;
    }
    additionalOutputRuntimes.set(route.deviceId, runtime);
    applyPairedSpeakerRouting();
    if (route.enabled !== false && !audio.paused) {
      if (!isMultipleOutputEnabled() ||
          state.speakerSettings?.outputRoutingBlocked === true ||
          state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
        additionalOutputRuntimes.delete(route.deviceId);
        disposeAdditionalOutputRuntime(runtime);
        return null;
      }
      try {
        await media.play();
        if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
        outputDeviceChangeSequence !== deviceChangeSequenceAtStart ||
            state.speakerSettings?.outputRoutingBlocked === true ||
            state.speakerSettings?.bluetoothOutputSafetyBlocked === true ||
            !isMultipleOutputEnabled()) {
          additionalOutputRuntimes.delete(route.deviceId);
          disposeAdditionalOutputRuntime(runtime);
          return null;
        }
        runtime.playError = null;
      } catch (e) {
        runtime.playError = e?.name || "PlaybackError";
      }
    } else if (route.enabled === false) {
      disconnectAdditionalOutputRuntime(route.deviceId);
    }
    return runtime;
  }

  async function rebindStoredOutputRoutes(outputs = null) {
    const devices = outputs || await enumerateAudioOutputs();
    const physical = devices.filter(device =>
      device?.kind === "audiooutput" && device.deviceId && device.deviceId !== "default"
    );
    const used = new Set();

    const findMatch = (saved, excludeId = "") => {
      const exact = physical.find(device =>
        device.deviceId === saved?.deviceId && device.deviceId !== excludeId
      );
      if (exact) return exact;
      if (saved?.groupId) {
        const groupMatches = physical.filter(device =>
          device.groupId && device.groupId === saved.groupId && device.deviceId !== excludeId
        );
        if (groupMatches.length === 1) return groupMatches[0];
      }
      const label = String(saved?.label || "").trim();
      if (label) {
        const labelMatches = physical.filter(device =>
          String(device.label || "").trim() === label &&
          device.deviceId !== excludeId &&
          !used.has(device.deviceId)
        );
        if (labelMatches.length === 1) return labelMatches[0];
      }
      return null;
    };

    for (const route of state.outputRoutes) {
      if (!route?.deviceId) continue;
      const match = findMatch(route, route.deviceId);
      if (!match || match.deviceId === route.deviceId) {
        if (match) used.add(match.deviceId);
        continue;
      }
      const oldId = route.deviceId;
      const oldRuntime = additionalOutputRuntimes.get(oldId);
      if (oldRuntime) {
        disposeAdditionalOutputRuntime(oldRuntime);
        additionalOutputRuntimes.delete(oldId);
      }
      route.deviceId = match.deviceId;
      route.label = match.label || route.label;
      route.groupId = match.groupId || route.groupId || "";
      used.add(match.deviceId);
    }

    const mainId = state.mainOutputDeviceId || "";
    if (mainId) {
      const mainSaved = {
        deviceId: mainId,
        label: state.speakerSettings?.mainOutputLabel || "",
        groupId: state.speakerSettings?.mainOutputGroupId || ""
      };
      const match = findMatch(mainSaved, mainId);
      if (match && match.deviceId !== mainId) {
        state.mainOutputDeviceId = match.deviceId;
        if (!state.speakerSettings || typeof state.speakerSettings !== "object") state.speakerSettings = {};
        state.speakerSettings.mainOutputLabel = match.label || mainSaved.label;
        state.speakerSettings.mainOutputGroupId = match.groupId || mainSaved.groupId || "";
      }
    }
    const resolvedMainId = state.mainOutputDeviceId || "default";
    const resolvedMainDevice = resolvedMainId === "default" ? getDefaultPhysicalOutput(devices) : physical.find(device => device.deviceId === resolvedMainId);
    for (const route of state.outputRoutes) {
      if (route?.deviceId && (route.deviceId === resolvedMainId || (resolvedMainDevice && areSameOutputDevice(route, resolvedMainDevice)))) {
        route.enabled = false;
      }
    }
    saveState();
  }

  async function updateDisconnectedOutputDeviceIds() {
    if (!navigator.mediaDevices?.enumerateDevices) return;

    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const outputs = new Set(
        devices
          .filter(device => device.kind === "audiooutput" && device.deviceId)
          .map(device => device.deviceId)
      );

      const next = new Set();
      for (const route of state.outputRoutes) {
        if (route?.deviceId && !outputs.has(route.deviceId)) {
          next.add(route.deviceId);
        }
      }

      const mainId = getMainOutputIdentity();
      if (mainId !== "default" && !outputs.has(mainId)) {
        next.add(mainId);
      }

      disconnectedOutputDeviceIds = next;
    } catch (e) {}
  }

  async function syncAdditionalOutputRuntimes() {
    const syncDeviceChangeSequence = outputDeviceChangeSequence;
    if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence) return;
    if (!audioCtx || !analyser) return;
    if (!isMultipleOutputEnabled() ||
        state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
      stopAllAdditionalOutputRuntimes();
      return;
    }
    const currentOutputs = await enumerateAudioOutputs();
    if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
          outputDeviceChangeSequence !== syncDeviceChangeSequence ||
        !isMultipleOutputEnabled() ||
        state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
      stopAllAdditionalOutputRuntimes();
      return;
    }
    let disabledMainAliases = false;
    for (const route of state.outputRoutes) {
      if (route?.deviceId && route.enabled !== false && isCurrentMainOutputDevice(route, currentOutputs)) {
        route.enabled = false;
        disabledMainAliases = true;
      }
    }
    if (disabledMainAliases) saveState();
    const validIds = new Set(state.outputRoutes.map(route => route.deviceId).filter(Boolean));

    for (const [deviceId, runtime] of additionalOutputRuntimes) {
      if (!validIds.has(deviceId)) {
        disposeAdditionalOutputRuntime(runtime);
        additionalOutputRuntimes.delete(deviceId);
      }
    }

    applyPairedSpeakerRouting();
    // 登録情報は残しても、現在接続されていない機器には音声経路を作らない。
    // 再接続時は devicechange / 再同期後に通常どおり復帰させる。
    await updateDisconnectedOutputDeviceIds();
    if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
          outputDeviceChangeSequence !== syncDeviceChangeSequence ||
        !isMultipleOutputEnabled() ||
        state.speakerSettings?.outputRoutingBlocked === true ||
        state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
      stopAllAdditionalOutputRuntimes();
      return;
    }
    for (const route of state.outputRoutes) {
      if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
          outputDeviceChangeSequence !== syncDeviceChangeSequence ||
          !isMultipleOutputEnabled() ||
          state.speakerSettings?.outputRoutingBlocked === true ||
          state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
        stopAllAdditionalOutputRuntimes();
        return;
      }
      if (route.enabled === false || disconnectedOutputDeviceIds.has(route.deviceId)) {
        disconnectAdditionalOutputRuntime(route.deviceId);
        continue;
      }
      await createAdditionalOutputRuntime(route);
      if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
          outputDeviceChangeSequence !== syncDeviceChangeSequence ||
          !isMultipleOutputEnabled() ||
          state.speakerSettings?.outputRoutingBlocked === true ||
          state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
        stopAllAdditionalOutputRuntimes();
        return;
      }
    }
    applyAllSpeakerDelayNodes();
  }

  async function startOutputBridge() {
    const bridgeDeviceChangeSequence = outputDeviceChangeSequence;
    if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence) return;
    if (state.speakerSettings?.outputRoutingBlocked === true || state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
      if (outputBridgeAudio) {
        outputBridgeAudio.volume = 0;
        try { outputBridgeAudio.pause(); } catch (e) {}
      }
      stopAllAdditionalOutputRuntimes();
      return;
    }
    if (mainOutputUsesDirectSink || mainOutputUsesNativeDestination ||
        state.speakerSettings?.mainEnabled === false) {
      if (outputBridgeAudio && !outputBridgeAudio.paused) {
        try { outputBridgeAudio.pause(); } catch (e) {}
      }
    } else {
      // Never let the source media element run unless the actual main output
      // bridge has entered playback. A rejected bridge.play() used to be ignored.
      await ensureMainOutputBridgeReady();
    }
    if (!isMultipleOutputEnabled()) {
      stopAllAdditionalOutputRuntimes();
      return;
    }
    let speakerStatusChanged = false;
    for (const [deviceId, runtime] of additionalOutputRuntimes.entries()) {
      if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
            outputDeviceChangeSequence !== bridgeDeviceChangeSequence ||
          !isMultipleOutputEnabled() ||
          state.speakerSettings?.outputRoutingBlocked === true ||
          state.speakerSettings?.bluetoothOutputSafetyBlocked === true) {
        stopAllAdditionalOutputRuntimes();
        return;
      }
      const route = state.outputRoutes.find(item => item.deviceId === deviceId);
      if (route?.enabled === false || !route) {
        disconnectAdditionalOutputRuntime(deviceId);
        continue;
      }
      try {
        if (!runtime.connected && speakerBusNode) {
          speakerBusNode.connect(runtime.splitter);
          runtime.connected = true;
        }
        if (runtime.audio.paused) await runtime.audio.play();
        if (outputDeviceChangeSequence !== lastProcessedOutputDeviceChangeSequence ||
            outputDeviceChangeSequence !== bridgeDeviceChangeSequence ||
            state.speakerSettings?.outputRoutingBlocked === true ||
            state.speakerSettings?.bluetoothOutputSafetyBlocked === true ||
            !isMultipleOutputEnabled()) {
          stopAllAdditionalOutputRuntimes();
          return;
        }
        if (runtime.playError) {
          runtime.playError = null;
          speakerStatusChanged = true;
        }
      } catch (e) {
        const nextError = e?.name || "PlaybackError";
        if (runtime.playError !== nextError) speakerStatusChanged = true;
        runtime.playError = nextError;
      }
    }
    if (speakerStatusChanged && typeof renderAdditionalOutputSpeakers === "function") renderAdditionalOutputSpeakers();
  }

  async function addAdditionalOutputSpeaker(device) {
    const deviceId = device?.deviceId || "";
    if (!deviceId) return false;
    const normalized = deviceId || "default";
    const mainId = getMainOutputIdentity();

    if (normalized === mainId || isCurrentMainOutputDevice(device, latestEnumeratedOutputDevices)) {
      toast("現在のメインスピーカーはすでに選択されています");
      return false;
    }
    if (hasAdditionalOutput(normalized)) {
      toast("そのスピーカーは追加済みです");
      return false;
    }

    const label = getOutputDeviceLabel(device, "追加スピーカー");

    const route = {
      deviceId,
      label,
      groupId: device?.groupId || "",
      left: 1,
      right: 1,
      delayMs: 0,
      enabled: true,
      leftChannel: "left",
      rightChannel: "right",
      addedAt: Date.now()
    };

    if (!state.speakerSettings || typeof state.speakerSettings !== "object") state.speakerSettings = {};
    if (!isMultipleOutputEnabled() || state.speakerSettings?.outputRoutingBlocked === true) {
      // 複数出力がOFFの間は登録だけ行い、現在の既定出力を不必要にミュートしない。
      state.outputRoutes.push(route);
      saveState();
      renderAdditionalOutputSpeakers();
      renderOutputDeviceAddPicker();
      closeOutputDeviceAddModal();
      toast("スピーカーを登録しました。音を出すには複数出力をONにしてください");
      return true;
    }

    const previousMainEnabled = state.speakerSettings.mainEnabled !== false;
    // 複数出力中に追加した場合は、追加スピーカーだけを出力対象にする。
    state.speakerSettings.mainEnabled = false;
    applyMainOutputEnabled(false);

    // 接続に成功してから登録する。失敗した機器を「登録スピーカー」として保存しない。
    let runtime = null;
    try {
      runtime = await createAdditionalOutputRuntime(route);
    } catch (error) {
      runtime = null;
    }
    if (!runtime) {
      state.speakerSettings.mainEnabled = previousMainEnabled;
      applyMainOutputEnabled(previousMainEnabled);
      toast("スピーカーを追加できませんでした");
      return false;
    }
    state.outputRoutes.push(route);
    saveState();
    renderAdditionalOutputSpeakers();
    await startOutputBridge();
    renderOutputDeviceAddPicker();
    closeOutputDeviceAddModal();
    toast("スピーカーを追加しました");
    return true;
  }

  function outputDeviceIsDefaultPhysical(device, outputs) {
    return isDefaultOutputDevice(device, outputs);
  }

  function getOutputDevicePriority(device) {
    if (device?.kind !== "audiooutput") return 1;
    const label = String(device?.label || "").toLowerCase();
    const externalPattern = /(hdmi|displayport|headphone|headset|earphone|bluetooth|usb|wireless|ヘッドホン|ヘッドセット|イヤホン|無線)/i;
    return externalPattern.test(label) ? 0 : 1;
  }

  function canRecoverDefaultOutputRoute(options = {}) {
    const defaultPhysicalOutput = options.defaultPhysicalOutput;
    return options.defaultChanged === true &&
      !options.disconnectedSelectedMainOutputId &&
      options.unresolvedDefaultDeviceChange !== true &&
      !options.selectedMainOutputIdBeforeChange &&
      options.multipleOutputEnabled !== true &&
      (!options.wasBlockedBeforeChange || options.audioContextDefaultSinkConfirmed === true) &&
      !!defaultPhysicalOutput?.deviceId &&
      defaultPhysicalOutput.deviceId !== "default" &&
      getOutputDevicePriority(defaultPhysicalOutput) === 0;
  }

  async function renderOutputDevicePicker() {
    if (!el.outputDeviceList || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const outputs = await ensureOutputDeviceAccess();
      const mainId = getMainOutputIdentity();

      el.outputDeviceList.innerHTML = "";

      const physicalOutputs = outputs
        .filter(d => d.deviceId && d.deviceId !== "default")
        .sort((a, b) => {
          const priorityDiff = getOutputDevicePriority(a) - getOutputDevicePriority(b);
          if (priorityDiff !== 0) return priorityDiff;
          return String(a.label || "").localeCompare(String(b.label || ""), "ja");
        });
      const defaultPhysical = getDefaultPhysicalOutput(outputs);
      const list = [
        { deviceId: "", label: getDefaultOutputLabel(outputs) },
        ...physicalOutputs.filter(device => !isDefaultOutputDevice(device, outputs))
      ];

      const seen = new Set();
      for (const device of list) {
        const key = device.deviceId || "default";
        if (seen.has(key)) continue;
        seen.add(key);

        const item = document.createElement("div");
        item.className = "outputDeviceItem";

        const info = document.createElement("div");
        info.className = "outputDeviceItemInfo";

        const name = document.createElement("strong");
        appendSpeakerNameContent(name, getOutputDeviceLabel(device, "音声出力デバイス"), false);

        const stateText = document.createElement("small");
        const isMain = state.speakerSettings?.outputRoutingBlocked !== true && (
          key === mainId || (
            key === "default" &&
            defaultPhysical &&
            mainId === defaultPhysical.deviceId
          )
        );
        stateText.textContent = isMain ? "現在使用中" : "";

        info.append(name, stateText);

        const actions = document.createElement("div");
        actions.className = "outputDeviceItemActions";

        const mainBtn = document.createElement("button");
        mainBtn.className = "btn small";
        mainBtn.type = "button";
        mainBtn.textContent = isMain
          ? "使用中"
          : (!isMultipleOutputEnabled() && device.deviceId ? "複数出力ONで使用" : "使用する");
        mainBtn.disabled = isMain || (!isMultipleOutputEnabled() && !!device.deviceId);
        mainBtn.addEventListener("click", async () => {
          await setMainOutputDevice(device.deviceId || "");
          closeOutputDeviceModal();
        });

        actions.append(mainBtn);
        item.append(info, actions);
        el.outputDeviceList.appendChild(item);
      }

      if (state.mainOutputDeviceId &&
          !outputs.some(device => device.deviceId === state.mainOutputDeviceId) &&
          typeof navigator.mediaDevices?.selectAudioOutput === "function") {
        const recoveryWrap = document.createElement("div");
        recoveryWrap.className = "outputDeviceRecovery";

        const recoveryMessage = document.createElement("div");
        recoveryMessage.className = "outputDeviceRecoveryMessage";
        recoveryMessage.textContent =
          "保存していたスピーカーが現在の出力機器IDと一致しません。再選択すると新しい機器IDで保存し直します。";

        const recoveryButton = document.createElement("button");
        recoveryButton.className = "btn small";
        recoveryButton.type = "button";
        recoveryButton.textContent = "保存済みスピーカーを再選択";
        recoveryButton.addEventListener("click", async () => {
          const device = await requestOutputDevicePermission();
          if (!device?.deviceId) return;
          await setMainOutputDevice(device.deviceId);
          await renderOutputDevicePicker();
        });

        recoveryWrap.append(recoveryMessage, recoveryButton);
        el.outputDeviceList.appendChild(recoveryWrap);
      }

      if (!physicalOutputs.length && typeof navigator.mediaDevices?.selectAudioOutput === "function") {
        const discoverWrap = document.createElement("div");
        discoverWrap.className = "outputDeviceRecovery";

        const discoverMessage = document.createElement("div");
        discoverMessage.className = "outputDeviceRecoveryMessage";
        discoverMessage.textContent =
          "非デフォルトの出力機器は、ブラウザの許可後に一覧へ表示されます。";

        const discoverButton = document.createElement("button");
        discoverButton.className = "btn small";
        discoverButton.type = "button";
        discoverButton.textContent = "接続中の出力機器を読み込む";
        discoverButton.addEventListener("click", async () => {
          try {
            const device = await navigator.mediaDevices.selectAudioOutput();
            if (!device?.deviceId) return;
            await setMainOutputDevice(device.deviceId);
            await renderOutputDevicePicker();
          } catch (e) {
            if (e?.name === "NotAllowedError") {
              toast("ブラウザで出力機器を選ぶ許可がありません。許可操作を行ってから、もう一度機器を選んでください。");
            } else if (e?.name === "NotFoundError") {
              toast("接続中の出力機器が見つかりません。機器を接続してから一覧を再読み込みしてください。");
            } else if (e?.name === "InvalidStateError") {
              toast("このボタンからもう一度実行してください");
            } else {
              toast("出力機器の読み込みに失敗しました");
            }
          }
        });

        discoverWrap.append(discoverMessage, discoverButton);
        el.outputDeviceList.appendChild(discoverWrap);
      }
    } catch (e) {
      el.outputDeviceList.textContent = "出力機器一覧を取得できませんでした。ブラウザの機器選択許可を確認し、再読み込みしてください。";
    }
  }

  async function requestOutputDevicePermission(deviceId = "") {
    if (typeof navigator.mediaDevices?.selectAudioOutput === "function") {
      try {
        const options = deviceId ? { deviceId } : undefined;
        const selected = await navigator.mediaDevices.selectAudioOutput(options);
        if (selected?.deviceId) {
          recentlyGrantedOutputDevice = selected;
          recentlyGrantedOutputDeviceUntil = Date.now() + 5000;
        }
        if (selected?.deviceId && el.outputDevicePermissionStatus) {
          el.outputDevicePermissionStatus.textContent =
            "機器選択の状態: 許可済み（選択した出力機器）";
        }
        return selected?.deviceId ? selected : null;
      } catch (e) {
        if (el.outputDevicePermissionStatus) {
          if (e?.name === "NotAllowedError") {
            el.outputDevicePermissionStatus.textContent =
              "機器選択の状態: 未許可またはブラウザでブロックされています";
          } else if (e?.name === "NotFoundError") {
            el.outputDevicePermissionStatus.textContent =
              "機器選択の状態: 利用できる出力機器がありません";
          } else {
            el.outputDevicePermissionStatus.textContent =
              "機器選択の状態: 選択を完了できませんでした";
          }
        }
        if (e?.name === "NotAllowedError") {
          toast("ブラウザで出力機器を選ぶ許可がありません。許可操作を行ってから、もう一度機器を選んでください。");
        } else if (e?.name === "NotFoundError") {
          toast("接続中の出力機器が見つかりません。機器を接続してから一覧を再読み込みしてください。");
        } else if (e?.name === "InvalidStateError") {
          toast("機器の選択を完了できませんでした。許可ボタンからもう一度操作してください。");
        } else {
          toast("出力機器の選択に失敗しました");
        }
        return null;
      }
    }

    // ChromeではselectAudioOutput()が使えないため、
    // マイク許可で出力機器の列挙・setSinkId()に必要な許可を取得する。
    if (
      typeof navigator.mediaDevices?.getUserMedia !== "function" ||
      typeof navigator.mediaDevices?.enumerateDevices !== "function"
    ) {
      toast("このブラウザでは出力機器一覧の取得に対応していません。ブラウザの対応状況を確認してください。");
      return null;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(track => track.stop());

      const outputs = await navigator.mediaDevices.enumerateDevices();
      const audioOutputs = outputs.filter(
        device => device.kind === "audiooutput" && device.deviceId
      );

      if (deviceId) {
        const selected = audioOutputs.find(device => device.deviceId === deviceId);
        if (selected) {
          recentlyGrantedOutputDevice = selected;
          recentlyGrantedOutputDeviceUntil = Date.now() + 5000;
          if (el.outputDevicePermissionStatus) {
            el.outputDevicePermissionStatus.textContent =
              "機器選択の状態: 許可済み（選択可能な出力機器を取得しました）";
          }
          return selected;
        }
      }

      const fallback = audioOutputs.find(device => device.deviceId !== "default") ||
        audioOutputs.find(device => device.deviceId === "default");
      if (fallback) {
        recentlyGrantedOutputDevice = fallback;
        recentlyGrantedOutputDeviceUntil = Date.now() + 5000;
        if (el.outputDevicePermissionStatus) {
          el.outputDevicePermissionStatus.textContent =
            "機器選択の状態: 許可済み（選択可能な出力機器を取得しました）";
        }
        return fallback;
      }

      if (el.outputDevicePermissionStatus) {
        el.outputDevicePermissionStatus.textContent =
          "機器選択の状態: 出力機器を取得できませんでした";
      }
      toast("接続中の出力機器が見つかりません。機器を接続してから一覧を再読み込みしてください。");
      return null;
    } catch (e) {
      if (el.outputDevicePermissionStatus) {
        if (e?.name === "NotAllowedError") {
          el.outputDevicePermissionStatus.textContent =
            "機器選択の状態: ブラウザの機器選択許可または必要なマイク許可を確認してください";
        } else {
          el.outputDevicePermissionStatus.textContent =
            "機器選択の状態: 出力機器を取得できませんでした";
        }
      }
      if (e?.name === "NotAllowedError") {
        toast("利用できる出力機器が表示されない場合は、ブラウザの出力機器選択許可を確認してください。");
      } else {
        toast("出力機器一覧を取得できませんでした。許可を確認してから一覧を再読み込みしてください。");
      }
      return null;
    }
  }
  async function selectOutputDeviceForMain(deviceId = "") {
    // すでに一覧へ取得できている出力機器は、そのままメインへ切り替える。
    // 未取得・未許可の機器だけ、ブラウザの出力機器選択を開く。
    if (deviceId) {
      const outputs = await enumerateAudioOutputs();
      const listedDevice = outputs.find(device => device.deviceId === deviceId);
      if (listedDevice?.deviceId) {
        return await setMainOutputDevice(listedDevice.deviceId);
      }
    }

    const requested = await requestOutputDevicePermission(deviceId);
    if (!requested?.deviceId) return false;
    return await setMainOutputDevice(requested.deviceId);
  }
  async function selectAndAddOutputDevice(deviceId = "") {
    if (deviceId) {
      const outputs = await enumerateAudioOutputs();
      const listedDevice = outputs.find(device => device.deviceId === deviceId);
      if (listedDevice?.deviceId) {
        const added = await addAdditionalOutputSpeaker(listedDevice);
        if (added) return true;
      }
    }

    const device = await requestOutputDevicePermission(deviceId);
    if (!device?.deviceId) return false;
    return await addAdditionalOutputSpeaker(device);
  }

  async function renderOutputDeviceAddPicker() {
    if (!el.outputDeviceAddList || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const outputs = await ensureOutputDeviceAccess();
      const mainId = getMainOutputIdentity();

      el.outputDeviceAddList.innerHTML = "";

      const physicalOutputs = outputs
        .filter(d => d.deviceId && d.deviceId !== "default" && !isCurrentMainOutputDevice(d, outputs))
        .sort((a, b) => {
          const priorityDiff = getOutputDevicePriority(a) - getOutputDevicePriority(b);
          if (priorityDiff !== 0) return priorityDiff;
          return String(a.label || "").localeCompare(String(b.label || ""), "ja");
        });
      const seen = new Set();

      for (const device of physicalOutputs) {
        const key = device.deviceId;
        if (seen.has(key)) continue;
        seen.add(key);

        const item = document.createElement("div");
        item.className = "outputDeviceItem";

        const info = document.createElement("div");
        info.className = "outputDeviceItemInfo";

        const name = document.createElement("strong");
        appendSpeakerNameContent(name, getOutputDeviceLabel(device, "音声出力デバイス"), false);

        const stateText = document.createElement("small");
        const isMain = key === mainId || (
          mainId === "default" && outputDeviceIsDefaultPhysical(device, outputs)
        );
        const isAdditional = hasAdditionalOutput(key);
        stateText.textContent = isMain ? "現在使用中" : (isAdditional ? "追加済み" : "");

        info.append(name, stateText);

        const actions = document.createElement("div");
        actions.className = "outputDeviceItemActions";

        const addBtn = document.createElement("button");
        addBtn.className = "btn small";
        addBtn.type = "button";
        addBtn.textContent = isMain ? "使用中" : (isAdditional ? "追加済み" : "追加");
        addBtn.disabled = isMain || isAdditional;
        addBtn.addEventListener("click", () => selectAndAddOutputDevice(device.deviceId || ""));

        actions.append(addBtn);
        item.append(info, actions);
        el.outputDeviceAddList.appendChild(item);
      }

      if (!physicalOutputs.length) {
        const emptyMessage = document.createElement("div");
        emptyMessage.style.color = "var(--muted)";
        emptyMessage.style.fontSize = ".82rem";
        emptyMessage.textContent =
          "接続中の出力機器が一覧にありません。「ブラウザの機器選択を許可」を押し、許可画面で機器を選んでから「接続中の機器を再読み込み」を押してください。";
        el.outputDeviceAddList.appendChild(emptyMessage);
      }
    } catch (e) {
      el.outputDeviceAddList.textContent = "出力機器一覧を取得できませんでした。ブラウザの機器選択許可を確認し、再読み込みしてください。";
    }
  }

  function openOutputDeviceModal() {
    if (!el.outputDeviceModal) return;
    moveOutputDeviceModalsToBody();
    ensureGraph();
    el.outputDeviceModal.hidden = false;
    document.body.classList.add("output-device-modal-open");
    renderOutputDevicePicker();
  }

  function openOutputDeviceAddModal() {
    if (!el.outputDeviceAddModal) return;
    if (el.outputDeviceModal) el.outputDeviceModal.hidden = true;
    moveOutputDeviceModalsToBody();
    ensureGraph();
    el.outputDeviceAddModal.hidden = false;
    document.body.classList.add("output-device-modal-open");
    renderOutputDeviceAddPicker();
  }

  async function chooseMainOutputDevice() {
    openOutputDeviceModal();
  }

  const multipleOutputToggle = document.getElementById("multipleOutputToggle");
  if (multipleOutputToggle) {
    multipleOutputToggle.addEventListener("change", () => {
      setMultipleOutputEnabled(multipleOutputToggle.checked)
        .catch(error => {
        console.error("Music Player multiple-output setting failed:", error);
        toast("複数出力の設定を変更できませんでした");
        })
        .finally(updateMultipleOutputToggleUI);
    });
    updateMultipleOutputToggleUI();
  }

  if (el.btnOpenSpeakerAdd) el.btnOpenSpeakerAdd.addEventListener("click", openOutputDeviceAddModal);

  const requestOutputPermissionFromUser = () => {
    // ブラウザ標準の出力機器選択UIは、ユーザー操作から直接呼び出す。
    void requestOutputDevicePermission().then(async device => {
      if (device?.deviceId) {
        await ensureOutputDeviceAccess();
        await renderOutputDevicePicker();
        await renderOutputDeviceAddPicker();
      }
      await updateOutputPermissionStatus();
    });
  };

  if (el.btnRequestOutputPermissionMain) {
    el.btnRequestOutputPermissionMain.addEventListener("click", requestOutputPermissionFromUser);
  }
  if (el.btnRequestOutputPermission) {
    el.btnRequestOutputPermission.addEventListener("click", requestOutputPermissionFromUser);
  }
  if (el.btnSelectOutputDirect) {
    el.btnSelectOutputDirect.addEventListener("click", async () => {
      const device = await requestOutputDevicePermission();
      if (!device?.deviceId) return;
      await setMainOutputDevice(device.deviceId);
      await renderOutputDevicePicker();
    });
  }
  if (el.btnAddOutputSpeaker) el.btnAddOutputSpeaker.addEventListener("click", openOutputDeviceAddModal);
  if (el.btnCloseOutputDeviceModal) el.btnCloseOutputDeviceModal.addEventListener("click", closeOutputDeviceModal);
  if (el.btnCloseOutputDeviceModalBottom) el.btnCloseOutputDeviceModalBottom.addEventListener("click", closeOutputDeviceModal);
  if (el.btnCloseOutputDeviceAddModal) el.btnCloseOutputDeviceAddModal.addEventListener("click", closeOutputDeviceAddModal);
  if (el.btnCloseOutputDeviceAddModalBottom) el.btnCloseOutputDeviceAddModalBottom.addEventListener("click", closeOutputDeviceAddModal);
  if (el.btnRefreshOutputAddList) el.btnRefreshOutputAddList.addEventListener("click", renderOutputDeviceAddPicker);
  if (el.btnDiscoverOutputSpeaker) {
    el.btnDiscoverOutputSpeaker.addEventListener("click", async () => {
      try {
        const device = await requestOutputDevicePermission();
        if (!device?.deviceId) return;

        await ensureOutputDeviceAccess();
        await renderOutputDevicePicker();
        await renderOutputDeviceAddPicker();
        await updateOutputPermissionStatus();

        if (device?.label) {
          toast(device.label + " の出力を許可しました");
        } else {
          toast("出力機器を取得しました");
        }
      } catch (e) {
        toast("出力機器の許可・取得に失敗しました");
        await updateOutputPermissionStatus();
      }
    });
  }

  function getDisconnectedSelectedMainOutputId(outputs, previouslyKnownDeviceIds, selectedDeviceId, hasBaseline) {
    const selectedId = String(selectedDeviceId || "");
    if (!hasBaseline || !selectedId || selectedId === "default" ||
        !previouslyKnownDeviceIds?.has?.(selectedId)) return "";
    const stillConnected = outputs.some(device =>
      device?.kind === "audiooutput" && device.deviceId === selectedId
    );
    return stillConnected ? "" : selectedId;
  }

  let lastSystemDefaultOutputDeviceId = null;
  let lastSystemDefaultOutputDevice = null;
  let lastSystemDefaultOutputIdentityUnresolved = false;
  let hasOutputDeviceBaseline = false;

  let outputDeviceChangeSequence = 0;
  let lastProcessedOutputDeviceChangeSequence = 0;
  let outputDeviceChangeQueue = Promise.resolve();
  let outputDeviceChangeOriginalBlocked = null;
  let lastOutputDeviceSnapshotSignature = "";
  let outputDeviceSnapshotCheckInFlight = false;

  function getOutputDeviceSnapshotSignature(outputs) {
    return JSON.stringify((outputs || [])
      .filter(device => device?.kind === "audiooutput")
      .map(device => ({
        id: String(device.deviceId || ""),
        group: String(device.groupId || ""),
        label: String(device.label || "")
      }))
      .sort((a, b) => (a.id + "|" + a.group + "|" + a.label).localeCompare(b.id + "|" + b.group + "|" + b.label)));
  }

  async function checkOutputDeviceSnapshot(reason = "poll") {
    if (document.visibilityState !== "visible" ||
        outputDeviceSnapshotCheckInFlight || !navigator.mediaDevices?.enumerateDevices) return;
    outputDeviceSnapshotCheckInFlight = true;
    const observedChangeSequence = outputDeviceChangeSequence;
    try {
      const outputs = await enumerateAudioOutputs();
      if (!latestOutputEnumerationSucceeded) return;
      const signature = getOutputDeviceSnapshotSignature(outputs);
      if (observedChangeSequence !== outputDeviceChangeSequence) {
        lastOutputDeviceSnapshotSignature = signature;
        return;
      }
      if (!lastOutputDeviceSnapshotSignature) {
        lastOutputDeviceSnapshotSignature = signature;
        return;
      }
      if (signature === lastOutputDeviceSnapshotSignature) return;
      lastOutputDeviceSnapshotSignature = signature;
      recordOutputRoutingDiagnostic("output-device-snapshot-changed", {
        detectionReason: String(reason).slice(0, 32),
        outputCount: outputs.filter(device => device?.kind === "audiooutput").length
      });
      if (navigator.mediaDevices?.dispatchEvent && typeof Event === "function") {
        navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
      }
    } catch (error) {
      recordOutputRoutingDiagnostic("output-device-snapshot-check-failed", {
        lastDeviceChangeErrorName: error?.name ? String(error.name).slice(0, 80) : "UnknownError"
      });
    } finally {
      outputDeviceSnapshotCheckInFlight = false;
    }
  }

  // 一部ブラウザーでは物理出力routeの変更時にdevicechangeが届かないため、
  // foreground中は全プラットフォームでaudiooutput一覧を照合してイベント欠落を補う。
  // hidden中のpollingはOSにより停止・大幅制限されるため、実イベント経路も併用する。
  setInterval(() => { void checkOutputDeviceSnapshot("poll"); }, 2000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void checkOutputDeviceSnapshot("visible");
  });
  window.addEventListener("focus", () => { void checkOutputDeviceSnapshot("focus"); });

  if (navigator.mediaDevices?.addEventListener) {
    navigator.mediaDevices.addEventListener("devicechange", () => {
      const sequence = ++outputDeviceChangeSequence;
      // MediaDevices.devicechangeは入力／出力の両方で発火するため、どちらの変更でも即時停止する。
      // OS既定出力の切替も含め、変更後にユーザーが再生ボタンを押すまで自動再開しない。
      pausePlaybackForOutputDeviceChange();
      recordOutputRoutingDiagnostic("playback-paused-devicechange-event", {
        playbackIntentAfterPause: false,
        pauseReason: "audio-device-change"
      });
      recordOutputRoutingDiagnostic("devicechange-event", {
        defaultSinkChangePending: window.__musicPlayerDefaultSinkChangePending === true,
        outputRoutingBlockedAtEvent: state.speakerSettings?.outputRoutingBlocked === true,
        documentVisibleAtEvent: document.visibilityState === "visible"
      });
      if (outputDeviceChangeOriginalBlocked === null) {
        outputDeviceChangeOriginalBlocked = state.speakerSettings?.outputRoutingBlocked === true;
      }
      const wasBlockedBeforeChange = outputDeviceChangeOriginalBlocked;
      const defaultSinkChangePending = window.__musicPlayerDefaultSinkChangePending === true;
      const selectedMainOutputIdBeforeChange = state.mainOutputDeviceId || "";
      const hadOutputDeviceBaseline = hasOutputDeviceBaseline;
      const previousDefaultIdentityUnresolved =
        !selectedMainOutputIdBeforeChange && (!hadOutputDeviceBaseline || lastSystemDefaultOutputIdentityUnresolved);
      // 初回baseline未確立／default device identity不明だけでは出力を遮断しない。
      // devicechangeの実結果を確認し、必要なmain routeだけ既定出力へ復帰させる。
      if (document.visibilityState !== "visible") {
        pendingOutputDeviceRefresh = true;
        recordOutputRoutingDiagnostic("devicechange-deferred-hidden", {
          pendingOutputDeviceRefresh: true
        });
        return;
      }

      // devicechangeは短時間に複数回発火するため直列化し、古い調査結果は適用しない。
      outputDeviceChangeQueue = outputDeviceChangeQueue.then(async () => {
        if (sequence !== outputDeviceChangeSequence) return;
        const outputs = await enumerateAudioOutputs();
        if (latestOutputEnumerationSucceeded) {
          lastOutputDeviceSnapshotSignature = getOutputDeviceSnapshotSignature(outputs);
        }
        if (sequence !== outputDeviceChangeSequence) return;
        recordOutputRoutingDiagnostic("devicechange-processing", {
          ...summarizeOutputEnumeration(outputs),
          permissionsPolicy: getSpeakerSelectionPolicyState(),
          audioContextSinkKind: getAudioSinkKind(audioCtx),
          bridgeSinkKind: getAudioSinkKind(outputBridgeAudio)
        });

        const disconnectedSelectedMainOutputId = getDisconnectedSelectedMainOutputId(
          outputs,
          knownPhysicalOutputDeviceIds,
          selectedMainOutputIdBeforeChange,
          hadOutputDeviceBaseline
        );
        await rebindStoredOutputRoutes(outputs);
        if (sequence !== outputDeviceChangeSequence) {
          // A superseded devicechange result is ignored; do not mute unrelated outputs.
          return;
        }

        const physicalOutputs = outputs.filter(device =>
          device?.kind === "audiooutput" && device.deviceId && device.deviceId !== "default"
        );
        const newlyConnectedOutput = hadOutputDeviceBaseline
          ? getNewlyConnectedOutputDevice(outputs, knownPhysicalOutputDeviceIds)
          : null;
        knownPhysicalOutputDeviceIds = new Set(physicalOutputs.map(device => device.deviceId));
        hasOutputDeviceBaseline = true;

        const defaultPhysical = getDefaultPhysicalOutput(outputs);
        const nextDefaultId = defaultPhysical?.deviceId || "";
        const defaultChanged = (lastSystemDefaultOutputDeviceId !== null &&
          nextDefaultId !== lastSystemDefaultOutputDeviceId) || defaultSinkChangePending;
        const nextDefaultIdentityUnresolved = isDefaultOutputIdentityUnresolved(outputs);
        const audioContextDefaultSinkConfirmed = defaultSinkChangePending &&
          !selectedMainOutputIdBeforeChange &&
          !isMultipleOutputEnabled() &&
          (audioCtx?.sinkId === "" || audioCtx?.sinkId === "default");
        const unresolvedDefaultDeviceChange = !selectedMainOutputIdBeforeChange &&
          (lastSystemDefaultOutputIdentityUnresolved || nextDefaultIdentityUnresolved) &&
          !audioContextDefaultSinkConfirmed;
        const canRecoverDefaultOutput = canRecoverDefaultOutputRoute({
          defaultChanged,
          disconnectedSelectedMainOutputId,
          unresolvedDefaultDeviceChange,
          selectedMainOutputIdBeforeChange,
          multipleOutputEnabled: isMultipleOutputEnabled(),
          wasBlockedBeforeChange,
          audioContextDefaultSinkConfirmed,
          defaultPhysicalOutput: defaultPhysical
        });
        recordOutputRoutingDiagnostic("recovery-decision", {
          defaultChanged,
          selectedOutputDisconnected: !!disconnectedSelectedMainOutputId,
          unresolvedDefaultDeviceChange,
          selectedMainOutputExplicitBeforeChange: !!selectedMainOutputIdBeforeChange,
          multipleOutputEnabled: isMultipleOutputEnabled(),
          wasBlockedBeforeChange,
          audioContextDefaultSinkConfirmed,
          defaultIdentityResolved: !!defaultPhysical,
          defaultLooksExternal: !!defaultPhysical && getOutputDevicePriority(defaultPhysical) === 0,
          canRecoverDefaultOutput
        });

        const bluetoothSafetyHandled = await enforceBluetoothOutputSafety(outputs, "devicechange");
        if (!bluetoothSafetyHandled && isMultipleOutputEnabled() &&
            (defaultChanged || newlyConnectedOutput)) {
          // A newly attached output takes exclusive priority even if an older explicit main sink was saved.
          const defaultAlias = outputs.find(device => device?.kind === "audiooutput" && device.deviceId === "default");
          const target = defaultChanged
            ? (defaultPhysical || newlyConnectedOutput || defaultAlias)
            : (newlyConnectedOutput || defaultPhysical || defaultAlias);
          if (target?.deviceId) {
            const switched = await switchToExclusiveOutputDevice(target, outputs);
            if (!switched) {
              if (newlyConnectedOutput) blockBluetoothOutputUntilDefaultConfirmed("devicechange-new-output-route-failed");
              else await switchToDefaultOutputExclusively();
            }
          } else {
            await switchToDefaultOutputExclusively();
          }
          window.__musicPlayerDefaultSinkChangePending = false;
        } else if (!bluetoothSafetyHandled && (disconnectedSelectedMainOutputId ||
            ((!selectedMainOutputIdBeforeChange) && (defaultChanged || defaultSinkChangePending)))) {
          await setMainOutputDevice("", { failClosed: false });
          window.__musicPlayerDefaultSinkChangePending = false;
        } else if (!bluetoothSafetyHandled && isMultipleOutputEnabled() && newlyConnectedOutput) {
          await switchToExclusiveOutputDevice(newlyConnectedOutput, outputs);
        }

        lastSystemDefaultOutputDeviceId = nextDefaultId;
        lastSystemDefaultOutputDevice = defaultPhysical;
        lastSystemDefaultOutputIdentityUnresolved = nextDefaultIdentityUnresolved;
        pendingOutputDeviceRefresh = false;
        await updateOutputDeviceName();
        if (sequence !== outputDeviceChangeSequence) return;
        await updateDisconnectedOutputDeviceIds();
        await renderOutputDevicePicker();
        await renderOutputDeviceAddPicker();
        await updateOutputPermissionStatus();
        if (sequence === outputDeviceChangeSequence) {
          lastProcessedOutputDeviceChangeSequence = sequence;
        }
        await syncAdditionalOutputRuntimes();
        if (sequence === outputDeviceChangeSequence) {
          restoreAppOutputAfterDeviceTransition();
          renderAdditionalOutputSpeakers();
          if (defaultSinkChangePending) window.__musicPlayerDefaultSinkChangePending = false;
          outputDeviceChangeOriginalBlocked = null;
          recordOutputRoutingDiagnostic("devicechange-processed", {
            outputRoutingBlockedAfterProcessing: state.speakerSettings?.outputRoutingBlocked === true,
            audioContextSinkKindAfterProcessing: getAudioSinkKind(audioCtx),
            bridgeSinkKindAfterProcessing: getAudioSinkKind(outputBridgeAudio)
          });
        }
      }).catch(error => {
        // Enumeration/event failures are diagnostic only; preserve default output.
        if (sequence === outputDeviceChangeSequence) {
          if (defaultSinkChangePending) window.__musicPlayerDefaultSinkChangePending = false;
          outputDeviceChangeOriginalBlocked = null;
        }
        recordOutputRoutingDiagnostic("devicechange-processing-failed", {
          lastDeviceChangeErrorName: error?.name ? String(error.name).slice(0, 80) : "UnknownError",
          outputRoutingBlockedAfterProcessing: state.speakerSettings?.outputRoutingBlocked === true
        });
        console.warn("Music Player output device change processing failed:", error);
      });
    });

  }

  window.__musicPlayerInitialOutputSafetyPromise = enumerateAudioOutputs().then(async outputs => {
    await enforceBluetoothOutputSafety(outputs, "startup");
    const physicalOutputs = outputs.filter(device =>
      device?.kind === "audiooutput" && device.deviceId && device.deviceId !== "default"
    );
    knownPhysicalOutputDeviceIds = new Set(physicalOutputs.map(device => device.deviceId));
    hasOutputDeviceBaseline = outputs.some(device => device?.kind === "audiooutput");
    if (/Android/i.test(navigator.userAgent || "")) lastOutputDeviceSnapshotSignature = getOutputDeviceSnapshotSignature(outputs);
    const defaultPhysical = getDefaultPhysicalOutput(outputs);
    lastSystemDefaultOutputDeviceId = defaultPhysical?.deviceId || "";
    lastSystemDefaultOutputDevice = defaultPhysical;
    lastSystemDefaultOutputIdentityUnresolved = isDefaultOutputIdentityUnresolved(outputs);
    syncExternalOutputSafety();
    updateOutputDeviceName();
    renderAdditionalOutputSpeakers();
  }).catch(error => {
    recordOutputRoutingDiagnostic("startup-output-safety-preflight-failed", {
      lastDeviceChangeErrorName: error?.name ? String(error.name).slice(0, 80) : "UnknownError"
    });
    console.warn("Music Player output device discovery failed:", error);
    return false;
  });

  updateOutputDeviceName();
  renderAdditionalOutputSpeakers();
  updateOutputPermissionStatus();

  function setClippingProtection(enabled) {
    state.clippingProtection = !!enabled;
    resetTrackLoudnessNormalization();
    saveState();

    // 音声グラフの実際の構成に合わせ、L/R合成後のメイン出力経路だけを切り替える。
    // finalMixGainNode -> speakerBusNode は追加スピーカーを含む共通経路なので変更しない。
    applyClippingProtectionStrengthToNode(limiterNode);
    if (audioCtx && channelMerger && outputSplitter && analyser && limiterNode && truePeakLimiterNode) {
      try {
        try { channelMerger.disconnect(limiterNode); } catch (e) {}
        try { disconnectTruePeakLimiterInput(channelMerger, truePeakLimiterNode); } catch (e) {}
        try { disconnectTruePeakLimiterInput(limiterNode, truePeakLimiterNode); } catch (e) {}
        try { channelMerger.disconnect(outputSplitter); } catch (e) {}
        try { channelMerger.disconnect(analyser); } catch (e) {}
        try { limiterNode.disconnect(outputSplitter); } catch (e) {}
        try { limiterNode.disconnect(analyser); } catch (e) {}
        // 旧経路が残っていた場合も、共通スピーカーバスへの誤接続を解消する。
        try { limiterNode.disconnect(speakerBusNode); } catch (e) {}
        try { finalMixGainNode?.disconnect(limiterNode); } catch (e) {}

        if (state.clippingProtection) {
          channelMerger.connect(limiterNode);
          connectTruePeakLimiterInput(limiterNode, truePeakLimiterNode);
        } else {
          connectTruePeakLimiterInput(channelMerger, truePeakLimiterNode);
        }
      } catch (e) {
        console.error("Music Player clipping protection routing failed:", e);
      }
    }
    for (const route of state.outputRoutes || []) {
      const runtime = additionalOutputRuntimes.get(route.deviceId);
      if (runtime) applyAdditionalOutputRouteGraph(runtime, route.delayMs);
    }
    if (el.btnClippingProtection) {
      el.btnClippingProtection.checked = !!state.clippingProtection;
    }
  }

  if (el.btnClippingProtection) {
    el.btnClippingProtection.checked = !!state.clippingProtection;
    el.btnClippingProtection.addEventListener("change", () => setClippingProtection(el.btnClippingProtection.checked));
  }

  function getOutputLatencyDiagnostics() {
    const audioContextErrorDiagnostics = window.__musicPlayerAudioContextErrorDiagnostics
      ? { ...window.__musicPlayerAudioContextErrorDiagnostics }
      : { count: 0, lastAtMs: null, lastErrorName: null, lastErrorMessage: null };
    const outputRoutingDiagnostics = window.__musicPlayerOutputRoutingDiagnostics
      ? { ...window.__musicPlayerOutputRoutingDiagnostics }
      : {
          deviceChangeEventCount: 0,
          deviceChangeProcessedCount: 0,
          enumerationCount: 0,
          setMainAttemptCount: 0
        };
    const outputRouteEnvironment = {
      audioContextSinkKind: getAudioSinkKind(audioCtx),
      bridgeSinkKind: getAudioSinkKind(outputBridgeAudio),
      permissionsPolicy: getSpeakerSelectionPolicyState()
    };
    const apiCapabilities = {
      audioContextSetSinkId: typeof AudioContext !== "undefined" && typeof AudioContext.prototype.setSinkId === "function",
      mediaElementSetSinkId: typeof HTMLMediaElement !== "undefined" && typeof HTMLMediaElement.prototype.setSinkId === "function",
      selectAudioOutput: typeof navigator.mediaDevices?.selectAudioOutput === "function",
      audioPlaybackStats: !!audioCtx && "playbackStats" in audioCtx,
      audioContextSinkChange: !!audioCtx && typeof audioCtx.addEventListener === "function",
      audioContextSinkChangeListenerInstalled: !!audioCtx?._musicPlayerSinkChangeListenerInstalled,
      audioContextErrorListener: !!audioCtx?._musicPlayerAudioContextErrorListenerInstalled
    };
    if (!audioCtx) return {
      available: false,
      apiCapabilities,
      audioContextErrorDiagnostics,
      outputRouteEnvironment,
      outputRoutingDiagnostics,
      outputLatencyStatus: "unavailable",
      outputTimestampStatus: "unavailable",
      audioPlaybackStats: { status: "unavailable" }
    };

    const readFiniteNumber = value => {
      if (value == null) return null;
      const numeric = Number(value);
      return Number.isFinite(numeric) ? numeric : null;
    };
    const toMs = value => value == null ? null : Math.round(value * 1000 * 10) / 10;
    const baseLatency = readFiniteNumber(audioCtx.baseLatency);
    const outputLatencySupported = "outputLatency" in audioCtx;
    const outputLatency = outputLatencySupported ? readFiniteNumber(audioCtx.outputLatency) : null;
    const outputLatencyStatus = !outputLatencySupported
      ? "unsupported"
      : outputLatency == null ? "unavailable" : "available";
    const manualDelay = readFiniteNumber(mainDelayNode?.delayTime?.value);
    const apiEstimatedLatencyMs = baseLatency == null || outputLatency == null
      ? null
      : Math.max(0, (baseLatency + outputLatency) * 1000);
    const estimatedTotalMs = apiEstimatedLatencyMs == null || manualDelay == null
      ? null
      : Math.max(0, apiEstimatedLatencyMs + manualDelay * 1000);

    const outputTimestampSupported = typeof audioCtx.getOutputTimestamp === "function";
    let timestamp = null;
    let outputTimestampReadError = false;
    if (outputTimestampSupported) {
      try {
        timestamp = audioCtx.getOutputTimestamp();
      } catch {
        outputTimestampReadError = true;
      }
    }
    const outputTimestampStatus = !outputTimestampSupported
      ? "unsupported"
      : timestamp ? "available" : outputTimestampReadError ? "error" : "unavailable";
    const contextGapMs = timestamp && Number.isFinite(Number(timestamp.contextTime)) && Number(timestamp.contextTime) >= 0
      ? (audioCtx.currentTime - Number(timestamp.contextTime)) * 1000
      : null;
    const performanceAgeMs = timestamp && Number.isFinite(Number(timestamp.performanceTime)) && Number(timestamp.performanceTime) > 0
      ? performance.now() - Number(timestamp.performanceTime)
      : null;

    let audioPlaybackStats = { status: apiCapabilities.audioPlaybackStats ? "unavailable" : "unsupported" };
    if (apiCapabilities.audioPlaybackStats) {
      try {
        const stats = audioCtx.playbackStats;
        if (stats) {
          const metric = value => readFiniteNumber(value);
          const secondsToMs = value => {
            const seconds = metric(value);
            return seconds == null ? null : toMs(seconds);
          };
          const metrics = {
            underrunEvents: metric(stats.underrunEvents),
            underrunDurationMs: secondsToMs(stats.underrunDuration),
            totalDurationMs: secondsToMs(stats.totalDuration),
            avgLatencyMs: secondsToMs(stats.averageLatency),
            minLatencyMs: secondsToMs(stats.minimumLatency),
            maxLatencyMs: secondsToMs(stats.maximumLatency)
          };
          const availableMetrics = Object.fromEntries(
            Object.entries(metrics).filter(([, value]) => value != null)
          );
          audioPlaybackStats = {
            status: Object.keys(availableMetrics).length ? "available" : "unavailable",
            ...availableMetrics
          };
        }
      } catch {
        audioPlaybackStats = { status: "error" };
      }
    }

    const diagnostics = {
      available: true,
      apiCapabilities,
      audioContextErrorDiagnostics,
      outputRouteEnvironment,
      outputRoutingDiagnostics,
      sampleRate: Number(audioCtx.sampleRate) || null,
      baseLatencyMs: toMs(baseLatency),
      outputLatencyMs: toMs(outputLatency),
      outputLatencyStatus,
      manualDelayMs: toMs(manualDelay),
      apiEstimatedLatencyMs: apiEstimatedLatencyMs == null ? null : Math.round(apiEstimatedLatencyMs * 10) / 10,
      estimatedTotalMs: estimatedTotalMs == null ? null : Math.round(estimatedTotalMs * 10) / 10,
      outputTimestampStatus,
      outputTimestampAvailable: !!timestamp,
      outputTimestampContextGapMs: contextGapMs == null ? null : Math.round(contextGapMs * 10) / 10,
      outputTimestampPerformanceAgeMs: performanceAgeMs == null ? null : Math.round(performanceAgeMs * 10) / 10,
      contextState: audioCtx.state,
      audioPlaybackStats,
      sinkChanges: window.__musicPlayerSinkChangeDiagnostics
        ? { ...window.__musicPlayerSinkChangeDiagnostics }
        : { requestCount: 0, successCount: 0, failureCount: 0, eventCount: 0, eventObserved: false },
      pcmQueue: window.__musicPlayerPcmQueueDiagnostics
        ? { ...window.__musicPlayerPcmQueueDiagnostics }
        : { active: false, availableFrames: null, capacityFrames: null, fillPercent: null, queuedMs: null, scheduledAheadMs: null, sampleRate: null },
      routeSyncMeasurements: {
        measuredAt: Number(state.speakerSettings?.lastMeasuredAt) || null,
        method: state.speakerSettings?.measurementMethod || null,
        scope: state.speakerSettings?.lastMeasurementScope || null,
        confidence: Number.isFinite(Number(state.speakerSettings?.lastMeasurementConfidence))
          ? Number(state.speakerSettings.lastMeasurementConfidence) : null,
        spreadMs: Number.isFinite(Number(state.speakerSettings?.lastMeasurementSpreadMs))
          ? Number(state.speakerSettings.lastMeasurementSpreadMs) : null,
        routes: Array.isArray(state.speakerSettings?.lastRouteMeasurements)
          ? state.speakerSettings.lastRouteMeasurements.map(item => ({ ...item }))
          : []
      },
      limiterReductionDb: Number.isFinite(Number(limiterNode?.reduction)) ? Math.round(Number(limiterNode.reduction) * 10) / 10 : null,
      pcmUnderrun: typeof window !== "undefined" && window.__musicPlayerPcmUnderrunDiagnostics
        ? { ...window.__musicPlayerPcmUnderrunDiagnostics }
        : { totalCount: 0, lastGapMs: null, lastFrame: null, lastAtMs: null },
      mainOutput: {
        route: mainOutputUsesDirectSink ? "AudioContext.setSinkId"
          : mainOutputUsesNativeDestination ? "AudioContext.destination"
          : outputBridgeAudio ? "MediaStreamDestination bridge" : "not-initialized",
        outputRoutingBlocked: state.speakerSettings?.outputRoutingBlocked === true,
        bluetoothOutputSafetyBlocked: state.speakerSettings?.bluetoothOutputSafetyBlocked === true,
        mainEnabled: state.speakerSettings?.mainEnabled !== false,
        directGain: Number.isFinite(Number(mainOutputDirectGainNode?.gain?.value))
          ? Number(mainOutputDirectGainNode.gain.value) : null,
        bridge: outputBridgeAudio ? {
          paused: !!outputBridgeAudio.paused,
          volume: Number.isFinite(Number(outputBridgeAudio.volume)) ? Number(outputBridgeAudio.volume) : null,
          readyState: Number(outputBridgeAudio.readyState) || 0,
          networkState: Number(outputBridgeAudio.networkState) || 0,
          errorCode: Number(outputBridgeAudio.error?.code) || null
        } : null
      },
      additionalOutputRoutes: (state.outputRoutes || []).map((route, index) => {
        const runtime = additionalOutputRuntimes.get(route.deviceId);
        const reduction = Number(runtime?.limiterNode?.reduction);
        return {
          index,
          enabled: route.enabled !== false,
          connected: runtime?.connected === true,
          playing: !!runtime && runtime.audio?.paused === false,
          delayMs: getEffectiveSpeakerDelay(route.delayMs),
          limiterReductionDb: Number.isFinite(reduction) ? Math.round(reduction * 10) / 10 : null,
          playError: runtime?.playError || null
        };
      })
    };
    window.__musicPlayerOutputLatencyDiagnostics = diagnostics;
    return diagnostics;
  }
  window.__musicPlayerGetOutputLatencyDiagnostics = getOutputLatencyDiagnostics;

  function updateMicMonitorLatencyUI() {
    if (!el.micMonitorLatencyText) return;
    if (!audioCtx) {
      el.micMonitorLatencyText.textContent = "出力遅延診断: AudioContext未初期化";
      return;
    }
    const diagnostics = getOutputLatencyDiagnostics();
    const estimated = diagnostics.estimatedTotalMs == null ? "--" : Math.round(diagnostics.estimatedTotalMs);
    const base = diagnostics.baseLatencyMs == null ? "--" : diagnostics.baseLatencyMs;
    const output = diagnostics.outputLatencyMs == null ? "--" : diagnostics.outputLatencyMs;
    const manual = diagnostics.manualDelayMs == null ? "--" : diagnostics.manualDelayMs;
    const sync = diagnostics.outputTimestampContextGapMs == null ? "--" : diagnostics.outputTimestampContextGapMs;
    el.micMonitorLatencyText.textContent =
      (state.micMonitor ? "マイクモニター推定: 約" + estimated + " ms" : "マイクモニターOFF") +
      " / 出力遅延: base " + base + " ms + output " + output + " ms" +
      " / 手動補正 " + manual + " ms / 出力同期差 " + sync + " ms";
  }

  function updateMicMonitorUI() {
    if (el.btnMicMonitor) {
      el.btnMicMonitor.checked = !!state.micMonitor;
    }
    if (el.micMonitorVolume) el.micMonitorVolume.value = currentMicMonitorVolumeTarget;
    if (el.micMonitorVolumeText) {
      el.micMonitorVolumeText.textContent = `${Math.round(currentMicMonitorVolumeTarget * 100)}%`;
    }
    updateMicMonitorLatencyUI();
  }

  function stopMicFeedbackMonitor() {
    if (micFeedbackTimer) {
      clearInterval(micFeedbackTimer);
      micFeedbackTimer = null;
    }
    micFeedbackHighSimilarityFrames = 0;
    micFeedbackStableFrames = 0;
    if (micFeedbackGainNode && audioCtx) {
      micFeedbackGainNode.gain.setTargetAtTime(1, audioCtx.currentTime, 0.15);
    }
    if (el.micFeedbackStatus) el.micFeedbackStatus.textContent = "";
  }

  function micFeedbackSimilarity() {
    if (!state.micFeedbackProtection ||
        !state.micMonitor ||
        !micFeedbackAnalyser ||
        !micReferenceAnalyser ||
        !micFeedbackData ||
        !micReferenceData) {
      return { similarity: 0, micEnergy: 0, referenceEnergy: 0 };
    }

    micFeedbackAnalyser.getByteFrequencyData(micFeedbackData);
    micReferenceAnalyser.getByteFrequencyData(micReferenceData);

    let dot = 0;
    let micEnergy = 0;
    let referenceEnergy = 0;
    let micPeak = 0;
    let micPeakBin = 0;

    for (let i = 1; i < micFeedbackData.length; i++) {
      const micValue = micFeedbackData[i] / 255;
      const referenceValue = micReferenceData[i] / 255;
      dot += micValue * referenceValue;
      micEnergy += micValue * micValue;
      referenceEnergy += referenceValue * referenceValue;

      if (micValue > micPeak) {
        micPeak = micValue;
        micPeakBin = i;
      }
    }

    if (micEnergy < 0.002 || referenceEnergy < 0.004) {
      return { similarity: 0, micEnergy, referenceEnergy };
    }

    const cosine = dot / Math.sqrt(micEnergy * referenceEnergy);
    const localReference = micReferenceData[Math.min(micPeakBin, micReferenceData.length - 1)] / 255;
    const peakSupport = localReference > 0.12 ? 1 : 0;

    return {
      similarity: peakSupport ? cosine : cosine * 0.75,
      micEnergy,
      referenceEnergy
    };
  }

  function updateMicFeedbackProtection() {
    if (!state.micFeedbackProtection || !state.micMonitor || !micFeedbackGainNode || !audioCtx) {
      if (micFeedbackGainNode && audioCtx) {
        micFeedbackGainNode.gain.setTargetAtTime(1, audioCtx.currentTime, 0.15);
      }
      micFeedbackHighSimilarityFrames = 0;
      micFeedbackStableFrames = 0;
      if (el.micFeedbackStatus) el.micFeedbackStatus.textContent = "";
      return;
    }

    const result = micFeedbackSimilarity();
    const similarity = result.similarity;

    let micPeak = 0;
    if (micFeedbackData?.length) {
      for (let i = 0; i < micFeedbackData.length; i++) {
        micPeak = Math.max(micPeak, (micFeedbackData[i] || 0) / 255);
      }
    }
    if (el.micClipStatus) {
      el.micClipStatus.textContent = micPeak >= 0.96
        ? "マイク入力が大きすぎます"
        : "";
    }
    const micEnergy = result.micEnergy;
    const referenceEnergy = result.referenceEnergy;
    const referenceDominance = referenceEnergy > 0
      ? Math.min(1, referenceEnergy / Math.max(0.0001, micEnergy))
      : 0;

    if (similarity >= 0.90) {
      micFeedbackHighSimilarityFrames += 1;
      micFeedbackStableFrames += 1;
    } else {
      micFeedbackHighSimilarityFrames = Math.max(0, micFeedbackHighSimilarityFrames - 1);
      micFeedbackStableFrames = Math.max(0, micFeedbackStableFrames - 1);
    }

    const isLikelyFeedback =
      micFeedbackHighSimilarityFrames >= 5 &&
      micFeedbackStableFrames >= 5 &&
      referenceDominance >= 0.90;

    // 声などのマイク成分が優勢なら全体を強くミュートせず、
    // スピーカー由来成分が優勢なときだけ強く抑制する。
    let targetGain = 1;
    let timeConstant = 0.20;

    if (isLikelyFeedback) {
      const voicePreserve = Math.max(0, Math.min(1, 1 - referenceDominance));
      const baseGain = 0.12 + voicePreserve * 0.48;
      const strength = Math.max(0, Math.min(1, Number(state.micFeedbackStrength) || 0));
      targetGain = 1 - (1 - baseGain) * strength;
      timeConstant = 0.035;
      if (el.micFeedbackStatus) el.micFeedbackStatus.textContent = "ハウリング抑制中";
    } else if (similarity >= 0.82 && referenceDominance >= 0.75) {
      const strength = Math.max(0, Math.min(1, Number(state.micFeedbackStrength) || 0));
      targetGain = 1 - (1 - 0.70) * strength;
      timeConstant = 0.09;
      if (el.micFeedbackStatus) el.micFeedbackStatus.textContent = "反響成分を抑制中";
    } else {
      if (el.micFeedbackStatus) el.micFeedbackStatus.textContent = "";
    }

    micFeedbackGainNode.gain.setTargetAtTime(targetGain, audioCtx.currentTime, timeConstant);
  }

  function startMicFeedbackMonitor() {
    stopMicFeedbackMonitor();
    if (!state.micFeedbackProtection) return;
    micFeedbackTimer = setInterval(updateMicFeedbackProtection, 50);
  }

  function updateMicFeedbackProtectionUI() {
    // ハウリング防止は常時ON。設定項目としての切り替えUIは表示しない。
    state.micFeedbackProtection = true;
    if (el.micFeedbackStatus) el.micFeedbackStatus.textContent = "";
  }

  async function setMicFeedbackProtectionEnabled(enabled) {
    const wasMonitoring = state.micMonitor;
    state.micFeedbackProtection = true;
    saveState();
    updateMicFeedbackProtectionUI();

    if (wasMonitoring) {
      await setMicMonitorEnabled(false);
      await setMicMonitorEnabled(true);
    }
  }

  function stopMicMonitor() {
    stopMicFeedbackMonitor();
    if (micSourceNode) {
      try { micSourceNode.disconnect(); } catch (e) {}
      micSourceNode = null;
    }
    if (micStream) {
      micStream.getTracks().forEach(track => {
        try { track.stop(); } catch (e) {}
      });
      micStream = null;
    }
  }

  function updateMicMonitorVolumeUI(value) {
    const n = Number(value);
    currentMicMonitorVolumeTarget = Math.max(0, Math.min(2, Number.isFinite(n) ? n : 1));
    state.micMonitorVolume = currentMicMonitorVolumeTarget;
    if (micGainNode) {
      micGainNode.gain.setTargetAtTime(
        currentMicMonitorVolumeTarget,
        audioCtx ? audioCtx.currentTime : 0,
        0.045
      );
    }
    updateMicMonitorUI();
    saveState();
  }

  async function setMicMonitorEnabled(enabled) {
    state.micMonitor = !!enabled;
    const requestId = ++micMonitorRequestId;
    updateMicMonitorUI();

    if (!state.micMonitor) {
      stopMicMonitor();
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      state.micMonitor = false;
      updateMicMonitorUI();
      toast("このブラウザではマイク入力を利用できません");
      return;
    }

    ensureGraph();
    if (audioCtx && audioCtx.state === "suspended") {
      try { await audioCtx.resume(); } catch {}
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: { ideal: "default" },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: { ideal: 2 },
          latency: { ideal: 0 }
        }
      });

      if (requestId !== micMonitorRequestId || !state.micMonitor) {
        stream.getTracks().forEach(track => {
          try { track.stop(); } catch (e) {}
        });
        return;
      }

      stopMicMonitor();
      micStream = stream;
      micSourceNode = audioCtx.createMediaStreamSource(stream);
      micGainNode.gain.value = currentMicMonitorVolumeTarget;

      // マイクモニターは最短経路を優先し、入力→音量→最終ミックスへ直接接続する。
      // ハウリング検出用の解析系は並列に接続し、音声経路には入れない。
      micSourceNode.connect(micGainNode);
      micSourceNode.connect(micFeedbackGainNode);
      micFeedbackGainNode.connect(micFeedbackAnalyser);
      startMicFeedbackMonitor();
      toast("マイクモニターを開始しました");

      const track = stream.getAudioTracks()[0];
      if (track) {
        track.addEventListener("ended", () => {
          if (micStream !== stream) return;
          stopMicMonitor();
          state.micMonitor = false;
          updateMicMonitorUI();
          toast("マイクが切断されたため、マイクモニターをOFFにしました");
        });
      }
    } catch (e) {
      if (requestId !== micMonitorRequestId) return;
      state.micMonitor = false;
      stopMicMonitor();
      updateMicMonitorUI();

      const message = e?.name === "NotAllowedError"
        ? "マイクの使用が許可されていません。サイトのマイク権限も確認してください"
        : e?.name === "NotFoundError"
          ? "使用できるマイクが見つかりません"
          : e?.name === "NotReadableError"
            ? "マイクは見つかりましたが、別のアプリで使用中などの理由で読み取れません"
            : "マイクを開始できませんでした";
      toast(message);
    }
  }

  if (el.btnMicMonitor) {
    el.btnMicMonitor.addEventListener("change", () => {
      setMicMonitorEnabled(el.btnMicMonitor.checked);
    });
  }

  if (el.micMonitorVolume) {
    el.micMonitorVolume.value = currentMicMonitorVolumeTarget;
    el.micMonitorVolume.addEventListener("input", e => {
      updateMicMonitorVolumeUI(e.target.value);
    });
  }
  updateMicMonitorUI();
  updateMicFeedbackProtectionUI();
  setInterval(updateMicMonitorLatencyUI, 500);

  if (el.btnMicFeedbackProtection) {
    el.btnMicFeedbackProtection.disabled = true;
    el.btnMicFeedbackProtection.setAttribute("aria-disabled", "true");
  }

  function updateMicFeedbackStrength(value) {
    const n = Math.max(0, Math.min(1, Number(value) / 100));
    const percent = Math.round(n * 100);
    state.micFeedbackStrength = n;
    const strengthInput = el.micFeedbackStrength || document.getElementById("micFeedbackStrength");
    const strengthText = el.micFeedbackStrengthText || document.getElementById("micFeedbackStrengthText");
    if (strengthInput) strengthInput.value = String(percent);
    if (strengthText) strengthText.textContent = percent + "%";
    saveState();
  }

  if (el.micFeedbackStrength) {
    el.micFeedbackStrength.value = String(Math.round(state.micFeedbackStrength * 100));
    el.micFeedbackStrength.addEventListener("input", e => updateMicFeedbackStrength(e.target.value));
    el.micFeedbackStrength.addEventListener("change", e => updateMicFeedbackStrength(e.target.value));
  }
  if (el.micFeedbackStrengthText) {
    el.micFeedbackStrengthText.textContent = Math.round(state.micFeedbackStrength * 100) + "%";
  }
