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
  let idleTimer = null;
  let lastUrl = location.href;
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

    const coverEl =
      document.querySelector('[data-testid="now-playing-widget"] img') ||
      document.querySelector('[data-testid="cover-art-image"]');
    const coverUrl = coverEl ? coverEl.src : "";

    return { title, artist, durationSec, coverUrl };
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
      if (typeof saved.panelOpen === "boolean") state.panelOpen = saved.panelOpen;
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

  function getInterpolatedTime() {
    const { lastDomSec, lastDomTickAt, isPlaying } = state.playback;
    if (!isPlaying) return lastDomSec + state.offsetSec;

    const elapsedSinceTick = Math.min((performance.now() - lastDomTickAt) / 1000, 1.15);
    return lastDomSec + elapsedSinceTick + state.offsetSec;
  }

  function findActiveLineIndex(lines, currentTime) {
    if (!lines.length) return -1;
    let active = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].time <= currentTime) {
        active = i;
      } else {
        break;
      }
    }
    return active;
  }

  function updateActiveLineUI(forceScroll = false) {
    if (!panelEl || !state.panelOpen || !state.lyrics.isSynced) return;
    const bodyEl = panelEl.querySelector(".sfl-body");
    if (!bodyEl) return;

    const currentTime = getInterpolatedTime();
    const newIndex = findActiveLineIndex(state.lyrics.syncedLines, currentTime);

    if (newIndex !== state.activeLineIndex || forceScroll) {
      const prevEl = bodyEl.querySelector(".sfl-line.is-active");
      if (prevEl) prevEl.classList.remove("is-active");

      const allLines = bodyEl.querySelectorAll(".sfl-line");
      allLines.forEach((el, idx) => {
        el.classList.toggle("is-past", idx < newIndex);
        el.classList.toggle("is-active", idx === newIndex);
      });

      state.activeLineIndex = newIndex;

      const isManualScrolling = Date.now() < state.manualScrollUntil;
      if (state.autoScroll && (!isManualScrolling || forceScroll) && newIndex >= 0 && allLines[newIndex]) {
        allLines[newIndex].scrollIntoView({
          behavior: "smooth",
          block: "center"
        });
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
    const badgeEl = panelEl.querySelector(".sfl-badge");
    const bodyEl = panelEl.querySelector(".sfl-body");
    const offsetValueEl = panelEl.querySelector(".sfl-offset-value");
    const syncBarEl = panelEl.querySelector(".sfl-sync-controls");
    const bgBlurEl = panelEl.querySelector(".sfl-bg-blur");
    const translateBtn = panelEl.querySelector(".sfl-translate-btn");
    const copyBtn = panelEl.querySelector(".sfl-copy-btn");

    if (bgBlurEl) {
      bgBlurEl.style.backgroundImage = state.track.coverUrl
        ? `url("${state.track.coverUrl}")`
        : "none";
    }

    titleEl.textContent = state.track.title || "No track playing";
    artistEl.textContent = state.track.artist || "Open a track on Spotify Web";
    bodyEl.style.setProperty("--sfl-font-size", `${state.fontSize}px`);

    if (offsetValueEl) {
      const sign = state.offsetSec > 0 ? "+" : "";
      offsetValueEl.textContent = `${sign}${state.offsetSec.toFixed(1)}s`;
    }

    if (syncBarEl) {
      syncBarEl.hidden = !state.lyrics.isSynced;
    }

    const hasLyrics =
      (state.lyrics.isSynced && state.lyrics.syncedLines.length > 0) ||
      Boolean(state.lyrics.plainText);

    if (translateBtn) {
      translateBtn.hidden = !hasLyrics;
      translateBtn.classList.toggle("is-active", state.translation.enabled);
      translateBtn.textContent = state.translation.loading ? "..." : "Translate";
    }

    if (copyBtn) {
      copyBtn.hidden = !hasLyrics;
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
      bodyEl.innerHTML = "";
      const frag = document.createDocumentFragment();
      const showTrans =
        state.translation.enabled &&
        state.translation.trackKey === state.currentTrackKey &&
        state.translation.lines.length === state.lyrics.syncedLines.length;

      state.lyrics.syncedLines.forEach((line, idx) => {
        const p = document.createElement("p");
        p.className = "sfl-line is-clickable";
        p.dataset.index = String(idx);
        p.dataset.time = String(line.time);
        p.dataset.timeLabel = formatSeconds(line.time);
        p.textContent = line.text;

        if (showTrans && state.translation.lines[idx]) {
          const trans = document.createElement("span");
          trans.className = "sfl-line-trans";
          trans.textContent = state.translation.lines[idx];
          p.appendChild(trans);
        }

        frag.appendChild(p);
      });
      bodyEl.appendChild(frag);
      state.activeLineIndex = -1;
      updateActiveLineUI(true);
      return;
    }

    if (state.lyrics.plainText) {
      badgeEl.textContent = `Static • ${state.lyrics.source}`;
      badgeEl.className = "sfl-badge";
      bodyEl.innerHTML = "";
      const pre = document.createElement("div");
      pre.className = "sfl-plain-lyrics";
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

  function makeDraggable(panel, handle) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    handle.addEventListener("mousedown", (e) => {
      if (e.target.closest("button") || e.target.closest("input")) return;
      dragging = true;
      const rect = panel.getBoundingClientRect();
      origLeft = rect.left;
      origTop = rect.top;
      startX = e.clientX;
      startY = e.clientY;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
      panel.style.left = `${origLeft}px`;
      panel.style.top = `${origTop}px`;
      e.preventDefault();
    });

    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const maxLeft = window.innerWidth - panel.offsetWidth - 8;
      const maxTop = window.innerHeight - panel.offsetHeight - 8;
      const nextLeft = Math.max(8, Math.min(maxLeft, origLeft + dx));
      const nextTop = Math.max(8, Math.min(maxTop, origTop + dy));
      panel.style.left = `${nextLeft}px`;
      panel.style.top = `${nextTop}px`;
    });

    window.addEventListener("mouseup", () => {
      dragging = false;
    });
  }

  function seekSpotifyTo(targetSec) {
    const rangeInput = document.querySelector('[data-testid="playback-progressbar"] input[type="range"]');
    const duration = state.track.durationSec || readTrackFromDom().durationSec;
    if (!duration || duration <= 0) return;

    const adjusted = Math.max(0, Math.min(duration - 0.2, targetSec - state.offsetSec));
    const ratio = Math.max(0, Math.min(1, adjusted / duration));

    const trackEl =
      rangeInput ||
      document.querySelector('[data-testid="playback-progressbar"] [data-testid="progress-bar"]') ||
      document.querySelector('[data-testid="playback-progressbar"] [data-testid="progress-bar-background"]') ||
      document.querySelector('[data-testid="playback-progressbar"]');

    if (rangeInput && Number(rangeInput.max) > 0) {
      const maxVal = Number(rangeInput.max);
      const nextVal = Math.round(ratio * maxVal);
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (nativeSetter) {
        nativeSetter.call(rangeInput, String(nextVal));
        rangeInput.dispatchEvent(new Event("input", { bubbles: true }));
        rangeInput.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }

    if (trackEl) {
      const rect = trackEl.getBoundingClientRect();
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
        trackEl.dispatchEvent(new PointerEvent("pointerdown", downOpts));
        trackEl.dispatchEvent(new MouseEvent("mousedown", downOpts));
        trackEl.dispatchEvent(new PointerEvent("pointerup", upOpts));
        trackEl.dispatchEvent(new MouseEvent("mouseup", upOpts));
        trackEl.dispatchEvent(new MouseEvent("click", upOpts));
      }
    }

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
      return;
    }

    // Aguarda a interface principal do Spotify carregar antes de usar fallback
    if (Date.now() - initStartedAt < 8000) return;

    if (!panelEl.parentElement) {
      panelEl.classList.add("is-fallback");
      document.body.appendChild(panelEl);
    }
  }

  function resetIdleTimer() {
    if (!panelEl) return;
    panelEl.classList.remove("is-idle");
    if (idleTimer) clearTimeout(idleTimer);
    if (!state.panelOpen) return;
    idleTimer = setTimeout(() => {
      if (panelEl && state.panelOpen) {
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
      const prevTitle = btn.title;
      btn.textContent = "✓";
      btn.title = "Copied!";
      setTimeout(() => {
        btn.textContent = "⧉";
        btn.title = prevTitle;
      }, 1600);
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
      <div class="sfl-bg-blur" aria-hidden="true"></div>
      <header class="sfl-header">
        <div class="sfl-track-meta">
          <div class="sfl-track-title">Loading...</div>
          <div class="sfl-track-sub">
            <span class="sfl-track-artist"></span>
            <span class="sfl-badge is-muted">Waiting</span>
          </div>
        </div>
        <div class="sfl-header-tools">
          <button type="button" class="sfl-mini-btn sfl-translate-btn" title="Translate lyrics" hidden>Translate</button>
          <button type="button" class="sfl-icon-btn sfl-copy-btn" title="Copy lyrics" hidden>⧉</button>
          <div class="sfl-font-controls">
            <button type="button" class="sfl-mini-btn sfl-font-minus" title="Decrease font size">A-</button>
            <button type="button" class="sfl-mini-btn sfl-font-plus" title="Increase font size">A+</button>
          </div>
          <div class="sfl-sync-controls" hidden>
            <button type="button" class="sfl-mini-btn sfl-offset-minus" title="Delay lyrics 0.5s">-0.5s</button>
            <span class="sfl-offset-value">0.0s</span>
            <button type="button" class="sfl-mini-btn sfl-offset-plus" title="Advance lyrics 0.5s">+0.5s</button>
          </div>
          <button type="button" class="sfl-icon-btn sfl-close-btn" title="Close lyrics (L)">✕</button>
        </div>
      </header>
      <div class="sfl-body"></div>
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
    ensurePanelMounted();
    panelEl.hidden = !open;
    applyMainHostState();
    if (toggleBtnEl) toggleBtnEl.classList.toggle("is-active", open);
    if (open) {
      renderLyricsBody();
      updateActiveLineUI(true);
      resetIdleTimer();
    }
    await saveSettings({ panelOpen: open });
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

    if (trackKey !== state.currentTrackKey) {
      state.currentTrackKey = trackKey;
      state.track = track;
      state.manualScrollUntil = 0;
      state.translation.enabled = false;
      state.translation.lines = [];
      state.translation.plainText = "";
      state.offsetSec = trackKey ? await loadTrackOffset(trackKey) : 0;
      await requestLyrics();
    } else if (track.durationSec && !state.track.durationSec) {
      state.track.durationSec = track.durationSec;
    }

    const playback = readPlaybackFromDom();
    if (playback.domSec !== state.playback.lastDomSec) {
      state.playback.lastDomSec = playback.domSec;
      state.playback.lastDomTickAt = performance.now();
    } else if (playback.isPlaying && !state.playback.isPlaying) {
      state.playback.lastDomTickAt = performance.now();
    }
    state.playback.isPlaying = playback.isPlaying;
  }

  function startSyncLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    let lastCheck = 0;

    const tick = (now) => {
      if (now - lastCheck >= 120) {
        lastCheck = now;
        updateActiveLineUI(false);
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

    document.addEventListener("keydown", (e) => {
      if (e.key.toLowerCase() !== "l" || e.ctrlKey || e.metaKey || e.altKey) return;
      const active = document.activeElement;
      if (
        active &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      handleToggleShortcut();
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
