# StageCut Universal Connector (Chrome / Edge MV3 v2.3.0)

Local-first Manifest V3 4-way creative connector linking **StageCut Studio** (`http://127.0.0.1:3210` / `http://localhost:3210`) with **Google Flow** (`https://flow.google.com/`), **Flow Music** (`https://www.flowmusic.app/?utm_source=flow`), **Gemini Web** (`https://gemini.google.com/app`), and **Google Colab** (`https://colab.research.google.com/`) — zero paid external API keys required.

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
│   ├── flow-content.js
│   ├── flowmusic-content.js
│   └── colab-content.js
├── popup/
│   ├── popup.html
│   ├── popup.css
│   └── popup.js
└── README.md
```

## Load / Refresh in Chrome or Microsoft Edge

1. Open `chrome://extensions` (Chrome) or `edge://extensions` (Edge).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** (or **Reload ↻** on an existing install) and select this directory:
   `extensions/stagecut-gemini-bridge`
4. Open and sign in to [https://flow.google.com/](https://flow.google.com/), [https://www.flowmusic.app/?utm_source=flow](https://www.flowmusic.app/?utm_source=flow), and [https://gemini.google.com/app](https://gemini.google.com/app).
5. Start StageCut. The connector discovers local studios on ports 3210–3225 and the desktop integration ports 13210 and 13211 and remembers the chosen library. For a custom local port use the WebSocket address field. Click the **StageCut 全能外联连接器** toolbar icon to inspect live status across all 4 connectors.

## Security & MV3 Guarantees

- **Strict permissions**: Only `["storage", "alarms", "tabs", "scripting", "debugger"]` — never `<all_urls>`.
- **Scoped host permissions**: Restricted strictly to `flow.google.com`, `flowmusic.app`, `gemini.google.com`, `colab.research.google.com`, `googleusercontent.com`, `storage.googleapis.com`, `googleapis.com`, `labs.google`, `127.0.0.1`, and `localhost`.
- **No persistent global memory in Service Worker**: Operational state uses `chrome.storage.session` and `chrome.storage.local` with `chrome.alarms` keepalive and exponential backoff reconnect.
- **CDP Hardware-Level Flow Control (`v2.3.0`)**: Uses `chrome.debugger` (`Input.dispatchMouseEvent` & `Input.insertText`) with a strict Image/Video mode & aspect-ratio pre-submit guard, and automatically detaches as soon as the task submits.

## Verification Checks

Run from repository root:

```powershell
node --check extensions/stagecut-gemini-bridge/background/service-worker.js
node --check extensions/stagecut-gemini-bridge/content/gemini-content.js
node --check extensions/stagecut-gemini-bridge/content/flow-content.js
node --check extensions/stagecut-gemini-bridge/content/flowmusic-content.js
node --check extensions/stagecut-gemini-bridge/content/colab-content.js
node --check extensions/stagecut-gemini-bridge/popup/popup.js
```
