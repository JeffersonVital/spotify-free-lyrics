(() => {
  if (window.__sflInitialized) return;
  window.__sflInitialized = true;

  const SETTINGS_KEY = "sfl_settings";
  const OFFSETS_KEY = "sfl_track_offsets";

  const state = {
    panelOpen: false,
    fontSize: 24,
    autoScroll: true,
    targetLang: "pt",
    currentTrackKey: "",
    track: { title: "", artist: "", durationSec: 0, coverUrl: "" },
    lyrics: {
      loading: false,
      error: null,
      source: "",
      syncedLines: [],
      plainText: "",
      isSynced: false
    },
    translation: {
      enabled: false,
      loading: false,
      trackKey: "",
      lines: [],
      plainText: ""
    },
    activeLineIndex: -1,
    offsetSec: 0,
    manualScrollUntil: 0,
    playback: {
      lastDomSec: 0,
      lastDomTickAt: performance.now(),
      isPlaying: false
    }
  };

  let panelEl = null;
  let toggleBtnEl = null;
  let rafId = null;
  let scrollAnimId = null;
  let idleTimer = null;
  let lastUrl = location.href;
  let lastRenderedTrackKey = "";
  let lastBgCoverUrl = "";
  let activeBgSlot = 0;
  let seekLockUntil = 0;
  let lastObservedDomSec = 0;
  const initStartedAt = Date.now();

  function formatSeconds(sec) {
    const s = Math.max(0, Math.floor(sec));
    const min = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(min).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }

  function parseTimeToSeconds(text) {
    if (!text) return 0;
    const parts = text.trim().split(":").map(Number);
    if (parts.some((n) => Number.isNaN(n))) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
  }

  function parseLrc(lrcText) {
    if (!lrcText) return [];
    const lines = lrcText.split(/\r?\n/);
    const entries = [];
    const timeRegex = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;

    for (const rawLine of lines) {
      const timestamps = [];
      let match;
      timeRegex.lastIndex = 0;
      while ((match = timeRegex.exec(rawLine)) !== null) {
        const min = parseInt(match[1], 10);
        const sec = parseInt(match[2], 10);
        const msRaw = match[3] || "0";
        const ms = parseInt(msRaw.padEnd(3, "0").slice(0, 3), 10);
        timestamps.push(min * 60 + sec + ms / 1000);
      }
      if (timestamps.length === 0) continue;

      const text = rawLine.replace(timeRegex, "").trim();
      for (const time of timestamps) {
        entries.push({
          time,
          text: text || "♪"
        });
      }
    }

    entries.sort((a, b) => a.time - b.time);
    return entries;
  }

  function upgradeSpotifyCoverUrl(url) {
    if (!url) return "";
    // Substitui miniaturas pequenas (4851=64px, 1e02=300px, 11e8=160px) pela versão 640x640 HD (b273)
    return url.replace(/ab67616d0000(4851|1e02|11e8)/i, "ab67616d0000b273");
  }

  function parseLargestSrcset(imgEl) {
    if (!imgEl || !imgEl.srcset) return "";
    const parts = imgEl.srcset
      .split(",")
      .map((entry) => entry.trim().split(/\s+/))
      .filter((p) => p[0]);
    if (!parts.length) return "";
    parts.sort((a, b) => {
      const wa = parseInt(a[1] || "0", 10) || 0;
      const wb = parseInt(b[1] || "0", 10) || 0;
      return wb - wa;
    });
    return parts[0][0];
  }

  function readBestCoverUrl() {
    const widgetImg =
      document.querySelector('[data-testid="now-playing-widget"] img') ||
      document.querySelector('[data-testid="cover-art-image"]');
    const rawCoverUrl = widgetImg ? widgetImg.src : "";

    // 1. MediaSession artwork (geralmente tem 512x512 ou 640x640 oficial)
    if (
      navigator.mediaSession &&
      navigator.mediaSession.metadata &&
      Array.isArray(navigator.mediaSession.metadata.artwork) &&
      navigator.mediaSession.metadata.artwork.length > 0
    ) {
      const sorted = [...navigator.mediaSession.metadata.artwork].sort((a, b) => {
        const sa = parseInt((a.sizes || "0").split("x")[0], 10) || 0;
        const sb = parseInt((b.sizes || "0").split("x")[0], 10) || 0;
        return sb - sa;
      });
      if (sorted[0] && sorted[0].src) {
        return {
          coverUrl: upgradeSpotifyCoverUrl(sorted[0].src),
          rawCoverUrl: rawCoverUrl || sorted[0].src
        };
      }
    }

    // 2. Capa grande do painel direito (Now Playing View)
    const npvImgs = document.querySelectorAll(
      '.Root__right-sidebar img, [data-testid="NPV_Panel_OpenDiv"] img, aside img'
    );
    for (const img of npvImgs) {
      if (img.src && /scdn\.co\/image\/|spotifycdn\.com/i.test(img.src) && (img.naturalWidth >= 250 || img.clientWidth >= 180)) {
        return {
          coverUrl: upgradeSpotifyCoverUrl(parseLargestSrcset(img) || img.src),
          rawCoverUrl: rawCoverUrl || img.src
        };
      }
    }

    // 3. Fallback: srcset ou src da miniatura do player promovido para 640x640
    const bestWidget = parseLargestSrcset(widgetImg) || rawCoverUrl;
    return {
      coverUrl: upgradeSpotifyCoverUrl(bestWidget),
      rawCoverUrl
    };
  }

  function readTrackFromDom() {
    const titleEl =
      document.querySelector('[data-testid="context-item-info-title"] a') ||
      document.querySelector('[data-testid="context-item-info-title"]') ||
      document.querySelector('[data-testid="now-playing-widget"] [data-testid="context-item-link"]') ||
      document.querySelector('[data-testid="now-playing-widget"] a[href*="/track/"]');

    const artistEls = document.querySelectorAll(
      '[data-testid="context-item-info-subtitles"] a, [data-testid="now-playing-widget"] a[href*="/artist/"]'
    );

    let title = titleEl ? titleEl.textContent.trim() : "";
    let artist = "";
    if (artistEls.length > 0) {
      artist = Array.from(new Set(Array.from(artistEls).map((el) => el.textContent.trim()).filter(Boolean))).join(", ");
    } else {
      const subEl = document.querySelector('[data-testid="context-item-info-subtitles"]');
      artist = subEl ? subEl.textContent.trim() : "";
    }

    // Fallback pelo título da aba ("Música • Artista")
    if ((!title || !artist) && document.title && document.title.includes("•")) {
      const parts = document.title.split("•").map((s) => s.trim());
      if (parts.length >= 2 && parts[0] && parts[1]) {
        if (!title) title = parts[0];
        if (!artist) artist = parts[1];
      }
    }

    const durationEl = document.querySelector('[data-testid="playback-duration"]');
    const durationSec = durationEl ? parseTimeToSeconds(durationEl.textContent) : 0;

    const { coverUrl, rawCoverUrl } = readBestCoverUrl();

    return { title, artist, durationSec, coverUrl, rawCoverUrl };
  }

  function readPlaybackFromDom() {
    const posEl = document.querySelector('[data-testid="playback-position"]');
    const domSec = posEl ? parseTimeToSeconds(posEl.textContent) : 0;

    const playPauseBtn = document.querySelector('[data-testid="control-button-playpause"]');
    const label = playPauseBtn ? (playPauseBtn.getAttribute("aria-label") || "") : "";
    // No Spotify Web, quando está tocando, o botão exibe "Pause" / "Pausar"
    const isPlaying = /pause|pausar/i.test(label);

    return { domSec, isPlaying };
  }

  function isContextValid() {
    return typeof chrome !== "undefined" && Boolean(chrome.runtime && chrome.runtime.id);
  }

  async function loadSettings() {
    if (!isContextValid()) return;
    try {
      const data = await chrome.storage.local.get(SETTINGS_KEY);
      const saved = data[SETTINGS_KEY] || {};
      if (typeof saved.fontSize === "number") state.fontSize = saved.fontSize;
      if (typeof saved.autoScroll === "boolean") state.autoScroll = saved.autoScroll;
      if (typeof saved.targetLang === "string") state.targetLang = saved.targetLang;
    } catch {
      // ignora erro se o contexto da extensão foi recarregado
    }
  }

  async function saveSettings(partial) {
    if (!isContextValid()) return;
    try {
      const data = await chrome.storage.local.get(SETTINGS_KEY);
      const current = data[SETTINGS_KEY] || {};
      await chrome.storage.local.set({
        [SETTINGS_KEY]: { ...current, ...partial }
      });
    } catch {
      // ignora erro se o contexto da extensão foi recarregado
    }
  }

  async function loadTrackOffset(trackKey) {
    if (!isContextValid()) return 0;
    try {
      const data = await chrome.storage.local.get(OFFSETS_KEY);
      const offsets = data[OFFSETS_KEY] || {};
      return typeof offsets[trackKey] === "number" ? offsets[trackKey] : 0;
    } catch {
      return 0;
    }
  }

  async function saveTrackOffset(trackKey, offsetSec) {
    if (!trackKey || !isContextValid()) return;
    try {
      const data = await chrome.storage.local.get(OFFSETS_KEY);
      const offsets = data[OFFSETS_KEY] || {};
      if (Math.abs(offsetSec) < 0.01) {
        delete offsets[trackKey];
      } else {
        offsets[trackKey] = Number(offsetSec.toFixed(2));
      }
      await chrome.storage.local.set({ [OFFSETS_KEY]: offsets });
    } catch {
      // ignora erro se o contexto da extensão foi recarregado
    }
  }

  function getTrackKey(track) {
    return `${track.artist.toLowerCase()}::${track.title.toLowerCase()}`;
  }

  function getRawPlaybackTime() {
    const { lastDomSec, lastDomTickAt, isPlaying } = state.playback;
    if (!isPlaying) return lastDomSec;

    const elapsedSinceTick = Math.min((performance.now() - lastDomTickAt) / 1000, 1.15);
    return lastDomSec + elapsedSinceTick;
  }

  function getInterpolatedTime() {
    return getRawPlaybackTime() + state.offsetSec;
  }

  function findActiveLineIndex(lines, currentTime) {
    if (!lines.length) return -1;
    let active = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].time <= currentTime + 0.08) {
        active = i;
      } else {
        break;
      }
    }
    return active;
  }

  function smoothScrollTo(container, targetTop, duration = 420) {
    if (scrollAnimId) {
      cancelAnimationFrame(scrollAnimId);
      scrollAnimId = null;
    }

    const startTop = container.scrollTop;
    const clampedTarget = Math.max(0, Math.min(container.scrollHeight - container.clientHeight, targetTop));
    const delta = clampedTarget - startTop;
    if (Math.abs(delta) < 1) return;

    const startTime = performance.now();
    const step = (now) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / duration);
      // easeOutQuart: resposta ágil e suave sem lentidão no final
      const eased = 1 - Math.pow(1 - t, 4);
      container.scrollTop = startTop + delta * eased;
      if (t < 1) {
        scrollAnimId = requestAnimationFrame(step);
      } else {
        scrollAnimId = null;
      }
    };

    scrollAnimId = requestAnimationFrame(step);
  }

  const blurredBgCache = new Map();

  function buildPreblurredBg(coverUrl) {
    if (!coverUrl) return Promise.resolve({ url: "", preblurred: false });
    if (blurredBgCache.has(coverUrl)) {
      return Promise.resolve({ url: blurredBgCache.get(coverUrl), preblurred: true });
    }

    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const size = 96;
          const canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve({ url: coverUrl, preblurred: false });
            return;
          }
          ctx.filter = "blur(10px) saturate(1.75) brightness(0.86)";
          ctx.drawImage(img, -12, -12, size + 24, size + 24);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
          if (blurredBgCache.size > 20) {
            const firstKey = blurredBgCache.keys().next().value;
            blurredBgCache.delete(firstKey);
          }
          blurredBgCache.set(coverUrl, dataUrl);
          resolve({ url: dataUrl, preblurred: true });
        } catch {
          resolve({ url: coverUrl, preblurred: false });
        }
      };
      img.onerror = () => resolve({ url: coverUrl, preblurred: false });
      img.src = coverUrl;
    });
  }

  function updateAmbientBackground(coverUrl) {
    if (!panelEl) return;
    const layers = panelEl.querySelectorAll(".sfl-bg-layer");
    if (layers.length < 2) return;

    const nextUrl = coverUrl || "";
    if (nextUrl === lastBgCoverUrl && layers[activeBgSlot].classList.contains("is-active")) {
      return;
    }
    lastBgCoverUrl = nextUrl;

    buildPreblurredBg(nextUrl).then(({ url, preblurred }) => {
      if (!panelEl || lastBgCoverUrl !== nextUrl) return;
      const nextSlot = activeBgSlot === 0 ? 1 : 0;
      const nextLayer = layers[nextSlot];
      const prevLayer = layers[activeBgSlot];

      nextLayer.classList.toggle("is-preblurred", preblurred);
      nextLayer.style.setProperty("--sfl-bg-img", url ? `url("${url}")` : "none");
      nextLayer.classList.add("is-active");
      prevLayer.classList.remove("is-active");
      activeBgSlot = nextSlot;
    });
  }

  let lastActiveLineEl = null;
  let lastLineProgressPct = -1;
  let lastProgressTickAt = 0;

  function updateActiveLineUI(forceScroll = false) {
    if (!panelEl || !state.panelOpen || !state.lyrics.isSynced) return;
    const bodyEl = panelEl.querySelector(".sfl-body");
    if (!bodyEl) return;

    const currentTime = getInterpolatedTime();
    const newIndex = findActiveLineIndex(state.lyrics.syncedLines, currentTime);

    if (newIndex !== state.activeLineIndex || forceScroll) {
      if (lastActiveLineEl && bodyEl.contains(lastActiveLineEl)) {
        lastActiveLineEl.classList.remove("is-active");
        lastActiveLineEl.style.removeProperty("--line-progress");
        if (lastActiveLineEl.classList.contains("is-instrumental")) {
          lastActiveLineEl.querySelectorAll(".sfl-dots span").forEach((dot) => {
            dot.style.opacity = "";
            dot.style.transform = "";
          });
        }
      }

      const allLines = bodyEl.querySelectorAll(".sfl-line");
      allLines.forEach((el, idx) => {
        el.classList.toggle("is-past", idx < newIndex);
        el.classList.toggle("is-active", idx === newIndex);
        el.classList.toggle("is-near", newIndex >= 0 && Math.abs(idx - newIndex) === 1);
      });

      state.activeLineIndex = newIndex;
      lastActiveLineEl = newIndex >= 0 ? allLines[newIndex] || null : null;
      lastLineProgressPct = -1;

      const isManualScrolling = Date.now() < state.manualScrollUntil;
      if (state.autoScroll && (!isManualScrolling || forceScroll) && newIndex >= 0 && allLines[newIndex]) {
        const lineEl = allLines[newIndex];
        const targetTop = lineEl.offsetTop - bodyEl.clientHeight / 2 + lineEl.offsetHeight / 2;
        smoothScrollTo(bodyEl, Math.max(0, targetTop), forceScroll ? 300 : 420);
      }
    }

    // Progresso na linha ativa (bolinhas instrumentais ou brilho progressivo no verso)
    if (newIndex >= 0 && state.lyrics.syncedLines[newIndex] && lastActiveLineEl) {
      const nowMs = performance.now();
      const activeLine = state.lyrics.syncedLines[newIndex];
      const lineStart = activeLine.time;
      const nextLine = state.lyrics.syncedLines[newIndex + 1];
      const lineEnd = nextLine ? nextLine.time : (state.track.durationSec || lineStart + 5);
      const span = Math.max(0.6, lineEnd - lineStart);
      const progress = Math.max(0, Math.min(1, (currentTime - lineStart) / span));

      if (activeLine.text === "♪") {
        const dots = lastActiveLineEl.querySelectorAll(".sfl-dots span");
        dots.forEach((dot, i) => {
          const segStart = i / 3;
          const segFill = Math.max(0, Math.min(1, (progress - segStart) * 3));
          dot.style.opacity = String((0.24 + segFill * 0.76).toFixed(3));
          dot.style.transform = `scale(${(0.82 + segFill * 0.44).toFixed(3)})`;
        });
      } else if (nowMs - lastProgressTickAt >= 45) {
        const pct = Math.round(progress * 200) / 2;
        if (pct !== lastLineProgressPct) {
          lastLineProgressPct = pct;
          lastProgressTickAt = nowMs;
          lastActiveLineEl.style.setProperty("--line-progress", `${pct}%`);
        }
      }
    }

    const resumeBtn = panelEl.querySelector(".sfl-resume-scroll");
    if (resumeBtn) {
      const showResume = state.autoScroll && state.lyrics.isSynced && Date.now() < state.manualScrollUntil;
      resumeBtn.hidden = !showResume;
    }
  }

  function renderLyricsBody() {
    if (!panelEl) return;
    const titleEl = panelEl.querySelector(".sfl-track-title");
    const artistEl = panelEl.querySelector(".sfl-track-artist");
    const coverThumbEl = panelEl.querySelector(".sfl-track-cover");
    const badgeEl = panelEl.querySelector(".sfl-badge");
    const bodyEl = panelEl.querySelector(".sfl-body");
    const offsetValueEl = panelEl.querySelector(".sfl-offset-value");
    const fontValueEl = panelEl.querySelector(".sfl-font-value");
    const fontMinusEl = panelEl.querySelector(".sfl-font-minus");
    const fontPlusEl = panelEl.querySelector(".sfl-font-plus");
    const syncRowEl = panelEl.querySelector(".sfl-sync-row");
    const translateBtn = panelEl.querySelector(".sfl-translate-btn");
    const copyBtn = panelEl.querySelector(".sfl-copy-btn");
    const copyDividerEl = panelEl.querySelector(".sfl-pop-divider-copy");

    updateAmbientBackground(state.track.coverUrl);

    if (coverThumbEl) {
      if (state.track.coverUrl) {
        if (coverThumbEl.src !== state.track.coverUrl) {
          coverThumbEl.src = state.track.coverUrl;
        }
        coverThumbEl.hidden = false;
      } else {
        coverThumbEl.hidden = true;
      }
    }

    updateFullscreenPlayerUI();

    titleEl.textContent = state.track.title || "No track playing";
    artistEl.textContent = state.track.artist || "Open a track on Spotify Web";
    bodyEl.style.setProperty("--sfl-font-size", `${state.fontSize}px`);

    if (offsetValueEl) {
      const sign = state.offsetSec > 0 ? "+" : "";
      const isModified = Math.abs(state.offsetSec) >= 0.01;
      offsetValueEl.textContent = `${sign}${state.offsetSec.toFixed(1)}s`;
      offsetValueEl.classList.toggle("is-modified", isModified);
      offsetValueEl.title = isModified ? "Click to reset offset to 0.0s" : "Sync offset (0.0s)";
    }

    if (fontValueEl) {
      fontValueEl.textContent = `${state.fontSize}`;
    }

    if (fontMinusEl) {
      fontMinusEl.disabled = state.fontSize <= 14;
      fontMinusEl.title = `Decrease font size (${state.fontSize}px)`;
    }

    if (fontPlusEl) {
      fontPlusEl.disabled = state.fontSize >= 40;
      fontPlusEl.title = `Increase font size (${state.fontSize}px)`;
    }

    if (syncRowEl) {
      syncRowEl.hidden = !state.lyrics.isSynced;
    }

    const hasLyrics =
      (state.lyrics.isSynced && state.lyrics.syncedLines.length > 0) ||
      Boolean(state.lyrics.plainText);

    if (translateBtn) {
      translateBtn.hidden = !hasLyrics;
      translateBtn.classList.toggle("is-active", state.translation.enabled);
      translateBtn.classList.toggle("is-loading", state.translation.loading);
      translateBtn.title = state.translation.loading
        ? "Translating..."
        : state.translation.enabled
          ? "Hide translation"
          : "Translate lyrics";
    }

    if (copyBtn) {
      copyBtn.hidden = !hasLyrics;
    }

    if (copyDividerEl) {
      copyDividerEl.hidden = !hasLyrics;
    }

    if (state.lyrics.loading) {
      badgeEl.textContent = "Searching...";
      badgeEl.className = "sfl-badge";
      bodyEl.innerHTML = `<div class="sfl-state">Looking up lyrics...</div>`;
      return;
    }

    if (state.lyrics.error) {
      badgeEl.textContent = "Unavailable";
      badgeEl.className = "sfl-badge is-muted";
      bodyEl.innerHTML = `
        <div class="sfl-state">
          <p>${escapeHtml(state.lyrics.error)}</p>
          <button type="button" class="sfl-btn sfl-retry-toggle">Search with another title</button>
          <div class="sfl-error-search" hidden>
            <input type="text" class="sfl-input sfl-retry-title" value="${escapeHtml(state.track.title)}" placeholder="Track title" />
            <input type="text" class="sfl-input sfl-retry-artist" value="${escapeHtml(state.track.artist)}" placeholder="Artist" />
            <button type="button" class="sfl-btn sfl-retry-submit">Search</button>
          </div>
        </div>
      `;
      const retryToggle = bodyEl.querySelector(".sfl-retry-toggle");
      const retryForm = bodyEl.querySelector(".sfl-error-search");
      const retryTitle = bodyEl.querySelector(".sfl-retry-title");
      const retryArtist = bodyEl.querySelector(".sfl-retry-artist");
      const retrySubmit = bodyEl.querySelector(".sfl-retry-submit");

      retryToggle.addEventListener("click", () => {
        retryToggle.hidden = true;
        retryForm.hidden = false;
        retryTitle.focus();
      });
      retrySubmit.addEventListener("click", () => {
        requestLyrics(retryTitle.value, retryArtist.value, true);
      });
      return;
    }

    if (state.lyrics.isSynced && state.lyrics.syncedLines.length > 0) {
      badgeEl.textContent = `Synced • ${state.lyrics.source}`;
      badgeEl.className = "sfl-badge is-synced";
      const isTrackSwitch = state.currentTrackKey !== lastRenderedTrackKey;
      lastRenderedTrackKey = state.currentTrackKey;
      bodyEl.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.className = isTrackSwitch ? "sfl-lyrics-wrap is-entering" : "sfl-lyrics-wrap";
      const showTrans =
        state.translation.enabled &&
        state.translation.trackKey === state.currentTrackKey &&
        state.translation.lines.length === state.lyrics.syncedLines.length;

      state.lyrics.syncedLines.forEach((line, idx) => {
        const p = document.createElement("p");
        const isInstrumental = line.text === "♪";
        p.className = isInstrumental
          ? "sfl-line is-clickable is-instrumental"
          : "sfl-line is-clickable";
        p.dataset.index = String(idx);
        p.dataset.time = String(line.time);
        p.dataset.timeLabel = formatSeconds(line.time);

        if (isInstrumental) {
          p.innerHTML = `<span class="sfl-dots" aria-label="Instrumental"><span></span><span></span><span></span></span>`;
        } else {
          p.textContent = line.text;
          if (showTrans && state.translation.lines[idx]) {
            const trans = document.createElement("span");
            trans.className = "sfl-line-trans";
            trans.textContent = state.translation.lines[idx];
            p.appendChild(trans);
          }
        }

        wrap.appendChild(p);
      });
      bodyEl.appendChild(wrap);
      state.activeLineIndex = -1;
      updateActiveLineUI(true);
      return;
    }

    if (state.lyrics.plainText) {
      badgeEl.textContent = `Static • ${state.lyrics.source}`;
      badgeEl.className = "sfl-badge";
      const isTrackSwitch = state.currentTrackKey !== lastRenderedTrackKey;
      lastRenderedTrackKey = state.currentTrackKey;
      bodyEl.innerHTML = "";
      const pre = document.createElement("div");
      pre.className = isTrackSwitch ? "sfl-plain-lyrics is-entering" : "sfl-plain-lyrics";
      const showPlainTrans =
        state.translation.enabled &&
        state.translation.trackKey === state.currentTrackKey &&
        state.translation.plainText;
      pre.textContent = showPlainTrans ? state.translation.plainText : state.lyrics.plainText;
      bodyEl.appendChild(pre);
      return;
    }

    badgeEl.textContent = "Waiting";
    badgeEl.className = "sfl-badge is-muted";
    bodyEl.innerHTML = `<div class="sfl-state">Play a track to see its lyrics.</div>`;
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  async function requestLyrics(customTitle, customArtist, skipCache = false) {
    const title = (customTitle !== undefined ? customTitle : state.track.title).trim();
    const artist = (customArtist !== undefined ? customArtist : state.track.artist).trim();

    if (!title || !artist) {
      state.lyrics = {
        loading: false,
        error: null,
        source: "",
        syncedLines: [],
        plainText: "",
        isSynced: false
      };
      renderLyricsBody();
      return;
    }

    state.lyrics = {
      loading: true,
      error: null,
      source: "",
      syncedLines: [],
      plainText: "",
      isSynced: false
    };
    renderLyricsBody();

    let response = null;
    try {
      response = await chrome.runtime.sendMessage({
        type: "FETCH_LYRICS",
        payload: {
          title,
          artist,
          durationSec: state.track.durationSec,
          skipCache
        }
      });
    } catch {
      state.lyrics = {
        loading: false,
        error: "Extension reloaded. Press F5 on Spotify to reconnect.",
        source: "",
        syncedLines: [],
        plainText: "",
        isSynced: false
      };
      renderLyricsBody();
      return;
    }

    if (!response || !response.ok) {
      state.lyrics = {
        loading: false,
        error: (response && response.error) || "Lyrics not found.",
        source: "",
        syncedLines: [],
        plainText: "",
        isSynced: false
      };
      renderLyricsBody();
      return;
    }

    const syncedLines = response.syncedLyrics ? parseLrc(response.syncedLyrics) : [];
    state.lyrics = {
      loading: false,
      error: null,
      source: response.source || "LRCLIB",
      syncedLines,
      plainText: response.plainLyrics || "",
      isSynced: syncedLines.length > 0
    };
    renderLyricsBody();
  }

  function setNativeRangeValue(rangeInput, ratio) {
    if (!rangeInput) return false;
    const min = Number(rangeInput.min) || 0;
    const max = Number(rangeInput.max);
    if (!Number.isFinite(max) || max <= min) return false;

    const target = min + ratio * (max - min);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (setter) {
      setter.call(rangeInput, String(target));
    } else {
      rangeInput.value = String(target);
    }
    rangeInput.dispatchEvent(new Event("input", { bubbles: true }));
    rangeInput.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  function seekSpotifyTo(targetSec, isRawTime = false) {
    const rangeInput = document.querySelector('[data-testid="playback-progressbar"] input[type="range"]');
    const domDuration = state.track.durationSec || readTrackFromDom().durationSec;
    const rangeMax = rangeInput ? Number(rangeInput.max) : 0;
    const trueDuration =
      domDuration && domDuration > 0
        ? domDuration
        : rangeMax > 1000
          ? rangeMax / 1000
          : rangeMax;

    if (!trueDuration || trueDuration <= 0) return;

    const rawTarget = isRawTime ? targetSec : targetSec - state.offsetSec + 0.1;
    const adjusted = Math.max(0, Math.min(trueDuration - 0.2, rawTarget));
    const ratio = Math.max(0, Math.min(1, adjusted / trueDuration));

    const barEl =
      document.querySelector('[data-testid="playback-progressbar"] [data-testid="progress-bar-background"]') ||
      document.querySelector('[data-testid="playback-progressbar"] [data-testid="progress-bar"]') ||
      document.querySelector('[data-testid="playback-progressbar"]');

    if (barEl) {
      const rect = barEl.getBoundingClientRect();
      if (rect.width > 0) {
        const clientX = rect.left + ratio * rect.width;
        const clientY = rect.top + rect.height / 2;
        const downOpts = {
          bubbles: true,
          cancelable: true,
          clientX,
          clientY,
          button: 0,
          buttons: 1,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          view: window
        };
        const upOpts = {
          ...downOpts,
          buttons: 0
        };
        barEl.dispatchEvent(new PointerEvent("pointerdown", downOpts));
        barEl.dispatchEvent(new MouseEvent("mousedown", downOpts));
        barEl.dispatchEvent(new PointerEvent("pointerup", upOpts));
        barEl.dispatchEvent(new MouseEvent("mouseup", upOpts));
        barEl.dispatchEvent(new MouseEvent("click", upOpts));
      } else {
        setNativeRangeValue(rangeInput, ratio);
      }
    } else {
      setNativeRangeValue(rangeInput, ratio);
    }

    seekLockUntil = performance.now() + 1000;
    state.playback.lastDomSec = adjusted;
    state.playback.lastDomTickAt = performance.now();
    state.manualScrollUntil = 0;
    updateActiveLineUI(true);
  }

  function findMainViewContainer() {
    return (
      document.querySelector(".Root__main-view") ||
      document.querySelector('[data-testid="main-view"]') ||
      document.querySelector("main")
    );
  }

  function applyMainHostState() {
    document.documentElement.classList.toggle("sfl-lyrics-open", state.panelOpen);
    const mainHost = findMainViewContainer();
    if (!mainHost) return;
    mainHost.classList.toggle("sfl-main-active", state.panelOpen);
    if (state.panelOpen) {
      mainHost.scrollTop = 0;
    }
  }

  function ensurePanelMounted() {
    if (!panelEl) return;
    const mainHost = findMainViewContainer();
    if (mainHost) {
      if (panelEl.parentElement !== mainHost) {
        panelEl.classList.remove("is-fallback");
        panelEl.classList.add("is-embedded");
        panelEl.style.top = "";
        panelEl.style.left = "";
        panelEl.style.width = "";
        panelEl.style.height = "";
        mainHost.appendChild(panelEl);
      }
      applyMainHostState();
      if (state.panelOpen && mainHost.scrollTop !== 0) {
        mainHost.scrollTop = 0;
      }
      return;
    }

    // Aguarda a interface principal do Spotify carregar antes de usar fallback
    if (Date.now() - initStartedAt < 8000) return;

    if (!panelEl.parentElement) {
      panelEl.classList.add("is-fallback");
      document.body.appendChild(panelEl);
    }
  }

  function isPopoverOpen() {
    if (!panelEl) return false;
    const pop = panelEl.querySelector(".sfl-popover");
    return Boolean(pop && !pop.hidden);
  }

  function setPopoverOpen(open) {
    if (!panelEl) return;
    const pop = panelEl.querySelector(".sfl-popover");
    const menuBtn = panelEl.querySelector(".sfl-menu-btn");
    if (!pop) return;
    pop.hidden = !open;
    if (menuBtn) {
      menuBtn.classList.toggle("is-active", open);
      menuBtn.setAttribute("aria-expanded", String(open));
    }
    resetIdleTimer();
  }

  function resetIdleTimer() {
    if (!panelEl) return;
    panelEl.classList.remove("is-idle");
    if (idleTimer) clearTimeout(idleTimer);
    if (!state.panelOpen) return;
    idleTimer = setTimeout(() => {
      if (panelEl && state.panelOpen && !isPopoverOpen()) {
        panelEl.classList.add("is-idle");
      }
    }, 3000);
  }

  async function toggleTranslation() {
    if (state.translation.loading) return;
    if (state.translation.enabled) {
      state.translation.enabled = false;
      renderLyricsBody();
      return;
    }

    if (
      state.translation.trackKey === state.currentTrackKey &&
      (state.translation.lines.length > 0 || state.translation.plainText)
    ) {
      state.translation.enabled = true;
      renderLyricsBody();
      return;
    }

    const sourceLines = state.lyrics.isSynced
      ? state.lyrics.syncedLines.map((l) => l.text)
      : state.lyrics.plainText.split(/\r?\n/);

    if (!sourceLines.length) return;

    state.translation.loading = true;
    renderLyricsBody();

    try {
      const res = await chrome.runtime.sendMessage({
        type: "TRANSLATE_LINES",
        payload: { lines: sourceLines, targetLang: state.targetLang || "pt" }
      });
      if (res && res.ok && Array.isArray(res.translatedLines)) {
        state.translation.trackKey = state.currentTrackKey;
        if (state.lyrics.isSynced) {
          state.translation.lines = res.translatedLines;
          state.translation.plainText = "";
        } else {
          state.translation.plainText = res.translatedLines.join("\n");
          state.translation.lines = [];
        }
        state.translation.enabled = true;
      }
    } catch {
      // ignora erro de tradução silenciosamente
    } finally {
      state.translation.loading = false;
      renderLyricsBody();
    }
  }

  const COPY_SVG = `
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.6" />
      <path d="M10.5 5.5V3.6A1.6 1.6 0 0 0 8.9 2H3.6A1.6 1.6 0 0 0 2 3.6v5.3a1.6 1.6 0 0 0 1.6 1.6h1.9" />
    </svg>
  `;

  const CHECK_SVG = `
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
    </svg>
  `;

  const CLOSE_SVG = `
    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
      <path d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5" />
    </svg>
  `;

  const TRANSLATE_SVG = `
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M2.2 4h6.4M5.4 2.4V4M7.2 4c-.5 2.4-2.1 4.4-4.5 5.6M3.8 6c.9 1.3 2.1 2.4 3.6 3.2" />
      <path d="M8.8 13.4 11.4 7l2.6 6.4M9.6 11.4h3.6" />
    </svg>
  `;

  const SLIDERS_SVG = `
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" aria-hidden="true">
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
      <circle cx="5.5" cy="4.5" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="10.5" cy="8" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="6.5" cy="11.5" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  `;

  const FULLSCREEN_ENTER_SVG = `
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
    </svg>
  `;

  const FULLSCREEN_EXIT_SVG = `
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5" />
    </svg>
  `;

  const PREV_SVG = `
    <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
      <path d="M3.3 2.7a.7.7 0 0 1 .7.7v4.1l7.15-4.3a.7.7 0 0 1 1.05.6v8.4a.7.7 0 0 1-1.05.6L4 8.5v4.1a.7.7 0 0 1-1.4 0V3.4a.7.7 0 0 1 .7-.7z"/>
    </svg>
  `;

  const NEXT_SVG = `
    <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
      <path d="M12.7 2.7a.7.7 0 0 0-.7.7v4.1L4.85 3.2a.7.7 0 0 0-1.05.6v8.4a.7.7 0 0 0 1.05.6L12 8.5v4.1a.7.7 0 0 0 1.4 0V3.4a.7.7 0 0 0-.7-.7z"/>
    </svg>
  `;

  const PLAY_SVG = `
    <svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M4.2 2.55a.75.75 0 0 1 1.12-.65l8.35 5.45a.75.75 0 0 1 0 1.3L5.32 14.1a.75.75 0 0 1-1.12-.65V2.55z"/>
    </svg>
  `;

  const PAUSE_SVG = `
    <svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true">
      <rect x="3.5" y="2.5" width="3.2" height="11" rx="1" />
      <rect x="9.3" y="2.5" width="3.2" height="11" rx="1" />
    </svg>
  `;

  const VOL_LOW_SVG = `
    <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
      <path d="M8.5 2.7a.7.7 0 0 0-1.15-.53L4.2 4.8H2.2A1.2 1.2 0 0 0 1 6v4a1.2 1.2 0 0 0 1.2 1.2h2l3.15 2.63a.7.7 0 0 0 1.15-.53V2.7z"/>
    </svg>
  `;

  const VOL_MUTE_SVG = `
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M8 3.2 4.6 5.6H2.4a.9.9 0 0 0-.9.9v3a.9.9 0 0 0 .9.9h2.2L8 12.8V3.2z" fill="currentColor" stroke="none"/>
      <path d="m11 6 3.5 4M14.5 6 11 10"/>
    </svg>
  `;

  const VOL_HIGH_SVG = `
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
      <path d="M7.5 3.1 4.3 5.5H2.2a.9.9 0 0 0-.9.9v3.2a.9.9 0 0 0 .9.9h2.1l3.2 2.4V3.1z" fill="currentColor" stroke="none"/>
      <path d="M10.2 5.6a3.4 3.4 0 0 1 0 4.8M12.3 3.7a6 6 0 0 1 0 8.6"/>
    </svg>
  `;

  const LIKE_ADD_SVG = `
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 5v6M5 8h6" />
    </svg>
  `;

  const LIKE_SAVED_SVG = `
    <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
      <path d="M8 1.25a6.75 6.75 0 1 0 0 13.5 6.75 6.75 0 0 0 0-13.5zm3.22 5.28-3.85 3.85a.75.75 0 0 1-1.06 0L4.78 8.85a.75.75 0 1 1 1.06-1.06l1 1 3.32-3.32a.75.75 0 0 1 1.06 1.06z"/>
    </svg>
  `;

  let lastFsPlaying = null;
  let lastFsLiked = null;
  let lastFsMuted = null;
  let lastFsTitle = "";
  let lastFsArtist = "";
  let lastFsCur = "";
  let lastFsDur = "";
  let lastFsRatio = -1;
  let lastFsVolRatio = -1;
  let isDraggingProgress = false;
  let isDraggingVolume = false;

  function findSpotifyLikeButton() {
    return (
      document.querySelector('[data-testid="now-playing-widget"] [data-testid="add-button"]') ||
      document.querySelector('[data-testid="now-playing-widget"] button[aria-checked]')
    );
  }

  function readVolumeFromDom() {
    const range = document.querySelector('[data-testid="volume-bar"] input[type="range"]');
    if (!range) return { ratio: 1, muted: false };
    const max = Number(range.max) || 1;
    const val = Number(range.value);
    const ratio = max > 0 && !Number.isNaN(val) ? Math.max(0, Math.min(1, val / max)) : 1;
    return { ratio, muted: ratio <= 0.005 };
  }

  function setSpotifyVolume(ratio) {
    const clamped = Math.max(0, Math.min(1, ratio));
    const rangeInput = document.querySelector('[data-testid="volume-bar"] input[type="range"]');
    setNativeRangeValue(rangeInput, clamped);

    const barEl =
      document.querySelector('[data-testid="volume-bar"] [data-testid="progress-bar-background"]') ||
      document.querySelector('[data-testid="volume-bar"] [data-testid="progress-bar"]') ||
      document.querySelector('[data-testid="volume-bar"]');

    if (!barEl) return;
    const rect = barEl.getBoundingClientRect();
    if (rect.width <= 0) return;

    const clientX = rect.left + clamped * rect.width;
    const clientY = rect.top + rect.height / 2;
    const downOpts = {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      view: window
    };
    const upOpts = { ...downOpts, buttons: 0 };
    barEl.dispatchEvent(new PointerEvent("pointerdown", downOpts));
    barEl.dispatchEvent(new MouseEvent("mousedown", downOpts));
    barEl.dispatchEvent(new PointerEvent("pointerup", upOpts));
    barEl.dispatchEvent(new MouseEvent("mouseup", upOpts));
    barEl.dispatchEvent(new MouseEvent("click", upOpts));
  }

  function updateFullscreenPlayerUI() {
    if (!panelEl || !state.panelOpen || !isPanelFullscreen()) return;

    const fsCover = panelEl.querySelector(".sfl-fs-cover");
    const fsTitle = panelEl.querySelector(".sfl-fs-title");
    const fsArtist = panelEl.querySelector(".sfl-fs-artist");
    const fsLike = panelEl.querySelector(".sfl-fs-like-btn");
    const fsPlay = panelEl.querySelector(".sfl-fs-play");
    const fsFill = panelEl.querySelector(".sfl-fs-progress-fill");
    const fsThumb = panelEl.querySelector(".sfl-fs-progress-thumb");
    const fsCur = panelEl.querySelector(".sfl-fs-time-cur");
    const fsDur = panelEl.querySelector(".sfl-fs-time-dur");
    const fsMute = panelEl.querySelector(".sfl-fs-mute");
    const fsVolFill = panelEl.querySelector(".sfl-fs-vol-fill");
    const fsVolThumb = panelEl.querySelector(".sfl-fs-vol-thumb");

    if (fsCover) {
      if (state.track.coverUrl) {
        if (fsCover.src !== state.track.coverUrl) fsCover.src = state.track.coverUrl;
        fsCover.hidden = false;
      } else {
        fsCover.hidden = true;
      }
      fsCover.classList.toggle("is-paused", !state.playback.isPlaying);
    }

    const nextTitle = state.track.title || "No track playing";
    const nextArtist = state.track.artist || "";
    if (fsTitle && nextTitle !== lastFsTitle) {
      lastFsTitle = nextTitle;
      fsTitle.textContent = nextTitle;
    }
    if (fsArtist && nextArtist !== lastFsArtist) {
      lastFsArtist = nextArtist;
      fsArtist.textContent = nextArtist;
    }

    if (fsLike) {
      const spotifyLike = findSpotifyLikeButton();
      if (spotifyLike) {
        fsLike.hidden = false;
        const isLiked = spotifyLike.getAttribute("aria-checked") === "true";
        if (lastFsLiked !== isLiked) {
          lastFsLiked = isLiked;
          fsLike.innerHTML = isLiked ? LIKE_SAVED_SVG : LIKE_ADD_SVG;
          fsLike.classList.toggle("is-liked", isLiked);
          fsLike.title = isLiked ? "Remove from Liked Songs" : "Save to Liked Songs";
          fsLike.setAttribute("aria-label", fsLike.title);
        }
      } else {
        fsLike.hidden = true;
      }
    }

    if (fsPlay && lastFsPlaying !== state.playback.isPlaying) {
      lastFsPlaying = state.playback.isPlaying;
      fsPlay.innerHTML = state.playback.isPlaying ? PAUSE_SVG : PLAY_SVG;
      fsPlay.title = state.playback.isPlaying ? "Pause (Space)" : "Play (Space)";
      fsPlay.setAttribute("aria-label", state.playback.isPlaying ? "Pause" : "Play");
    }

    const duration = state.track.durationSec || 0;
    const rawTime = Math.max(0, Math.min(duration || 99999, getRawPlaybackTime()));
    const ratio = duration > 0 ? Math.max(0, Math.min(1, rawTime / duration)) : 0;

    if (!isDraggingProgress) {
      if (Math.abs(ratio - lastFsRatio) >= 0.0008) {
        lastFsRatio = ratio;
        if (fsFill) fsFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
        if (fsThumb) fsThumb.style.left = `${(ratio * 100).toFixed(2)}%`;
      }
      const curText = formatSeconds(rawTime);
      if (fsCur && curText !== lastFsCur) {
        lastFsCur = curText;
        fsCur.textContent = curText;
      }
    }
    const durText = formatSeconds(duration);
    if (fsDur && durText !== lastFsDur) {
      lastFsDur = durText;
      fsDur.textContent = durText;
    }

    if (!isDraggingVolume) {
      const vol = readVolumeFromDom();
      if (Math.abs(vol.ratio - lastFsVolRatio) >= 0.002) {
        lastFsVolRatio = vol.ratio;
        if (fsVolFill) fsVolFill.style.transform = `scaleX(${vol.ratio.toFixed(4)})`;
        if (fsVolThumb) fsVolThumb.style.left = `${(vol.ratio * 100).toFixed(2)}%`;
      }
      if (fsMute && lastFsMuted !== vol.muted) {
        lastFsMuted = vol.muted;
        fsMute.innerHTML = vol.muted ? VOL_MUTE_SVG : VOL_LOW_SVG;
        fsMute.title = vol.muted ? "Unmute (M)" : "Mute (M)";
        fsMute.setAttribute("aria-label", vol.muted ? "Unmute" : "Mute");
      }
    }
  }

  function clickSpotifyControl(selector) {
    const btn = document.querySelector(selector);
    if (btn) btn.click();
  }

  function isPanelFullscreen() {
    if (!panelEl) return false;
    return document.fullscreenElement === panelEl || panelEl.classList.contains("is-fullscreen");
  }

  function updateFullscreenButton() {
    if (!panelEl) return;
    const btn = panelEl.querySelector(".sfl-fullscreen-btn");
    if (!btn) return;
    const active = isPanelFullscreen();
    btn.innerHTML = active ? FULLSCREEN_EXIT_SVG : FULLSCREEN_ENTER_SVG;
    btn.title = active ? "Exit fullscreen (Esc)" : "Fullscreen (F)";
    btn.setAttribute("aria-label", active ? "Exit fullscreen" : "Fullscreen");
    btn.classList.toggle("is-active", active);
  }

  let savedSidebarState = null;

  function snapshotSpotifySidebars() {
    const entries = [];
    const root = document.querySelector("#main") || document.body;
    const candidates = [document.documentElement, ...root.querySelectorAll("[style]")];

    for (const el of candidates) {
      if (!el || (panelEl && (el === panelEl || panelEl.contains(el)))) continue;
      const css = el.style.cssText || "";
      if (/sidebar|panel-width|nav-bar|grid-template|width\s*:/i.test(css)) {
        entries.push({ el, cssText: css });
      }
    }

    const storageSnapshot = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && /sidebar|panel.*width|right.*panel|layout/i.test(key)) {
          storageSnapshot[key] = localStorage.getItem(key);
        }
      }
    } catch {
      // ignora erro de acesso ao localStorage
    }

    savedSidebarState = { entries, storageSnapshot };
  }

  function restoreSpotifySidebars() {
    if (!savedSidebarState) return;
    const { entries, storageSnapshot } = savedSidebarState;

    const apply = () => {
      try {
        Object.entries(storageSnapshot).forEach(([k, v]) => {
          if (v !== null) localStorage.setItem(k, v);
        });
      } catch {
        // ignora
      }
      entries.forEach(({ el, cssText }) => {
        if (!el || !document.contains(el)) return;
        if (el.style.cssText !== cssText) {
          el.style.cssText = cssText;
        }
      });
    };

    apply();
    const topContainer = document.querySelector(".Root__top-container") || document.querySelector("#main");
    let guardObserver = null;
    if (topContainer) {
      guardObserver = new MutationObserver(() => {
        apply();
      });
      guardObserver.observe(topContainer, { attributes: true, subtree: true, attributeFilter: ["style"] });
    }

    setTimeout(apply, 100);
    setTimeout(apply, 300);
    setTimeout(() => {
      apply();
      if (guardObserver) guardObserver.disconnect();
      savedSidebarState = null;
    }, 850);
  }

  async function toggleFullscreen() {
    if (!panelEl || !state.panelOpen) return;
    resetIdleTimer();

    if (document.fullscreenElement === panelEl) {
      try {
        await document.exitFullscreen();
      } catch {
        panelEl.classList.remove("is-fullscreen");
      }
      updateFullscreenButton();
      return;
    }

    if (panelEl.classList.contains("is-fullscreen")) {
      panelEl.classList.remove("is-fullscreen");
      updateFullscreenButton();
      setTimeout(() => updateActiveLineUI(true), 80);
      return;
    }

    if (typeof panelEl.requestFullscreen === "function") {
      try {
        snapshotSpotifySidebars();
        await panelEl.requestFullscreen();
        updateFullscreenButton();
        return;
      } catch {
        savedSidebarState = null;
        // Fallback para fullscreen dentro da janela se o navegador bloquear
      }
    }

    panelEl.classList.add("is-fullscreen");
    updateFullscreenButton();
    lastFsPlaying = null;
    updateFullscreenPlayerUI();
    setTimeout(() => updateActiveLineUI(true), 80);
  }

  async function copyLyrics(btn) {
    let text = "";
    if (state.lyrics.isSynced && state.lyrics.syncedLines.length > 0) {
      text = state.lyrics.syncedLines
        .map((l) => l.text)
        .filter((t) => t && t !== "♪")
        .join("\n");
    } else if (state.lyrics.plainText) {
      text = state.lyrics.plainText;
    }
    if (!text) return;

    try {
      await navigator.clipboard.writeText(text);
      const iconEl = btn.querySelector(".sfl-copy-icon");
      const labelEl = btn.querySelector(".sfl-copy-label");
      if (iconEl) iconEl.innerHTML = CHECK_SVG;
      if (labelEl) labelEl.textContent = "Copied!";
      btn.classList.add("is-copied");
      setTimeout(() => {
        if (iconEl) iconEl.innerHTML = COPY_SVG;
        if (labelEl) labelEl.textContent = "Copy Lyrics";
        btn.classList.remove("is-copied");
      }, 1500);
    } catch {
      // clipboard bloqueado
    }
  }

  function createPanel() {
    if (panelEl) return panelEl;

    const el = document.createElement("section");
    el.id = "sfl-panel";
    el.hidden = !state.panelOpen;
    el.innerHTML = `
      <div class="sfl-bg-stage" aria-hidden="true">
        <div class="sfl-bg-layer"></div>
        <div class="sfl-bg-layer"></div>
      </div>
      <header class="sfl-header">
        <div class="sfl-track-info">
          <img class="sfl-track-cover" alt="" hidden />
          <div class="sfl-track-meta">
            <div class="sfl-track-title">Loading...</div>
            <div class="sfl-track-sub">
              <span class="sfl-track-artist"></span>
              <span class="sfl-badge is-muted">Waiting</span>
            </div>
          </div>
        </div>
        <div class="sfl-header-tools">
          <button type="button" class="sfl-icon-btn sfl-translate-btn" title="Translate lyrics" aria-label="Translate lyrics" hidden>${TRANSLATE_SVG}</button>
          <button type="button" class="sfl-icon-btn sfl-menu-btn" title="Lyrics options" aria-label="Lyrics options" aria-expanded="false">${SLIDERS_SVG}</button>
          <button type="button" class="sfl-icon-btn sfl-fullscreen-btn" title="Fullscreen (F)" aria-label="Fullscreen">${FULLSCREEN_ENTER_SVG}</button>
          <button type="button" class="sfl-icon-btn sfl-close-btn" title="Close lyrics (L)" aria-label="Close lyrics">${CLOSE_SVG}</button>
          <div class="sfl-popover" role="menu" hidden>
            <div class="sfl-pop-row">
              <span class="sfl-pop-label">Text Size</span>
              <div class="sfl-seg">
                <button type="button" class="sfl-seg-btn sfl-font-minus" title="Decrease font size">A-</button>
                <span class="sfl-seg-val sfl-font-value">24</span>
                <button type="button" class="sfl-seg-btn sfl-font-plus" title="Increase font size">A+</button>
              </div>
            </div>
            <div class="sfl-pop-row sfl-sync-row" hidden>
              <span class="sfl-pop-label">Sync</span>
              <div class="sfl-seg">
                <button type="button" class="sfl-seg-btn sfl-offset-minus" title="Delay lyrics 0.5s">-0.5</button>
                <button type="button" class="sfl-seg-val sfl-offset-value" title="Sync offset (0.0s)">0.0s</button>
                <button type="button" class="sfl-seg-btn sfl-offset-plus" title="Advance lyrics 0.5s">+0.5</button>
              </div>
            </div>
            <div class="sfl-pop-divider sfl-pop-divider-copy" hidden></div>
            <button type="button" class="sfl-pop-action sfl-copy-btn" hidden>
              <span class="sfl-copy-icon">${COPY_SVG}</span>
              <span class="sfl-copy-label">Copy Lyrics</span>
            </button>
          </div>
        </div>
      </header>
      <div class="sfl-stage">
        <aside class="sfl-fs-sidebar" aria-label="Now playing controls">
          <div class="sfl-fs-cover-wrap">
            <img class="sfl-fs-cover" alt="" title="Play / Pause" hidden />
          </div>
          <div class="sfl-fs-meta-row">
            <div class="sfl-fs-meta">
              <div class="sfl-fs-title"></div>
              <div class="sfl-fs-artist"></div>
            </div>
            <button type="button" class="sfl-fs-like-btn" title="Save to Liked Songs" aria-label="Save to Liked Songs" hidden>${LIKE_ADD_SVG}</button>
          </div>
          <div class="sfl-fs-player">
            <div class="sfl-fs-progress" role="slider" aria-label="Seek">
              <div class="sfl-fs-tooltip" hidden>00:00</div>
              <div class="sfl-fs-progress-track">
                <div class="sfl-fs-progress-fill"></div>
              </div>
              <div class="sfl-fs-thumb sfl-fs-progress-thumb"></div>
            </div>
            <div class="sfl-fs-times">
              <span class="sfl-fs-time-cur">00:00</span>
              <span class="sfl-fs-time-dur">00:00</span>
            </div>
            <div class="sfl-fs-controls">
              <button type="button" class="sfl-fs-btn sfl-fs-prev" title="Previous (Shift+←)" aria-label="Previous">${PREV_SVG}</button>
              <button type="button" class="sfl-fs-btn sfl-fs-play" title="Play (Space)" aria-label="Play">${PLAY_SVG}</button>
              <button type="button" class="sfl-fs-btn sfl-fs-next" title="Next (Shift+→)" aria-label="Next">${NEXT_SVG}</button>
            </div>
            <div class="sfl-fs-volume">
              <button type="button" class="sfl-fs-vol-btn sfl-fs-mute" title="Mute (M)" aria-label="Mute">${VOL_LOW_SVG}</button>
              <div class="sfl-fs-vol-bar" role="slider" aria-label="Volume">
                <div class="sfl-fs-vol-track">
                  <div class="sfl-fs-vol-fill"></div>
                </div>
                <div class="sfl-fs-thumb sfl-fs-vol-thumb"></div>
              </div>
              <span class="sfl-fs-vol-icon" aria-hidden="true">${VOL_HIGH_SVG}</span>
            </div>
          </div>
        </aside>
        <div class="sfl-body"></div>
      </div>
      <button type="button" class="sfl-resume-scroll" hidden>
        <svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true">
          <rect x="1.5" y="5.5" width="1.6" height="5" rx="0.8" />
          <rect x="4.3" y="3.5" width="1.6" height="9" rx="0.8" />
          <rect x="7.2" y="1.5" width="1.6" height="13" rx="0.8" />
          <rect x="10.1" y="3.5" width="1.6" height="9" rx="0.8" />
          <rect x="12.9" y="5.5" width="1.6" height="5" rx="0.8" />
        </svg>
        <span>Sync</span>
      </button>
    `;

    panelEl = el;
    ensurePanelMounted();
    renderLyricsBody();

    el.querySelector(".sfl-menu-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      setPopoverOpen(!isPopoverOpen());
    });

    el.addEventListener("click", (e) => {
      if (isPopoverOpen() && !e.target.closest(".sfl-popover") && !e.target.closest(".sfl-menu-btn")) {
        setPopoverOpen(false);
      }
    });

    el.querySelector(".sfl-fullscreen-btn").addEventListener("click", () => {
      setPopoverOpen(false);
      toggleFullscreen();
    });

    const fsCoverEl = el.querySelector(".sfl-fs-cover");
    fsCoverEl.addEventListener("error", () => {
      if (state.track.rawCoverUrl && fsCoverEl.src !== state.track.rawCoverUrl) {
        fsCoverEl.src = state.track.rawCoverUrl;
      }
    });
    fsCoverEl.addEventListener("click", () => {
      resetIdleTimer();
      clickSpotifyControl('[data-testid="control-button-playpause"]');
    });

    el.querySelector(".sfl-fs-like-btn").addEventListener("click", () => {
      resetIdleTimer();
      const spotifyLike = findSpotifyLikeButton();
      if (spotifyLike) {
        spotifyLike.click();
        setTimeout(() => {
          lastFsLiked = null;
          updateFullscreenPlayerUI();
        }, 120);
      }
    });

    el.querySelector(".sfl-fs-mute").addEventListener("click", () => {
      resetIdleTimer();
      clickSpotifyControl('[data-testid="volume-bar-toggle-mute-button"]');
      setTimeout(() => {
        lastFsMuted = null;
        updateFullscreenPlayerUI();
      }, 100);
    });

    const volBarEl = el.querySelector(".sfl-fs-vol-bar");
    const volFillEl = el.querySelector(".sfl-fs-vol-fill");
    const volThumbEl = el.querySelector(".sfl-fs-vol-thumb");
    let lastVolSentAt = 0;

    const getRatioFromPointer = (targetEl, clientX) => {
      const rect = targetEl.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    };

    const updateVolumePreview = (ratio) => {
      if (volFillEl) volFillEl.style.transform = `scaleX(${ratio.toFixed(4)})`;
      if (volThumbEl) volThumbEl.style.left = `${(ratio * 100).toFixed(2)}%`;
    };

    volBarEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      isDraggingVolume = true;
      volBarEl.classList.add("is-dragging");
      resetIdleTimer();
      volBarEl.setPointerCapture(e.pointerId);
      const ratio = getRatioFromPointer(volBarEl, e.clientX);
      updateVolumePreview(ratio);
      setSpotifyVolume(ratio);
      lastVolSentAt = performance.now();
      e.preventDefault();
    });

    volBarEl.addEventListener("pointermove", (e) => {
      if (!isDraggingVolume) return;
      resetIdleTimer();
      const ratio = getRatioFromPointer(volBarEl, e.clientX);
      updateVolumePreview(ratio);
      const now = performance.now();
      if (now - lastVolSentAt >= 35) {
        lastVolSentAt = now;
        setSpotifyVolume(ratio);
      }
    });

    const endVolumeDrag = (e) => {
      if (!isDraggingVolume) return;
      isDraggingVolume = false;
      volBarEl.classList.remove("is-dragging");
      if (volBarEl.hasPointerCapture(e.pointerId)) {
        volBarEl.releasePointerCapture(e.pointerId);
      }
      const ratio = getRatioFromPointer(volBarEl, e.clientX);
      updateVolumePreview(ratio);
      setSpotifyVolume(ratio);
    };
    volBarEl.addEventListener("pointerup", endVolumeDrag);
    volBarEl.addEventListener("pointercancel", endVolumeDrag);

    el.querySelector(".sfl-fs-prev").addEventListener("click", () => {
      resetIdleTimer();
      clickSpotifyControl('[data-testid="control-button-skip-back"]');
    });

    el.querySelector(".sfl-fs-play").addEventListener("click", () => {
      resetIdleTimer();
      clickSpotifyControl('[data-testid="control-button-playpause"]');
    });

    el.querySelector(".sfl-fs-next").addEventListener("click", () => {
      resetIdleTimer();
      clickSpotifyControl('[data-testid="control-button-skip-forward"]');
    });

    const fsProgressEl = el.querySelector(".sfl-fs-progress");
    const fsFillEl = el.querySelector(".sfl-fs-progress-fill");
    const fsThumbEl = el.querySelector(".sfl-fs-progress-thumb");
    const fsTooltipEl = el.querySelector(".sfl-fs-tooltip");
    const fsCurEl = el.querySelector(".sfl-fs-time-cur");

    const updateProgressPreview = (ratio, duration) => {
      if (fsFillEl) fsFillEl.style.transform = `scaleX(${ratio.toFixed(4)})`;
      if (fsThumbEl) fsThumbEl.style.left = `${(ratio * 100).toFixed(2)}%`;
      if (fsCurEl) fsCurEl.textContent = formatSeconds(ratio * duration);
    };

    const updateProgressTooltip = (ratio, duration) => {
      if (!fsTooltipEl) return;
      fsTooltipEl.textContent = formatSeconds(ratio * duration);
      fsTooltipEl.style.left = `${(ratio * 100).toFixed(2)}%`;
      fsTooltipEl.hidden = false;
    };

    fsProgressEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const duration = state.track.durationSec || readTrackFromDom().durationSec;
      if (!duration || duration <= 0) return;
      isDraggingProgress = true;
      fsProgressEl.classList.add("is-dragging");
      resetIdleTimer();
      fsProgressEl.setPointerCapture(e.pointerId);
      const ratio = getRatioFromPointer(fsProgressEl, e.clientX);
      updateProgressPreview(ratio, duration);
      updateProgressTooltip(ratio, duration);
      e.preventDefault();
    });

    fsProgressEl.addEventListener("pointermove", (e) => {
      const duration = state.track.durationSec || readTrackFromDom().durationSec;
      if (!duration || duration <= 0) return;
      const ratio = getRatioFromPointer(fsProgressEl, e.clientX);
      updateProgressTooltip(ratio, duration);
      if (!isDraggingProgress) return;
      resetIdleTimer();
      updateProgressPreview(ratio, duration);
    });

    fsProgressEl.addEventListener("pointerleave", () => {
      if (!isDraggingProgress && fsTooltipEl) {
        fsTooltipEl.hidden = true;
      }
    });

    const endProgressDrag = (e) => {
      if (!isDraggingProgress) return;
      isDraggingProgress = false;
      fsProgressEl.classList.remove("is-dragging");
      if (fsTooltipEl) fsTooltipEl.hidden = true;
      if (fsProgressEl.hasPointerCapture(e.pointerId)) {
        fsProgressEl.releasePointerCapture(e.pointerId);
      }
      const duration = state.track.durationSec || readTrackFromDom().durationSec;
      if (!duration || duration <= 0) return;
      const ratio = getRatioFromPointer(fsProgressEl, e.clientX);
      updateProgressPreview(ratio, duration);
      seekSpotifyTo(ratio * duration, true);
    };
    fsProgressEl.addEventListener("pointerup", endProgressDrag);
    fsProgressEl.addEventListener("pointercancel", endProgressDrag);

    el.querySelector(".sfl-close-btn").addEventListener("click", () => {
      setPanelOpen(false);
    });

    el.querySelector(".sfl-translate-btn").addEventListener("click", () => {
      toggleTranslation();
    });

    const copyBtn = el.querySelector(".sfl-copy-btn");
    copyBtn.addEventListener("click", () => {
      copyLyrics(copyBtn);
    });

    el.addEventListener("mousemove", resetIdleTimer);
    el.addEventListener("mouseenter", resetIdleTimer);

    el.querySelector(".sfl-font-minus").addEventListener("click", async () => {
      state.fontSize = Math.max(14, state.fontSize - 2);
      await saveSettings({ fontSize: state.fontSize });
      renderLyricsBody();
    });

    el.querySelector(".sfl-font-plus").addEventListener("click", async () => {
      state.fontSize = Math.min(40, state.fontSize + 2);
      await saveSettings({ fontSize: state.fontSize });
      renderLyricsBody();
    });

    el.querySelector(".sfl-offset-minus").addEventListener("click", async () => {
      state.offsetSec = Number((state.offsetSec - 0.5).toFixed(2));
      await saveTrackOffset(state.currentTrackKey, state.offsetSec);
      renderLyricsBody();
    });

    el.querySelector(".sfl-offset-value").addEventListener("click", async () => {
      if (Math.abs(state.offsetSec) < 0.01) return;
      state.offsetSec = 0;
      await saveTrackOffset(state.currentTrackKey, 0);
      renderLyricsBody();
    });

    el.querySelector(".sfl-offset-plus").addEventListener("click", async () => {
      state.offsetSec = Number((state.offsetSec + 0.5).toFixed(2));
      await saveTrackOffset(state.currentTrackKey, state.offsetSec);
      renderLyricsBody();
    });

    const bodyEl = el.querySelector(".sfl-body");
    bodyEl.addEventListener("click", (e) => {
      const lineEl = e.target.closest(".sfl-line[data-time]");
      if (!lineEl) return;
      const targetTime = Number(lineEl.dataset.time);
      if (!Number.isNaN(targetTime)) {
        seekSpotifyTo(targetTime);
      }
    });

    bodyEl.addEventListener(
      "wheel",
      () => {
        if (scrollAnimId) {
          cancelAnimationFrame(scrollAnimId);
          scrollAnimId = null;
        }
        resetIdleTimer();
        if (state.lyrics.isSynced) {
          state.manualScrollUntil = Date.now() + 5000;
        }
      },
      { passive: true }
    );

    el.querySelector(".sfl-resume-scroll").addEventListener("click", () => {
      state.manualScrollUntil = 0;
      updateActiveLineUI(true);
    });

    return el;
  }

  const MIC_SVG = `
    <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
      <path d="M13.426 2.574a2.831 2.831 0 0 0-4.797 1.55l3.247 3.247a2.831 2.831 0 0 0 1.55-4.797zM10.5 8.118l-2.619-2.62A63303.13 63303.13 0 0 0 4.74 9.075L2.065 12.12a1.287 1.287 0 0 0 1.816 1.816l3.06-2.688 3.56-3.129zM7.12 4.094a4.331 4.331 0 1 1 4.786 4.786l-3.974 3.493-3.06 2.689a2.787 2.787 0 0 1-3.933-3.933l2.676-3.045 3.505-3.99z"/>
    </svg>
  `;

  function findPlayerControlsAnchor() {
    const selectors = [
      '[data-testid="lyrics-button"]',
      '[data-testid="control-button-npv"]',
      '[data-testid="control-button-queue"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.parentElement) {
        return { container: el.parentElement, beforeEl: el };
      }
    }

    const volumeBar = document.querySelector('[data-testid="volume-bar"]');
    if (volumeBar && volumeBar.parentElement && volumeBar.parentElement.parentElement) {
      const container = volumeBar.parentElement.parentElement;
      return { container, beforeEl: container.firstElementChild };
    }

    return null;
  }

  function ensureToggleButton() {
    const anchor = findPlayerControlsAnchor();

    if (toggleBtnEl && document.contains(toggleBtnEl)) {
      if (toggleBtnEl.classList.contains("is-floating") && anchor) {
        toggleBtnEl.classList.remove("is-floating");
        toggleBtnEl.classList.add("is-docked");
        anchor.container.insertBefore(toggleBtnEl, anchor.beforeEl);
      }
      return;
    }

    const btn = document.createElement("button");
    btn.id = "sfl-toggle-btn";
    btn.type = "button";
    btn.title = "Lyrics (Spotify Free Lyrics)";
    btn.setAttribute("aria-label", "Lyrics (Spotify Free Lyrics)");
    btn.innerHTML = MIC_SVG;
    btn.classList.toggle("is-active", state.panelOpen);

    btn.addEventListener("click", async () => {
      const willOpen = !state.panelOpen;
      await setPanelOpen(willOpen);
      if (willOpen) {
        const track = readTrackFromDom();
        if (track.title && track.artist) {
          state.track = track;
          state.currentTrackKey = getTrackKey(track);
          state.offsetSec = await loadTrackOffset(state.currentTrackKey);
          await requestLyrics(track.title, track.artist, false);
        }
      }
    });

    if (anchor) {
      btn.classList.add("is-docked");
      anchor.container.insertBefore(btn, anchor.beforeEl);
      toggleBtnEl = btn;
      return;
    }

    // Aguarda a barra do player carregar antes de recorrer ao botão flutuante
    if (Date.now() - initStartedAt < 8000) return;

    // Fallback: botão circular discreto no canto inferior direito
    btn.classList.add("is-floating");
    document.body.appendChild(btn);
    toggleBtnEl = btn;
  }

  async function setPanelOpen(open) {
    state.panelOpen = open;
    if (!panelEl) createPanel();
    if (!open) {
      setPopoverOpen(false);
      if (document.fullscreenElement === panelEl) {
        document.exitFullscreen().catch(() => {});
      }
      panelEl.classList.remove("is-fullscreen");
      updateFullscreenButton();
    }
    ensurePanelMounted();
    panelEl.hidden = !open;
    applyMainHostState();
    if (toggleBtnEl) toggleBtnEl.classList.toggle("is-active", open);
    if (open) {
      renderLyricsBody();
      updateActiveLineUI(true);
      resetIdleTimer();
    }
  }

  function checkNavigation() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      if (state.panelOpen) {
        setPanelOpen(false);
      }
    }
  }

  async function syncStateWithDom() {
    if (!isContextValid()) return;
    checkNavigation();
    ensureToggleButton();
    ensurePanelMounted();

    const track = readTrackFromDom();
    const trackKey = track.title && track.artist ? getTrackKey(track) : "";

    if (trackKey && trackKey !== state.currentTrackKey) {
      state.currentTrackKey = trackKey;
      state.track = track;
      state.manualScrollUntil = 0;
      state.translation.enabled = false;
      state.translation.lines = [];
      state.translation.plainText = "";
      state.offsetSec = await loadTrackOffset(trackKey);
      await requestLyrics();
    } else {
      if (track.durationSec && !state.track.durationSec) {
        state.track.durationSec = track.durationSec;
      }
      if (track.coverUrl && track.coverUrl !== state.track.coverUrl) {
        state.track.coverUrl = track.coverUrl;
        state.track.rawCoverUrl = track.rawCoverUrl || state.track.rawCoverUrl;
        updateAmbientBackground(track.coverUrl);
        updateFullscreenPlayerUI();
        const thumb = panelEl && panelEl.querySelector(".sfl-track-cover");
        if (thumb) {
          thumb.src = track.coverUrl;
          thumb.hidden = false;
        }
      }
    }

    const playback = readPlaybackFromDom();
    if (performance.now() >= seekLockUntil) {
      if (playback.domSec !== lastObservedDomSec) {
        lastObservedDomSec = playback.domSec;
        state.playback.lastDomSec = playback.domSec;
        state.playback.lastDomTickAt = performance.now();
      } else if (playback.isPlaying && !state.playback.isPlaying) {
        state.playback.lastDomTickAt = performance.now();
      }
    } else {
      lastObservedDomSec = playback.domSec;
    }
    state.playback.isPlaying = playback.isPlaying;
    if (panelEl) {
      panelEl.classList.toggle("is-paused", !playback.isPlaying);
    }
  }

  function startSyncLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    let lastIdleTick = 0;

    const tick = (now) => {
      if (state.panelOpen) {
        const isActive = state.playback.isPlaying || isDraggingProgress || isDraggingVolume;
        if (isActive || now - lastIdleTick >= 250) {
          lastIdleTick = now;
          updateActiveLineUI(false);
          updateFullscreenPlayerUI();
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === "TOGGLE_PANEL") {
      setPanelOpen(!state.panelOpen).then(() => {
        sendResponse({ panelOpen: state.panelOpen });
      });
      return true;
    }

    if (message.type === "GET_STATUS") {
      sendResponse({
        panelOpen: state.panelOpen,
        track: state.track,
        isSynced: state.lyrics.isSynced
      });
      return false;
    }

    if (message.type === "SETTINGS_UPDATED") {
      const { fontSize, autoScroll, targetLang } = message.payload || {};
      if (typeof fontSize === "number") state.fontSize = fontSize;
      if (typeof autoScroll === "boolean") state.autoScroll = autoScroll;
      if (typeof targetLang === "string" && targetLang !== state.targetLang) {
        state.targetLang = targetLang;
        state.translation.trackKey = "";
        state.translation.lines = [];
        state.translation.plainText = "";
        if (state.translation.enabled) {
          state.translation.enabled = false;
          toggleTranslation();
        }
      }
      renderLyricsBody();
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  async function handleToggleShortcut() {
    const willOpen = !state.panelOpen;
    await setPanelOpen(willOpen);
    if (willOpen) {
      resetIdleTimer();
      const track = readTrackFromDom();
      if (track.title && track.artist && !state.lyrics.loading && !state.lyrics.syncedLines.length && !state.lyrics.plainText) {
        state.track = track;
        state.currentTrackKey = getTrackKey(track);
        state.offsetSec = await loadTrackOffset(state.currentTrackKey);
        await requestLyrics(track.title, track.artist, false);
      }
    }
  }

  async function init() {
    await loadSettings();
    createPanel();
    await syncStateWithDom();
    startSyncLoop();
    if (state.panelOpen) resetIdleTimer();

    document.addEventListener("fullscreenchange", () => {
      updateFullscreenButton();
      if (!isPanelFullscreen()) {
        restoreSpotifySidebars();
      }
      if (state.panelOpen) {
        resetIdleTimer();
        lastFsPlaying = null;
        lastFsLiked = null;
        lastFsMuted = null;
        updateFullscreenPlayerUI();
        setTimeout(() => updateActiveLineUI(true), 80);
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const active = document.activeElement;
      if (
        active &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.isContentEditable)
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      if (key === "l") {
        e.preventDefault();
        handleToggleShortcut();
        return;
      }

      if (key === "f" && state.panelOpen) {
        e.preventDefault();
        toggleFullscreen();
        return;
      }

      if (e.key === "Escape") {
        if (isPopoverOpen()) {
          setPopoverOpen(false);
          return;
        }
        if (panelEl && panelEl.classList.contains("is-fullscreen")) {
          panelEl.classList.remove("is-fullscreen");
          updateFullscreenButton();
          return;
        }
      }

      if (!state.panelOpen || !isPanelFullscreen()) return;

      if (e.code === "Space") {
        e.preventDefault();
        clickSpotifyControl('[data-testid="control-button-playpause"]');
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (e.shiftKey) {
          clickSpotifyControl('[data-testid="control-button-skip-forward"]');
        } else {
          seekSpotifyTo(getRawPlaybackTime() + 5, true);
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (e.shiftKey) {
          clickSpotifyControl('[data-testid="control-button-skip-back"]');
        } else {
          seekSpotifyTo(Math.max(0, getRawPlaybackTime() - 5), true);
        }
      } else if (key === "m") {
        e.preventDefault();
        clickSpotifyControl('[data-testid="volume-bar-toggle-mute-button"]');
      }
    });

    window.addEventListener("popstate", checkNavigation);

    // Fecha a letra se o usuário clicar em algum álbum, artista, playlist ou navegação do Spotify
    document.addEventListener(
      "click",
      (e) => {
        if (!state.panelOpen) return;
        const target = e.target;
        if (!target || target.closest("#sfl-panel") || target.closest("#sfl-toggle-btn")) {
          return;
        }

        const navTrigger = target.closest(
          'a[href], [data-testid="home-button"], [data-testid="rootlist-item"], .Root__nav-bar [role="row"]'
        );
        if (navTrigger) {
          setPanelOpen(false);
          return;
        }

        setTimeout(checkNavigation, 60);
      },
      true
    );

    // Observa mudanças no DOM do Spotify Web + fallback periódico leve
    const observer = new MutationObserver(() => {
      syncStateWithDom();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });

    setInterval(syncStateWithDom, 1000);
  }

  init();
})();
