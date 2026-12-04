# Spotify Free Lyrics

> [!IMPORTANT]
> ### 100% Vibecoded Project
> This entire extension — code, UI, and documentation — was **100% vibecoded with AI**.

A lightweight, 100% free Chrome/Edge/Brave (Manifest V3) browser extension that brings **real-time synced lyrics** directly into the **Spotify Web Player** (`open.spotify.com`) — no Spotify Premium or API keys required.

## Screenshots

| Synced Lyrics View | Extension Popup |
| :---: | :---: |
| ![Synced Lyrics View](screenshots/lyrics-view.png) | ![Extension Popup](screenshots/popup.png) |

## Features

- **Native In-Page View:** Opens cleanly inside Spotify's main center panel (and restores your playlist/album view when closed).
- **Real-Time Synced Lyrics (LRC):** Powered by [LRCLIB](https://lrclib.net/) with smooth time interpolation and automatic centering.
- **Click-to-Seek:** Click any synced lyric line to jump backward or forward to that exact timestamp in the song. Hovering a line previews its timestamp (`mm:ss`).
- **Sync Offset Controls:** Fine-tune timing (`-0.5s` / `+0.5s`) per track, saved automatically.
- **Multi-Language Translation:** Translate lyrics on the fly into English, Portuguese, Spanish, French, German, Italian, Japanese, Korean, Chinese, or Russian via the extension popup.
- **Subtle Album Art Blur:** Atmospheric blurred album cover background behind the lyrics.
- **Clean Screen Mode:** Header controls fade out automatically after 3 seconds of mouse inactivity.
- **Quick Controls:**
  - `A-` / `A+` font size adjustment (`14px`–`40px`)
  - One-click **Copy lyrics** (`⧉`)
  - Keyboard shortcut **`L`** to toggle the lyrics view
  - Automatic fallback to static lyrics ([Lyrics.ovh](https://lyrics.ovh/)) and manual title/artist search when a track isn't matched automatically
  - Local caching in `chrome.storage.local`

## Installation (Developer Mode)

1. Download or clone this repository (or download the `.zip` from **Releases** and extract it).
2. Open your Chromium-based browser and go to:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the project folder (`Lyrics`).
5. Open [open.spotify.com](https://open.spotify.com/), play any track, and click the **microphone icon** in the bottom-right player bar (or press **`L`**).

## Extension Popup Settings

Click the extension icon in your browser toolbar to:
- Toggle the lyrics panel
- Adjust the default font size (`16px`–`36px`)
- Enable/disable auto-scroll
- Select the **Translation language**
- Clear the local lyrics cache

## Project Structure

- `manifest.json` — Manifest V3 configuration and host permissions
- `background.js` — Service worker handling LRCLIB / Lyrics.ovh fetching, caching, and translation
- `content.js` — Spotify Web DOM observer, LRC parser, sync loop, seek handler, and embedded UI
- `styles.css` — Embedded view styling, album blur, and clean-screen transitions
- `popup.html` / `popup.css` / `popup.js` — Extension toolbar popup settings
- `icons/` — Extension icons (`16x16`, `48x48`, `128x128`)

## Privacy & Permissions

- `storage`: Used only to save your preferences (font size, translation language, per-track sync offsets) and cache fetched lyrics locally.
- Host access is limited to `open.spotify.com`, `lrclib.net`, `api.lyrics.ovh`, and `translate.googleapis.com`. No tracking or analytics.

## License

This project is licensed under the [MIT License](LICENSE).
