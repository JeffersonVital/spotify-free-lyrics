const SETTINGS_KEY = "sfl_settings";

const statusTextEl = document.getElementById("status-text");
const toggleBtn = document.getElementById("toggle-panel-btn");
const fontSizeInput = document.getElementById("font-size");
const fontSizeVal = document.getElementById("font-size-val");
const autoScrollInput = document.getElementById("auto-scroll");
const targetLangSelect = document.getElementById("target-lang");
const clearCacheBtn = document.getElementById("clear-cache-btn");
const feedbackEl = document.getElementById("feedback");

let activeSpotifyTabId = null;

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

async function initPopup() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  const settings = data[SETTINGS_KEY] || {};
  const fontSize = typeof settings.fontSize === "number" ? settings.fontSize : 24;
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
        statusTextEl.textContent = `Playing: ${status.track.title} — ${status.track.artist}`;
      } else {
        statusTextEl.textContent = "Spotify Web detected. Play a track.";
      }
      toggleBtn.textContent = status && status.panelOpen ? "Hide Lyrics" : "Show Lyrics";
    } catch {
      statusTextEl.textContent = "Reload the Spotify Web tab to activate.";
    }
  } else {
    statusTextEl.textContent = "Open Spotify Web (open.spotify.com) to use.";
    toggleBtn.textContent = "Open Spotify Web";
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
    toggleBtn.textContent = res && res.panelOpen ? "Hide Lyrics" : "Show Lyrics";
  } catch {
    statusTextEl.textContent = "Reload the Spotify Web tab to activate.";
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
  feedbackEl.textContent = "Cache cleared!";
  setTimeout(() => {
    feedbackEl.textContent = "";
  }, 2500);
});

initPopup();
