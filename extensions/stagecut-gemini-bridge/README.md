# StageCut Gemini Bridge (Chrome / Edge MV3)

Local-first Manifest V3 browser bridge connecting **StageCut Studio** (`http://127.0.0.1:3210` / `http://localhost:3210`) with **Gemini Web** (`https://gemini.google.com/*`) and **Google Flow** (`https://labs.google/fx/tools/flow`) — zero paid external API keys required.

## Directory Layout

```text
extensions/stagecut-gemini-bridge/
├── manifest.json
├── icons/
│   ├── icon-16.png
│   ├── icon-48.png
│   └── icon-128.png
├── background/
│   └── service-worker.js
├── content/
│   ├── gemini-content.js
│   └── flow-content.js
├── popup/
│   ├── popup.html
│   ├── popup.css
│   └── popup.js
└── README.md
```

## Load in Chrome or Microsoft Edge

1. Open `chrome://extensions` (Chrome) or `edge://extensions` (Edge).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this directory:
   `extensions/stagecut-gemini-bridge`
4. Open [https://gemini.google.com/app](https://gemini.google.com/app) and sign in with your Google account if not already signed in.
5. Start StageCut (`127.0.0.1:3210`). Click the **StageCut Bridge** toolbar icon to confirm both **StageCut 服务端** and **Gemini 网页端** show ready status.

## Security & MV3 Guarantees

- **Strict permissions**: Only `["storage", "alarms", "tabs", "scripting"]` — never `<all_urls>`.
- **Scoped host permissions**: Restricted strictly to `gemini.google.com`, `googleusercontent.com`, `labs.google`, `127.0.0.1:3210`, and `localhost:3210`.
- **No persistent global memory in Service Worker**: Operational state uses `chrome.storage.session` and `chrome.storage.local` with `chrome.alarms` (`0.5` min interval) and exponential backoff reconnect.
- **Silent background execution**: `server:send_prompt` reuses or creates background Gemini Web tabs (`active: false`) without stealing user focus, injects reference images via `ClipboardEvent('paste')` / `input[type="file"]` fallback, streams live DOM-to-Markdown chunks every ~220ms, and downloads generated `>= 256px` images via Service Worker credentials.

## Verification Checks

Run from repository root:

```powershell
node --check extensions/stagecut-gemini-bridge/background/service-worker.js
node --check extensions/stagecut-gemini-bridge/content/gemini-content.js
node --check extensions/stagecut-gemini-bridge/content/flow-content.js
node --check extensions/stagecut-gemini-bridge/popup/popup.js
```
