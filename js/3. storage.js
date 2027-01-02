  const STORAGE = {
    favorites: "mp_favs_v12",
    queue: "mp_queue_v12",
    savedQueues: "mp_saved_queues_v1",
    playCounts: "mp_counts_v12",
    playHistory: "mp_history_v12",
    playStats: "mp_stats_v1",
    playbackMonthly: "mp_playback_monthly_v1",
    playbackDaily: "mp_playback_daily_v1",
    playbackEvents: "mp_playback_events_v1",
    bookmarks: "mp_bookmarks_v1",
    waveParticleCount: "mp_wave_particle_count_v1",
    eqState: "mp_eq_v12",
    volume: "mp_vol_v12",
    pitch: "mp_pitch_v12",
    shuffle: "mp_shuffle_v12",
    repeat: "mp_repeat_v12",
    favOnly: "mp_favonly_v12",
    themeMode: "mp_thememode_v12",
    customTheme: "mp_custtheme_v12",
    accentColor: "mp_accent_color_v1",
    playlists: "mp_playlists_v12",
    playlistOrder: "mp_playlist_order_v12",
    crossfade: "mp_crossfade_v12",
    crossfadeDuration: "mp_crossfade_duration_v1",
    silenceSkip: "mp_silenceskip_v12",
    silenceSkipThresholdDb: "mp_silence_skip_threshold_db_v1",
    clippingProtectionStrength: "mp_clipping_protection_strength_v1",
    dMode: "mp_dmode_v12",
    waveMode: "mp_wavemode_v12",
    clippingProtection: "mp_clipping_v12",
    channelLeft: "mp_channel_left_v13",
    channelRight: "mp_channel_right_v13",
    micMonitorVolume: "mp_mic_monitor_volume_v1",
    micFeedbackProtection: "mp_mic_feedback_protection_v1",
    micFeedbackStrength: "mp_mic_feedback_strength_v1",
    normalizeTrackVolume: "mp_track_loudness_normalization_v1",
    outputLevelDb: "mp_output_level_db_v1",
    loudnessCompression: "mp_loudness_compression_v1",
    integratedLufsEnabled: "mp_integrated_lufs_enabled_v1",
    integratedLufsTarget: "mp_integrated_lufs_target_v1",
    truePeakLimiterEnabled: "mp_true_peak_limiter_enabled_v1",
    truePeakCeiling: "mp_true_peak_ceiling_v1",
    speakerPairSwap: "mp_speaker_pair_swap_v1",
    visualizerSettings: "mp_visualizer_settings_v1",
    visualizerModeSettings: "mp_visualizer_mode_settings_v1",
    outputRoutes: "mp_output_routes_v1",
    mainOutputDevice: "mp_main_output_device_v1",
    speakerSettings: "mp_speaker_settings_v1",
    playlistSettings: "mp_playlist_settings_v12",
    smartPlaylistRules: "mp_smart_playlist_rules_v1",
    homeLayout: "mp_home_layout_v1",
    advancedSettings: "mp_advanced_settings_enabled_v1",
    lastSong: "mp_last_song_v12",
    lastPosition: "mp_last_position_v1",
    resumePosition: "mp_resume_position_v1",
    lastPlayback: "mp_last_playback_v1"
  };

  const EQ_PRESETS = {
    "Normal": [0,0,0,0,0,0,0,0,0,0],
    "Pop": [0,1,2,1,0,1,2,2,1,0],
    "Rock": [4,3,2,0,-1,1,3,4,4,3],
    "Jazz": [3,2,1,2,1,1,2,2,2,2],
    "Bass Boost": [5,4,3,2,1,0,0,0,0,0],
    "Vocal": [-2,-1,0,2,3,3,2,1,0,-1],
    "Classical": [3,2,1,0,-1,1,2,3,2,1],
    "Acoustic": [2,1,0,2,2,1,1,2,2,1],
    "Electronic": [4,3,1,0,-1,1,3,3,4,4]
  };

  const COLOR_PALETTE_12 = [
    "#e63946", "#f77f00", "#fcbf49", "#aacc00", 
    "#2b9348", "#00a896", "#0077b6", "#1d3557", 
    "#7209b7", "#f72585", "#121212", "#ffffff"
  ];

  const dbName = "Music Player v7.4";
  let db = null;
  const activeObjectURLMap = new Map();
  let isWaveAnimating = false;

  let lastFrameTime = performance.now();
  let silenceTimer = 0;

  function escapeHTML(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function cleanUpObjectURLs() {
    const currentName = state.currentSong?.name;
    for (const [name, urls] of activeObjectURLMap.entries()) {
      if (name !== currentName) {
        if (urls.url) URL.revokeObjectURL(urls.url);
        if (urls.coverUrl) URL.revokeObjectURL(urls.coverUrl);
        activeObjectURLMap.delete(name);
      }
    }
  }

  function revokeAllObjectURLs() {
    for (const [name, urls] of activeObjectURLMap.entries()) {
      if (urls.url) URL.revokeObjectURL(urls.url);
      if (urls.coverUrl) URL.revokeObjectURL(urls.coverUrl);
    }
    activeObjectURLMap.clear();
  }
  window.addEventListener("pagehide", event => {
    if (!event.persisted) revokeAllObjectURLs();
  });


  function migrateLegacyDB() {
    const oldDbNames = ["Music Player v7.2", "Music Player v3.8"];
    return new Promise(resolve => {
      if (!indexedDB.databases) return resolve();

      indexedDB.databases().then(async databases => {
        let migratedCount = 0;

        for (const oldDbName of oldDbNames) {
          if (!databases.some(info => info.name === oldDbName)) continue;

          const tracks = await new Promise(resolveTracks => {
            const req = indexedDB.open(oldDbName);
            req.onblocked = () => resolveTracks(null);
            req.onsuccess = e => {
              const oldDb = e.target.result;
              if (!oldDb.objectStoreNames.contains("tracks")) {
                oldDb.close();
                return resolveTracks(null);
              }

              let readTx;
              try {
                readTx = oldDb.transaction("tracks", "readonly");
              } catch {
                oldDb.close();
                return resolveTracks(null);
              }

              const getReq = readTx.objectStore("tracks").getAll();
              getReq.onsuccess = () => {
                const result = getReq.result || [];
                oldDb.close();
                resolveTracks(result);
              };
              getReq.onerror = () => {
                oldDb.close();
                resolveTracks(null);
              };
            };
            req.onerror = () => resolveTracks(null);
          });

          if (!tracks?.length || !db) continue;

          const copied = await new Promise(resolveCopy => {
            try {
              const writeTx = db.transaction("tracks", "readwrite");
              const store = writeTx.objectStore("tracks");
              const existingReq = store.getAllKeys();

              existingReq.onsuccess = () => {
                const existingNames = new Set(existingReq.result || []);
                for (const track of tracks) {
                  if (track && track.name && !existingNames.has(track.name)) {
                    store.put(track);
                  }
                }
              };
              existingReq.onerror = () => writeTx.abort();
              writeTx.oncomplete = () => resolveCopy(true);
              writeTx.onerror = () => resolveCopy(false);
              writeTx.onabort = () => resolveCopy(false);
            } catch {
              resolveCopy(false);
            }
          });

          if (copied) migratedCount += tracks.length;
        }

        if (migratedCount > 0) {
          toast("旧データベースの保存曲をv7.4へ移行しました");
        }
        resolve();
      }).catch(() => resolve());
    });
  }

  function openDBConnection() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };

      try {
        const req = indexedDB.open(dbName, 2);

        req.onupgradeneeded = e => {
          const d = e.target.result;
          if (!d.objectStoreNames.contains("tracks")) d.createObjectStore("tracks", { keyPath: "name" });
          if (!d.objectStoreNames.contains("appSettings")) d.createObjectStore("appSettings", { keyPath: "key" });
        };

        req.onblocked = () => finish(reject, new Error("blocked"));

        req.onsuccess = e => {
          const openedDB = e.target.result;
          // blockedでPromiseが既にreject済みなら、遅れて開いた接続を残さない。
          if (settled) {
            try { openedDB.close(); } catch {}
            return;
          }
          const closeOpenedConnection = () => {
            if (db === openedDB) db = null;
            try { openedDB.close(); } catch {}
          };
          openedDB.onversionchange = closeOpenedConnection;
          openedDB.onerror = closeOpenedConnection;
          finish(resolve, openedDB);
        };

        req.onerror = () => finish(reject, req.error || new Error("open failed"));
      } catch (e) {
        finish(reject, e);
      }
    });
  }

  async function initDB() {
    if (db) {
      try {
        if (db.objectStoreNames.contains("tracks") && db.objectStoreNames.contains("appSettings")) return true;
      } catch {}
      try { db.close(); } catch {}
      db = null;
    }

    if (!("indexedDB" in window)) {
      toast("IndexedDBがこのブラウザでは利用できません");
      return false;
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        db = await openDBConnection();
        await migrateLegacyDB();

        // Storage housekeeping must not block the home screen.
        if (navigator.storage?.persist) {
          Promise.resolve().then(() => navigator.storage.persist()).catch(() => {});
        }
        Promise.resolve().then(() => updateStorageUsageStatus()).catch(() => {});

        return true;
      } catch {
        db = null;
        if (attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
        }
      }
    }

    toast("データベースに接続できませんでした。ブラウザのストレージ設定を確認してください");
    return false;
  }

  function saveCustomThemeBackground(blob) {
    return new Promise(resolve => {
      if (!db || !blob || !db.objectStoreNames.contains("appSettings")) return resolve(false);
      try {
        const tx = db.transaction("appSettings", "readwrite");
        tx.objectStore("appSettings").put({ key: "customThemeBackground", blob, updatedAt: Date.now() });
        tx.oncomplete = () => { updateStorageUsageStatus(); resolve(true); };
        tx.onerror = tx.onabort = () => resolve(false);
      } catch { resolve(false); }
    });
  }
  function loadCustomThemeBackground() {
    return new Promise(resolve => {
      if (!db || !db.objectStoreNames.contains("appSettings")) return resolve(null);
      try {
        const tx = db.transaction("appSettings", "readonly");
        const request = tx.objectStore("appSettings").get("customThemeBackground");
        request.onsuccess = () => resolve(request.result?.blob instanceof Blob ? request.result.blob : null);
        request.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  async function deleteCustomThemeBackground() {
    // 設定初期化時にDB接続が未確立でも、削除を試みてから成否を返す。
    if (!db && !(await initDB())) return false;
    if (!db || !db.objectStoreNames.contains("appSettings")) return false;

    return new Promise(resolve => {
      try {
        const tx = db.transaction("appSettings", "readwrite");
        tx.objectStore("appSettings").delete("customThemeBackground");
        tx.oncomplete = () => {
          updateStorageUsageStatus();
          resolve(true);
        };
        tx.onerror = tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }
  async function updateStorageUsageStatus() {
    const status = document.getElementById("storageUsageStatus");
    if (!status) return;
    if (!navigator.storage?.estimate) {
      status.textContent = "保存領域の使用量はこのブラウザでは取得できません。";
      return;
    }

    try {
      const [estimate, persisted] = await Promise.all([
        navigator.storage.estimate(),
        navigator.storage.persisted ? navigator.storage.persisted().catch(() => null) : Promise.resolve(null)
      ]);
      const usage = Number(estimate?.usage);
      const quota = Number(estimate?.quota);
      const toMB = value => (value / (1024 * 1024)).toFixed(1);
      const usageText = Number.isFinite(usage) ? toMB(usage) + " MB" : "--";
      const quotaText = Number.isFinite(quota) ? toMB(quota) + " MB" : "--";
      const percent = Number.isFinite(usage) && Number.isFinite(quota) && quota > 0
        ? "（" + Math.min(100, Math.round(usage / quota * 100)) + "%使用）"
        : "";
      const persistenceText = persisted === true
        ? "永続化: 許可済み"
        : persisted === false
          ? "永続化: 未許可"
          : "永続化: 状態不明";
      status.textContent = "保存領域: " + usageText + " / " + quotaText + percent + " ・ " + persistenceText;
    } catch {
      status.textContent = "保存領域の情報を取得できませんでした。";
    }
  }

  function saveTrackToDB(trackData) {
    return new Promise(resolve => {
      if (!db) return resolve(false);
      try {
        const tx = db.transaction("tracks", "readwrite");
        tx.objectStore("tracks").put(trackData);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => {
          const error = tx.error;
          toast(error?.name === "QuotaExceededError"
            ? "保存容量が不足しています。不要な曲を削除するか、保存領域を確認してください。"
            : "トラックの保存中にエラーが発生しました");
          updateStorageUsageStatus();
          resolve(false);
        };
        tx.onabort = () => {
          const error = tx.error;
          if (error?.name === "QuotaExceededError") {
            toast("保存容量が不足しています。不要な曲を削除するか、保存領域を確認してください。");
            updateStorageUsageStatus();
          }
          resolve(false);
        };
      } catch (e) {
        resolve(false);
      }
    });
  }

  function deleteTrackFromDB(name) {
    return new Promise(resolve => {
      if (!db) return resolve(false);
      try {
        const tx = db.transaction("tracks", "readwrite");
        tx.objectStore("tracks").delete(name);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => {
          toast("トラックの削除に失敗しました");
          resolve(false);
        };
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  function loadTracksFromDB() {
    return new Promise(resolve => {
      if (!db) return resolve(null);
      try {
        const tx = db.transaction("tracks", "readonly");
        const req = tx.objectStore("tracks").getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  function getTrackStorageSummaryFromDB() {
    return new Promise(resolve => {
      if (!db) return resolve(null);
      let mediaBytes = 0;
      let coverBytes = 0;
      let trackCount = 0;
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      try {
        const tx = db.transaction("tracks", "readonly");
        const request = tx.objectStore("tracks").openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) {
            finish({ mediaBytes, coverBytes, trackCount });
            return;
          }
          const track = cursor.value || {};
          const mediaSize = Number(track.blob?.size);
          const coverSize = Number(track.coverBlob?.size);
          if (Number.isFinite(mediaSize) && mediaSize > 0) mediaBytes += mediaSize;
          if (Number.isFinite(coverSize) && coverSize > 0) coverBytes += coverSize;
          trackCount++;
          cursor.continue();
        };
        request.onerror = () => finish(null);
        tx.onerror = () => finish(null);
        tx.onabort = () => finish(null);
      } catch {
        finish(null);
      }
    });
  }

  function decodeID3String(byteArray) {
    if (!byteArray || !byteArray.length) return "";
    const encoding = byteArray[0];
    const data = byteArray.subarray(1);
    try {
      let decoder;
      switch (encoding) {
        case 0:
          decoder = new TextDecoder("iso-8859-1");
          break;
        case 1:
          // UTF-16 with BOM; TextDecoder detects byte order from the BOM.
          decoder = new TextDecoder("utf-16");
          break;
        case 2:
          // ID3 encoding 2 is explicitly UTF-16 big-endian and has no BOM.
          decoder = new TextDecoder("utf-16be");
          break;
        case 3:
          decoder = new TextDecoder("utf-8");
          break;
        default:
          return "";
      }
      return decoder.decode(data).replace(/\0/g, "").trim();
    } catch {
      return "";
    }