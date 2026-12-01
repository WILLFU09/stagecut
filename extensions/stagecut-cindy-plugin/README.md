# StageCut Director Workstation for Cindy

Connect Cindy directly to your local open-source **StageCut** AI cinema & short-drama workstation. The plugin checks the approved loopback ports 3210–3214, 13210 and 13211. Desktop v0.1.1 also serves a custom-port studio on one of these addresses. If multiple studios are open, select a library in the toolbar. Native preview, the frame and the director tools all use that selection.

## Features

- **Dual Native Entrypoints**: Open StageCut from the left navigation rail as a full workspace, or split-screen right beside your active Cindy conversation via the composer toolbar and session header.
- **Cross-Model Director Tools**: Inspect studio health, list projects with poster-wall progress and missing-asset diagnostics, read full project bundles (`bible`, `story_blueprint`, `storyboard`), inspect `agent_queue.json`, and wake the local StageCut desktop app on demand.
- **Bidirectional Collaboration**: Send step revisions and image generation briefs from StageCut directly into your current Cindy task (split-screen) or dispatch to chosen projects/tasks/teammates (global view).
- **Local-First & Zero Paid API Keys**: Works seamlessly with the standalone StageCut Windows desktop app (installer or portable) or local web server, with a built-in native Cindy preview fallback.

## Quick Start

1. Launch StageCut Desktop (`StageCut.exe` or `StageCut-Portable-*.exe`) or run `npm run start` from the StageCut repository.
2. Optionally set **StageCut Desktop Executable Path** in plugin settings if you use the portable build so Cindy can wake StageCut automatically.
3. Click **StageCut** in Cindy's sidebar navigation or inside any task's toolbar, or mention `$stagecut` in chat.
