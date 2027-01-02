  function formatTrackDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
    const total = Math.floor(seconds);
    const minutes = Math.floor(total / 60);
    const secs = total % 60;
    return minutes + ":" + String(secs).padStart(2, "0");
  }

  function getFolderPlaylistName(file) {
    const pathParts = String(file?.webkitRelativePath || "")
      .replace(/\\/g, "/")
      .split("/")
      .filter(Boolean);
    return pathParts.length >= 3 ? pathParts[1].trim() : "";
  }

  function readAudioDuration(blobOrUrl) {
    return new Promise(resolve => {
      const probe = document.createElement("video");
      const url = typeof blobOrUrl === "string" ? blobOrUrl : URL.createObjectURL(blobOrUrl);
      let finished = false;
      let timer = null;
      const cleanup = () => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        probe.removeAttribute("src");
        probe.load();
        if (typeof blobOrUrl !== "string") URL.revokeObjectURL(url);
      };
      const finish = value => {
        const duration = Number(value);
        cleanup();
        resolve(Number.isFinite(duration) && duration > 0 ? duration : null);
      };

      probe.preload = "metadata";
      probe.onloadedmetadata = () => finish(probe.duration);
      probe.onerror = () => finish(null);
      timer = setTimeout(() => finish(null), 8000);
      probe.src = url;
      probe.load();
    });
  }

  function saveTrackDurationToDB(name, duration) {
    if (!db || !name || !Number.isFinite(duration) || duration <= 0) return;
    try {
      const tx = db.transaction("tracks", "readwrite");
      const store = tx.objectStore("tracks");
      const req = store.get(name);
      req.onsuccess = () => {
        const track = req.result;
        if (!track) return;
        track.duration = duration;
        store.put(track);
      };
    } catch (e) {}
  }

  function updateRenderedTrackDuration(songName, duration) {
    document.querySelectorAll("[data-duration-for]").forEach(node => {
      if (node.dataset.durationFor === songName) {
        node.textContent = formatTrackDuration(duration);
      }
    });
    updateRenderedPlaylistTotals();
  }

  function getPlaylistTotalDuration(trackNames) {
    const songs = Array.isArray(trackNames) ? trackNames : [];
    let total = 0;
    let hasUnknown = false;
    songs.forEach(name => {
      const song = state.playlist.find(item => item.name === name);
      const duration = Number(song?.duration);
      if (Number.isFinite(duration) && duration > 0) total += duration;
      else hasUnknown = true;
    });
    return { total, hasUnknown };
  }

  function updateRenderedPlaylistTotals() {
    document.querySelectorAll("[data-playlist-total]").forEach(node => {
      const pName = node.dataset.playlistTotal;
      const result = getPlaylistTotalDuration(state.playlists[pName]);
      node.textContent = result.hasUnknown ? "総時間 --:--" : "総時間 " + formatTrackDuration(result.total);
    });
  }

  const durationProbeTasks = new Map();

  async function ensureSongDuration(song) {
    if (!song) return null;
    if (Number.isFinite(song.duration) && song.duration > 0) return song.duration;
    if (durationProbeTasks.has(song.name)) return durationProbeTasks.get(song.name);

    const task = readAudioDuration(song.url).then(duration => {
      durationProbeTasks.delete(song.name);
      if (Number.isFinite(duration) && duration > 0) {
        song.duration = duration;
        saveTrackDurationToDB(song.name, duration);
        updateRenderedTrackDuration(song.name, duration);
      }
      return duration;
    }).catch(() => {
      durationProbeTasks.delete(song.name);
      return null;
    });

    durationProbeTasks.set(song.name, task);
    return task;
  }

  async function refreshMissingSongDurations(songs) {
    const pending = (songs || []).filter(song =>
      song && (!Number.isFinite(song.duration) || song.duration <= 0)
    );
    for (let i = 0; i < pending.length; i += 4) {
      await Promise.all(pending.slice(i, i + 4).map(song => ensureSongDuration(song)));
    }
  }

  async function refreshMissingAudioMetadata(tracks) {
    const pending = (tracks || []).filter(track => {
      if (!track?.blob) return false;
      const mime = String(track.mimeType || track.blob.type || "").toLowerCase();
      const isOggAudio = /\.(ogg|oga|opus)$/i.test(String(track.name || "")) ||
        mime.includes("ogg") || mime.includes("opus");
      const artist = String(track.artist || "").trim();
      return isOggAudio && (
        track.oggMetadataChecked !== true ||
        !artist || artist === "不明なアーティスト" || artist === "Unknown Artist"
      );
    });
    let changed = false;
    // Timer-task yields continue without depending on animation frames, which pause in hidden tabs.
    let lastImportYield = performance.now();
    const yieldToUI = () => {
      if (performance.now() - lastImportYield < 12) return;
      return new Promise(resolve => setTimeout(() => { lastImportYield = performance.now(); resolve(); }, 0));
    };

    for (let i = 0; i < pending.length; i += 2) {
      await Promise.all(pending.slice(i, i + 2).map(async track => {
        try {
          const mime = track.mimeType || track.blob.type || "audio/ogg";
          const file = new File([track.blob], track.name || "audio.ogg", { type: mime });
          const metadata = await parseID3(file);
          const nextArtist = track.artistEditedByUser
            ? track.artist || "不明なアーティスト"
            : metadata?.artist && metadata.artist !== "不明なアーティスト"
            ? metadata.artist
            : track.artist || "不明なアーティスト";
          const nextCoverBlob = track.coverEditedByUser
            ? track.coverBlob || null
            : metadata?.coverBlob || track.coverBlob || null;
          const artistChanged = nextArtist !== (track.artist || "不明なアーティスト");
          const coverAdded = !!metadata?.coverBlob && !track.coverBlob && !track.coverEditedByUser;
          const updatedTrack = {
            ...track,
            artist: nextArtist,
            coverBlob: nextCoverBlob,
            oggMetadataChecked: true
          };
          if (!await saveTrackToDB(updatedTrack)) return;

          const song = state.playlist.find(item => item.name === track.name);
          if (song && artistChanged) song.artist = nextArtist;
          if (coverAdded) {
            let urls = activeObjectURLMap.get(track.name);
            if (!urls) {
              urls = { url: song?.url || "", coverUrl: null };
              activeObjectURLMap.set(track.name, urls);
            }
            if (urls.coverUrl) URL.revokeObjectURL(urls.coverUrl);
            urls.coverUrl = URL.createObjectURL(metadata.coverBlob);
            if (song) {
              song.coverUrl = urls.coverUrl;
              song.coverMimeType = metadata.coverBlob.type || "";
            }
            if (state.currentSong?.name === track.name) {
              state.currentSong.coverUrl = urls.coverUrl;
              state.currentSong.coverMimeType = metadata.coverBlob.type || "";
              updateArtwork(state.currentSong);
              updateNowPlayingUI(state.currentSong);
            }
          }
          if (artistChanged && state.currentSong?.name === track.name) {
            state.currentSong.artist = nextArtist;
            updateNowPlayingUI(state.currentSong);
          }
          if (artistChanged || coverAdded) changed = true;
        } catch {}
      }));
      if (i + 2 < pending.length) await yieldToUI();
    }

    if (changed) renderAll();
  }

  function extractVideoThumbnail(blob) {
    return new Promise(resolve => {
      if (!blob) return resolve(null);
      let settled = false;
      const video = document.createElement("video");
      const objectUrl = URL.createObjectURL(blob);
      const finish = result => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeAttribute("src");
        try { video.load(); } catch {}
        URL.revokeObjectURL(objectUrl);
        resolve(result || null);
      };
      const timer = setTimeout(() => finish(null), 5000);
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      video.addEventListener("loadeddata", () => {
        try {
          if (!video.videoWidth || !video.videoHeight) return finish(null);
          const scale = Math.min(1, 512 / video.videoWidth, 512 / video.videoHeight);
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
          const context = canvas.getContext("2d");
          if (!context) return finish(null);
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(imageBlob => finish(imageBlob), "image/jpeg", 0.82);
        } catch {
          finish(null);
        }
      }, { once: true });
      video.addEventListener("error", () => finish(null), { once: true });
      video.src = objectUrl;
      video.load();
    });
  }

  async function refreshMissingVideoCovers(tracks) {
    const missing = (tracks || []).filter(track =>
      track && !track.coverBlob && !track.coverEditedByUser && isVideoMediaFile(track.name, track.mimeType)
    );
    for (let i = 0; i < missing.length; i += 2) {
      await Promise.all(missing.slice(i, i + 2).map(async track => {
        const coverBlob = await extractVideoThumbnail(track.blob);
        if (!coverBlob) return;
        const saved = await saveTrackToDB({ ...track, coverBlob });
        if (!saved) return;
        const urls = activeObjectURLMap.get(track.name);
        if (!urls) return;
        if (urls.coverUrl) URL.revokeObjectURL(urls.coverUrl);
        urls.coverUrl = URL.createObjectURL(coverBlob);
        const song = state.playlist.find(item => item.name === track.name);
        if (song) {
          song.coverUrl = urls.coverUrl;
          song.coverMimeType = coverBlob.type || "image/jpeg";
        }
        if (state.currentSong?.name === track.name) {
          state.currentSong.coverUrl = urls.coverUrl;
          state.currentSong.coverMimeType = coverBlob.type || "image/jpeg";
          updateArtwork(state.currentSong);
          updateNowPlayingUI(state.currentSong);
        }
      }));
    }
  }

  function isVideoMediaFile(name = "", mimeType = "") {
    return String(mimeType || "").toLowerCase().startsWith("video/") ||
      /\.(mp4|webm)$/i.test(String(name || ""));
  }

  function getMediaInfo(file) {
    const name = String(file?.name || "").toLowerCase();
    const video = isVideoMediaFile(name, file?.type);
    const extensionMime = video
      ? (name.endsWith(".webm") ? "video/webm" : "video/mp4")
      : name.endsWith(".m4a") ? "audio/mp4"
      : name.endsWith(".wav") ? "audio/wav"
      : name.endsWith(".ogg") ? "audio/ogg"
      : name.endsWith(".oga") ? "audio/ogg"
      : name.endsWith(".opus") ? "audio/ogg; codecs=opus"
      : name.endsWith(".flac") ? "audio/flac"
      : name.endsWith(".aac") ? "audio/aac"
      : name.endsWith(".mp3") ? "audio/mpeg"
      : "";
    const declaredMime = String(file?.type || "").toLowerCase();
    return {
      mediaType: video ? "video" : "audio",
      mimeType: extensionMime || (declaredMime && declaredMime !== "application/octet-stream" ? declaredMime : "application/octet-stream")
    };
  }

  async function chooseDuplicateFiles(conflicts) {
    if (!conflicts.length) return new Map();
    return new Promise(resolve => {
      const existing=document.getElementById("duplicateFilesModal"); if(existing) existing.remove();
      const modal=document.createElement("div");
      modal.id="duplicateFilesModal"; modal.className="inSiteConfirmModal";
      modal.innerHTML=`<div class="inSiteConfirmCard" role="dialog" aria-modal="true">
        <div class="sectionTitle">同名ファイルがあります</div>
        <div class="inSiteConfirmMessage">追加する曲を選んでください。選択した曲は自動的に「(1)」などを付けて保存します。</div>
        <div data-dup-list style="max-height:45vh;overflow:auto;text-align:left;margin:10px 0;"></div>
        <div class="inSiteConfirmActions">
          <button type="button" class="btn small" data-dup-cancel>キャンセル</button>
          <button type="button" class="btn small" data-dup-ok>選択した曲を追加</button>
        </div></div>`;
      const list=modal.querySelector("[data-dup-list]");
      conflicts.forEach((item,idx)=>{
        const label=document.createElement("label");
        label.style.cssText="display:flex;gap:8px;align-items:center;padding:7px 2px;";
        label.innerHTML=`<input type="checkbox" data-dup-index="${idx}"><span>${escapeHTML(item.name)}</span>`;
        list.appendChild(label);
      });
      document.body.appendChild(modal); document.body.classList.add("site-modal-open");
      const close=()=>{modal.remove();if(!document.querySelector(".inSiteConfirmModal"))document.body.classList.remove("site-modal-open");};
      modal.querySelector("[data-dup-cancel]").addEventListener("click",()=>{close();resolve(null);});
      modal.querySelector("[data-dup-ok]").addEventListener("click",()=>{
        const chosen=new Map();
        list.querySelectorAll("[data-dup-index]:checked").forEach(x=>chosen.set(Number(x.dataset.dupIndex),true));
        close(); resolve(chosen);
      });
    });
  }

  function makeUniqueTrackName(name, usedNames) {
    const dot=name.lastIndexOf(".");
    const base=dot>0?name.slice(0,dot):name;
    const ext=dot>0?name.slice(dot):"";
    let candidate=name, n=1;
    while(usedNames.has(candidate)) candidate=`${base} (${n++})${ext}`;
    return candidate;
  }

  let jsZipLoadPromise = null;

  function ensureJSZipLoaded() {
    if (typeof JSZip !== "undefined") return Promise.resolve(true);
    if (jsZipLoadPromise) return jsZipLoadPromise;
    jsZipLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js";
      script.integrity = "sha256-rMfkFFWoB2W1/Zx+4bgHim0WC7vKRVrq6FTeZclH1Z4=";
      script.crossOrigin = "anonymous";
      script.onload = () => {
        if (typeof JSZip !== "undefined") resolve(true);
        else {
          script.remove();
          jsZipLoadPromise = null;
          reject(new Error("ZIP library did not initialize"));
        }
      };
      script.onerror = () => {
        script.remove();
        jsZipLoadPromise = null;
        reject(new Error("ZIP library could not be loaded"));
      };
      document.head.appendChild(script);
    });
    return jsZipLoadPromise;
  }

  const FILE_IMPORT_RECOVERY_KEY = "mp_file_import_in_progress_v1";
  let fileImportInProgress = false;
  let activeFileImportCleanup = null;

  try {
    if (localStorage.getItem(FILE_IMPORT_RECOVERY_KEY)) {
      localStorage.removeItem(FILE_IMPORT_RECOVERY_KEY);
      setTimeout(() => toast("前回のファイル読み込みは途中で終了しました。保存済みの曲は維持されています。必要なファイルを再度選択してください。"), 0);
    }
  } catch {}

  async function loadFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (fileImportInProgress) {
      toast("別のファイルを読み込み中です。完了してから再度お試しください。");
      return;
    }
    fileImportInProgress = true;
    try {
      try { localStorage.setItem(FILE_IMPORT_RECOVERY_KEY, String(Date.now())); } catch {}
      await loadFilesInternal(files);
      try { localStorage.removeItem(FILE_IMPORT_RECOVERY_KEY); } catch {}
    } catch (error) {
      console.error("Music Player file import failed:", error);
      window.__musicPlayerReportError?.("IMPORT", "load-files", error);
      try { localStorage.removeItem(FILE_IMPORT_RECOVERY_KEY); } catch {}
      try { activeFileImportCleanup?.(); } catch {}
      toast("ファイルの読み込み中にエラーが発生しました。保存済みの曲は維持されています。必要なファイルを再度選択してください。");
    } finally {
      fileImportInProgress = false;
    }
  }

  async function loadFilesInternal(fileList){
    const files=Array.from(fileList||[]); if(!files.length)return;
    const MAX_ZIP_BYTES = 128 * 1024 * 1024;
    const MAX_EXTRACTED_BYTES = 128 * 1024 * 1024;
    const MAX_SINGLE_EXTRACTED_BYTES = 64 * 1024 * 1024;
    const IMPORT_MEMORY_BUDGET_BYTES = (() => {
      const memoryGiB = Number(navigator.deviceMemory);
      if (!Number.isFinite(memoryGiB) || memoryGiB <= 0) return 192 * 1024 * 1024;
      if (memoryGiB <= 2) return 192 * 1024 * 1024;
      if (memoryGiB <= 4) return 256 * 1024 * 1024;
      if (memoryGiB <= 8) return 384 * 1024 * 1024;
      return 512 * 1024 * 1024;
    })();
    const MAX_DIRECT_FILE_BYTES = IMPORT_MEMORY_BUDGET_BYTES - 32 * 1024 * 1024;
    const MAX_MEDIA_FILES = 500;
    const progressEl = document.getElementById("fileLoadProgress");
    const progressFill = document.getElementById("fileLoadProgressFill");
    const progressPercent = document.getElementById("fileLoadProgressPercent");
    const progressText = document.getElementById("fileLoadProgressText");
    let displayedProgress = 0;
    const miniPlayerEl = document.querySelector(".miniPlayer");
    const syncProgressPosition = () => {
      if (!progressEl) return;
      const miniPlayerTop = miniPlayerEl?.getBoundingClientRect().top;
      const bottomOffset = Number.isFinite(miniPlayerTop)
        ? Math.max(12, window.innerHeight - miniPlayerTop + 10)
        : 160;
      progressEl.style.setProperty("--file-load-progress-bottom", bottomOffset + "px");
    };
    const progressResizeObserver = miniPlayerEl && typeof ResizeObserver === "function"
      ? new ResizeObserver(syncProgressPosition)
      : null;
    progressResizeObserver?.observe(miniPlayerEl);
    window.addEventListener("resize", syncProgressPosition, { passive: true });
    const cleanupImportProgress = () => {
      if (activeFileImportCleanup !== cleanupImportProgress) return;
      try { progressResizeObserver?.disconnect(); } catch {}
      window.removeEventListener("resize", syncProgressPosition);
      if (progressEl) {
        progressEl.hidden = true;
        progressEl.style.removeProperty("--file-load-progress-bottom");
      }
      activeFileImportCleanup = null;
    };
    activeFileImportCleanup = cleanupImportProgress;
    let lastProgressUpdate = -Infinity;
    const updateProgress = (percent, message) => {
      const now = performance.now();
      if (percent < 100 && now - lastProgressUpdate < 50) return;
      lastProgressUpdate = now;
      const safe = Math.max(displayedProgress, Math.min(100, Math.round(percent)));
      displayedProgress = safe;
      if (progressEl?.hidden) syncProgressPosition();
      if (progressEl) progressEl.hidden = false;
      if (progressFill) progressFill.style.width = safe + "%";
      if (progressPercent) progressPercent.textContent = safe + "%";
      if (progressText && message) progressText.textContent = message;
    };
    // Timer-task yields continue without depending on animation frames, which pause in hidden tabs.
    let lastYieldAt = performance.now();
    const yieldToUI = async () => {
      if (performance.now() - lastYieldAt < 12) return;
      await new Promise(resolve => setTimeout(resolve, 0));
      lastYieldAt = performance.now();
    };
    const closeProgress = () => {
      if (!progressEl) {
        cleanupImportProgress();
        return;
      }
      updateProgress(100, "読み込み完了");
      setTimeout(cleanupImportProgress, 500);
    };

    const directMediaFiles=files.filter(f=>f.type.startsWith("audio/")||f.type.startsWith("video/")||/\.(mp3|m4a|wav|ogg|oga|opus|flac|aac|mp4|webm)$/i.test(f.name));
    const zipFiles=files.filter(f=>/\.zip$/i.test(f.name));
    const storedTrackSummary = typeof getTrackStorageSummaryFromDB === "function"
      ? await getTrackStorageSummaryFromDB()
      : null;
    const storedMediaBytes = Number(storedTrackSummary?.mediaBytes) || 0;
    const directMediaBytes = directMediaFiles.reduce((sum, file) => sum + Math.max(0, Number(file.size) || 0), 0);
    let zipLibraryAvailable = typeof JSZip !== "undefined";
    if (zipFiles.length && !zipLibraryAvailable) {
      updateProgress(5, "ZIPライブラリを読み込んでいます...");
      try {
        await ensureJSZipLoaded();
        zipLibraryAvailable = true;
      } catch {
        // ZIPのスキップは読み込み全体の警告にまとめる。
      }
    }
    const incoming=[];
    const initialWarnings = [];
    const oversizedDirectFiles = directMediaFiles.filter(file => Number(file.size) > MAX_DIRECT_FILE_BYTES);
    if (oversizedDirectFiles.length) initialWarnings.push("端末メモリ目安による直接ファイル上限を超えるファイル：" + oversizedDirectFiles.length + "件");
    const oversizedZipFiles = zipFiles.filter(file => Number(file.size) > MAX_ZIP_BYTES);
    if (oversizedZipFiles.length) initialWarnings.push("ZIP圧縮サイズ目安（128MB）を超えるZIP：" + oversizedZipFiles.length + "件");
    const parseBudgetZipFiles = zipFiles.filter(file => Math.ceil(Number(file.size) * 2) + 24 * 1024 * 1024 > IMPORT_MEMORY_BUDGET_BYTES);
    if (parseBudgetZipFiles.length) initialWarnings.push("ZIP解析の推定メモリが端末予算を超えるZIP：" + parseBudgetZipFiles.length + "件");
    // ZIP解析自体の推定メモリが予算を超える場合は、解析前に確認する。
    if (parseBudgetZipFiles.length) {
      const message = "読み込み警告\n\n" + initialWarnings.join("\n") +
        "\n\nZIPの解析でメモリ不足になる可能性があります。続行しますか？";
      if (!window.confirm(message)) {
        toast("ファイルの読み込みをキャンセルしました");
        closeProgress();
        return;
      }
      initialWarnings.length = 0;
    }
    if (!zipFiles.length && storedTrackSummary && storedMediaBytes + directMediaBytes > MAX_EXTRACTED_BYTES) {
      initialWarnings.push("保存済みメディアと今回追加するメディアの累計サイズ目安（128MB）を超えています");
    }
    if (directMediaFiles.length > MAX_MEDIA_FILES) initialWarnings.push("読み込み件数目安（500件）を超える直接メディア：" + directMediaFiles.length + "件");
    // 1回の読み込み操作全体で警告を集約し、ZIPごとに確認を出さない。
    const archiveWarningCounts = new Map();
    let invalidZipCount = 0;
    let zipParseFailureCount = 0;

    let extractedBytes = 0;
    let processedMediaFiles = 0;
    updateProgress(0, "ファイルを確認しています...");

    for(const f of directMediaFiles) {
      const directFile = /\.opus$/i.test(f.name)
        ? new File([f], f.name, { type: "audio/ogg; codecs=opus" })
        : f;
      incoming.push({
        file:directFile,
        storageName:f.name,
        zipName:null,
        folderPlaylistName:getFolderPlaylistName(f)
      });
      processedMediaFiles++;
      updateProgress((processedMediaFiles / Math.max(1, directMediaFiles.length + zipFiles.length)) * 20, "ファイルを確認しています...");
      await yieldToUI();
    }

    for(const zipFile of zipFiles){
      if (!zipLibraryAvailable) continue;
      try{
        updateProgress(Math.min(25, processedMediaFiles / Math.max(1, directMediaFiles.length) * 20 + 5), "ZIPを解析しています...");
        let zip = await JSZip.loadAsync(zipFile);
        const entries=Object.keys(zip.files);
        const mediaEntries=entries.filter(filename=>!zip.files[filename].dir&&/\.(mp3|m4a|wav|ogg|oga|opus|flac|aac|mp4|webm)$/i.test(filename));

        // 展開前に中央ディレクトリのサイズを検証し、全件展開せずメタデータだけをqueueへ積む。
        let zipExpandedBytes = 0;
        let largestEntryBytes = 0;
        let invalidDeclaredSize = false;
        let oversizedEntryCount = 0;
        for (const filename of mediaEntries) {
          const entry = zip.files[filename];
          const declaredSize = Number(entry?._data?.uncompressedSize);
          if (!Number.isFinite(declaredSize) || declaredSize < 0) {
            invalidDeclaredSize = true;
            break;
          }
          if (declaredSize > MAX_SINGLE_EXTRACTED_BYTES) oversizedEntryCount++;
          zipExpandedBytes += declaredSize;
          largestEntryBytes = Math.max(largestEntryBytes, declaredSize);
        }
        if (invalidDeclaredSize) {
          invalidZipCount++;
          zip = null;
          continue;
        }
        const estimatedPeakBytes = Math.ceil(zipFile.size * 1.25) + largestEntryBytes + 24 * 1024 * 1024;
        const archiveWarnings = [];
        if (oversizedEntryCount) archiveWarnings.push("1ファイルの展開サイズ目安（64MB）を超えるメディア：" + oversizedEntryCount + "件");
        const projectedLibraryMediaBytes = storedMediaBytes + directMediaBytes + extractedBytes + zipExpandedBytes;
        if (zipExpandedBytes > MAX_EXTRACTED_BYTES ||
            extractedBytes + zipExpandedBytes > MAX_EXTRACTED_BYTES ||
            (storedTrackSummary && projectedLibraryMediaBytes > MAX_EXTRACTED_BYTES)) {
          archiveWarnings.push("保存済みメディアと今回追加するメディアの累計展開サイズ目安（128MB）を超えています");
        }
        if (estimatedPeakBytes > IMPORT_MEMORY_BUDGET_BYTES) archiveWarnings.push("推定ピークメモリが端末予算を超えています");
        if (incoming.length + mediaEntries.length > MAX_MEDIA_FILES) archiveWarnings.push("読み込み件数目安（500件）を超える見込みです");
        for (const warning of archiveWarnings) {
          archiveWarningCounts.set(warning, (archiveWarningCounts.get(warning) || 0) + 1);
        }
        extractedBytes += zipExpandedBytes;
        for(let entryIndex=0; entryIndex<mediaEntries.length; entryIndex++){
          const filename=mediaEntries[entryIndex];
          const entry=zip.files[filename];
          const declaredSize = Number(entry?._data?.uncompressedSize);
          const cleanName=filename.split("/").pop();
          incoming.push({
            file:null,
            storageName:cleanName,
            zipName:zipFile.name,
            zipFile,
            entryName:filename,
            declaredSize
          });
          const percent = 25 + ((entryIndex + 1) / Math.max(1, mediaEntries.length)) * 45;
          updateProgress(percent, "ZIP内ファイルを確認しています...");
          await yieldToUI();
        }
        // JSZipのarchive/entryデータは保存段階まで保持せず、必要なZIPだけ後で再読込する。
        zip = null;
      }catch{zipParseFailureCount++;}
    }

    for (const [warning, count] of archiveWarningCounts) {
      initialWarnings.push(warning + "（該当ZIP：" + count + "件）");
    }
    if (invalidZipCount) initialWarnings.push("サイズ情報が不正なためスキップするZIP：" + invalidZipCount + "件");
    if (zipParseFailureCount) initialWarnings.push("解析に失敗したためスキップするZIP：" + zipParseFailureCount + "件");
    if (zipFiles.length && !zipLibraryAvailable) initialWarnings.push("ZIPライブラリを読み込めないためZIPをスキップします");
    if (initialWarnings.length) {
      const message = "読み込み警告\n\n" + initialWarnings.join("\n") +
        "\n\n続行するとメモリ不足でブラウザが停止したり、読み込みに時間がかかる可能性があります。\n\n今回の読み込みを続行しますか？";
      if (!window.confirm(message)) {
        toast("ファイルの読み込みをキャンセルしました");
        closeProgress();
        return;
      }
    }

    if(!incoming.length){updateProgress(100,"追加できる音楽ファイルがありません");closeProgress();return;}
    const existingTracks=await loadTracksFromDB();
    if (!Array.isArray(existingTracks)) {
      toast("保存データを確認できなかったため、曲の追加を中止しました。");
      closeProgress();
      return;
    }
    const usedNames=new Set(existingTracks.map(t=>t.name));
    const conflicts=[];
    incoming.forEach((item,index)=>{if(usedNames.has(item.storageName))conflicts.push({name:item.storageName,index});});
    const chosen=await chooseDuplicateFiles(conflicts);
    if(chosen===null&&conflicts.length){toast("追加をキャンセルしました");closeProgress();return;}
    const conflictIndex=new Map(conflicts.map((x,i)=>[x.index,i]));
    const importedPlaylistTracks = new Map();
    let savedCount = 0;
    let failedSaveCount = 0;
    const failureReasons = new Set();
    let activeZipFile = null;
    let activeZip = null;
    for(let index=0;index<incoming.length;index++){
      const item=incoming[index];
      const conflictNo=conflictIndex.get(index);
      if(conflictNo!==undefined&&!chosen.get(conflictNo))continue;
      let saveName=item.storageName;
      if(usedNames.has(saveName))saveName=makeUniqueTrackName(saveName,usedNames);
      let f=item.file;
      let blob=null;
      if (item.zipFile) {
        try {
          if (activeZipFile !== item.zipFile) {
            activeZip = null;
            activeZipFile = item.zipFile;
            activeZip = await JSZip.loadAsync(activeZipFile);
          }
          const entry = activeZip?.files?.[item.entryName];
          if (!entry) throw new Error("ZIP entry disappeared before extraction");
          blob = await entry.async("blob");
          if (blob.size !== item.declaredSize) {
            throw new Error("ZIP extracted size differs from preflight");
          }
          const zipMediaInfo = getMediaInfo({name:item.storageName,type:blob.type});
          f = new File([blob], item.storageName, {
            type:/\.opus$/i.test(item.storageName)
              ? zipMediaInfo.mimeType
              : (blob.type || zipMediaInfo.mimeType)
          });
          delete activeZip.files[item.entryName];
        } catch (zipError) {
          failedSaveCount++;
          failureReasons.add("ZIP内ファイルの展開失敗");
          blob = null;
          f = null;
          updateProgress(70 + ((index + 1) / incoming.length) * 28, "ZIP内ファイルを展開しています...");
          await yieldToUI();
          continue;
        }
      }
      if (!f) {
        failedSaveCount++;
        continue;
      }
      let saved = false;
      try {
      const mediaInfo=getMediaInfo(f);
      const [meta, duration] = await Promise.all([
        mediaInfo.mediaType==="video"?{title:f.name.replace(/\.[^/.]+$/,""),artist:"不明なアーティスト",coverBlob:null}:parseID3(f),
        readAudioDuration(f)
      ]);
      const isOggAudio = /\.(ogg|oga|opus)$/i.test(String(f.name || "")) ||
        String(mediaInfo.mimeType || f.type || "").toLowerCase().includes("ogg") ||
        String(mediaInfo.mimeType || f.type || "").toLowerCase().includes("opus");
      saved = await saveTrackToDB({name:saveName,title:meta.title,artist:meta.artist,blob:f,coverBlob:meta.coverBlob,oggMetadataChecked:isOggAudio,duration,mediaType:mediaInfo.mediaType,mimeType:mediaInfo.mimeType});
      } catch (error) {
        failureReasons.add("メタデータ取得または保存時の例外");
        console.warn("Import failed for a file", error);
      }
      if (!saved) {
        failureReasons.add("曲の保存失敗");
        failedSaveCount++;
        blob = null;
        f = null;
        item.file = null;
        updateProgress(70 + ((index + 1) / incoming.length) * 28, "曲を保存しています...");
        await yieldToUI();
        continue;
      }
      savedCount++;
      usedNames.add(saveName);
      if (item.zipName) {
        const playlistName = item.zipName.replace(/\.[^/.]+$/,"").trim() || "ZIPプレイリスト";
        if (!importedPlaylistTracks.has(playlistName)) importedPlaylistTracks.set(playlistName, []);
        importedPlaylistTracks.get(playlistName).push(saveName);
      } else if (item.folderPlaylistName) {
        if (!importedPlaylistTracks.has(item.folderPlaylistName)) {
          importedPlaylistTracks.set(item.folderPlaylistName, []);
        }
        importedPlaylistTracks.get(item.folderPlaylistName).push(saveName);
      }
      blob = null;
      f = null;
      item.file = null;
      if (incoming[index + 1]?.zipFile !== item.zipFile) {
        activeZip = null;
        activeZipFile = null;
      }
      updateProgress(70 + ((index + 1) / incoming.length) * 28, "曲を保存しています...");
      await yieldToUI();
    }
    activeZip = null;
    activeZipFile = null;
    if (savedCount > 0) {
      for (const [playlistName, trackNames] of importedPlaylistTracks) {
        if (!trackNames.length) continue;
        const existing = Array.isArray(state.playlists[playlistName]) ? state.playlists[playlistName] : [];
        const merged = [...existing];
        for (const name of trackNames) if (!merged.includes(name)) merged.push(name);
        state.playlists[playlistName] = merged;
      }
      saveState();
      const reloaded = await reloadPlaylistFromDB();
      if (importedPlaylistTracks.size) renderPlaylists();
      if (!reloaded) toast("曲は保存されましたが、一覧の更新に失敗しました。ページを再読み込みしてください。");
    }
    if (failedSaveCount > 0) {
      const hasZipImport = incoming.some(item => !!item.zipFile);
      const failureDetail = failureReasons.size ? " 原因：" + [...failureReasons].join("、") : "";
      toast((hasZipImport
        ? `ZIP読み込み結果：追加 ${savedCount} 曲／失敗 ${failedSaveCount} 曲。失敗した曲はライブラリに保存されていません。`
        : (savedCount > 0
          ? `${savedCount}曲を追加しました。保存できなかった曲が${failedSaveCount}曲あります。`
          : `${failedSaveCount}曲を保存できませんでした。`)) + failureDetail);
    } else if (savedCount === 0) {
      toast("追加する曲が選択されていません");
    } else if (importedPlaylistTracks.size) {
      toast("読み込み完了！フォルダ／ZIPごとのプレイリストも作成しました");
    } else {
      toast("読み込み完了！");
    }
    closeProgress();
  }
  const folderDirectoryInput = document.getElementById("folderDirectory");
  const btnAddMusic = document.getElementById("btnAddMusic");

  function showAddSourcePicker() {
    const existing = document.getElementById("sourcePickerModal");
    if (existing) existing.remove();

    const modal = document.createElement("div");
    modal.id = "sourcePickerModal";
    modal.className = "sourcePickerModal";
    modal.innerHTML = `
      <div class="sourcePickerCard" role="dialog" aria-modal="true" aria-labelledby="sourcePickerTitle">
        <div class="sectionTitle" id="sourcePickerTitle">追加方法を選択</div>
        <div class="sourcePickerMessage">読み込みたいものを選んでください。</div>
        <div class="sourcePickerActions">
          <button type="button" class="btn small" data-source-file>🎵 音楽ファイル / ZIP</button>
          <button type="button" class="btn small" data-source-folder>📁 フォルダ</button>
        </div>
      </div>`;

    document.body.appendChild(modal);
    const close = () => modal.remove();

    modal.querySelector("[data-source-file]").addEventListener("click", () => {
      close();
      if (el.folder) el.folder.click();
    });
    modal.querySelector("[data-source-folder]").addEventListener("click", () => {
      close();
      if (folderDirectoryInput) folderDirectoryInput.click();
    });
    modal.addEventListener("click", e => {
      if (e.target === modal) close();
    });
  }

  if (btnAddMusic) {
    btnAddMusic.addEventListener("click", showAddSourcePicker);
  }

  if (el.folder) {
    el.folder.addEventListener("change", e => {
      loadFiles(e.target.files);
      el.folder.value = "";
    });
  }

  if (folderDirectoryInput) {
    folderDirectoryInput.addEventListener("change", e => {
      loadFiles(e.target.files);
      folderDirectoryInput.value = "";
    });
  }

  // --- アクティブURLの保護型リロード ---
  async function reloadPlaylistFromDB() {
    const tracks = await loadTracksFromDB();
    if (!Array.isArray(tracks)) {
      toast("保存データを読み込めませんでした。現在の曲一覧は維持します。");
      return false;
    }
    cleanUpObjectURLs();
    const loadedSongs = tracks.map(t => {
      let songUrls = activeObjectURLMap.get(t.name);
      if (!songUrls) {
        const url = URL.createObjectURL(t.blob);
        let coverUrl = null;
        if (t.coverBlob) {
          coverUrl = URL.createObjectURL(t.coverBlob);
        }
        songUrls = { url, coverUrl };
        activeObjectURLMap.set(t.name, songUrls);
      }
      return {
        name: t.name,
        title: t.title || t.name,
        artist: t.artist || "不明なアーティスト",
        url: songUrls.url,
        coverUrl: songUrls.coverUrl,
        coverMimeType: t.coverBlob?.type || "",
        duration: Number.isFinite(t.duration) ? t.duration : null,
        mediaType: t.mediaType || (isVideoMediaFile(t.name, t.mimeType) ? "video" : "audio"),
        mimeType: t.mimeType || "",
        album: t.album || "",
        genre: t.genre || "",
        year: t.year || ""
      };
    });

    const savedOrder = Array.isArray(state.playlistOrder) ? state.playlistOrder : [];
    const orderMap = new Map(savedOrder.map((name, index) => [name, index]));
    loadedSongs.sort((a, b) => {
      const ai = orderMap.has(a.name) ? orderMap.get(a.name) : Number.MAX_SAFE_INTEGER;
      const bi = orderMap.has(b.name) ? orderMap.get(b.name) : Number.MAX_SAFE_INTEGER;
      if (ai !== bi) return ai - bi;
      return a.title.localeCompare(b.title, "ja", {numeric:true});
    });
    state.playlist = loadedSongs;
    state.playlistOrder = loadedSongs.map(s => s.name);
    saveState();
    renderAll();
    // Run optional library enrichment after the initial render, one category at a time.
    // A later reload supersedes work that has not started yet.
    const isCurrentLibrary = () => state.playlist === loadedSongs;
    setTimeout(() => {
      void (async () => {
        for (const task of [
          () => refreshMissingSongDurations(loadedSongs),
          () => refreshMissingVideoCovers(tracks),
          () => refreshMissingAudioMetadata(tracks)
        ]) {
          if (!isCurrentLibrary()) return;
          try { await task(); } catch (error) {
            console.warn("Library enrichment failed:", error);
            window.__musicPlayerReportError?.("METADATA", "refresh", error);
          }
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      })();
    }, 0);
    return true;
  }

  async function deleteSingleTrack(song) {
    if(!song) return;
    showInSiteConfirm(`「${song.title}」を削除しますか？`, "この曲を保存データから削除します。プレイリストからも外れます。", async () => {

    const deleted = await deleteTrackFromDB(song.name);
    if (!deleted) return;

    const urls = activeObjectURLMap.get(song.name);
    if (urls) {
      if (urls.url) URL.revokeObjectURL(urls.url);
      if (urls.coverUrl) URL.revokeObjectURL(urls.coverUrl);
      activeObjectURLMap.delete(song.name);
    }

    if (state.currentSong?.name === song.name) {
      setPlaybackIntent(false);
      audio.pause();
      audio.src = "";
      state.currentSong = null;
      try {
        localStorage.removeItem(STORAGE.lastSong);
      } catch (e) {}
      updateArtwork(null);
      updateTitleTextAndScroll(el.nowTitle, "未再生");
      updateTitleTextAndScroll(el.nowSub, "ファイルをドロップまたは選択してください");
      updateTitleTextAndScroll(el.miniTitle, "停止中");
    }

    state.queue = state.queue.filter(q => q !== song.name);
    state.favorites = state.favorites.filter(f => f !== song.name);
    Object.keys(state.playlists).forEach(name => {
      state.playlists[name] = (state.playlists[name] || []).filter(trackName => trackName !== song.name);
    });
    state.playlist = state.playlist.filter(item => item.name !== song.name);
    state.playlistOrder = state.playlistOrder.filter(name => name !== song.name);
    saveState();
    renderAll();
    
    await reloadPlaylistFromDB();
    toast("曲を削除しました");
    });
  }

  let playbackMemorySaveTimer = null;

  function getResumePositionForSong(song, enabled, storedValue) {
    if (!enabled) return 0;
    const position = Number(storedValue);
    if (!Number.isFinite(position) || position <= 0 || position > 24 * 60 * 60) return 0;
    const duration = Number(song?.duration);
    if (Number.isFinite(duration) && duration > 0) {
      const endMargin = Math.min(5, duration * 0.05);
      if (position >= duration - endMargin) return 0;
    }
    return position;
  }

  function savePlaybackMemory(force = false) {
    if (force && playbackMemorySaveTimer) { clearTimeout(playbackMemorySaveTimer); playbackMemorySaveTimer = null; }
    const write = () => {
      try {
        localStorage.setItem(STORAGE.lastSong, state.currentSong?.name || "");
        const isLocalSong = state.currentSong &&
          state.currentSong.mediaType !== "youtube" &&
          !String(state.currentSong.name || "").startsWith("yt:");
        const position = Number(audio.currentTime);
        if (state.resumePosition && isLocalSong && Number.isFinite(position) && position > 0 && position <= 24 * 60 * 60) {
          localStorage.setItem(STORAGE.lastPosition, String(position));
        } else {
          localStorage.removeItem(STORAGE.lastPosition);
        }
        if (typeof playbackIntent === "boolean") localStorage.setItem(STORAGE.lastPlayback, playbackIntent ? "playing" : "paused");
      } catch (e) {}
    };
    if (force) { write(); return; }
    if (playbackMemorySaveTimer) return;
    playbackMemorySaveTimer = setTimeout(() => { playbackMemorySaveTimer = null; write(); }, 5000);
  }

  function restoreLastPlaybackMemory() {
    const songName = loadStr(STORAGE.lastSong, "");
    if (!songName) return;
    const song = state.playlist.find(item => item.name === songName);
    if (!song) return;

    let updateSnapshot = null;
    try {
      const rawSnapshot = sessionStorage.getItem("mp_in_page_update_restore_v1");
      if (rawSnapshot) {
        const parsed = JSON.parse(rawSnapshot);
        if (parsed?.version === 1 && Date.now() - Number(parsed.savedAt) < 10 * 60 * 1000 &&
            parsed.playback?.songName === songName) updateSnapshot = parsed;
      }
    } catch (error) {
      console.warn("Music Player update restore snapshot could not be read:", error);
    }
    const storedPosition = Number(updateSnapshot?.playback?.position);
    const updatePosition = Number.isFinite(storedPosition) && storedPosition >= 0 && storedPosition <= 24 * 60 * 60
      ? storedPosition
      : null;
    const position = updatePosition !== null
      ? (Number.isFinite(Number(song.duration)) && Number(song.duration) > 0
          ? Math.min(updatePosition, Math.max(0, Number(song.duration) - 0.25))
          : updatePosition)
      : getResumePositionForSong(song, state.resumePosition, loadStr(STORAGE.lastPosition, ""));
    state.currentSong = song;
    audio.src = song.url;
    audio.currentTime = position;
    updateArtwork(song);
    updateNowPlayingUI(song);
    const duration = Number(song.duration);
    const progress = Number.isFinite(duration) && duration > 0 ? (position / duration) * 100 : 0;
    if (el.progress) el.progress.value = progress;
    if (el.miniProgress) el.miniProgress.value = progress;
    if (el.timeNow) el.timeNow.textContent = formatTrackDuration(position);
    if (el.miniTimeNow) el.miniTimeNow.textContent = formatTrackDuration(position);
    if (!position) {
      try { localStorage.removeItem(STORAGE.lastPosition); } catch (e) {}
    }
  }

  function getSmartPlaylistSongs(playlistId) {
    const tracks = state.playlist.slice();
    const playCount = song => Math.max(0, Number(state.playCounts?.[song.name]) || 0);
    const stats = song => state.playStats?.[song.name] || {};
    if (playlistId === "favorites") {
      const favorites = new Set(state.favorites || []);
      return tracks.filter(song => favorites.has(song.name));
    }
    if (playlistId === "recent") {
      return tracks
        .filter(song => Number(stats(song).lastPlayed) > 0)
        .sort((a, b) => Number(stats(b).lastPlayed) - Number(stats(a).lastPlayed));
    }
    if (playlistId === "popular") {
      return tracks
        .filter(song => playCount(song) > 0)
        .sort((a, b) => playCount(b) - playCount(a));
    }
    if (playlistId === "unplayed") {
      return tracks.filter(song => {
        const songStats = stats(song);
        return playCount(song) === 0 &&
          !(Number(songStats.lastPlayed) > 0) &&
          !(Number(songStats.totalPlayback) > 0) &&
          !(Number(songStats.partialPlays) > 0);
      });
    }
    return getCustomSmartPlaylistSongs(playlistId);
  }

  function getCustomSmartPlaylistSongs(playlistId) {
    if (!String(playlistId || "").startsWith("custom:")) return [];
    const rule = (state.smartPlaylistRules || []).find(item => "custom:" + item.id === playlistId);
    if (!rule?.conditions?.length) return [];
    const now = Date.now();
    const matches = (song, condition) => {
      const songStats = state.playStats?.[song.name] || {};
      let actual;
      if (condition.field === "favorite") actual = (state.favorites || []).includes(song.name);
      else if (condition.field === "artist") actual = String(song.artist || "");
      else if (condition.field === "title") actual = String(song.title || song.name || "");
      else if (condition.field === "album") actual = String(song.album || "");
      else if (condition.field === "genre") actual = String(song.genre || "");
      else if (condition.field === "year") actual = String(song.year || "");
      else if (condition.field === "plays") actual = Math.max(0, Number(state.playCounts?.[song.name]) || 0);
      else if (condition.field === "lastPlayedDays") {
        const lastPlayed = Number(songStats.lastPlayed) || 0;
        actual = lastPlayed > 0 ? Math.max(0, Math.floor((now - lastPlayed) / 86400000)) : Number.POSITIVE_INFINITY;
      } else if (condition.field === "duration") actual = Math.max(0, Number(song.duration) || 0);
      else return false;

      if (["artist", "title", "album", "genre", "year"].includes(condition.field)) {
        const expected = String(condition.value ?? "").trim().toLocaleLowerCase("ja");
        const value = String(actual).toLocaleLowerCase("ja");
        if (condition.operator === "equals") return value === expected;
        if (condition.operator === "contains") return !!expected && value.includes(expected);
        return false;
      }
      if (condition.field === "favorite") {
        const expected = condition.value === true || String(condition.value).toLowerCase() === "true";
        return condition.operator === "equals" && actual === expected;
      }
      const expected = Number(condition.value);
      if (!Number.isFinite(expected)) return false;
      if (condition.operator === "gte") return actual >= expected;
      if (condition.operator === "lte") return actual <= expected;
      if (condition.operator === "equals") return actual === expected;
      return false;
    };
    return state.playlist.filter(song => {
      const results = rule.conditions.map(condition => matches(song, condition));
      return rule.match === "any" ? results.some(Boolean) : results.every(Boolean);
    });
  }

  function addSmartPlaylistToQueue(playlistId) {
    const currentSongs = getSmartPlaylistSongs(playlistId);
    const queued = new Set(state.queue || []);
    const additions = currentSongs
      .map(song => song.name)
      .filter(name => !queued.has(name) && state.playlist.some(song => song.name === name));
    if (!additions.length) {
      toast(currentSongs.length ? "対象の曲はすでにキューにあります" : "追加できる曲がありません");
      return;
    }
    state.queue.push(...additions);
    saveState();
    renderQueue();
    toast(`${additions.length}曲をキューに追加しました`);
  }

  function renderSmartPlaylists() {
    const container = document.getElementById("smartPlaylistContainer");
    if (!container) return;
    const definitions = [
      { id: "favorites", title: "お気に入り", description: "お気に入り登録した曲" },
      { id: "recent", title: "最近再生", description: "最近再生した曲から" },
      { id: "popular", title: "よく聴く曲", description: "再生回数の多い順" },
      { id: "unplayed", title: "未再生", description: "まだ再生していない曲" },
      ...(state.smartPlaylistRules || []).map(rule => ({
        id: "custom:" + rule.id,
        title: rule.name,
        description: rule.match === "all" ? "すべての条件に一致" : "いずれかの条件に一致",
        custom: true
      }))
    ];
    container.replaceChildren();
    definitions.forEach(definition => {
      const songs = getSmartPlaylistSongs(definition.id);
      const card = document.createElement("div");
      card.className = "smartPlaylistCard";
      const details = document.createElement("div");
      details.className = "smartPlaylistDetails";
      const title = document.createElement("strong");
      title.textContent = definition.title;
      const description = document.createElement("span");
      description.textContent = definition.description;
      details.append(title, description);
      const count = document.createElement("span");
      count.className = "plTrackCount";
      count.textContent = `${songs.length}曲`;
      const addButton = document.createElement("button");
      addButton.type = "button";
      addButton.className = "btn small ghost";
      addButton.textContent = "キューに追加";
      addButton.disabled = songs.length === 0;
      addButton.addEventListener("click", () => addSmartPlaylistToQueue(definition.id));
      card.append(details, count, addButton);
      if (definition.custom) {
        const deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "btn small ghost danger";
        deleteButton.textContent = "削除";
        deleteButton.setAttribute("aria-label", definition.title + "を削除");
        deleteButton.addEventListener("click", () => {
          state.smartPlaylistRules = (state.smartPlaylistRules || []).filter(rule => "custom:" + rule.id !== definition.id);
          saveState();
          renderSmartPlaylists();
          toast("スマートプレイリストを削除しました");
        });
        card.appendChild(deleteButton);
      }
      container.appendChild(card);
    });
  }

  function createSmartPlaylistRule() {
    document.getElementById("smartPlaylistRuleModal")?.remove();
    const modal = document.createElement("div");
    modal.id = "smartPlaylistRuleModal";
    modal.className = "inSiteConfirmModal";
    modal.innerHTML = `
      <div class="inSiteConfirmCard smartPlaylistRuleCard" role="dialog" aria-modal="true" aria-labelledby="smartPlaylistRuleTitle">
        <div class="sectionTitle" id="smartPlaylistRuleTitle">条件式スマートプレイリスト</div>
        <label class="trackMetadataField">名前<input class="inSitePromptInput" data-rule-name maxlength="80" placeholder="例：最近聴いていないお気に入り"></label>
        <label class="trackMetadataField">条件の組み合わせ
          <select class="inSitePromptInput" data-rule-match><option value="all">すべての条件に一致</option><option value="any">いずれかの条件に一致</option></select>
        </label>
        <div class="smartRuleConditions" data-rule-conditions></div>
        <button type="button" class="btn small" data-rule-add>＋ 条件を追加</button>
        <div class="trackMetadataMessage" data-rule-message role="status"></div>
        <div class="inSiteConfirmActions">
          <button type="button" class="btn small" data-rule-cancel>キャンセル</button>
          <button type="button" class="btn small" data-rule-save>作成</button>
        </div>
      </div>`;
    const conditions = modal.querySelector("[data-rule-conditions]");
    const addCondition = () => {
      if (conditions.children.length >= 8) return;
      const row = document.createElement("div");
      row.className = "smartRuleCondition";
      row.innerHTML = `
        <select aria-label="条件項目" data-rule-field>
          <option value="favorite">お気に入り</option><option value="artist">アーティスト</option><option value="title">曲名</option>
          <option value="album">アルバム</option><option value="genre">ジャンル</option><option value="year">年</option>
          <option value="plays">再生回数</option><option value="lastPlayedDays">最終再生からの日数</option><option value="duration">曲の長さ（秒）</option>
        </select>
        <select aria-label="条件" data-rule-operator>
          <option value="contains">含む</option><option value="equals">一致</option><option value="gte">以上</option><option value="lte">以下</option>
        </select>
        <input type="text" data-rule-value aria-label="条件値" placeholder="値">
        <button type="button" class="btn small danger" data-rule-remove aria-label="条件を削除">×</button>`;
      const field = row.querySelector("[data-rule-field]");
      const operator = row.querySelector("[data-rule-operator]");
      const value = row.querySelector("[data-rule-value]");
      const sync = () => {
        const textField = ["artist", "title", "album", "genre", "year"].includes(field.value);
        if (field.value === "favorite") {
          operator.value = "equals";
          operator.disabled = true;
          value.value = "true";
          value.placeholder = "true / false";
        } else {
          operator.disabled = false;
          if (!textField && ["contains"].includes(operator.value)) operator.value = "gte";
          if (textField && ["gte", "lte"].includes(operator.value)) operator.value = "contains";
          value.placeholder = textField ? "文字列" : "数値";
        }
      };
      field.addEventListener("change", sync);
      row.querySelector("[data-rule-remove]").addEventListener("click", () => row.remove());
      sync();
      conditions.appendChild(row);
    };
    const close = () => {
      modal.remove();
      if (!document.querySelector(".inSiteConfirmModal")) document.body.classList.remove("site-modal-open");
    };
    modal.querySelector("[data-rule-add]").addEventListener("click", addCondition);
    modal.querySelector("[data-rule-cancel]").addEventListener("click", close);
    modal.addEventListener("click", event => { if (event.target === modal) close(); });
    modal.querySelector("[data-rule-save]").addEventListener("click", () => {
      const name = modal.querySelector("[data-rule-name]").value.trim();
      const message = modal.querySelector("[data-rule-message]");
      const rows = [...conditions.querySelectorAll(".smartRuleCondition")];
      if (!name) { message.textContent = "プレイリスト名を入力してください。"; return; }
      if (!rows.length) { message.textContent = "条件を1つ以上追加してください。"; return; }
      const parsed = [];
      for (const row of rows) {
        const field = row.querySelector("[data-rule-field]").value;
        const operator = row.querySelector("[data-rule-operator]").value;
        const raw = row.querySelector("[data-rule-value]").value.trim();
        if (!raw) { message.textContent = "すべての条件に値を入力してください。"; return; }
        if (["plays", "lastPlayedDays", "duration"].includes(field) && (!Number.isFinite(Number(raw)) || Number(raw) < 0)) {
          message.textContent = "数値条件には0以上の数値を入力してください。"; return;
        }
        if (field === "favorite" && !["true", "false"].includes(raw.toLowerCase())) {
          message.textContent = "お気に入りの値はtrueまたはfalseにしてください。"; return;
        }
        parsed.push({ field, operator, value: ["plays", "lastPlayedDays", "duration"].includes(field) ? Number(raw) : (field === "favorite" ? raw.toLowerCase() === "true" : raw) });
      }
      const id = "rule-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
      state.smartPlaylistRules = [...(state.smartPlaylistRules || []), {
        id, name: name.slice(0, 80), match: modal.querySelector("[data-rule-match]").value, conditions: parsed
      }].slice(-100);
      saveState();
      close();
      renderSmartPlaylists();
      toast("スマートプレイリストを作成しました");
    });
    addCondition();
    document.body.appendChild(modal);
    document.body.classList.add("site-modal-open");
    requestAnimationFrame(() => modal.querySelector("[data-rule-name]")?.focus());
  }

  document.getElementById("btnCreateSmartPlaylist")?.addEventListener("click", createSmartPlaylistRule);

  function getPlaylistNames(pName) {
    const raw = Array.isArray(state.playlists[pName]) ? state.playlists[pName] : [];
    const available = new Set(state.playlist.map(song => song.name));
    const unique = [];
    const seen = new Set();
    raw.forEach(name => {
      if (!seen.has(name) && available.has(name)) {
        seen.add(name);
        unique.push(name);
      }
    });
    return unique;
  }

  function getPlaylistSettings(pName) {
    if (!state.playlistSettings[pName] || typeof state.playlistSettings[pName] !== "object") {
      state.playlistSettings[pName] = { shuffle: false, repeat: false };
    }
    return state.playlistSettings[pName];
  }

  function clearPlaylistContext() {
    state.activePlaylistName = null;
    state.playlistCycleOrder = [];
    state.playlistCycleIndex = -1;
    state.playlistCycleSeen = [];
  }

  function shuffleNames(names) {
    const copy = names.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function activatePlaylistContext(pName, startName = null) {
    const names = getPlaylistNames(pName);
    if (!names.length) {
      clearPlaylistContext();
      return false;
    }
    const settings = getPlaylistSettings(pName);
    let order = settings.shuffle ? shuffleNames(names) : names.slice();
    if (startName && order.includes(startName)) {
      const startIndex = order.indexOf(startName);
      order = order.slice(startIndex).concat(order.slice(0, startIndex));
    }
    state.activePlaylistName = pName;
    state.playlistCycleOrder = order;
    state.playlistCycleIndex = startName && order.includes(startName) ? 0 : -1;
    state.playlistCycleSeen = startName ? [startName] : [];
    saveState();
    return true;
  }

  function playSongFromPlaylist(song, pName, pushHistory = true) {
    if (!song || !state.playlists[pName]) return;
    activatePlaylistContext(pName, song.name);
    playSong(song, pushHistory, { preservePlaylistContext: true });
    closePlaylistTrackSheet();
  }

  function getNextPlaylistSong() {
    const pName = state.activePlaylistName;
    if (!pName) return null;
    const names = getPlaylistNames(pName);
    if (!names.length) return null;
    const settings = getPlaylistSettings(pName);

    if (!Array.isArray(state.playlistCycleOrder) ||
        state.playlistCycleOrder.length < names.length ||
        !names.every(name => state.playlistCycleOrder.includes(name)) ||
        new Set(state.playlistCycleOrder).size !== state.playlistCycleOrder.length) {
      activatePlaylistContext(pName, state.currentSong?.name || names[0]);
    }

    let nextIndex = state.playlistCycleIndex + 1;
    if (nextIndex >= state.playlistCycleOrder.length) {
      if (!settings.repeat) return null;
      const current = state.currentSong?.name || null;
      let order = settings.shuffle ? shuffleNames(names) : names.slice();
      if (order.length > 1 && current && order[0] === current) {
        [order[0], order[1]] = [order[1], order[0]];
      }
      state.playlistCycleOrder = order;
      state.playlistCycleIndex = 0;
      state.playlistCycleSeen = [order[0]];
      return state.playlist.find(song => song.name === order[0]) || null;
    }

    state.playlistCycleIndex = nextIndex;
    const nextName = state.playlistCycleOrder[nextIndex];
    if (nextName) state.playlistCycleSeen.push(nextName);
    return state.playlist.find(song => song.name === nextName) || null;
  }

  function resetHomeCycle() {
    homeCycleOrder = [];
    homeCycleIndex = -1;
    homeCycleSourceKey = "";
  }

  function ensureHomeCycle() {
    const visible = getVisibleSongs();
    const names = visible.map(song => song.name);
    const sourceKey = `${state.shuffle ? "shuffle" : "order"}|${names.join("\u0001")}`;
    const valid = homeCycleOrder.length >= names.length &&
      names.every(name => homeCycleOrder.includes(name)) &&
      new Set(homeCycleOrder).size === homeCycleOrder.length;
    const currentName = state.currentSong?.name || null;

    if (sourceKey !== homeCycleSourceKey || !valid) {
      homeCycleOrder = state.shuffle ? shuffleNames(names) : names.slice();
      homeCycleSourceKey = sourceKey;
      homeCycleIndex = currentName ? homeCycleOrder.indexOf(currentName) : -1;
      if (homeCycleIndex < 0 && homeCycleOrder.length) homeCycleIndex = -1;
      return;
    }

    if (currentName) {
      const currentIndex = homeCycleOrder.indexOf(currentName);
      if (currentIndex >= 0 && currentIndex !== homeCycleIndex) homeCycleIndex = currentIndex;
    }
  }

  function getNextHomeSong() {
    ensureHomeCycle();
    if (!homeCycleOrder.length) return null;
    let nextIndex = homeCycleIndex + 1;
    if (nextIndex >= homeCycleOrder.length) {
      homeCycleOrder = state.shuffle ? shuffleNames(homeCycleOrder) : homeCycleOrder.slice();
      const currentName = state.currentSong?.name || null;
      if (homeCycleOrder.length > 1 && currentName && homeCycleOrder[0] === currentName) {
        [homeCycleOrder[0], homeCycleOrder[1]] = [homeCycleOrder[1], homeCycleOrder[0]];
      }
      homeCycleIndex = 0;
    } else {
      homeCycleIndex = nextIndex;
    }
    const nextName = homeCycleOrder[homeCycleIndex];
    return state.playlist.find(song => song.name === nextName) || null;
  }

  function getVisibleSongs(){
    let list = state.playlist.slice();
    if(state.search){
      const q = state.search.toLowerCase();
      list = list.filter(s => s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q) || s.name.toLowerCase().includes(q));
    }
    if(state.favOnly) list = list.filter(s => state.favorites.includes(s.name));
    return list;
  }

  let trackStartGeneration = 0;
  let pendingTrackStartTimer = null;
  let pendingTrackStartRequestId = null;

  function cancelPendingTrackStart() {
    if (pendingTrackStartRequestId === null) return false;
    trackStartGeneration++;
    if (pendingTrackStartTimer !== null) clearTimeout(pendingTrackStartTimer);
    pendingTrackStartTimer = null;
    pendingTrackStartRequestId = null;
    window.__musicPlayerTrackStartPending = false;
    if (masterGain?.gain && audioCtx) {
      const now = audioCtx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setTargetAtTime(currentVolumeTarget, now, 0.04);
    }
    return true;
  }

  function playSong(song, pushHistory = true, options = {}){
    if(!song) return;
    if (activeAbRepeat.songName && activeAbRepeat.songName !== song.name) {
      activeAbRepeat = { songName: null, start: null, end: null, enabled: false };
      updateAbRepeatStatus();
    }
    // 曲切替中は通知の再生状態を維持し、実際の再生状態が変わったときだけ更新する。
    updatePlayPauseUI(null, true);
    if (!options.preservePlaylistContext) clearPlaylistContext();
    const requestId = ++trackStartGeneration;
    pendingTrackStartRequestId = requestId;
    window.__musicPlayerTrackStartPending = true;
    try {
      ensureGraph();
    } catch (error) {
      if (pendingTrackStartRequestId === requestId) {
        pendingTrackStartRequestId = null;
        window.__musicPlayerTrackStartPending = false;
      }
      throw error;
    }
    if (pendingTrackStartTimer !== null) {
      clearTimeout(pendingTrackStartTimer);
      pendingTrackStartTimer = null;
    }

    if(!options.skipCrossfade && state.crossfade && audio.src && !audio.paused && masterGain) {
      const fadeMs = Math.max(50, Math.min(5000, Number(state.crossfadeDurationMs) || 200));
      const fadeSeconds = fadeMs / 1000;
      const fadeStart = audioCtx.currentTime;
      const currentGain = Math.max(0.001, Number(masterGain.gain.value) || 1);
      masterGain.gain.cancelScheduledValues(fadeStart);
      masterGain.gain.setValueAtTime(currentGain, fadeStart);
      masterGain.gain.linearRampToValueAtTime(0.001, fadeStart + fadeSeconds);
      pendingTrackStartTimer = setTimeout(() => {
        pendingTrackStartTimer = null;
        if (requestId !== trackStartGeneration) return;
        startNewSong(song, pushHistory, requestId, options);
      }, fadeMs);
    } else {
      return startNewSong(song, pushHistory, requestId, options);
    }
  }

  async function startNewSong(song, pushHistory, requestId, options = {}) {
    if (requestId !== trackStartGeneration) return;
    try {
      setPlaybackIntent(true);
    recordPartialPlayIfNeeded();
    savePlaybackMemory(true);
    try { if (!audio.paused) audio.pause(); } catch (error) {}
    state.currentSong = song;
    resetTrackLoudnessNormalization();
    hasCountedCurrentSong = false;
    silenceTimer = 0;
    try {
      localStorage.setItem(STORAGE.lastSong, song.name);
      localStorage.removeItem(STORAGE.lastPosition);
    } catch (e) {}
    audio.src = song.url;
    const requestedStartPosition = Number(options.startPosition);
    audio.currentTime = Number.isFinite(requestedStartPosition) && requestedStartPosition > 0
      ? Math.min(requestedStartPosition, Number.isFinite(Number(song.duration)) && Number(song.duration) > 0
          ? Math.max(0, Number(song.duration) - 0.25) : requestedStartPosition)
      : 0;
    applyPitchAndRate();
    
    if(masterGain && audioCtx) {
      masterGain.gain.setTargetAtTime(currentVolumeTarget, audioCtx.currentTime, 0.2);
    }

    if(pushHistory) {
      if(historyIndex === -1 || historyStack[historyIndex]?.name !== song.name) {
        historyStack.splice(historyIndex + 1);
        historyStack.push(song);
        historyIndex = historyStack.length - 1;
      }
    }

    updateArtwork(song);
    updateNowPlayingUI(song, true);
    renderQueue();
    try {
      await resumeAudioCtx();
      if (requestId !== trackStartGeneration || state.currentSong !== song) return;
      // The main output bridge must be active before the source element can advance.
      await ensureMainOutputBridgeReady();
      if (requestId !== trackStartGeneration || state.currentSong !== song) return;
      await audio.play();
      if (requestId !== trackStartGeneration || state.currentSong !== song) return;
      setPlaybackIntent(true);
      // Additional outputs are best-effort and must not delay the main output.
      try { Promise.resolve(startOutputBridge?.()).catch(() => {}); } catch (error) {}
      requestWakeLock();
      lastFrameTime = performance.now();
      startWaveAnimation();
      } catch (error) {
        if (requestId !== trackStartGeneration || state.currentSong !== song) return;
        if (document.visibilityState === "hidden" && playbackIntent && audio.paused) {
          // Keep the selected track and playback intent, but never let a suspended
          // AudioContext make the media element advance silently in the background.
          try { audio.pause(); } catch (pauseError) {}
          try {
            if (navigator.mediaSession) {
              navigator.mediaSession.playbackState = "paused";
              if (typeof navigator.mediaSession.setPositionState === "function" &&
                  Number.isFinite(audio.duration) && audio.duration > 0) {
                navigator.mediaSession.setPositionState({
                  duration: audio.duration,
                  position: Number(audio.currentTime) || 0,
                  playbackRate: 0
                });
              }
            }
          } catch (mediaSessionError) {}
          savePlaybackMemory?.(true);
          updatePlayPauseUI();
          // hidden中の再生開始失敗を復旧処理へ明示的に引き継ぐ。
          try {
            Promise.resolve(window.__musicPlayerRecoverBackgroundPlayback?.(true)).catch(() => {});
          } catch (recoveryError) {}
          return;
        }
        setPlaybackIntent(false);
        savePlaybackMemory?.(true);
        updatePlayPauseUI();
      }
    } finally {
      if (pendingTrackStartRequestId === requestId) {
        pendingTrackStartRequestId = null;
        window.__musicPlayerTrackStartPending = false;
      }
    }
  }

  // --- DOMのピンポイント更新 ---
  function updateSongItemPlayCountUI(songName, count) {
    if (!el.list) return;
    const songRows = el.list.querySelectorAll(".song");
    for (let i = 0; i < songRows.length; i++) {
      if (songRows[i].dataset.name === songName) {
        const metaEl = songRows[i].querySelector(".songMeta");
        if (metaEl) metaEl.textContent = `再生数 ${count}回`;
        break;
      }
    }
  }

  function localDateKey(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function getSongStats(songName) {
    if (!songName) return null;
    if (!state.playStats[songName] || typeof state.playStats[songName] !== "object") {
      state.playStats[songName] = { lastPlayed: 0, totalPlayback: 0, partialPlays: 0 };
    }
    const stats = state.playStats[songName];
    stats.lastPlayed = Number(stats.lastPlayed) || 0;
    stats.totalPlayback = Math.max(0, Number(stats.totalPlayback) || 0);
    stats.partialPlays = Math.max(0, Number(stats.partialPlays) || 0);
    return stats;
  }

  function recordPlaybackTime(deltaSeconds) {
    if (!state.currentSong || !Number.isFinite(deltaSeconds) || deltaSeconds <= 0 || deltaSeconds > 2) return;
    const stats = getSongStats(state.currentSong.name);
    if (!stats) return;
    stats.totalPlayback += deltaSeconds;
    stats.lastPlayed = Date.now();
    const monthKey = localDateKey(new Date()).slice(0, 7);
    if (!state.playbackMonthly || typeof state.playbackMonthly !== "object") state.playbackMonthly = {};
    state.playbackMonthly[monthKey] = Math.max(0, Number(state.playbackMonthly[monthKey]) || 0) + deltaSeconds;
    const dayKey = localDateKey();
    if (!state.playbackDaily || typeof state.playbackDaily !== "object") state.playbackDaily = {};
    state.playbackDaily[dayKey] = Math.max(0, Number(state.playbackDaily[dayKey]) || 0) + deltaSeconds;
    saveState();
  }

  function recordPartialPlayIfNeeded() {
    if (!state.currentSong || hasCountedCurrentSong) return;
    const duration = Number(audio.duration);
    const current = Number(audio.currentTime) || 0;
    const reachedPlayThreshold = current > 30 || (duration > 0 && current / duration > 0.5);
    if (reachedPlayThreshold) return;
    const stats = getSongStats(state.currentSong.name);
    if (!stats) return;
    stats.partialPlays++;
    stats.lastPlayed = Date.now();
    saveState();
  }

  function recordPlayCount() {
    if (!state.currentSong || hasCountedCurrentSong) return;
    hasCountedCurrentSong = true;
    const songName = state.currentSong.name;
    state.playCounts[songName] = (state.playCounts[songName] || 0) + 1;

    const stats = getSongStats(songName);
    if (stats) stats.lastPlayed = Date.now();

    const today = localDateKey();
    state.playHistory[today] = (state.playHistory[today] || 0) + 1;
    if (!Array.isArray(state.playbackEvents)) state.playbackEvents = [];
    state.playbackEvents.push({
      time: Date.now(),
      name: songName,
      title: String(state.currentSong.title || songName).slice(0, 160),
      artist: String(state.currentSong.artist || "").slice(0, 160)
    });
    if (state.playbackEvents.length > 3000) state.playbackEvents.splice(0, state.playbackEvents.length - 3000);

    saveState();
    renderStats();
    updateSongItemPlayCountUI(songName, state.playCounts[songName]);
  }

  function updatePlayPauseUI(optimisticPlaying = null, preserveMediaSessionState = false){
    const isPlaying = typeof optimisticPlaying === "boolean"
      ? optimisticPlaying
      : !audio.paused && audio.src;
    if (el.btnPlay) {
      el.btnPlay.textContent = isPlaying ? "❚❚ 一時停止" : "▶ 再生";
      el.btnPlay.classList.toggle("playing", isPlaying);
    }
    if (el.miniPlay) {
      el.miniPlay.textContent = isPlaying ? "❚❚" : "▶";
      el.miniPlay.classList.toggle("playing", isPlaying);
    }

    if (!preserveMediaSessionState && 'mediaSession' in navigator) {
      navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
    }

    if (isPlaying) {
      requestWakeLock();
    } else {
      releaseWakeLock();
    }
  }

  function refreshMediaSessionMetadata(song = state.currentSong) {
    try {
      if (!("mediaSession" in navigator) || !navigator.mediaSession) return false;
      if (!song) {
        navigator.mediaSession.metadata = null;
        window.__musicPlayerMediaSessionDiagnostics = {
          available: true, metadataSet: false, reason: "no-current-track", updatedAt: Date.now()
        };
        return true;
      }
      if (typeof MediaMetadata !== "function") {
        window.__musicPlayerMediaSessionDiagnostics = {
          available: true, metadataSet: false, reason: "MediaMetadata-unavailable", updatedAt: Date.now()
        };
        return false;
      }

      const metadataInit = {
        title: String(song.title || song.name || "Unknown Title"),
        artist: String(song.artist || "Unknown Artist"),
        album: "Music Player Beta",
        artwork: []
      };
      if (song.coverUrl) {
        metadataInit.artwork.push({
          src: String(song.coverUrl),
          sizes: "512x512",
          type: song.coverMimeType || "image/png"
        });
      } else if (song.mediaType === "youtube" && /^[\w-]{11}$/.test(song.youtubeId || "")) {
        metadataInit.artwork.push({
          src: "https://i.ytimg.com/vi/" + song.youtubeId + "/hqdefault.jpg",
          sizes: "480x360",
          type: "image/jpeg"
        });
      }
      // ジャケット未設定・読み込み失敗時もAndroidのメディア通知にアプリアイコンを渡す。
      if (!metadataInit.artwork.length) metadataInit.artwork.push({
        src: new URL("./icon-512.png", document.baseURI).href,
        sizes: "512x512",
        type: "image/png"
      });
      navigator.mediaSession.metadata = new MediaMetadata(metadataInit);
      window.__musicPlayerMediaSessionDiagnostics = {
        available: true, metadataSet: true,
        artworkCount: metadataInit.artwork.length,
        updatedAt: Date.now()
      };
      return true;
    } catch (error) {
      window.__musicPlayerMediaSessionDiagnostics = {
        available: "mediaSession" in navigator,
        metadataSet: false,
        reason: String(error?.name || "MetadataError").slice(0, 64),
        updatedAt: Date.now()
      };
      return false;
    }
  }
  window.__musicPlayerRefreshMediaSessionMetadata = refreshMediaSessionMetadata;

  function updateNowPlayingUI(song, preserveMediaSessionState = false){
    if(song){
      updateTitleTextAndScroll(el.nowTitle, song.title);
      updateTitleTextAndScroll(el.miniTitle, song.title);
      updateTitleTextAndScroll(el.nowSub, song.artist);
      if (el.btnFav) {
        el.btnFav.textContent = state.favorites.includes(song.name) ? "★" : "☆";
        el.btnFav.classList.toggle("active", state.favorites.includes(song.name));
      }

      refreshMediaSessionMetadata(song);
    }
    document.querySelectorAll(".song").forEach(n => {
      n.classList.toggle("active", n.dataset.name === song?.name);
    });
    updatePlayPauseUI(preserveMediaSessionState ? true : null, preserveMediaSessionState);
  }

  async function playPause(){
    if (pendingTrackStartRequestId !== null) {
      cancelPendingTrackStart();
      setPlaybackIntent(false);
      try { audio.pause(); } catch (error) {}
      releaseWakeLock();
      updatePlayPauseUI(false);
      return;
    }
    if(!state.currentSong && state.playlist.length) return playSong(getVisibleSongs()[0]);
    if(audio.paused) {
      // クリック直後に再生意図をUIへ反映し、音声準備・追加出力の待ちで
      // ボタン表示が遅れないようにする。実再生失敗時は実状態へ戻す。
      // 操作直後に表示を切り替え、音声準備はその後に行う。
      updatePlayPauseUI(true);
      setPlaybackIntent(true);
      try {
        ensureGraph();
        await resumeAudioCtx();
        await audio.play();
        requestWakeLock();
        lastFrameTime = performance.now();
        startWaveAnimation();
        updatePlayPauseUI(true);
        // 追加出力は本体再生のUI/開始を待たせない。
        try { Promise.resolve(startOutputBridge?.()).catch(() => {}); } catch {}
      } catch (error) {
        setPlaybackIntent(false);
        savePlaybackMemory?.(true);
        updatePlayPauseUI(false);
      }
    } else {
      setPlaybackIntent(false);
      audio.pause();
      releaseWakeLock();
      updatePlayPauseUI(false);
    }
  }

  function prevTrack(){
    if (state.currentSong && Number.isFinite(audio.currentTime) && audio.currentTime > 7) {
      audio.currentTime = 0;
      return;
    }

    if (state.activePlaylistName) {
      const order = state.playlistCycleOrder || [];
      let idx = state.playlistCycleIndex - 1;
      if (idx < 0) {
        if (!getPlaylistSettings(state.activePlaylistName).repeat) return;
        idx = order.length - 1;
      }
      const name = order[idx];
      const song = state.playlist.find(s => s.name === name);
      if (song) {
        state.playlistCycleIndex = idx;
        playSong(song, false, { preservePlaylistContext: true });
      }
      return;
    }

    if(historyIndex > 0) {
      historyIndex--;
      playSong(historyStack[historyIndex], false);
    } else {
      const vis = getVisibleSongs();
      if(!vis.length) return;
      const idx = vis.findIndex(s => s.name === state.currentSong?.name);
      playSong(vis[(idx - 1 + vis.length) % vis.length]);
    }
  }

  function nextTrack(isAuto = false){
    if (state.activePlaylistName) {
      if (state.queue.length) {
        const name = state.queue.shift();
        saveState();
        renderQueue();
        const s = state.playlist.find(x => x.name === name);
        if (s) return playSong(s, true, { preservePlaylistContext: true });
      }
      const next = getNextPlaylistSong();
      if (next) {
        saveState();
        renderQueue();
        return playSong(next, true, { preservePlaylistContext: true });
      }
      clearPlaylistContext();
      renderQueue();
      // プレイリストの最後まで再生した場合も、通常ライブラリの次曲へ継続する。
    }

    if(!isAuto && historyIndex < historyStack.length - 1) {
      historyIndex++;
      playSong(historyStack[historyIndex], false);
      return;
    }

    if (isAuto && historyIndex < historyStack.length - 1) {
      historyStack.splice(historyIndex + 1);
    }

    const vis = getVisibleSongs();
    if(!vis.length) return;
    if(state.queue.length){
      const name = state.queue.shift();
      saveState();
      renderQueue();
      const s = state.playlist.find(x => x.name === name);
      if(s) return playSong(s);
    }
    const next = getNextHomeSong();
    if (next) return playSong(next);
  }

  function updateVolumeUI(targetVal, isMuteAction = false, skipSnap = false) {
    const prevVol = currentVolumeTarget;
    currentVolumeTarget = Math.max(
      0,
      Math.min(2, skipSnap ? targetVal : snapToDefault(targetVal, 1, 0.07))
    );
    if (el.volume) el.volume.value = currentVolumeTarget;
    if (el.volText) el.volText.textContent = `${Math.round(currentVolumeTarget * 100)}%`;
    if (el.btnMuteToggle) el.btnMuteToggle.textContent = currentVolumeTarget === 0 ? "🔇" : currentVolumeTarget < 0.5 ? "🔉" : "🔊";

    audio.volume = Math.min(1.0, Math.max(0.0, currentVolumeTarget));

    if(masterGain && audioCtx) {
      const now = audioCtx.currentTime;
      masterGain.gain.cancelScheduledValues(now);

      if (currentVolumeTarget > prevVol) {
        masterGain.gain.setTargetAtTime(currentVolumeTarget, now, 0.35);
      } else {
        masterGain.gain.setTargetAtTime(currentVolumeTarget, now, isMuteAction ? 0.02 : 0.05);
      }
    }
    saveState();
  }

  if (el.volume) {
    el.volume.addEventListener("input", () => {
      updateVolumeUI(Number(el.volume.value));
    });
  }

  if (el.btnMuteToggle) {
    el.btnMuteToggle.addEventListener("click", () => {
      if (currentVolumeTarget > 0) {
        lastUnmutedVolume = currentVolumeTarget;
        updateVolumeUI(0, true);
        toast("消音（ミュート）");
      } else {
        updateVolumeUI(lastUnmutedVolume || 1, false);
        toast("消音解除");
      }
    });
  }

  function showPlAlertModal() { if (el.plAlertModal) el.plAlertModal.classList.add("show"); }
  function hidePlAlertModal() { if (el.plAlertModal) el.plAlertModal.classList.remove("show"); }
  if (el.btnClosePlModal) el.btnClosePlModal.addEventListener("click", hidePlAlertModal);
  if (el.plAlertModal) el.plAlertModal.addEventListener("click", e => { if(e.target === el.plAlertModal) hidePlAlertModal(); });

  function showShortcutModal() { if (el.shortcutModal) el.shortcutModal.classList.add("show"); }
  function hideShortcutModal() { if (el.shortcutModal) el.shortcutModal.classList.remove("show"); }
  if (el.btnShortcutHelp) el.btnShortcutHelp.addEventListener("click", showShortcutModal);
  if (el.btnCloseShortcutModal) el.btnCloseShortcutModal.addEventListener("click", hideShortcutModal);
  if (el.shortcutModal) el.shortcutModal.addEventListener("click", e => { if(e.target === el.shortcutModal) hideShortcutModal(); });

  function createPlaylist() {
    if (!el.newPlName) return;
    const name = el.newPlName.value.trim();
    if(!name) {
      showPlAlertModal();
      return;
    }
    if(!state.playlists[name]) state.playlists[name] = [];
    el.newPlName.value = "";
    saveState();
    renderPlaylists();
    toast(`プレイリスト「${name}」を作成しました`);
  }

  if (el.btnCreatePl) el.btnCreatePl.addEventListener("click", createPlaylist);
  if (el.newPlName) {
    el.newPlName.addEventListener("keydown", e => {
      if(e.key === "Enter") {
        e.preventDefault();
        createPlaylist();
      }
    });
  }

  function setupPlNameScroll(element) {
    if (!element) return;

    element.classList.remove("scrolling");
    element.style.removeProperty("--pl-scroll-dist");
    element.style.removeProperty("--pl-scroll-duration");

    requestAnimationFrame(() => {
      const container = element.parentElement;
      if (!container) return;
      const overflow = element.scrollWidth - container.clientWidth;
      if (overflow > 4) {
        element.style.setProperty("--pl-scroll-dist", `-${overflow + 14}px`);
        element.style.setProperty("--pl-scroll-duration", `${Math.max(6, Math.min(18, overflow / 15 + 5))}s`);
        element.classList.add("scrolling");
      }
    });
  }

  const LONG_PRESS_MS = 520;
  let suppressNextSongClick = false;

  function reorderPlaylistCards(names) {
    const next = {};
    names.forEach(name => {
      if (Object.prototype.hasOwnProperty.call(state.playlists, name)) next[name] = state.playlists[name];
    });
    Object.keys(state.playlists).forEach(name => {
      if (!Object.prototype.hasOwnProperty.call(next, name)) next[name] = state.playlists[name];
    });
    state.playlists = next;
    saveState();
  }

  function reorderPlaylistTracks(pName, names) {
    if (!state.playlists[pName]) return;
    state.playlists[pName] = names.slice();
    saveState();
  }

  function reorderSongsByVisibleOrder(names) {
    const visibleSet = new Set(names);
    const ordered = [];
    let nameIndex = 0;
    state.playlist.forEach(song => {
      if (visibleSet.has(song.name)) {
        const replacement = state.playlist.find(s => s.name === names[nameIndex]);
        ordered.push(replacement || song);
        nameIndex++;
      } else {
        ordered.push(song);
      }
    });
    state.playlist = ordered;
    state.playlistOrder = ordered.map(s => s.name);
    saveState();
  }

  function attachLongPressReorder(row, container, selector, getKey, onDropOrder) {
    if (!row || !container || row._isLongPressReorderBound) return;
    let timer = null, dragging = false, pointerId = null, startX = 0, startY = 0;
    const ignoreSelector = 'button, input, textarea, select, a, .noReorder';
    const clearTimer = () => { if (timer) clearTimeout(timer); timer = null; };
    const cleanupDocumentListeners = () => {
      document.removeEventListener("pointermove", onDocumentPointerMove, true);
      document.removeEventListener("pointerup", finish, true);
      document.removeEventListener("pointercancel", finish, true);
    };
    const onDocumentPointerMove = e => {
      if (pointerId !== e.pointerId) return;
      if (!dragging) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) clearTimer();
        return;
      }
      e.preventDefault();
      const rows = Array.from(container.querySelectorAll(selector)).filter(item => item !== row);
      if (!rows.length) return;
      let insertBefore = null;
      for (const candidate of rows) {
        const rect = candidate.getBoundingClientRect();
        const center = rect.top + rect.height / 2;
        if (e.clientY < center) {
          insertBefore = candidate;
          break;
        }
      }
      // すべての行の中央より下なら最後に移動する。DOM移動中もdocumentのpointermoveで追跡する。
      if (insertBefore) container.insertBefore(row, insertBefore);
      else container.appendChild(row);
    };
    const finish = e => {
      if (e?.pointerId !== undefined && pointerId !== null && e.pointerId !== pointerId) return;
      clearTimer();
      cleanupDocumentListeners();
      if (!dragging) { pointerId = null; return; }
      dragging = false;
      row.classList.remove("longPressDragging");
      document.body.classList.remove("reorder-dragging");
      const orderedKeys = Array.from(container.querySelectorAll(selector)).map(getKey).filter(Boolean);
      onDropOrder(orderedKeys);
      setTimeout(() => { row._suppressClick = false; suppressNextSongClick = false; }, 120);
      pointerId = null;
      renderPlaylistsAfterReorder(container, selector);
    };
    row.addEventListener("contextmenu", e => { if (dragging) e.preventDefault(); });
    row.addEventListener("pointerdown", e => {
      if (e.pointerType === "mouse" && e.button !== undefined && e.button !== 0) return;
      if (e.target.closest(ignoreSelector)) return;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      clearTimer();
      cleanupDocumentListeners();
      document.addEventListener("pointermove", onDocumentPointerMove, {capture:true,passive:false});
      document.addEventListener("pointerup", finish, true);
      document.addEventListener("pointercancel", finish, true);
      timer = setTimeout(() => {
        if (pointerId === null) return;
        dragging = true;
        suppressNextSongClick = true;
        row._suppressClick = true;
        row.classList.add("longPressDragging");
        document.body.classList.add("reorder-dragging");
      }, LONG_PRESS_MS);
    });
    row._isLongPressReorderBound = true;
  }

  function renderPlaylistsAfterReorder(container, selector) {
    if (selector === ".plCard") {
      renderPlaylists();
    } else if (selector === ".plTrackItem") {
      if (openPlaylistTrackSheetName) renderPlaylistTrackSheet(openPlaylistTrackSheetName);
    } else if (selector === ".song") {
      renderSongList();
    } else if (selector === '.queuePreviewRow[data-queue-manual="true"]') {
      renderQueue();
    }
  }

  let openPlaylistTrackSheetName = null;

  function syncSheetScrollLock() {
    const locked = !!el.playlistTrackSheet?.classList.contains("show") || !!el.plSelectSheet?.classList.contains("show");
    document.body.classList.toggle("sheet-open", locked);
  }

  function closePlaylistTrackSheet() {
    openPlaylistTrackSheetName = null;
    if (el.playlistTrackSheet) el.playlistTrackSheet.classList.remove("show");
    syncSheetScrollLock();
  }

  function openPlaylistTrackSheet(pName) {
    if (!state.playlists[pName]) return;
    openPlaylistTrackSheetName = pName;
    if (el.playlistTrackList) el.playlistTrackList.scrollTop = 0;
    renderPlaylistTrackSheet(pName);
    syncPlaylistSheetControls(pName);
    if (el.playlistTrackSheet) el.playlistTrackSheet.classList.add("show");
    syncSheetScrollLock();
  }

  function renderPlaylistTrackSheet(pName) {
    if (!el.playlistTrackList || !state.playlists[pName]) return;
    if (el.playlistTrackSheetTitle) el.playlistTrackSheetTitle.textContent = `${pName} (${state.playlists[pName].length}曲)`;
    el.playlistTrackList.innerHTML = "";
    const names = state.playlists[pName];
    if (!names.length) {
      el.playlistTrackList.innerHTML = `<div style="color:var(--muted); font-size:.84rem; text-align:center; padding:18px 8px;">曲がありません</div>`;
      return;
    }
    names.forEach(songName => {
      const found = state.playlist.find(x => x.name === songName);
      const row = document.createElement("div");
      row.className = "plTrackItem";
      row.dataset.name = songName;
      const displayTitle = found ? found.title : songName.replace(/\.[^/.]+$/, '');
      row.innerHTML = `
        <span class="plTrackText">
          ${!found ? '<span style="color:#f8d25c; margin-right:4px;" title="ファイルが見つかりません">▲</span>' : ''}
          <strong>${escapeHTML(displayTitle)}</strong>
          ${found ? `<small class="plTrackDuration" data-duration-for="${escapeHTML(found.name)}">${formatTrackDuration(found.duration)}</small>` : ''}
        </span>
        <div class="plTrackActions">
          <button class="btn small playPlTrackBtn" type="button">▶</button>
          <button class="btn small ghost removePlSongBtn" type="button">✕</button>
        </div>`;
      row.querySelector(".playPlTrackBtn").addEventListener("click", e => {
        e.stopPropagation();
        if (found) playSongFromPlaylist(found, pName);
      });
      row.querySelector(".removePlSongBtn").addEventListener("click", e => {
        e.stopPropagation();
        const idx = state.playlists[pName].indexOf(songName);
        if (idx >= 0) state.playlists[pName].splice(idx, 1);
        saveState();
        renderPlaylistTrackSheet(pName);
        renderPlaylists();
      });
      row.addEventListener("click", () => {
        if (found && !suppressNextSongClick && !row._suppressClick) playSongFromPlaylist(found, pName);
      });
      el.playlistTrackList.appendChild(row);
      attachLongPressReorder(
        row,
        el.playlistTrackList,
        ".plTrackItem",
        r => r.dataset.name,
        ordered => reorderPlaylistTracks(pName, ordered)
      );
    });
  }

  function renamePlaylist(pName) {
    if (!Object.prototype.hasOwnProperty.call(state.playlists, pName)) return;
    showInSitePrompt("プレイリストの名前を変更", "新しいプレイリスト名を入力してください。", pName, trimmedValue => {
      const trimmed = trimmedValue.trim();
      if (!trimmed || trimmed === pName) return;
      if (state.playlists[trimmed]) {
        toast("その名前のプレイリストは既にあります");
        return;
      }
      const next = {};
      Object.keys(state.playlists).forEach(name => {
        next[name === pName ? trimmed : name] = state.playlists[name];
      });
      state.playlists = next;
      if (state.playlistSettings[pName]) {
        state.playlistSettings[trimmed] = state.playlistSettings[pName];
        delete state.playlistSettings[pName];
      }
      if (state.activePlaylistName === pName) state.activePlaylistName = trimmed;
      if (openPlaylistTrackSheetName === pName) openPlaylistTrackSheetName = trimmed;
      saveState();
      renderPlaylists();
      if (openPlaylistTrackSheetName === trimmed) renderPlaylistTrackSheet(trimmed);
      toast(`「${pName}」を「${trimmed}」に変更しました`);
    });
  }

  function deletePlaylist(pName) {
    if (!Object.prototype.hasOwnProperty.call(state.playlists, pName)) return;
    document.querySelectorAll(".plMenuPopup:not([hidden])").forEach(menu => { menu.hidden = true; });
    showInSiteConfirm(`「${pName}」を削除しますか？`, "プレイリストだけが削除され、曲ファイル自体は削除されません。", () => {
      if (!Object.prototype.hasOwnProperty.call(state.playlists, pName)) return;
      delete state.playlists[pName];
      delete state.playlistSettings[pName];
      if (state.activePlaylistName === pName) clearPlaylistContext();
      if (openPlaylistTrackSheetName === pName) closePlaylistTrackSheet();
      saveState();
      renderPlaylists();
      renderQueue();
      toast(`「${pName}」を削除しました`);
    });
  }

  function renderPlaylists(){
    renderSmartPlaylists();
    const containers = [
      el.playlistContainer,
      document.getElementById("playlistContainerMain")
    ].filter(Boolean);

    if (!containers.length) return;

    containers.forEach(container => {
      container.innerHTML = "";
      const names = Object.keys(state.playlists);
      if(!names.length) {
        container.innerHTML = `<div style="color:var(--muted); font-size:.86rem">プレイリストがありません</div>`;
        return;
      }

      names.forEach(pName => {
        const card = document.createElement("div");
        card.className = "sectionCard plCard";
        card.dataset.name = pName;

        const tracksInPl = Array.isArray(state.playlists[pName]) ? state.playlists[pName] : [];
        state.playlists[pName] = tracksInPl;

        const row = document.createElement("div");
        row.className = "plSingleRow";
        const playlistDuration = getPlaylistTotalDuration(tracksInPl);
        row.innerHTML = `
          <div class="plTitleContainer">
            <div class="plTitleMetaRow">
              <div class="plTitleText" title="${escapeHTML(pName)}">${escapeHTML(pName)}</div>
              <span class="plTrackCount">${tracksInPl.length}曲</span>
              <span class="plTotalDuration" data-playlist-total="${escapeHTML(pName)}">${playlistDuration.hasUnknown ? "総時間 --:--" : "総時間 " + formatTrackDuration(playlistDuration.total)}</span>
            </div>
          </div>
          <button class="btn small ghost plMenuBtn" type="button" title="プレイリストメニュー" aria-label="プレイリストメニュー" aria-expanded="false">︙</button>
          <div class="plMenuPopup" hidden>
            <button type="button" class="plMenuItem" data-pl-rename>名前変更</button>
            <button type="button" class="plMenuItem dangerText" data-pl-delete>プレイリストの削除</button>
          </div>`;


        card.appendChild(row);
        container.appendChild(card);

        setupPlNameScroll(row.querySelector(".plTitleText"));

        const menuBtn = row.querySelector(".plMenuBtn");
        const menu = row.querySelector(".plMenuPopup");
        menuBtn.addEventListener("pointerdown", e => e.stopPropagation());
        menuBtn.addEventListener("click", e => {
          e.preventDefault();
          e.stopPropagation();
          const willOpen = menu.hidden;
          document.querySelectorAll(".plMenuPopup:not([hidden])").forEach(m => {
            m.hidden = true;
            const owner = m.parentElement?.querySelector(".plMenuBtn");
            if (owner) owner.setAttribute("aria-expanded", "false");
          });
          menu.hidden = !willOpen;
          menuBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
        });
        row.querySelector("[data-pl-rename]").addEventListener("pointerdown", e => e.stopPropagation());
        row.querySelector("[data-pl-rename]").addEventListener("click", e => {
          e.stopPropagation();
          menu.hidden = true;
          renamePlaylist(pName);
        });
        row.querySelector("[data-pl-delete]").addEventListener("pointerdown", e => e.stopPropagation());
        row.querySelector("[data-pl-delete]").addEventListener("click", e => {
          e.stopPropagation();
          menu.hidden = true;
          deletePlaylist(pName);
        });

        card.addEventListener("click", e => {
          if (e.target.closest("button, .plMenuPopup") || card._suppressClick) return;
          document.querySelectorAll(".plMenuPopup:not([hidden])").forEach(m => { m.hidden = true; });
          openPlaylistTrackSheet(pName);
        });

        attachLongPressReorder(
          card,
          container,
          ".plCard",
          r => r.dataset.name,
          ordered => reorderPlaylistCards(ordered)
        );
      });
    });
  }

  document.addEventListener("click", e => {
    if (e.target.closest(".plMenuBtn, .plMenuPopup")) return;
    document.querySelectorAll(".plMenuPopup:not([hidden])").forEach(menu => {
      menu.hidden = true;
      const owner = menu.parentElement?.querySelector(".plMenuBtn");
      if (owner) owner.setAttribute("aria-expanded", "false");
    });
  });

  if (el.btnClosePlaylistTrackSheet) el.btnClosePlaylistTrackSheet.addEventListener("click", closePlaylistTrackSheet);
  if (el.playlistTrackSheet) el.playlistTrackSheet.addEventListener("click", e => {
    if (e.target === el.playlistTrackSheet) closePlaylistTrackSheet();
  });
  if (el.btnPlaylistTrackAdd) el.btnPlaylistTrackAdd.addEventListener("click", () => {
    if (openPlaylistTrackSheetName) openBulkAddForPlaylist(openPlaylistTrackSheetName);
  });
  function syncPlaylistSheetControls(pName) {
    const settings = getPlaylistSettings(pName);
    if (el.btnPlaylistTrackShuffle) el.btnPlaylistTrackShuffle.classList.toggle("active", !!settings.shuffle);
    if (el.btnPlaylistTrackRepeat) el.btnPlaylistTrackRepeat.classList.toggle("active", !!settings.repeat);
  }

  if (el.btnPlaylistTrackShuffle) el.btnPlaylistTrackShuffle.addEventListener("click", () => {
    const pName = openPlaylistTrackSheetName;
    if (!pName) return;
    const settings = getPlaylistSettings(pName);
    settings.shuffle = !settings.shuffle;
    saveState();
    if (state.activePlaylistName === pName && state.currentSong) activatePlaylistContext(pName, state.currentSong.name);
    syncPlaylistSheetControls(pName);
    renderQueue();
  });

  if (el.btnPlaylistTrackRepeat) el.btnPlaylistTrackRepeat.addEventListener("click", () => {
    const pName = openPlaylistTrackSheetName;
    if (!pName) return;
    const settings = getPlaylistSettings(pName);
    settings.repeat = !settings.repeat;
    saveState();
    syncPlaylistSheetControls(pName);
    renderQueue();
  });

  if (el.btnPlaylistTrackPlay) el.btnPlaylistTrackPlay.addEventListener("click", () => {
    const pName = openPlaylistTrackSheetName;
    if (!pName || !state.playlists[pName]?.length) return toast("このプレイリストに再生できる曲がありません");
    const playlistNames = getPlaylistNames(pName);
    const settings = getPlaylistSettings(pName);
    const startName = settings.shuffle
      ? playlistNames[Math.floor(Math.random() * playlistNames.length)]
      : playlistNames[0];
    const startSong = state.playlist.find(x => x.name === startName);
    if (startSong) playSongFromPlaylist(startSong, pName);
  });

  function addSongToPlaylist(songName) {
    const plNames = Object.keys(state.playlists);
    if(!plNames.length) {
      toast("先にプレイリストを作成してください");
      return;
    }
    targetSongForPlaylist = songName;
    renderPlSelectSheet();
    if (el.plSelectSheet) el.plSelectSheet.classList.add("show");
    syncSheetScrollLock();
  }

  let bulkTargetPlaylist = null;

  function renderPlSelectSheet() {
    if (!el.plSelectList) return;
    el.plSelectList.innerHTML = "";
    bulkTargetPlaylist = null;
    targetSongForPlaylist = targetSongForPlaylist || null;
    const title = document.getElementById("plSelectSheetTitle");
    const bulkBtn = el.btnBulkAddPl;
    if (bulkBtn) bulkBtn.style.display = "none";
    if (title) title.textContent = "プレイリストを選択";

    const plNames = Object.keys(state.playlists);
    plNames.forEach(pName => {
      const item = document.createElement("div");
      item.className = "plSelectItem";
      const count = state.playlists[pName].length;
      item.innerHTML = `
        <div style="font-weight:600;">${escapeHTML(pName)}</div>
        <div style="color:var(--muted); font-size:.82rem;">${count}曲</div>
      `;
      item.addEventListener("click", () => {
        if(targetSongForPlaylist) {
          if (!state.playlists[pName].includes(targetSongForPlaylist)) {
            state.playlists[pName].push(targetSongForPlaylist);
            saveState();
            renderPlaylists();
            toast(`「${pName}」に追加しました`);
          } else {
            toast(`「${pName}」には既に入っています`);
          }
        }
        closePlSelectSheet();
      });
      el.plSelectList.appendChild(item);
    });
  }

  function openBulkAddForPlaylist(pName) {
    if (!state.playlists[pName]) return;
    bulkTargetPlaylist = pName;
    targetSongForPlaylist = null;
    if (!el.plSelectList) return;
    el.plSelectList.innerHTML = "";

    const title = document.getElementById("plSelectSheetTitle");
    if (title) title.textContent = `「${pName}」へ追加する曲を選択`;
    if (el.btnBulkAddPl) el.btnBulkAddPl.style.display = "block";

    const current = new Set(state.playlists[pName]);
    const youtubeSongs = window.getYoutubePlaylistSongs?.() || [];
    const songs = Array.from(new Map(
      [...getVisibleSongs(), ...youtubeSongs].map(song => [song.name, song])
    ).values());
    if (!songs.length) {
      el.plSelectList.innerHTML = `<div style="color:var(--muted); font-size:.84rem; text-align:center; padding:12px;">追加できる曲がありません</div>`;
    } else {
      songs.forEach(song => {
        const item = document.createElement("label");
        item.className = "bulkPlItem";
        const checked = current.has(song.name) ? " checked" : "";
        item.innerHTML = `
          <input type="checkbox" class="bulkSongCheck" value="${escapeHTML(song.name)}"${checked}>
          <span class="bulkSongName">${escapeHTML(song.title)}</span>
        `;
        el.plSelectList.appendChild(item);
      });
    }

    if (el.plSelectSheet) el.plSelectSheet.classList.add("show");
    syncSheetScrollLock();
  }

  function closePlSelectSheet() {
    if (el.plSelectSheet) el.plSelectSheet.classList.remove("show");
    syncSheetScrollLock();
    targetSongForPlaylist = null;
    bulkTargetPlaylist = null;
    if (el.btnBulkAddPl) el.btnBulkAddPl.style.display = "none";
  }

  if (el.btnBulkAddPl) {
    el.btnBulkAddPl.addEventListener("click", () => {
      if (!bulkTargetPlaylist) return;
      const checks = el.plSelectList?.querySelectorAll(".bulkSongCheck") || [];
      const targetPlaylist = bulkTargetPlaylist;
      const selected = Array.from(checks).filter(cb => cb.checked).map(cb => cb.value);
      const existing = new Set(state.playlists[targetPlaylist] || []);
      selected.forEach(name => existing.add(name));
      state.playlists[targetPlaylist] = Array.from(existing);
      saveState();
      renderPlaylists();
      toast(`${selected.length}曲を「${targetPlaylist}」に追加しました`);
      closePlSelectSheet();
      if (targetPlaylist === openPlaylistTrackSheetName) {
        renderPlaylistTrackSheet(targetPlaylist);
        if (el.playlistTrackSheet) el.playlistTrackSheet.classList.add("show");
      }
    });
  }

  if (el.btnClosePlSheet) el.btnClosePlSheet.addEventListener("click", closePlSelectSheet);
  if (el.plSelectSheet) {
    el.plSelectSheet.addEventListener("click", e => {
      if(e.target === el.plSelectSheet) closePlSelectSheet();
    });
  }

  function saveTrackMetadataToDB(song, title, artist, coverBlob, coverChanged, artistChanged, extraMetadata = {}) {
    return new Promise(resolve => {
      if (!db) return resolve(false);
      let tx;
      let found = false;
      try {
        tx = db.transaction("tracks", "readwrite");
        const store = tx.objectStore("tracks");
        const request = store.get(song.name);
        request.onsuccess = () => {
          const track = request.result;
          if (!track) return;
          track.title = title;
          track.artist = artist;
          track.album = String(extraMetadata.album ?? track.album ?? "").trim().slice(0, 160);
          track.genre = String(extraMetadata.genre ?? track.genre ?? "").trim().slice(0, 100);
          track.year = String(extraMetadata.year ?? track.year ?? "").trim().slice(0, 12);
          if (artistChanged) track.artistEditedByUser = true;
          if (coverChanged) {
            track.coverBlob = coverBlob;
            track.coverEditedByUser = true;
          }
          const mime = String(track.mimeType || track.blob?.type || "").toLowerCase();
          if (/\.(ogg|oga|opus)$/i.test(String(track.name || "")) || mime.includes("ogg") || mime.includes("opus")) {
            track.oggMetadataChecked = true;
          }
          found = true;
          store.put(track);
        };
        tx.oncomplete = () => resolve(found);
        tx.onerror = tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  function encodeId3SynchsafeSize(size) {
    return new Uint8Array([
      (size >> 21) & 0x7f,
      (size >> 14) & 0x7f,
      (size >> 7) & 0x7f,
      size & 0x7f
    ]);
  }

  function createId3Frame(frameId, payload) {
    const header = new Uint8Array(10);
    for (let i = 0; i < 4; i++) header[i] = frameId.charCodeAt(i);
    header.set(encodeId3SynchsafeSize(payload.length), 4);
    return new Blob([header, payload]);
  }

  async function downloadEditedMp3(song, metadata) {
    if (!song || song.mediaType === "youtube") return false;
    const isMp3 = /\.mp3$/i.test(String(song.name || "")) ||
      String(song.mimeType || "").toLowerCase().split(";")[0] === "audio/mpeg";
    if (!isMp3) {
      toast("埋め込みタグ付きファイルの書き出しは現在MP3のみ対応しています");
      return false;
    }
    const tracks = await loadTracksFromDB();
    const stored = Array.isArray(tracks) ? tracks.find(track => track.name === song.name) : null;
    if (!(stored?.blob instanceof Blob)) {
      toast("元の音声ファイルを読み込めませんでした");
      return false;
    }
    const values = {
      title: String(metadata.title || song.title || song.name).trim(),
      artist: String(metadata.artist || song.artist || "").trim(),
      album: String(metadata.album ?? song.album ?? "").trim(),
      genre: String(metadata.genre ?? song.genre ?? "").trim(),
      year: String(metadata.year ?? song.year ?? "").trim(),
      coverBlob: Object.prototype.hasOwnProperty.call(metadata, "coverBlob") && metadata.coverBlob !== undefined
        ? metadata.coverBlob
        : stored.coverBlob
    };
    const encoder = new TextEncoder();
    const frames = [];
    const addText = (id, value) => {
      if (!value) return;
      const textBytes = encoder.encode(String(value));
      frames.push(createId3Frame(id, new Uint8Array([3, ...textBytes])));
    };
    addText("TIT2", values.title);
    addText("TPE1", values.artist);
    addText("TALB", values.album);
    addText("TCON", values.genre);
    addText("TDRC", values.year);
    if (values.coverBlob instanceof Blob && values.coverBlob.size > 0) {
      const mime = values.coverBlob.type || "image/jpeg";
      const imageBytes = new Uint8Array(await values.coverBlob.arrayBuffer());
      const mimeBytes = encoder.encode(mime);
      const payload = new Uint8Array(1 + mimeBytes.length + 1 + 1 + 1 + imageBytes.length);
      let offset = 0;
      payload[offset++] = 3;
      payload.set(mimeBytes, offset); offset += mimeBytes.length;
      payload[offset++] = 0;
      payload[offset++] = 3;
      payload[offset++] = 0;
      payload.set(imageBytes, offset);
      frames.push(createId3Frame("APIC", payload));
    }
    const frameBlob = new Blob(frames);
    const tagSize = frameBlob.size;
    const tagHeader = new Uint8Array(10);
    tagHeader.set([0x49, 0x44, 0x33, 4, 0, 0], 0);
    tagHeader.set(encodeId3SynchsafeSize(tagSize), 6);
    const original = new Uint8Array(await stored.blob.arrayBuffer());
    let start = 0;
    if (original.length >= 10 && original[0] === 0x49 && original[1] === 0x44 && original[2] === 0x33) {
      const oldSize = ((original[6] & 0x7f) << 21) | ((original[7] & 0x7f) << 14) |
        ((original[8] & 0x7f) << 7) | (original[9] & 0x7f);
      start = Math.min(original.length, 10 + oldSize + ((original[5] & 0x10) ? 10 : 0));
    }
    let end = original.length;
    if (end - start >= 128 && original[end - 128] === 0x54 && original[end - 127] === 0x41 &&
        original[end - 126] === 0x47) end -= 128;
    const output = new Blob([tagHeader, frameBlob, original.slice(start, end)], { type: "audio/mpeg" });
    const url = URL.createObjectURL(output);
    const link = document.createElement("a");
    const baseName = String(song.name || "audio.mp3").replace(/\.mp3$/i, "");
    link.href = url;
    link.download = baseName + " (edited).mp3";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return true;
  }

  function editTrackMetadata(song) {
    if (!song) return;
    if (song.mediaType === "youtube") {
      toast("YouTubeの曲情報は編集できません");
      return;
    }

    document.getElementById("trackMetadataModal")?.remove();
    const modal = document.createElement("div");
    modal.id = "trackMetadataModal";
    modal.className = "inSiteConfirmModal";
    modal.innerHTML = `
      <div class="inSiteConfirmCard trackMetadataCard" role="dialog" aria-modal="true" aria-labelledby="trackMetadataTitle">
        <div class="sectionTitle" id="trackMetadataTitle">曲情報・ジャケット編集</div>
        <label class="trackMetadataField">曲名
          <input type="text" class="inSitePromptInput" data-metadata-title maxlength="120" autocomplete="off">
        </label>
        <label class="trackMetadataField">アーティスト
          <input type="text" class="inSitePromptInput" data-metadata-artist maxlength="120" autocomplete="off">
        </label>
        <label class="trackMetadataField">アルバム
          <input type="text" class="inSitePromptInput" data-metadata-album maxlength="160" autocomplete="off">
        </label>
        <label class="trackMetadataField">ジャンル
          <input type="text" class="inSitePromptInput" data-metadata-genre maxlength="100" autocomplete="off">
        </label>
        <label class="trackMetadataField">年
          <input type="text" class="inSitePromptInput" data-metadata-year maxlength="12" inputmode="numeric" autocomplete="off">
        </label>
        <div class="trackMetadataField">ジャケット画像
          <div class="trackMetadataPreview">
            <img data-cover-preview alt="ジャケット画像プレビュー" hidden>
            <span data-cover-placeholder>画像未設定</span>
          </div>
          <input type="file" data-cover-file accept="image/*" hidden>
          <div class="trackMetadataCoverActions">
            <button type="button" class="btn small" data-cover-select>画像を選択</button>
            <button type="button" class="btn small" data-cover-remove>画像を削除</button>
          </div>
          <div class="trackMetadataMessage" data-metadata-message role="status"></div>
        </div>
        <div class="inSiteConfirmActions">
          <button type="button" class="btn small" data-metadata-cancel>キャンセル</button>
          <button type="button" class="btn small ghost" data-metadata-download>編集済みMP3を保存</button>
          <button type="button" class="btn small" data-metadata-save>保存</button>
        </div>
      </div>`;

    const titleInput = modal.querySelector("[data-metadata-title]");
    const artistInput = modal.querySelector("[data-metadata-artist]");
    const albumInput = modal.querySelector("[data-metadata-album]");
    const genreInput = modal.querySelector("[data-metadata-genre]");
    const yearInput = modal.querySelector("[data-metadata-year]");
    const fileInput = modal.querySelector("[data-cover-file]");
    const preview = modal.querySelector("[data-cover-preview]");
    const placeholder = modal.querySelector("[data-cover-placeholder]");
    const message = modal.querySelector("[data-metadata-message]");
    const saveButton = modal.querySelector("[data-metadata-save]");
    let coverBlob;
    let coverChanged = false;
    let previewObjectUrl = null;
    titleInput.value = song.title || song.name;
    artistInput.value = song.artist || "";
    albumInput.value = song.album || "";
    genreInput.value = song.genre || "";
    yearInput.value = song.year || "";

    const setPreview = src => {
      preview.hidden = !src;
      placeholder.hidden = !!src;
      if (src) preview.src = src;
      else preview.removeAttribute("src");
    };
    setPreview(song.coverUrl || "");
    const revokePreview = () => {
      if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    };
    const close = () => {
      revokePreview();
      modal.remove();
      if (!document.querySelector(".inSiteConfirmModal")) document.body.classList.remove("site-modal-open");
    };
    const showMessage = text => { message.textContent = text; };

    modal.querySelector("[data-metadata-download]")?.addEventListener("click", async () => {
      const title = titleInput.value.trim();
      if (!title) { showMessage("曲名を入力してください。"); titleInput.focus(); return; }
      const button = modal.querySelector("[data-metadata-download]");
      button.disabled = true;
      showMessage("MP3を書き出しています...");
      try {
        const downloaded = await downloadEditedMp3(song, {
          title,
          artist: artistInput.value.trim() || "不明なアーティスト",
          album: albumInput.value,
          genre: genreInput.value,
          year: yearInput.value,
          coverBlob: coverChanged ? coverBlob : undefined
        });
        showMessage(downloaded ? "編集済みMP3を保存しました。" : "MP3を書き出せませんでした。");
      } catch (error) {
        console.warn("Edited MP3 export failed:", error);
        showMessage("MP3を書き出せませんでした。");
      } finally {
        button.disabled = false;
      }
    });
    modal.querySelector("[data-cover-select]").addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (!file.type.startsWith("image/")) {
        showMessage("画像ファイルを選択してください。");
        fileInput.value = "";
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        showMessage("画像は10MB以下のファイルを選択してください。");
        fileInput.value = "";
        return;
      }
      if (typeof createImageBitmap === "function") {
        let bitmap;
        try {
          bitmap = await createImageBitmap(file);
        } catch {
          showMessage("画像を読み込めませんでした。別の画像を選択してください。");
          fileInput.value = "";
          return;
        } finally {
          bitmap?.close();
        }
      }
      revokePreview();
      coverBlob = file;
      coverChanged = true;
      previewObjectUrl = URL.createObjectURL(file);
      setPreview(previewObjectUrl);
      showMessage("");
    });
    modal.querySelector("[data-cover-remove]").addEventListener("click", () => {
      revokePreview();
      coverBlob = null;
      coverChanged = true;
      fileInput.value = "";
      setPreview("");
      showMessage("");
    });
    modal.querySelector("[data-metadata-cancel]").addEventListener("click", close);
    modal.addEventListener("click", event => { if (event.target === modal) close(); });
    modal.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    });
    saveButton.addEventListener("click", async () => {
      const title = titleInput.value.trim();
      if (!title) {
        showMessage("曲名を入力してください。");
        titleInput.focus();
        return;
      }
      const artist = artistInput.value.trim() || "不明なアーティスト";
      const artistChanged = artist !== (song.artist || "不明なアーティスト");
      saveButton.disabled = true;
      showMessage("保存中...");
      const saved = await saveTrackMetadataToDB(
        song, title, artist, coverBlob, coverChanged, artistChanged,
        { album: albumInput.value, genre: genreInput.value, year: yearInput.value }
      );
      if (!saved) {
        saveButton.disabled = false;
        showMessage("曲情報を保存できませんでした。");
        return;
      }

      song.title = title;
      song.artist = artist;
      song.album = albumInput.value.trim();
      song.genre = genreInput.value.trim();
      song.year = yearInput.value.trim();
      if (coverChanged) {
        let urls = activeObjectURLMap.get(song.name);
        if (!urls) {
          urls = { url: song.url || "", coverUrl: null };
          activeObjectURLMap.set(song.name, urls);
        }
        if (urls.coverUrl) URL.revokeObjectURL(urls.coverUrl);
        urls.coverUrl = coverBlob ? URL.createObjectURL(coverBlob) : null;
        song.coverUrl = urls.coverUrl;
        song.coverMimeType = coverBlob?.type || "";
      }
      if (state.currentSong?.name === song.name) {
        state.currentSong.title = title;
        state.currentSong.artist = artist;
        state.currentSong.album = song.album;
        state.currentSong.genre = song.genre;
        state.currentSong.year = song.year;
        state.currentSong.coverUrl = song.coverUrl;
        state.currentSong.coverMimeType = song.coverMimeType;
        updateArtwork(state.currentSong);
        updateNowPlayingUI(state.currentSong);
      }
      close();
      renderAll();
      if (openPlaylistTrackSheetName) renderPlaylistTrackSheet(openPlaylistTrackSheetName);
      toast("曲情報を保存しました");
    });
    document.body.appendChild(modal);
    document.body.classList.add("site-modal-open");
    requestAnimationFrame(() => titleInput.focus());
  }

  function renderTrackMetadataManager() {
    const container = document.getElementById("trackMetadataManagerList");
    if (!container) return;
    const query = String(document.getElementById("trackMetadataManagerSearch")?.value || "").trim().toLocaleLowerCase("ja");
    const tracks = state.playlist.filter(song => {
      if (song.mediaType === "youtube") return false;
      return !query || [song.title, song.artist, song.album, song.genre, song.year, song.name].some(value =>
        String(value || "").toLocaleLowerCase("ja").includes(query)
      );
    });
    container.replaceChildren();
    if (!tracks.length) {
      const empty = document.createElement("div");
      empty.className = "statEmpty";
      empty.textContent = state.playlist.some(song => song.mediaType !== "youtube")
        ? "一致する曲がありません"
        : "編集できる音声ファイルがありません";
      container.appendChild(empty);
      return;
    }
    tracks.forEach(song => {
      const row = document.createElement("div");
      row.className = "statTrackRow";
      const main = document.createElement("div");
      main.className = "statTrackMain";
      const title = document.createElement("strong");
      title.textContent = song.title || song.name;
      const artist = document.createElement("small");
      artist.textContent = [song.artist, song.album, song.genre, song.year].filter(Boolean).join(" ・ ") || "情報未設定";
      main.append(title, artist);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn small";
      button.textContent = "編集";
      button.addEventListener("click", () => editTrackMetadata(song));
      row.append(main, button);
      container.appendChild(row);
    });
  }

  document.getElementById("trackMetadataManagerSearch")?.addEventListener("input", renderTrackMetadataManager);

  function setupSongNameScroll(element) {
    if (!element) return;

    element.classList.remove("songNameScrolling");
    element.style.removeProperty("--song-scroll-start");
    element.style.removeProperty("--song-scroll-end");
    element.style.removeProperty("--song-scroll-duration");

    requestAnimationFrame(() => {
      const available = element.parentElement?.clientWidth || 0;
      const width = element.scrollWidth;
      const overflow = width - available;
      if (overflow > 8) {
        element.style.setProperty("--song-scroll-start", `${available}px`);
        element.style.setProperty("--song-scroll-end", `-${overflow}px`);
        element.style.setProperty("--song-scroll-duration", `${Math.max(8, Math.min(22, (width + available) / 45 + 4))}s`);
        element.classList.add("songNameScrolling");
      }
    });
  }

  document.addEventListener("click", event => {
    if (event.target.closest(".songMenuWrap")) return;
    document.querySelectorAll(".songMenuPopup:not([hidden])").forEach(menu => { menu.hidden = true; });
  });

  function getSongSourceLabel(song) {
    const name = String(song?.name || "");
    if (song?.mediaType === "youtube" || name.startsWith("yt:")) return "YOUTUBE";
    const extension = name.match(/\.([a-z0-9]{2,5})$/i)?.[1];
    if (extension) return extension.toUpperCase();
    const mime = String(song?.mimeType || "").toLowerCase().split(";")[0];
    const mimeLabels = {
      "audio/mpeg": "MP3",
      "audio/mp4": "M4A",
      "audio/aac": "AAC",
      "audio/wav": "WAV",
      "audio/x-wav": "WAV",
      "audio/flac": "FLAC",
      "audio/ogg": "OGG",
      "audio/webm": "WEBM",
      "video/webm": "WEBM",
      "video/mp4": "MP4"
    };
    return mimeLabels[mime] || (song?.mediaType === "video" ? "VIDEO" : "AUDIO");
  }

  // 曲一覧では最初にアーティスト名だけを表示し、選択した1組だけ曲を展開する。
  let expandedSongArtistName = null;

  function renderSongList(){
    const vis = getVisibleSongs();
    if (!el.list) return;
    el.list.innerHTML = "";

    const groups = new Map();
    vis.forEach(song => {
      const artist = String(song.artist || "").trim() || "不明なアーティスト";
      if (!groups.has(artist)) groups.set(artist, []);
      groups.get(artist).push(song);
    });

    const artistNames = Array.from(groups.keys()).sort((a, b) => {
      if (a === "不明なアーティスト") return 1;
      if (b === "不明なアーティスト") return -1;
      return a.localeCompare(b, "ja", { numeric: true, sensitivity: "base" });
    });
    if (expandedSongArtistName && !groups.has(expandedSongArtistName)) {
      expandedSongArtistName = null;
    }

    artistNames.forEach((artist, artistIndex) => {
      const songs = groups.get(artist);
      const group = document.createElement("section");
      group.className = "songArtistGroup";
      group.dataset.artist = artist;

      const isExpanded = expandedSongArtistName === artist;
      const heading = document.createElement("button");
      heading.type = "button";
      heading.className = "songArtistGroupHeader";
      heading.setAttribute("aria-expanded", String(isExpanded));
      heading.setAttribute("aria-controls", `songArtistGroupList-${artistIndex}`);
      heading.innerHTML = `<span class="songArtistGroupName">${escapeHTML(artist)}</span><span class="songArtistGroupHeaderRight"><span class="songArtistGroupCount">${songs.length}曲</span><span class="songArtistGroupChevron" aria-hidden="true">${isExpanded ? "▾" : "›"}</span></span>`;
      group.appendChild(heading);

      const groupList = document.createElement("div");
      groupList.className = "songArtistGroupList";
      groupList.id = `songArtistGroupList-${artistIndex}`;
      groupList.hidden = !isExpanded;
      heading.addEventListener("click", () => {
        expandedSongArtistName = expandedSongArtistName === artist ? null : artist;
        el.list.querySelectorAll(".songArtistGroup").forEach(section => {
          const open = section.dataset.artist === expandedSongArtistName;
          const list = section.querySelector(".songArtistGroupList");
          const button = section.querySelector(".songArtistGroupHeader");
          if (list) list.hidden = !open;
          if (button) {
            button.setAttribute("aria-expanded", String(open));
            const chevron = button.querySelector(".songArtistGroupChevron");
            if (chevron) chevron.textContent = open ? "▾" : "›";
          }
          section.classList.toggle("expanded", open);
        });
      });
      songs.forEach(song => {
        const row = document.createElement("div");
        row.className = "song" + (song.name === state.currentSong?.name ? " active" : "");
        row.dataset.name = song.name;
        row.setAttribute("role", "group");
        row.setAttribute("tabindex", "0");
        row.setAttribute("aria-label", `${song.title} — ${song.artist || "不明なアーティスト"}`);
        row.innerHTML = `
          <div class="songNowIndicator" aria-hidden="true"></div>
          <div class="songMain">
            <div class="songName">${escapeHTML(song.title)}</div>
            <div class="songArtist">${escapeHTML(song.artist)}<span class="songSourceTag">${escapeHTML(getSongSourceLabel(song))}</span></div>
            <div class="songMeta"><span>再生数 ${state.playCounts[song.name] || 0}回</span><span class="songDuration" data-duration-for="${escapeHTML(song.name)}">${formatTrackDuration(song.duration)}</span></div>
          </div>
          <div class="songRight">
            <button class="queueBtn" type="button">＋キュー</button>
            <button class="starBtn${state.favorites.includes(song.name) ? " active" : ""}" type="button" aria-label="お気に入り">${state.favorites.includes(song.name) ? "★" : "☆"}</button>
            <div class="songMenuWrap">
              <button class="songMenuBtn" type="button" aria-label="曲の操作" aria-expanded="false">︙</button>
              <div class="songMenuPopup" hidden>
                <button class="songMenuItem playNextTrackBtn" type="button">次に再生</button>
                <button class="songMenuItem addPlBtn" type="button">リスト追加</button>
                <button class="songMenuItem renameTrackBtn" type="button">曲情報・ジャケット編集</button>
                <button class="songMenuItem delTrackBtn" type="button">🗑 削除</button>
              </div>
            </div>
          </div>
        `;
        const menuWrap = row.querySelector(".songMenuWrap");
        const menuBtn = row.querySelector(".songMenuBtn");
        const menu = row.querySelector(".songMenuPopup");
        menuWrap.addEventListener("click", e => e.stopPropagation());
        menuBtn.addEventListener("pointerdown", e => e.stopPropagation());
        menuBtn.addEventListener("click", e => {
          e.stopPropagation();
          document.querySelectorAll(".songMenuPopup:not([hidden])").forEach(open => {
            if (open !== menu) open.hidden = true;
          });
          menu.hidden = !menu.hidden;
          menuBtn.setAttribute("aria-expanded", String(!menu.hidden));
        });
        const bindMenuAction = (selector, action) => {
          const button = row.querySelector(selector);
          button.addEventListener("pointerdown", e => e.stopPropagation());
          button.addEventListener("click", e => {
            e.stopPropagation();
            menu.hidden = true;
            menuBtn.setAttribute("aria-expanded", "false");
            action();
          });
        };
        bindMenuAction(".playNextTrackBtn", () => addToQueueNext(song.name));
        bindMenuAction(".addPlBtn", () => addSongToPlaylist(song.name));
        bindMenuAction(".renameTrackBtn", () => editTrackMetadata(song));
        bindMenuAction(".delTrackBtn", () => deleteSingleTrack(song));
        row.querySelector(".queueBtn").addEventListener("pointerdown", e => e.stopPropagation());
        row.querySelector(".queueBtn").addEventListener("click", e => { e.stopPropagation(); addToQueue(song.name); });
        row.querySelector(".starBtn").addEventListener("pointerdown", e => e.stopPropagation());
        row.querySelector(".starBtn").addEventListener("click", e => { e.stopPropagation(); toggleFav(song.name); });
        row.addEventListener("click", () => {
          if (suppressNextSongClick || row._suppressClick) {
            suppressNextSongClick = false;
            return;
          }
          playSong(song);
        });
        row.addEventListener("keydown", event => {
          if (event.target !== row || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          if (suppressNextSongClick || row._suppressClick) {
            suppressNextSongClick = false;
            return;
          }
          playSong(song);
        });
        groupList.appendChild(row);
        setupSongNameScroll(row.querySelector(".songName"));
        if (!Number.isFinite(song.duration) || song.duration <= 0) {
          void ensureSongDuration(song);
        }
        attachLongPressReorder(
          row,
          groupList,
          ".song",
          r => r.dataset.name,
          ordered => reorderSongsByVisibleOrder(ordered)
        );
      });
      group.appendChild(groupList);
      el.list.appendChild(group);
    });
  }

  let songListResizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(songListResizeTimer);
    songListResizeTimer = setTimeout(() => {
      document.querySelectorAll(".songName").forEach(setupSongNameScroll);
      document.querySelectorAll(".plTitleText").forEach(setupPlNameScroll);
    }, 120);
  });

  function normalizeQueue(){
    const before = Array.isArray(state.queue) ? state.queue.slice() : [];
    const clean = [];
    const seen = new Set();
    before.forEach(name => {
      if (!name || seen.has(name)) return;
      if (!state.playlist.some(song => song.name === name)) return;
      seen.add(name);
      clean.push(name);
    });
    const changed = clean.length !== before.length || clean.some((name, i) => name !== before[i]);
    state.queue = clean;
    if (changed) saveState();
  }

  function addToQueue(name){
    normalizeQueue();
    if (!name) return;
    if (!state.playlist.some(song => song.name === name)) return;

    if (state.queue.includes(name)) {
      state.queue = state.queue.filter(item => item !== name);
    }

    // シャッフルOFFは現在のキュー順を維持して末尾へ追加。
    // シャッフルONは既存キューを並べ替えず、新規曲だけをランダムな位置へ追加する。
    state.queue.push(name);

    saveState();
    renderQueue();
    toast("キューの最後に追加しました");
  }

  function addToQueueNext(name) {
    normalizeQueue();
    if (!name || !state.playlist.some(song => song.name === name)) return;
    state.queue = state.queue.filter(item => item !== name);
    state.queue.unshift(name);
    saveState();
    renderQueue();
    toast("次に再生する曲に設定しました");
  }

  function getPlannedQueue(limit = 10) {
    normalizeQueue();
    const manual = [];
    const seen = new Set();
    state.queue.forEach(name => {
      if (!seen.has(name) && state.playlist.some(song => song.name === name)) {
        seen.add(name);
        manual.push(name);
      }
    });

    const result = manual.slice();
    let plannedCount = 0;
    const addCandidate = name => {
      if (!name || name === state.currentSong?.name || seen.has(name) || plannedCount >= limit) return;
      seen.add(name);
      result.push(name);
      plannedCount++;
    };

    if (state.activePlaylistName) {
      const order = Array.isArray(state.playlistCycleOrder) ? state.playlistCycleOrder : [];
      for (let i = state.playlistCycleIndex + 1; i < order.length && plannedCount < limit; i++) {
        addCandidate(order[i]);
      }
      if (plannedCount < limit && getPlaylistSettings(state.activePlaylistName).repeat) {
        const names = getPlaylistNames(state.activePlaylistName);
        for (const name of names) {
          if (plannedCount >= limit) break;
          addCandidate(name);
        }
      }
    } else {
      ensureHomeCycle();
      if (homeCycleOrder.length) {
        const startIndex = homeCycleIndex + 1;
        for (let offset = 0; offset < homeCycleOrder.length && plannedCount < limit; offset++) {
          addCandidate(homeCycleOrder[(startIndex + offset) % homeCycleOrder.length]);
        }
      }
    }
    return result;
  }

  function restartUpcomingRandomFrom(selectedName) {
    if (!selectedName) return;

    const manualNames = Array.isArray(state.queue) ? state.queue.slice() : [];
    let cycleOrder = [];
    let selectedIndex = -1;

    if (state.activePlaylistName) {
      cycleOrder = Array.isArray(state.playlistCycleOrder) ? state.playlistCycleOrder.slice() : [];
      selectedIndex = cycleOrder.indexOf(selectedName);
    } else {
      ensureHomeCycle();
      cycleOrder = homeCycleOrder.slice();
      selectedIndex = cycleOrder.indexOf(selectedName);
    }

    if (selectedIndex < 0) return;

    const remaining = cycleOrder.filter(name => name !== selectedName && !manualNames.includes(name));
    const used = new Set([...manualNames, ...remaining, selectedName]);

    const sourceSongs = state.activePlaylistName
      ? getPlaylistNames(state.activePlaylistName)
          .map(name => state.playlist.find(song => song.name === name))
          .filter(Boolean)
      : getVisibleSongs();

    // 選択位置より後ろの順番は、現在のキュー／サイクル順をそのまま維持する。
    // 選択した曲だけを現在の再生対象から外し、残りの順番は維持する。
    // シャッフルONでも、すでに表示されている再生予定を途中で並べ替えない。
    // 残りを再生し終えた後の次曲選択で、シャッフル設定を再び適用する。
    const nextOrder = [selectedName, ...remaining];

    if (state.activePlaylistName) {
      state.playlistCycleOrder = nextOrder;
      state.playlistCycleIndex = 0;
      state.playlistCycleSeen = [selectedName];
    } else {
      homeCycleOrder = nextOrder;
      homeCycleIndex = 0;
    }

    saveState();
  }


  function loadSavedQueues() {
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE.savedQueues) || "[]");
      if (!Array.isArray(stored)) return [];
      return stored.filter(item =>
        item && typeof item === "object" && !Array.isArray(item) &&
        typeof item.id === "string" && item.id.length > 0 && item.id.length <= 100 &&
        typeof item.name === "string" && item.name.trim().length > 0 && item.name.length <= 60 &&
        Array.isArray(item.tracks)
      ).slice(-50).map(item => {
        const seen = new Set();
        const tracks = item.tracks.filter(name => {
          if (typeof name !== "string" || !name || name.length > 1024 || seen.has(name)) return false;
          seen.add(name);
          return true;
        }).slice(0, 5000);
        return {
          id: item.id,
          name: item.name.trim(),
          tracks,
          savedAt: Number.isFinite(Number(item.savedAt)) ? Math.max(0, Number(item.savedAt)) : 0
        };
      }).filter(item => item.tracks.length > 0);
    } catch {
      return [];
    }
  }

  function persistSavedQueues(queues) {
    try {
      localStorage.setItem(STORAGE.savedQueues, JSON.stringify((Array.isArray(queues) ? queues : []).slice(-50)));
      return true;
    } catch {
      return false;
    }
  }

  function getAvailableSavedQueueTracks(savedQueue, playlist = state.playlist) {
    if (!savedQueue || !Array.isArray(savedQueue.tracks) || !Array.isArray(playlist)) return [];
    const available = new Set(playlist.map(song => song?.name).filter(Boolean));
    const seen = new Set();
    return savedQueue.tracks.filter(name => {
      if (!available.has(name) || seen.has(name)) return false;
      seen.add(name);
      return true;
    });
  }

  function updateQueueSummary() {
    const queue = Array.isArray(state.queue) ? state.queue : [];
    const totalSeconds = queue.reduce((sum, queueName) => {
      const track = state.playlist.find(song => song.name === queueName);
      return sum + Math.max(0, Number(track?.duration) || 0);
    }, 0);
    const summary = document.getElementById("queueSummary");
    if (summary) summary.textContent = `キュー ${queue.length}曲・合計 ${formatPlaybackDuration(totalSeconds)}`;
    const savePlaylistButton = document.getElementById("btnQueueSavePlaylist");
    if (savePlaylistButton) savePlaylistButton.disabled = queue.length === 0;
    const saveSnapshotButton = document.getElementById("btnSaveQueueSnapshot");
    if (saveSnapshotButton) saveSnapshotButton.disabled = queue.length === 0;
  }

  function renderSavedQueues() {
    const select = document.getElementById("savedQueueSelect");
    if (!select) return;
    const selectedId = select.value;
    const queues = loadSavedQueues();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "保存したキューを選択";
    select.replaceChildren(placeholder);
    queues.forEach(saved => {
      const option = document.createElement("option");
      option.value = saved.id;
      option.textContent = `${saved.name}（${saved.tracks.length}曲）`;
      select.appendChild(option);
    });
    if (queues.some(saved => saved.id === selectedId)) select.value = selectedId;
    const hasSelection = !!select.value;
    const loadButton = document.getElementById("btnLoadSavedQueue");
    const deleteButton = document.getElementById("btnDeleteSavedQueue");
    if (loadButton) loadButton.disabled = !hasSelection;
    if (deleteButton) deleteButton.disabled = !hasSelection;
  }

  function saveCurrentQueueSnapshot() {
    const nameInput = document.getElementById("savedQueueName");
    const status = document.getElementById("savedQueueStatus");
    const name = String(nameInput?.value || "").trim().slice(0, 60);
    if (!name) {
      if (status) status.textContent = "保存名を入力してください。";
      nameInput?.focus();
      return false;
    }
    normalizeQueue();
    if (!state.queue.length) {
      if (status) status.textContent = "保存できる曲がキューにありません。";
      return false;
    }
    const queues = loadSavedQueues();
    const existing = queues.find(saved => saved.name === name);
    if (existing) {
      existing.tracks = state.queue.slice();
      existing.savedAt = Date.now();
    } else {
      if (queues.length >= 50) {
        if (status) status.textContent = "保存できるキューは50件までです。不要なキューを削除してください。";
        return false;
      }
      let id = "saved-queue-" + Date.now().toString(36);
      while (queues.some(saved => saved.id === id)) id += "-1";
      queues.push({ id, name, tracks: state.queue.slice(), savedAt: Date.now() });
    }
    if (!persistSavedQueues(queues)) {
      if (status) status.textContent = "保存領域が不足しているため、キューを保存できませんでした。";
      return false;
    }
    const saved = loadSavedQueues().find(item => item.name === name);
    const select = document.getElementById("savedQueueSelect");
    renderSavedQueues();
    if (select && saved) select.value = saved.id;
    renderSavedQueues();
    if (status) status.textContent = `「${name}」を保存しました（${state.queue.length}曲）。同じ名前で保存すると内容を更新します。`;
    return true;
  }

  function loadSelectedSavedQueue() {
    const select = document.getElementById("savedQueueSelect");
    const status = document.getElementById("savedQueueStatus");
    const saved = loadSavedQueues().find(item => item.id === select?.value);
    if (!saved) {
      if (status) status.textContent = "読み込むキューを選択してください。";
      return false;
    }
    const tracks = getAvailableSavedQueueTracks(saved);
    if (!tracks.length) {
      if (status) status.textContent = "保存した曲が現在のライブラリに見つかりません。先に音声ファイルを読み込んでください。";
      return false;
    }
    state.queue = tracks;
    saveState();
    renderQueue();
    if (status) status.textContent = `「${saved.name}」を読み込みました（${tracks.length}曲）。`;
    toast(`保存したキュー「${saved.name}」を読み込みました`);
    return true;
  }

  function deleteSelectedSavedQueue() {
    const select = document.getElementById("savedQueueSelect");
    const status = document.getElementById("savedQueueStatus");
    const saved = loadSavedQueues().find(item => item.id === select?.value);
    if (!saved) return false;
    const queues = loadSavedQueues().filter(item => item.id !== saved.id);
    if (!persistSavedQueues(queues)) {
      if (status) status.textContent = "保存キューを削除できませんでした。";
      return false;
    }
    renderSavedQueues();
    if (status) status.textContent = `「${saved.name}」を削除しました。`;
    return true;
  }

  function renderQueue(){
    if (!el.queueList) return;
    updateQueueSummary();
    renderSavedQueues();
    el.queueList.innerHTML = "";
    const names = getPlannedQueue(10);
    if (!names.length) {
      el.queueList.innerHTML = `<div style="color:var(--muted); font-size:.86rem">再生予定はありません</div>`;
      return;
    }
    const manualSet = new Set(state.queue);
    let manualIndex = 0;
    let draggedQueueName = null;
    let dragPreview = null;
    names.forEach((name) => {
      const s = state.playlist.find(x => x.name === name);
      if (!s) return;
      const row = document.createElement("div");
      const isManual = manualSet.has(name);
      const isNextManual = isManual && manualIndex === 0;
      if (isManual) manualIndex++;
      row.className = "song queuePreviewRow";
      row.draggable = isManual;
      row.dataset.queueName = name;
      row.dataset.queueManual = String(isManual);
      row.innerHTML = `
        <div class="songMain">
          <div class="songName">${escapeHTML(s.title)}</div>
          <div class="songArtist">${escapeHTML(s.artist)}</div>
          <div class="songDuration queueDuration" data-duration-for="${escapeHTML(s.name)}">${formatTrackDuration(s.duration)}</div>
        </div>
        <div class="songRight">
          <span class="queuePlanBadge">${isNextManual ? "次に再生" : (isManual ? "キュー" : "予定")}</span>
          ${isManual ? '<button class="btn small danger delQueueBtn">削除</button>' : ''}
        </div>
      `;
      if (isManual) {
        row.querySelector(".delQueueBtn")?.addEventListener("click", e => {
          e.stopPropagation();
          const idx = state.queue.indexOf(name);
          if (idx >= 0) state.queue.splice(idx, 1);
          saveState();
          renderQueue();
        });
      }
      if (isManual) {
        row.addEventListener("dragstart", e => {
          draggedQueueName = name;
          row.classList.add("queueDragging");
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", name);
        });
        row.addEventListener("dragend", () => {
          draggedQueueName = null;
          row.classList.remove("queueDragging");
          if (dragPreview?.parentNode) dragPreview.parentNode.removeChild(dragPreview);
          dragPreview = null;
          document.querySelectorAll(".queueDropTarget").forEach(x => x.classList.remove("queueDropTarget"));
        });
        row.addEventListener("dragover", e => {
          if (!draggedQueueName || draggedQueueName === name) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (!dragPreview) {
            dragPreview = document.createElement("div");
            dragPreview.className = "queueDropPreview";
            dragPreview.textContent = "ここに移動";
            dragPreview.style.cssText = "height:3px;margin:3px 8px;border-radius:3px;background:var(--accent);font-size:0;";
          }
          if (dragPreview.parentNode !== el.queueList || dragPreview.nextSibling !== row) {
            el.queueList.insertBefore(dragPreview, row);
          }
          row.classList.add("queueDropTarget");
        });
        row.addEventListener("drop", e => {
          e.preventDefault();
          const source = e.dataTransfer.getData("text/plain") || draggedQueueName;
          if (!source || source === name) return;
          const from = state.queue.indexOf(source);
          let to = state.queue.indexOf(name);
          if (from < 0 || to < 0) return;
          state.queue.splice(from, 1);
          to = state.queue.indexOf(name);
          state.queue.splice(to, 0, source);
          saveState();
          renderQueue();
        });
      }

      row.addEventListener("click", () => {
        const wasManual = state.queue.includes(name);
        if (wasManual) {
          const idx = state.queue.indexOf(name);
          if (idx >= 0) state.queue.splice(idx, 1);
          saveState();
          playSong(s, true, { preservePlaylistContext: !!state.activePlaylistName });
          return;
        }

        // 予定曲を選んでも、後続のサイクル順や手動キューを作り直さない。
        // これにより、選択した位置によって後続曲だけがランダム化されることを防ぐ。
        if (state.activePlaylistName) {
          const cycleOrder = Array.isArray(state.playlistCycleOrder)
            ? state.playlistCycleOrder.slice()
            : [];
          const cycleIndex = cycleOrder.indexOf(name);
          if (cycleIndex >= 0) {
            // 選択した曲を先頭にし、選択前の曲も後ろへ残す。
            // 例: 1,2,3,4,5,6,7,8 で4を選択 → 4,1,2,3,5,6,7,8
            state.playlistCycleOrder = [
              name,
              ...cycleOrder.slice(0, cycleIndex),
              ...cycleOrder.slice(cycleIndex + 1)
            ];
            state.playlistCycleIndex = 0;
            state.playlistCycleSeen = [name];
          }
          saveState();
          playSong(s, true, { preservePlaylistContext: true });
        } else {
          ensureHomeCycle();
          const cycleOrder = homeCycleOrder.slice();
          const cycleIndex = cycleOrder.indexOf(name);
          if (cycleIndex >= 0) {
            // ホームでも選択前の曲をスキップせず、選択曲の後に残す。
            homeCycleOrder = [
              name,
              ...cycleOrder.slice(0, cycleIndex),
              ...cycleOrder.slice(cycleIndex + 1)
            ];
            homeCycleIndex = 0;
          }
          saveState();
          playSong(s, true, { preservePlaylistContext: false });
        }
        renderQueue();
      });
      el.queueList.appendChild(row);
      if (isManual) {
        attachLongPressReorder(
          row,
          el.queueList,
          '.queuePreviewRow[data-queue-manual="true"]',
          item => item.dataset.queueName,
          orderedNames => {
            state.queue = orderedNames.filter(queueName => state.playlist.some(song => song.name === queueName));
            saveState();
          }
        );
      }
    });
  }

  let activeAbRepeat = { songName: null, start: null, end: null, enabled: false };

  function updateAbRepeatStatus() {
    const status = document.getElementById("abRepeatStatus");
    if (!status) return;
    if (!activeAbRepeat.songName || activeAbRepeat.start === null) status.textContent = "A点・B点は未設定です";
    else if (activeAbRepeat.end === null) status.textContent = "A点 " + formatTrackDuration(activeAbRepeat.start) + " を設定済み。B点を指定してください";
    else status.textContent = (activeAbRepeat.enabled ? "区間リピート中：" : "区間設定：") +
      formatTrackDuration(activeAbRepeat.start) + " ～ " + formatTrackDuration(activeAbRepeat.end);
  }

  function setAbRepeatPoint(point) {
    if (!state.currentSong || !Number.isFinite(Number(audio.currentTime))) {
      toast("先に曲を再生してください");
      return;
    }
    const songName = state.currentSong.name;
    const position = Math.max(0, Number(audio.currentTime) || 0);
    if (point === "A") {
      activeAbRepeat = { songName, start: position, end: null, enabled: false };
      toast("A点を設定しました");
    } else {
      if (activeAbRepeat.songName !== songName || activeAbRepeat.start === null) {
        toast("先にA点を設定してください");
        return;
      }
      if (position <= activeAbRepeat.start + 0.1) {
        toast("B点はA点より後に設定してください");
        return;
      }
      activeAbRepeat.end = position;
      activeAbRepeat.enabled = true;
      toast("A-Bリピートを開始しました");
    }
    updateAbRepeatStatus();
  }

  document.getElementById("btnSetRepeatA")?.addEventListener("click", () => setAbRepeatPoint("A"));
  document.getElementById("btnSetRepeatB")?.addEventListener("click", () => setAbRepeatPoint("B"));
  document.getElementById("btnClearRepeatAB")?.addEventListener("click", () => {
    activeAbRepeat = { songName: null, start: null, end: null, enabled: false };
    updateAbRepeatStatus();
    toast("A-Bリピートを解除しました");
  });
  audio.addEventListener("timeupdate", () => {
    if (!activeAbRepeat.enabled || activeAbRepeat.songName !== state.currentSong?.name ||
        activeAbRepeat.end === null || activeAbRepeat.start === null) return;
    if (Number(audio.currentTime) >= activeAbRepeat.end) {
      try { audio.currentTime = activeAbRepeat.start; } catch {}
    }
  });

  function addPlaybackBookmark() {
    const song = state.currentSong;
    if (!song || !Number.isFinite(Number(audio.currentTime))) {
      toast("先に曲を再生してください");
      return;
    }
    const position = Math.max(0, Number(audio.currentTime) || 0);
    const label = window.prompt("ブックマーク名（空欄でも保存できます）", formatTrackDuration(position));
    if (label === null) return;
    if (!state.bookmarks || typeof state.bookmarks !== "object") state.bookmarks = {};
    const items = Array.isArray(state.bookmarks[song.name]) ? state.bookmarks[song.name] : [];
    items.push({ id: "bookmark-" + Date.now().toString(36), time: position, label: label.trim().slice(0, 100) });
    state.bookmarks[song.name] = items.slice(-50);
    saveState();
    renderPlaybackBookmarks();
    toast("再生位置をブックマークしました");
  }

  function renderPlaybackBookmarks() {
    const container = document.getElementById("playbackBookmarksList");
    if (!container) return;
    container.replaceChildren();
    const entries = Object.entries(state.bookmarks || {}).flatMap(([name, items]) =>
      (Array.isArray(items) ? items : []).map(item => ({ name, ...item }))
    ).sort((a, b) => b.time - a.time);
    if (!entries.length) {
      const empty = document.createElement("div");
      empty.className = "statEmpty";
      empty.textContent = "ブックマークはありません";
      container.appendChild(empty);
      return;
    }
    entries.forEach(bookmark => {
      const song = state.playlist.find(item => item.name === bookmark.name);
      const row = document.createElement("div");
      row.className = "statTrackRow";
      const main = document.createElement("div");
      main.className = "statTrackMain";
      const title = document.createElement("strong");
      title.textContent = song?.title || bookmark.name;
      const detail = document.createElement("small");
      detail.textContent = (bookmark.label || "ブックマーク") + " ・ " + formatTrackDuration(bookmark.time);
      main.append(title, detail);
      const actions = document.createElement("div");
      actions.className = "trackMetadataCoverActions";
      const play = document.createElement("button");
      play.type = "button";
      play.className = "btn small";
      play.textContent = "ここから再生";
      play.disabled = !song;
      if (song) play.addEventListener("click", () => playSong(song, true, { startPosition: bookmark.time }));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn small danger";
      remove.textContent = "削除";
      remove.addEventListener("click", () => {
        state.bookmarks[bookmark.name] = (state.bookmarks[bookmark.name] || []).filter(item => item.id !== bookmark.id);
        if (!state.bookmarks[bookmark.name].length) delete state.bookmarks[bookmark.name];
        saveState();
        renderPlaybackBookmarks();
      });
      actions.append(play, remove);
      row.append(main, actions);
      container.appendChild(row);
    });
  }

  document.getElementById("btnAddPlaybackBookmark")?.addEventListener("click", addPlaybackBookmark);

  function toggleFav(name){
    const idx = state.favorites.indexOf(name);
    if(idx >= 0) state.favorites.splice(idx, 1);
    else state.favorites.push(name);
    resetHomeCycle();
    saveState();
    renderSongList();
    if (el.pillFavs) el.pillFavs.textContent = `${state.favorites.length}☆`;
    if(state.currentSong?.name === name) {
      if (el.btnFav) {
        el.btnFav.textContent = state.favorites.includes(name) ? "★" : "☆";
        el.btnFav.classList.toggle("active", state.favorites.includes(name));
      }
    }
  }

  const queueSaveButton = document.getElementById("btnQueueSavePlaylist");
  if (queueSaveButton) {
    queueSaveButton.addEventListener("click", () => {
      normalizeQueue();
      if (!state.queue.length) return;
      const suggestedName = "キュー " + new Date().toLocaleDateString("ja-JP");
      const name = window.prompt("保存するプレイリスト名を入力してください", suggestedName)?.trim();
      if (!name) return;
      if (Object.prototype.hasOwnProperty.call(state.playlists, name)) {
        toast("同じ名前のプレイリストが既にあります");
        return;
      }
      state.playlists[name] = state.queue.slice();
      if (!state.playlistOrder.includes(name)) state.playlistOrder.push(name);
      saveState();
      renderPlaylists();
      toast("キューをプレイリストとして保存しました");
    });
  }


  document.getElementById("btnSaveQueueSnapshot")?.addEventListener("click", saveCurrentQueueSnapshot);
  document.getElementById("savedQueueSelect")?.addEventListener("change", renderSavedQueues);
  document.getElementById("btnLoadSavedQueue")?.addEventListener("click", loadSelectedSavedQueue);
  document.getElementById("btnDeleteSavedQueue")?.addEventListener("click", deleteSelectedSavedQueue);
  renderSavedQueues();
  updateQueueSummary();

  if (el.btnQueueClear) {
    el.btnQueueClear.addEventListener("click", () => {
      state.queue = [];
      saveState();
      renderQueue();
      toast("再生キューを全消去しました");
    });
  }

  if (el.btnQueueShuffle) {
    el.btnQueueShuffle.addEventListener("click", () => {
      for(let i = state.queue.length - 1; i > 0; i--){
        const j = Math.floor(Math.random() * (i + 1));
        [state.queue[i], state.queue[j]] = [state.queue[j], state.queue[i]];
      }
      saveState();
      renderQueue();
      toast("キューをシャッフルしました");
    });
  }

  function formatPlaybackDuration(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    return h > 0 ? `${h}時間${m}分${sec}秒` : `${m}分${sec}秒`;
  }

  function renderPlaybackInsights() {
    const events = Array.isArray(state.playbackEvents) ? state.playbackEvents : [];
    const now = Date.now();
    const weekStart = now - 7 * 86400000;
    const weeklyEvents = events.filter(event => Number(event.time) >= weekStart && Number(event.time) <= now);
    const weeklySeconds = Object.entries(state.playbackDaily || {}).reduce((sum, [date, seconds]) => {
      const day = new Date(date + "T00:00:00");
      const age = (new Date().setHours(0, 0, 0, 0) - day.getTime()) / 86400000;
      return age >= 0 && age < 7 ? sum + Math.max(0, Number(seconds) || 0) : sum;
    }, 0);
    const trackCounts = new Map();
    const artistCounts = new Map();
    weeklyEvents.forEach(event => {
      trackCounts.set(event.title || event.name, (trackCounts.get(event.title || event.name) || 0) + 1);
      if (event.artist) artistCounts.set(event.artist, (artistCounts.get(event.artist) || 0) + 1);
    });
    const topTrack = [...trackCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    const topArtist = [...artistCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    const weekly = document.getElementById("weeklyPlaybackReport");
    if (weekly) {
      weekly.textContent = `直近7日：${weeklyEvents.length}回再生・${formatPlaybackDuration(weeklySeconds)} / よく聴いた曲：${topTrack ? topTrack[0] + " (" + topTrack[1] + "回)" : "データなし"} / アーティスト：${topArtist ? topArtist[0] + " (" + topArtist[1] + "回)" : "データなし"}`;
    }
    const timeline = document.getElementById("playbackTimelineList");
    if (!timeline) return;
    timeline.replaceChildren();
    const recent = events.slice(-30).reverse();
    if (!recent.length) {
      const empty = document.createElement("div");
      empty.className = "statEmpty";
      empty.textContent = "再生履歴はまだありません";
      timeline.appendChild(empty);
      return;
    }
    recent.forEach(event => {
      const row = document.createElement("div");
      row.className = "statTrackRow";
      const main = document.createElement("div");
      main.className = "statTrackMain";
      const title = document.createElement("strong");
      title.textContent = event.title || event.name;
      const detail = document.createElement("small");
      detail.textContent = [event.artist, new Date(event.time).toLocaleString("ja-JP")].filter(Boolean).join(" ・ ");
      main.append(title, detail);
      const playButton = document.createElement("button");
      playButton.type = "button";
      playButton.className = "btn small ghost";
      playButton.textContent = "再生";
      const song = state.playlist.find(item => item.name === event.name);
      playButton.disabled = !song;
      if (song) playButton.addEventListener("click", () => playSong(song));
      row.append(main, playButton);
      timeline.appendChild(row);
    });
  }

  function renderStats(){
    let totalPlays = 0;
    let totalPlayback = 0;
    let totalPartial = 0;
    Object.entries(state.playCounts).forEach(([name, count]) => {
      totalPlays += Number(count) || 0;
      const stats = getSongStats(name);
      totalPlayback += Number(stats?.totalPlayback) || 0;
      totalPartial += Number(stats?.partialPlays) || 0;
    });
    if (el.statPlays) el.statPlays.textContent = totalPlays;
    if (el.statSongs) el.statSongs.textContent = state.playlist.length;
    if (el.statTotalPlayback) el.statTotalPlayback.textContent = formatPlaybackDuration(totalPlayback);
    if (el.statPartialPlays) el.statPartialPlays.textContent = totalPartial;
    if (el.pillSongs) el.pillSongs.textContent = `${state.playlist.length}曲`;
    if (el.pillFavs) el.pillFavs.textContent = `${state.favorites.length}☆`;

    const statsRows = state.playlist.map(song => {
      const stats = getSongStats(song.name);
      return {
        song,
        plays: Number(state.playCounts[song.name]) || 0,
        lastPlayed: Number(stats?.lastPlayed) || 0,
        totalPlayback: Number(stats?.totalPlayback) || 0,
        partialPlays: Number(stats?.partialPlays) || 0
      };
    });

    const popular = statsRows.filter(item => item.plays > 0)
      .sort((a,b) => b.plays - a.plays || b.lastPlayed - a.lastPlayed).slice(0, 5);
    const recent = statsRows.filter(item => item.lastPlayed > 0)
      .sort((a,b) => b.lastPlayed - a.lastPlayed).slice(0, 20);

    const renderStatList = (target, items, emptyText, extra, titleOnly = false) => {
      if (!target) return;
      target.innerHTML = "";
      if (!items.length) {
        target.innerHTML = `<div class="statEmpty">${emptyText}</div>`;
        return;
      }
      items.forEach(item => {
        const row = document.createElement("div");
        row.className = "statTrackRow";
        if (titleOnly) {
          row.innerHTML = `
            <div class="statTrackMain">
              <strong>${escapeHTML(item.song.title)}</strong>
            </div>
            <div class="statTrackMeta">${extra(item)}</div>`;
        } else {
          const last = item.lastPlayed
            ? new Date(item.lastPlayed).toLocaleString("ja-JP", { month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit" })
            : "未再生";
          row.innerHTML = `
            <div class="statTrackMain">
              <strong>${escapeHTML(item.song.title)}</strong>
              <small>${escapeHTML(item.song.artist)}</small>
            </div>
            <div class="statTrackMeta">${extra(item)}<br><span>${last}</span></div>`;
        }
        target.appendChild(row);
      });
    };

    renderStatList(el.statsPopularList, popular, "まだ再生された曲はありません",
      item => `再生 ${item.plays}回`, true);
    renderStatList(el.statsRecentList, recent, "再生履歴はありません",
      item => `再生 ${item.plays}回 / 途中 ${item.partialPlays}回`);

    if (el.statsDetailedList) {
      el.statsDetailedList.innerHTML = "";
      statsRows.sort((a,b)=>b.plays-a.plays || b.totalPlayback-a.totalPlayback).forEach(item=>{
        const row=document.createElement("div");
        row.className="statTrackRow";
        row.innerHTML=`<div class="statTrackMain"><strong>${escapeHTML(item.song.title)}</strong><small>${escapeHTML(item.song.artist)}</small></div><div class="statTrackMeta">再生 ${item.plays}回<br>累計 ${formatPlaybackDuration(item.totalPlayback)}<br>途中 ${item.partialPlays}回</div>`;
        el.statsDetailedList.appendChild(row);
      });
    }

    if (el.statsMonthlyList) {
      el.statsMonthlyList.innerHTML = "";
      for (let i=11;i>=0;i--) {
        const d=new Date();
        d.setDate(1);
        d.setMonth(d.getMonth()-i);
        const prefix=d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0");
        const count=Object.entries(state.playHistory).reduce((sum,[key,val])=>key.startsWith(prefix)?sum+(Number(val)||0):sum,0);
        const playback=Number(state.playbackMonthly?.[prefix]) || 0;
        const row=document.createElement("div");
        row.className="statTrackRow";
        row.innerHTML=`<div class="statTrackMain"><strong>${prefix}</strong></div><div class="statTrackMeta">再生 ${count}回<br>再生時間 ${formatPlaybackDuration(playback)}</div>`;
        el.statsMonthlyList.appendChild(row);
      }
    }

    renderPlaybackInsights();

    if(!el.playHistoryChart) return;
    const ctx = el.playHistoryChart.getContext("2d");
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    const w = el.playHistoryChart.clientWidth;
    const h = el.playHistoryChart.clientHeight;
    if (!w || !h) return;
    el.playHistoryChart.width = Math.round(w * dpr);
    el.playHistoryChart.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const dates = [];
    for(let i=6; i>=0; i--){
      const d = new Date();
      d.setDate(d.getDate() - i);
      dates.push(localDateKey(d));
    }

    const counts = dates.map(d => state.playHistory[d] || 0);
    const maxVal = Math.max(...counts, 5);
    const paddingLeft = 22, paddingBottom = 25, paddingTop = 15, paddingRight = 22;
    const chartW = w - paddingLeft - paddingRight;
    const chartH = h - paddingTop - paddingBottom;

    ctx.strokeStyle = "rgba(255,255,255,0.1)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(paddingLeft, paddingTop);
    ctx.lineTo(paddingLeft, h - paddingBottom);
    ctx.lineTo(w - paddingRight, h - paddingBottom);
    ctx.stroke();

    const stepX = chartW / (dates.length - 1);
    const points = counts.map((val, idx) => ({
      x: paddingLeft + idx * stepX,
      y: h - paddingBottom - (val / maxVal) * chartH,
      val,
      label: dates[idx].slice(5)
    }));

    ctx.beginPath();
    ctx.strokeStyle = "#35D977";
    ctx.lineWidth = 2;
    points.forEach((pt, i) => i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y));
    ctx.stroke();

    points.forEach(pt => {
      ctx.fillStyle = "#35D977";
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.6)";
      ctx.font = "10px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(pt.label, pt.x, h - 8);
      if(pt.val > 0) ctx.fillText(pt.val, pt.x, pt.y - 8);
    });
  }

function showInSiteConfirm(title, message, onConfirm, confirmText = "確認") {
    const existing = document.getElementById("inSiteConfirmModal");
    if (existing) existing.remove();
    const modal = document.createElement("div");
    modal.id = "inSiteConfirmModal";
    modal.className = "inSiteConfirmModal";
    modal.innerHTML = `
      <div class="inSiteConfirmCard" role="dialog" aria-modal="true" aria-labelledby="inSiteConfirmTitle">
        <div class="sectionTitle" id="inSiteConfirmTitle"></div>
        <div class="inSiteConfirmMessage"></div>
        <div class="inSiteConfirmActions">
          <button type="button" class="btn small" data-confirm-cancel>キャンセル</button>
          <button type="button" class="btn small danger" data-confirm-ok></button>
        </div>
      </div>`;
    modal.querySelector("#inSiteConfirmTitle").textContent = title;
    modal.querySelector(".inSiteConfirmMessage").textContent = message;
    modal.querySelector("[data-confirm-ok]").textContent = confirmText;
    document.body.appendChild(modal);
    document.body.classList.add("site-modal-open");
    const close = () => { modal.remove(); if (!document.querySelector(".inSiteConfirmModal")) document.body.classList.remove("site-modal-open"); };
    modal.querySelector("[data-confirm-cancel]").addEventListener("click", close);
    modal.querySelector("[data-confirm-ok]").addEventListener("click", () => { close(); onConfirm?.(); });
    modal.addEventListener("click", e => { if (e.target === modal) close(); });
    requestAnimationFrame(() => modal.querySelector("[data-confirm-ok]")?.focus());
  }

  function showInSitePrompt(title, message, initialValue, onConfirm) {
    const existing = document.getElementById("inSitePromptModal");
    if (existing) existing.remove();
    const modal = document.createElement("div");
    modal.id = "inSitePromptModal";
    modal.className = "inSiteConfirmModal";
    modal.innerHTML = `
      <div class="inSiteConfirmCard" role="dialog" aria-modal="true" aria-labelledby="inSitePromptTitle">
        <div class="sectionTitle" id="inSitePromptTitle"></div>
        <div class="inSiteConfirmMessage"></div>
        <input type="text" class="inSitePromptInput" data-prompt-input maxlength="120" autocomplete="off">
        <div class="inSiteConfirmActions">
          <button type="button" class="btn small" data-prompt-cancel>キャンセル</button>
          <button type="button" class="btn small" data-prompt-ok>変更する</button>
        </div>
      </div>`;
    modal.querySelector("#inSitePromptTitle").textContent = title;
    modal.querySelector(".inSiteConfirmMessage").textContent = message;
    const input = modal.querySelector("[data-prompt-input]");
    input.value = initialValue || "";
    document.body.appendChild(modal);
    document.body.classList.add("site-modal-open");
    const close = () => { modal.remove(); if (!document.querySelector(".inSiteConfirmModal")) document.body.classList.remove("site-modal-open"); };
    const submit = () => {
      const value = input.value.trim();
      if (!value) {
        input.classList.add("invalid");
        input.focus();
        return;
      }
      close();
      onConfirm?.(value);
    };
    modal.querySelector("[data-prompt-cancel]").addEventListener("click", close);
    modal.querySelector("[data-prompt-ok]").addEventListener("click", submit);
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); submit(); }
      if (e.key === "Escape") { e.preventDefault(); close(); }
    });
    modal.addEventListener("click", e => { if (e.target === modal) close(); });
    requestAnimationFrame(() => { input.focus(); input.select(); });
  }

  if (el.btnResetStats) {
    el.btnResetStats.addEventListener("click", () => {
