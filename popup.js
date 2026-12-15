const SETTINGS_KEY = "sfl_settings";

const trackCoverEl = document.getElementById("track-cover");
const trackTitleEl = document.getElementById("track-title");
const trackArtistEl = document.getElementById("track-artist");
const toggleBtn = document.getElementById("toggle-panel-btn");
const toggleLabelEl = document.getElementById("toggle-panel-label");
const shortcutPillEl = document.getElementById("shortcut-pill");
const fontSizeInput = document.getElementById("font-size");
const fontSizeVal = document.getElementById("font-size-val");
const autoScrollInput = document.getElementById("auto-scroll");
const targetLangSelect = document.getElementById("target-lang");
const clearCacheBtn = document.getElementById("clear-cache-btn");
const feedbackEl = document.getElementById("feedback");

let activeSpotifyTabId = null;
let feedbackTimer = null;

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

function setIdleStatus(message) {
  trackCoverEl.hidden = true;
  trackTitleEl.textContent = message;
  trackTitleEl.classList.add("is-muted");
  trackArtistEl.hidden = true;
}

function setTrackStatus(track) {
  if (track.coverUrl) {
    trackCoverEl.src = track.coverUrl;
    trackCoverEl.hidden = false;
  } else {
    trackCoverEl.hidden = true;
  }
  trackTitleEl.textContent = track.title;
  trackTitleEl.classList.remove("is-muted");
  if (track.artist) {
    trackArtistEl.textContent = track.artist;
    trackArtistEl.hidden = false;
  } else {
    trackArtistEl.hidden = true;
  }
}

async function initPopup() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  const settings = data[SETTINGS_KEY] || {};
  const fontSize = typeof settings.fontSize === "number" ? Math.max(14, Math.min(40, settings.fontSize)) : 24;
  const autoScroll = typeof settings.autoScroll === "boolean" ? settings.autoScroll : true;
  const targetLang = typeof settings.targetLang === "string" ? settings.targetLang : "pt";

  fontSizeInput.value = String(fontSize);
  fontSizeVal.textContent = `${fontSize}px`;
  autoScrollInput.checked = autoScroll;
  targetLangSelect.value = targetLang;

  const tab = await getActiveTab();
  if (tab && tab.url && tab.url.startsWith("https://open.spotify.com/")) {
    activeSpotifyTabId = tab.id;
    try {
      const status = await chrome.tabs.sendMessage(tab.id, { type: "GET_STATUS" });
      if (status && status.track && status.track.title) {
        setTrackStatus(status.track);
      } else {
        setIdleStatus("Spotify Web detected. Play a track.");
      }
      toggleLabelEl.textContent = status && status.panelOpen ? "Hide Lyrics" : "Show Lyrics";
      shortcutPillEl.hidden = false;
    } catch {
      setIdleStatus("Reload Spotify Web to activate.");
      toggleLabelEl.textContent = "Show Lyrics";
      shortcutPillEl.hidden = true;
    }
  } else {
    setIdleStatus("Open Spotify Web to see lyrics.");
    toggleLabelEl.textContent = "Open Spotify Web";
    shortcutPillEl.hidden = true;
  }
}

async function saveAndNotifySettings(partial) {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  const current = data[SETTINGS_KEY] || {};
  const next = { ...current, ...partial };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });

  if (activeSpotifyTabId) {
    chrome.tabs.sendMessage(activeSpotifyTabId, {
      type: "SETTINGS_UPDATED",
      payload: next
    }).catch(() => {});
  }
}

toggleBtn.addEventListener("click", async () => {
  if (!activeSpotifyTabId) {
    await chrome.tabs.create({ url: "https://open.spotify.com/" });
    window.close();
    return;
  }

  try {
    const res = await chrome.tabs.sendMessage(activeSpotifyTabId, { type: "TOGGLE_PANEL" });
    toggleLabelEl.textContent = res && res.panelOpen ? "Hide Lyrics" : "Show Lyrics";
  } catch {
    setIdleStatus("Reload Spotify Web to activate.");
  }
});

fontSizeInput.addEventListener("input", () => {
  const val = Number(fontSizeInput.value);
  fontSizeVal.textContent = `${val}px`;
  saveAndNotifySettings({ fontSize: val });
});

autoScrollInput.addEventListener("change", () => {
  saveAndNotifySettings({ autoScroll: autoScrollInput.checked });
});

targetLangSelect.addEventListener("change", () => {
  saveAndNotifySettings({ targetLang: targetLangSelect.value });
});

clearCacheBtn.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "CLEAR_CACHE" });
  feedbackEl.textContent = "Lyrics cache cleared";
  feedbackEl.hidden = false;
  if (feedbackTimer) clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    feedbackEl.hidden = true;
  }, 2200);
});

initPopup();
