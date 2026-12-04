const CACHE_KEY = "sfl_lyrics_cache";
const MAX_CACHE_ENTRIES = 120;
const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 dias

/**
 * Remove sufixos comuns do Spotify (ex.: "- Remastered 2011", "(feat. X)", "[Live]")
 * para melhorar a taxa de acerto na busca de letras.
 */
function cleanTrackTitle(title) {
  return title
    .replace(/\s*[-–—]\s*(remaster(ed)?|live|acoustic|radio edit|single version|album version|deluxe|bonus track|mono|stereo).*$/i, "")
    .replace(/\s*\((feat\.?|ft\.?|with|remaster(ed)?|live|acoustic|radio edit|deluxe|explicit|clean)[^)]*\)/gi, "")
    .replace(/\s*\[[^\]]*(remaster|live|acoustic|feat|ft\.|deluxe|version)[^\]]*\]/gi, "")
    .trim();
}

/**
 * Extrai o artista principal quando há múltiplos artistas separados por vírgula.
 */
function primaryArtist(artist) {
  return artist.split(",")[0].trim();
}

function buildCacheKey(artist, title) {
  return `${artist.toLowerCase().trim()}::${title.toLowerCase().trim()}`;
}

async function getCachedLyrics(key) {
  const data = await chrome.storage.local.get(CACHE_KEY);
  const cache = data[CACHE_KEY] || {};
  const entry = cache[key];
  if (!entry) return null;
  if (Date.now() - entry.savedAt > CACHE_TTL_MS) {
    delete cache[key];
    await chrome.storage.local.set({ [CACHE_KEY]: cache });
    return null;
  }
  return entry.payload;
}

async function setCachedLyrics(key, payload) {
  const data = await chrome.storage.local.get(CACHE_KEY);
  const cache = data[CACHE_KEY] || {};
  cache[key] = { savedAt: Date.now(), payload };

  const keys = Object.keys(cache);
  if (keys.length > MAX_CACHE_ENTRIES) {
    keys.sort((a, b) => cache[a].savedAt - cache[b].savedAt);
    const toDelete = keys.length - MAX_CACHE_ENTRIES;
    for (let i = 0; i < toDelete; i++) {
      delete cache[keys[i]];
    }
  }

  await chrome.storage.local.set({ [CACHE_KEY]: cache });
}

async function fetchJson(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "Accept": "application/json"
      }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function pickBestLrclibResult(results, targetDurationSec) {
  if (!Array.isArray(results) || results.length === 0) return null;

  const withLyrics = results.filter(
    (item) => (item.syncedLyrics && item.syncedLyrics.trim()) || (item.plainLyrics && item.plainLyrics.trim())
  );
  if (withLyrics.length === 0) return null;

  withLyrics.sort((a, b) => {
    const aSynced = a.syncedLyrics ? 1 : 0;
    const bSynced = b.syncedLyrics ? 1 : 0;
    if (aSynced !== bSynced) return bSynced - aSynced;

    if (targetDurationSec && a.duration && b.duration) {
      return Math.abs(a.duration - targetDurationSec) - Math.abs(b.duration - targetDurationSec);
    }
    return 0;
  });

  return withLyrics[0];
}

async function queryLrclibExact(title, artist, durationSec) {
  const params = new URLSearchParams({
    track_name: title,
    artist_name: artist
  });
  if (durationSec && durationSec > 0) {
    params.set("duration", String(Math.round(durationSec)));
  }
  const data = await fetchJson(`https://lrclib.net/api/get?${params.toString()}`);
  if (data && (data.syncedLyrics || data.plainLyrics)) {
    return {
      ok: true,
      syncedLyrics: data.syncedLyrics || null,
      plainLyrics: data.plainLyrics || null,
      source: "LRCLIB",
      trackName: data.trackName || title,
      artistName: data.artistName || artist
    };
  }
  return null;
}

async function queryLrclibSearch(title, artist, durationSec) {
  const params = new URLSearchParams({
    track_name: title,
    artist_name: artist
  });
  const results = await fetchJson(`https://lrclib.net/api/search?${params.toString()}`);
  const best = pickBestLrclibResult(results, durationSec);
  if (best) {
    return {
      ok: true,
      syncedLyrics: best.syncedLyrics || null,
      plainLyrics: best.plainLyrics || null,
      source: "LRCLIB",
      trackName: best.trackName || title,
      artistName: best.artistName || artist
    };
  }
  return null;
}

