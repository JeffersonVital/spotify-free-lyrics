# Spotify Free Lyrics

> [!IMPORTANT]
> ### 100% Vibecoded Project
> This entire extension — code, UI, and documentation — was **100% vibecoded with AI**.

A lightweight, 100% free Chrome/Edge/Brave (Manifest V3) browser extension that brings **Apple Music–inspired, real-time synced lyrics** and an immersive **Fullscreen Split View** directly into the **Spotify Web Player** (`open.spotify.com`) — no Spotify Premium or API keys required.

## Screenshots

| Synced Lyrics View | Extension Popup |
| :---: | :---: |
| ![Synced Lyrics View](screenshots/lyrics-view.png) | ![Extension Popup](screenshots/popup.png) |

## Features

- **Apple Music–Inspired Lyrics UI:** Centered typography, optical depth-of-field blur on inactive lines (clears automatically on hover), subtle progressive sheen on the active verse, and smooth 60 FPS animations.
- **Living Ambient Background:** Dual-layer counter-rotating blurred album art with smooth crossfade between tracks.
- **Fullscreen Split View (`F`):** Immersive full-screen mode featuring large album art (scales smoothly on pause/play), track title/artist, **Liked Songs** toggle, interactive seek bar, playback controls, and synced volume slider on the left, with lyrics rolling on the right.
- **Instrumental Countdown Dots:** Animated 3-dot indicator that fills progressively during instrumental breaks until the next verse begins.
- **Real-Time Synced Lyrics (LRC):** Powered by [LRCLIB](https://lrclib.net/) with 60 FPS time interpolation, custom smooth scrolling, and preserved lyrics even while paused.
- **Click-to-Seek:** Click any synced lyric line to jump to that exact timestamp. Hovering a line previews its timestamp (`mm:ss`).
- **Sync Offset Controls:** Fine-tune timing (`-0.5s` / `+0.5s`) per track, saved automatically, with one-click reset on the offset value (`0.0s`).
- **Multi-Language Translation:** Translate lyrics on the fly into English, Portuguese, Spanish, French, German, Italian, Japanese, Korean, Chinese, or Russian via the extension popup.
- **Clean Screen Mode:** Header controls, scrollbar, and fullscreen cursor auto-hide after 3 seconds of inactivity.
- **Quick Controls & Fallbacks:**
  - Frosted glass pill controls for `Translate`, one-click **Copy lyrics**, font size (`A-` / `A+`, `14px`–`40px`), sync offset, fullscreen, and close
  - Automatic fallback to static lyrics ([Lyrics.ovh](https://lyrics.ovh/)) and manual title/artist search when a track isn't matched automatically
  - Local caching in `chrome.storage.local`

## Keyboard Shortcuts

| Shortcut | Action |
| :---: | :--- |
| `L` | Open / close the lyrics panel |
| `F` | Toggle Fullscreen mode (when lyrics are open) |
| `Esc` | Exit Fullscreen mode |
| `Space` | Play / Pause (in Fullscreen) |
| `←` / `→` | Seek `-5s` / `+5s` (in Fullscreen) |
| `Shift + ←` / `Shift + →` | Previous / Next track (in Fullscreen) |
| `M` | Mute / Unmute volume (in Fullscreen) |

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
- View the currently playing track with album art and toggle the lyrics panel
- Adjust the default font size (`14px`–`40px`)
- Toggle **Auto-scroll with music**
- Select the **Translation language**
- Clear the local lyrics cache

## Project Structure

- `manifest.json` — Manifest V3 configuration and host permissions
- `background.js` — Service worker handling LRCLIB / Lyrics.ovh fetching, caching, and translation
- `content.js` — Spotify Web DOM observer, LRC parser, 60 FPS sync loop, seek/volume/playback handlers, and embedded/fullscreen UI
- `styles.css` — Apple Music–inspired styling, ambient lava-lamp background, frosted glass controls, and fullscreen split view
- `popup.html` / `popup.css` / `popup.js` — Extension toolbar popup settings
- `icons/` — Extension icons (`16x16`, `48x48`, `128x128`)

## Privacy & Permissions

- `storage`: Used only to save your preferences (font size, auto-scroll, translation language, per-track sync offsets) and cache fetched lyrics locally.
- Host access is limited to `open.spotify.com`, `lrclib.net`, `api.lyrics.ovh`, and `translate.googleapis.com`. No tracking or analytics.

## License

This project is licensed under the [MIT License](LICENSE).
