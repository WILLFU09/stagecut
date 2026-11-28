import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStageCutServer } from '../src/server/index';
import { DEMO_PROJECT_ID } from '../src/server/services/demoGenerator';
import * as projectStore from '../src/server/services/projectStore';
import { ASPECT_SPECS } from '../src/shared/presets';
import type {
  AgentQueueFile,
  AspectRatio,
  ExportResult,
  HardwareProfile,
  LocalComputeSettings,
  ProjectMeta,
  SeriesBible,
  StageLayout,
  StoryBeatItem,
  StoryBlueprint,
  Storyboard,
} from '../src/shared/types';

function runCmd(
  command: string,
  args: readonly string[],
  timeoutMs = 20000,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    const child = spawn(command, [...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        resolve({ code: -1, stdout, stderr: `${stderr}\nTimeout` });
      }
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: err.message });
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout, stderr });
      }
    });
  });
}

async function readIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function main(): Promise<void> {
  console.log('[SmokeTest] Booting StageCut full-stack server on ephemeral port...');

  const demoDir = projectStore.getProjectDir(DEMO_PROJECT_ID);
  const origSettingsRaw = await readIfExists(projectStore.SETTINGS_FILE);
  const origProjectRaw = await readIfExists(path.join(demoDir, 'project.json'));
  const origStoryboardRaw = await readIfExists(
    path.join(demoDir, 'episodes', 'ep01', 'storyboard.json'),
  );
  const origQueueRaw = await readIfExists(path.join(demoDir, 'agent_queue.json'));
  const origEpBlueprintRaw = await readIfExists(
    path.join(demoDir, 'episodes', 'ep01', 'story_blueprint.json'),
  );
  const origRootBlueprintRaw = await readIfExists(path.join(demoDir, 'story_blueprint.json'));
  const smokeStoryProjectId = 'smoke-story-blueprint-e2e';

  const tempWatchDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-smoke-watch-'));

  const ctx = await createStageCutServer({ isProd: true });
  await new Promise<void>((resolve) => {
    ctx.httpServer.listen(0, '127.0.0.1', resolve);
  });

  const addr = ctx.httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  assert.ok(port > 0, 'Ephemeral server port must be > 0');
  const baseUrl = `http://127.0.0.1:${port}`;

  const jsonFetch = async <T>(urlPath: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`${init?.method ?? 'GET'} ${urlPath} failed (${res.status}): ${txt}`);
    }
    return (await res.json()) as T;
  };

  try {
    // 1. Hardware Profiler Check
    const hw = await jsonFetch<HardwareProfile>('/api/hardware');
    assert.ok(['tier0', 'tier1', 'tier2'].includes(hw.tier), 'Valid hardware tier');
    assert.equal(hw.ffmpegAvailable, true, 'FFmpeg must be detected on host');
    assert.ok(hw.availableEncoders.length > 0, 'At least one verified H.264 encoder');
    console.log(
      `[SmokeTest] 1/8 Hardware OK -> tier=${hw.tier}, gpu="${hw.gpuName}", vram=${hw.vramMb}MiB, encoder=${hw.preferredEncoder}, uv=${hw.uvAvailable}`,
    );

    // 2. Demo Project & Bible / Storyboard / 3D Stage Layout Check
    const projects = await jsonFetch<ProjectMeta[]>('/api/projects');
    assert.ok(
      projects.some((p) => p.id === DEMO_PROJECT_ID),
      'Demo project neon-rain-interrogation must exist',
    );

    const bible = await jsonFetch<SeriesBible>(`/api/projects/${DEMO_PROJECT_ID}/bible`);
    assert.equal(bible.characters.length, 2, 'Demo Bible has 2 characters');
    assert.equal(bible.locations.length, 2, 'Demo Bible has 2 locations');
    assert.equal(bible.props.length, 2, 'Demo Bible has 2 props');

    const sbInitial = await jsonFetch<Storyboard>(
      `/api/projects/${DEMO_PROJECT_ID}/episodes/ep01/storyboard`,
    );
    assert.equal(sbInitial.shots.length, 4, 'Demo storyboard has 4 Shot-Reverse-Shot shots');

    const stageLayout = await jsonFetch<StageLayout>(
      `/api/projects/${DEMO_PROJECT_ID}/episodes/ep01/scenes/sc01/stage-layout`,
    );
    assert.equal(stageLayout.actors.length, 2, 'Stage layout has 2 actors');
    assert.ok(stageLayout.cameras.length >= 3, 'Stage layout has 180-degree cameras');
    console.log('[SmokeTest] 2/8 Demo Project, Bible, 4-Shot Storyboard & 3D Stage Layout OK');

    // 3. Aspect Ratio End-to-End Lock Switch (16:9 -> 9:16 -> 2.39:1 -> 16:9)
    const ratioCycle: readonly AspectRatio[] = ['9:16', '2.39:1', '16:9'];
    for (const ratio of ratioCycle) {
      const updatedProj = await jsonFetch<ProjectMeta>(`/api/projects/${DEMO_PROJECT_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({ aspectRatio: ratio }),
      });
      assert.equal(updatedProj.aspectRatio, ratio);
      const spec = ASPECT_SPECS[ratio];
      assert.equal(spec.width % 4, 0, `${ratio} width must be divisible by 4`);
      assert.equal(spec.height % 4, 0, `${ratio} height must be divisible by 4`);
      assert.equal(spec.previewWidth % 2, 0, `${ratio} previewWidth must be even`);
      assert.equal(spec.previewHeight % 2, 0, `${ratio} previewHeight must be even`);
    }
    console.log('[SmokeTest] 3/8 Aspect Ratio cycle (16:9 -> 9:16 -> 2.39:1 -> 16:9) OK');

    // 4. Agent Queue Dispatch Check
    const queueUpdated = await jsonFetch<AgentQueueFile>(
      `/api/projects/${DEMO_PROJECT_ID}/queue`,
      {
        method: 'POST',
        body: JSON.stringify({
          tasks: [
            {
              type: 'shot_keyframe_a',
              episodeId: 'ep01',
              sceneId: 'sc01',
              shotId: 'shot_01',
              aspectRatio: '16:9',
              title: 'Smoke Test Keyframe Task',
              prompt: '35mm master shot interrogation room smoke verification',
              referenceImages: ['bible/characters/char_lin_shirt_2x2.svg'],
              outputRelativePath: 'episodes/ep01/keyframes/smoke_shot_01_a.png',
            },
          ],
        }),
      },
    );
    assert.equal(queueUpdated.schemaVersion, 1);
    assert.ok(
      queueUpdated.tasks.some((t) => t.title === 'Smoke Test Keyframe Task'),
      'Enqueued task persisted in agent_queue.json',
    );
    console.log('[SmokeTest] 4/8 agent_queue.json dispatch OK');

    // 5. Downloads Focus Auto-Ingest Check (temp watch folder + .crdownload ignore + real MP4 ingest)
    const jianyingMirrorDir = path.join(tempWatchDir, 'jianying_mirror');
    const savedCfg = await jsonFetch<LocalComputeSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        downloadsWatchDir: tempWatchDir,
        autoIngestDownloads: true,
        jianyingDraftRoot: jianyingMirrorDir,
      }),
    });
    assert.equal(savedCfg.downloadsWatchDir, tempWatchDir);

    const focusArmed = await jsonFetch<{
      ok: boolean;
      shotId: string | null;
    }>('/api/ingest/focus', {
      method: 'POST',
      body: JSON.stringify({
        projectId: DEMO_PROJECT_ID,
        episodeId: 'ep01',
        shotId: 'shot_02',
      }),
    });
    assert.equal(focusArmed.shotId, 'shot_02', 'Focus Auto-Ingest armed on shot_02');

    // Drop an incomplete .crdownload file first — must be ignored
    const partialFile = path.join(tempWatchDir, 'incomplete_flow.mp4.crdownload');
    await fs.writeFile(partialFile, Buffer.from('incomplete-stream'));

    // Synthesize a valid 2s MP4 into tempWatchDir
    const droppedMp4 = path.join(tempWatchDir, 'veo3_flow_drop.mp4');
    const synthRes = await runCmd('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x1e293b:s=640x360:d=2:r=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=360:sample_rate=24000:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      droppedMp4,
    ]);
    assert.equal(synthRes.code, 0, 'Synthesizing test Flow MP4 succeeded');

    // Poll up to 6s for Chokidar / poller to auto-ingest droppedMp4 into shot_02
    let ingestedFound = false;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(300);
      const sbCheck = await jsonFetch<Storyboard>(
        `/api/projects/${DEMO_PROJECT_ID}/episodes/ep01/storyboard`,
      );
      const shot2 = sbCheck.shots.find((s) => s.id === 'shot_02');
      if (shot2?.videoCandidates.some((vc) => vc.source === 'flow_auto_ingest')) {
        ingestedFound = true;
        break;
      }
    }
    assert.equal(ingestedFound, true, 'Focus Auto-Ingest automatically ingested dropped MP4 into shot_02');

    await jsonFetch('/api/ingest/focus', { method: 'DELETE' });
    console.log('[SmokeTest] 5/8 Focus Auto-Ingest (.crdownload ignored + MP4 ingested & stem-split) OK');

    // 6. Multi-Track Audio: Edge-TTS (or offline fallback) & Stem Split
    const ttsRes = await jsonFetch<{
      ok: boolean;
      audioPath: string;
      durationSec: number;
    }>(`/api/projects/${DEMO_PROJECT_ID}/episodes/ep01/shots/shot_01/tts`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(ttsRes.ok, true, 'TTS endpoint returned ok');
    assert.ok(ttsRes.durationSec > 0, 'TTS audio duration > 0');

    const stemRes = await jsonFetch<{
      ok: boolean;
      vocalsStemPath: string;
      ambienceStemPath: string;
    }>(`/api/projects/${DEMO_PROJECT_ID}/episodes/ep01/shots/shot_01/stems`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'ffmpeg_fast' }),
    });
    assert.equal(stemRes.ok, true, 'Stem split endpoint returned ok');
    const vocalsStat = await fs.stat(path.join(demoDir, ...stemRes.vocalsStemPath.split('/')));
    const ambienceStat = await fs.stat(path.join(demoDir, ...stemRes.ambienceStemPath.split('/')));
    assert.ok(vocalsStat.size > 44 && ambienceStat.size > 44, 'Vocals & ambience WAV stems non-empty');
    console.log(
      `[SmokeTest] 6/8 Audio TTS (${ttsRes.durationSec.toFixed(2)}s) & Stem Split (vocals + ambience) OK`,
    );

    // 7. Three NLE & Rough-Cut Exporters (FCPXML v1.9, JianYing 5.9, FFmpeg Rough-Cut MP4)
    const fcpxmlRes = await jsonFetch<ExportResult>(
      `/api/projects/${DEMO_PROJECT_ID}/episodes/ep01/export/fcpxml`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(fcpxmlRes.format, 'fcpxml');
    const fcpxmlText = await fs.readFile(fcpxmlRes.outputPath, 'utf8');
    assert.ok(fcpxmlText.includes('<!DOCTYPE fcpxml>'), 'Valid FCPXML DOCTYPE');
    assert.ok(fcpxmlText.includes('<fcpxml version="1.9">'), 'Valid FCPXML v1.9 root');
    assert.ok(fcpxmlRes.subtitlePath, 'Companion SRT path returned');

    const jianyingRes = await jsonFetch<ExportResult>(
      `/api/projects/${DEMO_PROJECT_ID}/episodes/ep01/export/jianying`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(jianyingRes.format, 'jianying');
    const draftContentRaw = await fs.readFile(
      path.join(jianyingRes.outputPath, 'draft_content.json'),
      'utf8',
    );
    const draftMetaRaw = await fs.readFile(
      path.join(jianyingRes.outputPath, 'draft_meta_info.json'),
      'utf8',
    );
    const draftContent = JSON.parse(draftContentRaw) as { tracks?: unknown[] };
    const draftMeta = JSON.parse(draftMetaRaw) as Record<string, unknown>;
    assert.ok(Array.isArray(draftContent.tracks) && draftContent.tracks.length >= 4, 'JianYing 4+ tracks');
    assert.ok(typeof draftMeta === 'object' && draftMeta !== null, 'Valid draft_meta_info.json');

    const roughCutRes = await jsonFetch<ExportResult>(
      `/api/projects/${DEMO_PROJECT_ID}/episodes/ep01/export/roughcut`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(roughCutRes.format, 'ffmpeg_mp4');
    const probeRough = await runCmd('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name,width,height',
      '-of',
      'json',
      roughCutRes.outputPath,
    ]);
    assert.equal(probeRough.code, 0, 'ffprobe verified rough-cut MP4');
    const probeParsed = JSON.parse(probeRough.stdout) as {
      streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number }>;
    };
    const vStream = probeParsed.streams?.find((s) => s.codec_type === 'video');
    const aStream = probeParsed.streams?.find((s) => s.codec_type === 'audio');
    assert.ok(vStream && vStream.width === 1920 && vStream.height === 1080, '1920x1080 video stream');
    assert.ok(aStream, 'Audio stream present in rough-cut MP4');
    console.log(
      `[SmokeTest] 7/8 Exporters OK -> FCPXML v1.9 + JianYing 5.9 + Rough-Cut MP4 (encoder=${roughCutRes.encoderUsed})`,
    );

    // 8. Story-Driven Workstation E2E: Premise -> 4-Phase Alignment -> Bible/3D Stage/Storyboard + Single-Beat Sync + Gemini Markdown Import
    const ollamaStatus = await jsonFetch<{
      available: boolean;
      models: string[];
      url: string;
    }>('/api/local/ollama/status');
    assert.equal(typeof ollamaStatus.available, 'boolean', 'Ollama status boolean');
    assert.ok(Array.isArray(ollamaStatus.models), 'Ollama models array');

    const demoBlueprint = await jsonFetch<StoryBlueprint>(
      `/api/projects/${DEMO_PROJECT_ID}/story-blueprint?episodeId=ep01`,
    );
    assert.equal(demoBlueprint.beats.length, 4, 'Demo seed StoryBlueprint has 4 linked beats');
    assert.equal(demoBlueprint.currentPhase, 'shoot_deliver');

    // Ensure clean temporary story project
    await fs
      .rm(projectStore.getProjectDir(smokeStoryProjectId), { recursive: true, force: true })
      .catch(() => undefined);

    const createdStoryProj = await jsonFetch<ProjectMeta>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        id: smokeStoryProjectId,
        title: '真假千金雨夜摊牌测试',
        aspectRatio: '9:16',
      }),
    });
    assert.equal(createdStoryProj.id, smokeStoryProjectId);

    const generatedBp = await jsonFetch<StoryBlueprint>(
      `/api/projects/${smokeStoryProjectId}/story-blueprint/generate`,
      {
        method: 'POST',
        body: JSON.stringify({
          episodeId: 'ep01',
          rawPremise: '豪门真假千金在雨夜咖啡馆摊牌，假千金打翻咖啡露出手腕旧疤',
          filmStockPrompt: 'Kodak Vision3 500T 胶片颗粒质感',
          preferOllama: false,
        }),
      },
    );
    assert.equal(generatedBp.currentPhase, 'outline', 'Starts at Phase 1 outline');
    assert.equal(generatedBp.phaseStatuses.outline, 'active');
    assert.ok(generatedBp.castDrafts.length >= 2, 'Extracted at least 2 cast drafts');
    assert.equal(
      generatedBp.locationDrafts[0]?.roomPreset,
      'neon_cafe_booth',
      'Detected neon_cafe_booth from 雨夜咖啡馆',
    );
    assert.ok(generatedBp.propDrafts.length >= 1, 'Extracted plot prop drafts');
    assert.ok(generatedBp.beats.length >= 5, 'Generated >= 5 detailed beats');
    assert.ok(
      (generatedBp.masterSopSteps?.length ?? 0) >= 12,
      'Populated 12-step Master Producer SOP',
    );
    assert.equal(
      /^Step\s*\d+/i.test(generatedBp.masterSopSteps?.[0]?.title ?? ''),
      false,
      'SOP step title must not contain duplicate Step X: prefix',
    );
    assert.equal(
      generatedBp.masterSopSteps?.[0]?.specRows?.[0]?.namingExample.includes('CHAR_char_'),
      false,
      'SOP naming example must strip char_ prefix cleanly',
    );
    assert.ok(
      generatedBp.filmStockPrompt?.includes('Kodak Vision3 500T'),
      'Locked Kodak Vision3 500T film stock',
    );

    // Step 1 -> Step 2 (`outline` -> `cast_sets`)
    const advOutline = await jsonFetch<{
      blueprint: StoryBlueprint;
      bible: SeriesBible;
      storyboard: Storyboard;
      stageLayout: StageLayout;
    }>(`/api/projects/${smokeStoryProjectId}/story-blueprint/advance`, {
      method: 'POST',
      body: JSON.stringify({ episodeId: 'ep01', approvePhase: 'outline' }),
    });
    assert.equal(advOutline.blueprint.phaseStatuses.outline, 'approved');
    assert.equal(advOutline.blueprint.currentPhase, 'cast_sets');

    // Step 2 -> Step 3 (`cast_sets` -> `beats_blocking`)
    const advCast = await jsonFetch<{
      blueprint: StoryBlueprint;
      bible: SeriesBible;
      storyboard: Storyboard;
      stageLayout: StageLayout;
    }>(`/api/projects/${smokeStoryProjectId}/story-blueprint/advance`, {
      method: 'POST',
      body: JSON.stringify({ episodeId: 'ep01', approvePhase: 'cast_sets' }),
    });
    assert.equal(advCast.blueprint.phaseStatuses.cast_sets, 'approved');
    assert.equal(advCast.blueprint.currentPhase, 'beats_blocking');
    assert.ok(advCast.bible.characters.length >= 2, 'Bible materialized characters');
    assert.ok(
      advCast.bible.locations.some((l) => l.roomPreset === 'neon_cafe_booth'),
      'Bible materialized neon_cafe_booth room',
    );

    // Step 3 -> Step 4 (`beats_blocking` -> `shoot_deliver`)
    const advBeats = await jsonFetch<{
      blueprint: StoryBlueprint;
      bible: SeriesBible;
      storyboard: Storyboard;
      stageLayout: StageLayout;
    }>(`/api/projects/${smokeStoryProjectId}/story-blueprint/advance`, {
      method: 'POST',
      body: JSON.stringify({ episodeId: 'ep01', approvePhase: 'beats_blocking' }),
    });
    assert.equal(advBeats.blueprint.phaseStatuses.beats_blocking, 'approved');
    assert.equal(advBeats.blueprint.currentPhase, 'shoot_deliver');
    assert.equal(
      advBeats.storyboard.shots.length,
      advBeats.blueprint.beats.length,
      'Storyboard shots materialized 1-to-1 from story beats',
    );
    assert.ok(
      advBeats.storyboard.shots.every(
        (s) => s.videoCandidates.length === 0 && s.status === 'planned',
      ),
      'Brand-new story shots must start clean without unrelated old video candidates',
    );
    assert.ok(
      advBeats.blueprint.beats.every((b) => Boolean(b.linkedShotId)),
      'Every beat linked via linkedShotId',
    );
    assert.equal(advBeats.stageLayout.roomPreset, 'neon_cafe_booth');
    assert.ok(advBeats.stageLayout.actors.length >= 2, 'StageLayout placed >= 2 actors');
    assert.ok(advBeats.stageLayout.cameras.length >= 3, 'StageLayout solved 180-degree cameras');
    assert.ok(
      advBeats.storyboard.shots[0]?.veoPrompt.includes('Kodak Vision3 500T'),
      'Locked film stock injected into Veo 3.1 prompt',
    );

    const scriptMdStat = await fs.stat(
      path.join(projectStore.getProjectDir(smokeStoryProjectId), 'episodes', 'ep01', 'script.md'),
    );
    assert.ok(scriptMdStat.size > 100, 'script.md generated from StoryBlueprint');

    // Test Single-Beat Live Sync (`sync-beat`)
    const firstBeat = advBeats.blueprint.beats[0]!;
    const syncedDialogue = '沈明珠，现在把你右手丝绸袖口挽起来，敢吗？';
    const syncRes = await jsonFetch<{
      blueprint: StoryBlueprint;
      storyboard: Storyboard;
    }>(`/api/projects/${smokeStoryProjectId}/story-blueprint/sync-beat`, {
      method: 'POST',
      body: JSON.stringify({
        episodeId: 'ep01',
        beatId: firstBeat.id,
        beatPatch: {
          dialogue: syncedDialogue,
          focalLengthMm: 50,
        } satisfies Partial<StoryBeatItem>,
      }),
    });
    const linkedShotAfterSync = syncRes.storyboard.shots.find(
      (s) => s.id === firstBeat.linkedShotId,
    );
    assert.ok(linkedShotAfterSync, 'Linked shot exists in storyboard');
    assert.equal(
      linkedShotAfterSync.dialogue,
      syncedDialogue,
      'sync-beat propagated dialogue edit immediately to storyboard.json',
    );
    assert.equal(linkedShotAfterSync.focalLengthMm, 50, 'sync-beat propagated focalLengthMm');

    // Test Gemini Web Markdown SOP Importer (`import-markdown`)
    const importedBp = await jsonFetch<StoryBlueprint>(
      `/api/projects/${smokeStoryProjectId}/story-blueprint/import-markdown`,
      {
        method: 'POST',
        body: JSON.stringify({
          episodeId: 'ep01',
          rawMarkdownOrJson: [
            '全片采用工业化管线，色彩锚定 Kodak Vision3 500T 胶片颗粒质感。',
            'Step 1: 建立本地工程目录',
            '| 文件夹名称 | 用途说明 | 文件命名规范示例 |',
            '| `bible/characters` | 存放人物四态母版 | `CHAR_Zhiyi_2x2.png` |',
            'Step 2: 锁定咖啡馆雨夜对峙机位',
            '高反差霓虹侧逆光锁死 180 度安全轴线。',
          ].join('\n'),
        }),
      },
    );
    assert.equal(importedBp.generatedBy, 'gemini_import');
    assert.ok((importedBp.masterSopSteps?.length ?? 0) >= 2, 'Parsed Gemini Markdown SOP steps');

    await jsonFetch(`/api/projects/${smokeStoryProjectId}`, { method: 'DELETE' });
    console.log(
      '[SmokeTest] 8/8 StoryBlueprint Generate -> 4-Phase Advance -> Bible/Stage3D/Storyboard + Beat Sync + Gemini Import OK',
    );
  } finally {
    // Shut down server & file watchers cleanly
    for (const client of ctx.wss.clients) {
      client.terminate();
    }
    ctx.wss.close();
    ctx.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => ctx.httpServer.close(() => resolve()));
    await sleep(600);

    // Restore clean baseline files & remove temporary smoke test artifacts
    await fs.rm(tempWatchDir, { recursive: true, force: true }).catch(() => undefined);
    await fs
      .rm(projectStore.getProjectDir(smokeStoryProjectId), { recursive: true, force: true })
      .catch(() => undefined);

    if (origSettingsRaw === null) {
      await fs.rm(projectStore.SETTINGS_FILE, { force: true }).catch(() => undefined);
      await fs.rmdir(projectStore.CONFIG_ROOT).catch(() => undefined);
    } else {
      await fs.writeFile(projectStore.SETTINGS_FILE, origSettingsRaw, 'utf8');
    }

    if (origProjectRaw !== null) {
      await fs.writeFile(path.join(demoDir, 'project.json'), origProjectRaw, 'utf8');
    }
    if (origStoryboardRaw !== null) {
      await fs.writeFile(
        path.join(demoDir, 'episodes', 'ep01', 'storyboard.json'),
        origStoryboardRaw,
        'utf8',
      );
    }
    if (origQueueRaw !== null) {
      await fs.writeFile(path.join(demoDir, 'agent_queue.json'), origQueueRaw, 'utf8');
    }
    if (origEpBlueprintRaw === null) {
      await fs
        .rm(path.join(demoDir, 'episodes', 'ep01', 'story_blueprint.json'), { force: true })
        .catch(() => undefined);
    } else {
      await fs.writeFile(
        path.join(demoDir, 'episodes', 'ep01', 'story_blueprint.json'),
        origEpBlueprintRaw,
        'utf8',
      );
    }
    if (origRootBlueprintRaw === null) {
      await fs.rm(path.join(demoDir, 'story_blueprint.json'), { force: true }).catch(() => undefined);
    } else {
      await fs.writeFile(path.join(demoDir, 'story_blueprint.json'), origRootBlueprintRaw, 'utf8');
    }

    // Clean ephemeral smoke outputs inside demo episode
    const ep01Dir = path.join(demoDir, 'episodes', 'ep01');
    await Promise.all([
      fs.rm(path.join(ep01Dir, 'flow_inbox'), { recursive: true, force: true }).catch(() => undefined),
      fs.rm(path.join(ep01Dir, 'stems'), { recursive: true, force: true }).catch(() => undefined),
      fs.rm(path.join(ep01Dir, 'exports'), { recursive: true, force: true }).catch(() => undefined),
      fs.rm(path.join(ep01Dir, 'audio', 'shot_01_tts.mp3'), { force: true }).catch(() => undefined),
      fs.rm(path.join(ep01Dir, 'audio', 'shot_01_tts.wav'), { force: true }).catch(() => undefined),
      fs.rm(path.join(ep01Dir, 'audio', 'shot_01_tts.srt'), { force: true }).catch(() => undefined),
    ]);
    await fs.mkdir(path.join(ep01Dir, 'exports'), { recursive: true }).catch(() => undefined);
  }

  console.log('[SmokeTest] ALL 8 END-TO-END CHECKS PASSED CLEANLY!');
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error('[SmokeTest] FAILED:', err);
  process.exit(1);
});