async function queryLyricsOvh(title, artist) {
  const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`;
  const data = await fetchJson(url);
  if (data && data.lyrics && data.lyrics.trim()) {
    return {
      ok: true,
      syncedLyrics: null,
      plainLyrics: data.lyrics.trim(),
      source: "Lyrics.ovh",
      trackName: title,
      artistName: artist
    };
  }
  return null;
}

async function fetchLyrics({ title, artist, durationSec, skipCache = false }) {
  const rawTitle = (title || "").trim();
  const rawArtist = (artist || "").trim();
  if (!rawTitle || !rawArtist) {
    return { ok: false, error: "Track or artist not identified." };
  }

  const cacheKey = buildCacheKey(rawArtist, rawTitle);
  if (!skipCache) {
    const cached = await getCachedLyrics(cacheKey);
    if (cached) {
      return { ...cached, fromCache: true };
    }
  }

  const cleanedTitle = cleanTrackTitle(rawTitle);
  const mainArtist = primaryArtist(rawArtist);

  // 1. Tentativa exata no LRCLIB (título limpo + artista principal)
  let result = await queryLrclibExact(cleanedTitle, mainArtist, durationSec);

  // 2. Busca flexível no LRCLIB (título limpo + artista principal)
  if (!result) {
    result = await queryLrclibSearch(cleanedTitle, mainArtist, durationSec);
  }

  // 3. Se o título original difere do limpo, tenta busca com o original
  if (!result && cleanedTitle !== rawTitle) {
    result = await queryLrclibSearch(rawTitle, mainArtist, durationSec);
  }

  // 4. Fallback estático no Lyrics.ovh
  if (!result) {
    result = await queryLyricsOvh(cleanedTitle, mainArtist);
  }

  if (result) {
    await setCachedLyrics(cacheKey, result);
    return result;
  }

  return {
    ok: false,
    error: "Lyrics not found in free databases."
  };
}

async function translateLines(lines, targetLang = "pt") {
  if (!Array.isArray(lines) || lines.length === 0) {
    return { ok: false, error: "No lines to translate." };
  }

  const results = new Array(lines.length).fill("");
  const SEP = "\n";
  let idx = 0;

  while (idx < lines.length) {
    const chunk = [];
    const chunkIndices = [];
    let charCount = 0;

    while (idx < lines.length) {
      const line = (lines[idx] || "").trim();
      const addLen = encodeURIComponent(line).length + 4;
      if (chunk.length > 0 && charCount + addLen > 1400) break;
      chunk.push(line === "♪" || !line ? "♪" : line);
      chunkIndices.push(idx);
      charCount += addLen;
      idx++;
    }

    const query = chunk.join(SEP);
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(query)}`;
    const data = await fetchJson(url, 10000);

    if (!Array.isArray(data) || !Array.isArray(data[0])) {
      return { ok: false, error: "Failed to translate lyrics." };
    }

    const joined = data[0].map((part) => (part && part[0] ? part[0] : "")).join("");
    const split = joined.split("\n");
    for (let i = 0; i < chunkIndices.length; i++) {
      const targetIdx = chunkIndices[i];
      const orig = (lines[targetIdx] || "").trim();
      if (!orig || orig === "♪") {
        results[targetIdx] = "";
      } else {
        results[targetIdx] = (split[i] || "").trim();
      }
    }
  }

  return { ok: true, translatedLines: results };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === "FETCH_LYRICS") {
    fetchLyrics(message.payload || {})
      .then((res) => sendResponse(res))
      .catch(() => sendResponse({ ok: false, error: "Error fetching lyrics." }));
    return true;
  }

  if (message.type === "TRANSLATE_LINES") {
    const { lines, targetLang } = message.payload || {};
    translateLines(lines, targetLang || "pt")
      .then((res) => sendResponse(res))
      .catch(() => sendResponse({ ok: false, error: "Translation error." }));
    return true;
  }

  if (message.type === "CLEAR_CACHE") {
    chrome.storage.local
      .remove(CACHE_KEY)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  return false;
});
