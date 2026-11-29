import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { ASPECT_SPECS, STUDIO_DIRS } from '../src/shared/presets';
import {
  normalizeSettings,
  type AgentQueueFile,
  type AspectRatio,
  type ExportResult,
  type GeminiBridgeStatus,
  type GeminiCoachSession,
  type GoogleDriveSyncResult,
  type GoogleDriveSyncStatus,
  type HardwareProfile,
  type LocalComputeSettings,
  type ProjectMeta,
  type SeriesBible,
  type StageLayout,
  type StoryBeatItem,
  type StoryBlueprint,
  type Storyboard,
  type WsMessage,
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

function rawHttpGetStatus(port: number, rawPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: rawPath,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.end();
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
  console.log('[SmokeTest] Booting StageCut isolated 11/11 full-stack server on ephemeral port...');

  // Strictly isolate both local projects root AND Google Drive sync root BEFORE importing server/projectStore
  const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-smoke-root-'));
  const isolatedGdriveRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-smoke-gdrive-'));
  process.env.STAGECUT_PROJECTS_ROOT = isolatedRoot;
  process.env.STAGECUT_GDRIVE_SYNC_ROOT = isolatedGdriveRoot;
  process.env.STAGECUT_SUPPRESS_EXPLORER = '1';

  const [{ createStageCutServer }, projectStore] = await Promise.all([
    import('../src/server/index'),
    import('../src/server/services/projectStore'),
  ]);

  assert.equal(
    path.resolve(projectStore.getProjectsRoot()),
    path.resolve(isolatedRoot),
    'STAGECUT_PROJECTS_ROOT must strictly isolate storage root',
  );

  const origSettingsRaw = await readIfExists(projectStore.SETTINGS_FILE);
  const smokeProjectId = `smoke-e2e-${Date.now().toString(36)}`;
  const smokeProjectDir = projectStore.getProjectDir(smokeProjectId);
  const tempWatchDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-smoke-watch-'));

  await projectStore.ensureProjectsRoot();
  const initialDirEntries = await fs.readdir(projectStore.getProjectsRoot(), { withFileTypes: true });
  const startedWithZeroDirs = initialDirEntries.filter((e) => e.isDirectory()).length === 0;
  assert.equal(startedWithZeroDirs, true, 'Isolated smoke root must start empty');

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
    // 1. Hardware Profiler & Clean Zero-Project Boot Check
    const hw = await jsonFetch<HardwareProfile>('/api/hardware');
    assert.ok(['tier0', 'tier1', 'tier2'].includes(hw.tier), 'Valid hardware tier');
    assert.equal(hw.ffmpegAvailable, true, 'FFmpeg must be detected on host');
    assert.ok(hw.availableEncoders.length > 0, 'At least one verified H.264 encoder');

    const bootProjects = await jsonFetch<ProjectMeta[]>('/api/projects');
    assert.ok(Array.isArray(bootProjects), '/api/projects must boot cleanly as an array');
    assert.equal(bootProjects.length, 0, 'Isolated projects root must return [] with zero demo clutter');
    console.log(
      `[SmokeTest] 1/11 Hardware & Isolated Zero-State Boot OK -> tier=${hw.tier}, gpu="${hw.gpuName}", vram=${hw.vramMb}MiB, encoder=${hw.preferredEncoder}`,
    );

    // 2. Ephemeral Project Creation & Story 4-Stage Pipeline Materialization
    const ollamaStatus = await jsonFetch<{
      available: boolean;
      models: string[];
      url: string;
    }>('/api/local/ollama/status');
    assert.equal(typeof ollamaStatus.available, 'boolean', 'Ollama status boolean');
    assert.ok(Array.isArray(ollamaStatus.models), 'Ollama models array');

    const createdProj = await jsonFetch<ProjectMeta>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        id: smokeProjectId,
        title: '真假千金街角咖啡馆摊牌',
        aspectRatio: '9:16',
      }),
    });
    assert.equal(createdProj.id, smokeProjectId);

    const generatedBp = await jsonFetch<StoryBlueprint>(
      `/api/projects/${smokeProjectId}/story-blueprint/generate`,
      {
        method: 'POST',
        body: JSON.stringify({
          episodeId: 'ep01',
          rawPremise: '豪门真假千金在深夜街角咖啡馆摊牌，假千金失手打翻热咖啡露出手腕旧疤',
          filmStockPrompt: 'Kodak Vision3 500T 胶片颗粒质感',
          shotCount: 4,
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
      'Detected cafe booth room preset',
    );
    assert.ok(generatedBp.propDrafts.length >= 1, 'Extracted plot prop drafts');
    assert.equal(generatedBp.beats.length, 4, 'Generated 4 detailed beats');
    assert.ok(
      (generatedBp.masterSopSteps?.length ?? 0) >= 12,
      'Populated 12-step Master Producer SOP',
    );

    // Advance Phase 1 -> 2 (`outline` -> `cast_sets`)
    const advOutline = await jsonFetch<{
      blueprint: StoryBlueprint;
      bible: SeriesBible;
      storyboard: Storyboard;
      stageLayout: StageLayout;
    }>(`/api/projects/${smokeProjectId}/story-blueprint/advance`, {
      method: 'POST',
      body: JSON.stringify({ episodeId: 'ep01', approvePhase: 'outline' }),
    });
    assert.equal(advOutline.blueprint.phaseStatuses.outline, 'approved');
    assert.equal(advOutline.blueprint.currentPhase, 'cast_sets');

    // Advance Phase 2 -> 3 (`cast_sets` -> `beats_blocking`)
    const advCast = await jsonFetch<{
      blueprint: StoryBlueprint;
      bible: SeriesBible;
      storyboard: Storyboard;
      stageLayout: StageLayout;
    }>(`/api/projects/${smokeProjectId}/story-blueprint/advance`, {
      method: 'POST',
      body: JSON.stringify({ episodeId: 'ep01', approvePhase: 'cast_sets' }),
    });
    assert.equal(advCast.blueprint.phaseStatuses.cast_sets, 'approved');
    assert.equal(advCast.blueprint.currentPhase, 'beats_blocking');
    assert.ok(advCast.bible.characters.length >= 2, 'Bible materialized characters');

    // Advance Phase 3 -> 4 (`beats_blocking` -> `shoot_deliver`)
    const advBeats = await jsonFetch<{
      blueprint: StoryBlueprint;
      bible: SeriesBible;
      storyboard: Storyboard;
      stageLayout: StageLayout;
    }>(`/api/projects/${smokeProjectId}/story-blueprint/advance`, {
      method: 'POST',
      body: JSON.stringify({ episodeId: 'ep01', approvePhase: 'beats_blocking' }),
    });
    assert.equal(advBeats.blueprint.phaseStatuses.beats_blocking, 'approved');
    assert.equal(advBeats.blueprint.currentPhase, 'shoot_deliver');
    assert.equal(advBeats.storyboard.shots.length, 4, 'Storyboard materialized 4 shots');
    assert.ok(advBeats.stageLayout.actors.length >= 2, 'StageLayout placed >= 2 actors');
    assert.ok(advBeats.stageLayout.cameras.length >= 3, 'StageLayout solved 180-degree cameras');
    assert.ok(
      advBeats.storyboard.shots[0]?.veoPrompt.includes('Kodak Vision3 500T'),
      'Locked film stock injected into Veo 3.1 prompt',
    );

    const scriptMdStat = await fs.stat(
      path.join(smokeProjectDir, STUDIO_DIRS.scripts, 'ep01_分场剧本.md'),
    );
    assert.ok(scriptMdStat.size > 100, '01_剧本与导演讲义/ep01_分场剧本.md materialized on disk');

    // Synthesize a fast 1s test MP4 (video + sine audio) on Shot 1 for Stem Split & Exporters
    const shot1VideoRel = `${STUDIO_DIRS.videos}/shot_01_smoke.mp4`;
    const shot1VideoAbs = path.join(smokeProjectDir, ...shot1VideoRel.split('/'));
    await fs.mkdir(path.dirname(shot1VideoAbs), { recursive: true });
    const shot1Synth = await runCmd('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x0f172a:s=640x360:d=1:r=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=24000:duration=1',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      shot1VideoAbs,
    ]);
    assert.equal(shot1Synth.code, 0, 'Synthesized 1s Shot 1 MP4 clip');

    const sbWithShot1Clip: Storyboard = {
      ...advBeats.storyboard,
      shots: advBeats.storyboard.shots.map((s, idx) =>
        idx === 0
          ? {
              ...s,
              videoCandidates: [
                {
                  id: 'vid_smoke_shot_01',
                  path: shot1VideoRel,
                  source: 'upload',
                  durationSec: 1,
                  createdAt: new Date().toISOString(),
                },
              ],
              activeVideoId: 'vid_smoke_shot_01',
              status: 'video_ready',
            }
          : s,
      ),
    };
    await jsonFetch<Storyboard>(`/api/projects/${smokeProjectId}/episodes/ep01/storyboard`, {
      method: 'PUT',
      body: JSON.stringify(sbWithShot1Clip),
    });
    console.log(
      '[SmokeTest] 2/11 Story 4-Stage Pipeline (01_剧本与导演讲义/ep01_分场剧本.md + Shot 1 MP4) OK',
    );

    // 3. Aspect Ratio End-to-End Cascade Check (9:16 -> 2.39:1 -> 16:9)
    const ratioCycle: readonly AspectRatio[] = ['9:16', '2.39:1', '16:9'];
    for (const ratio of ratioCycle) {
      const updatedProj = await jsonFetch<ProjectMeta>(`/api/projects/${smokeProjectId}`, {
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
    console.log('[SmokeTest] 3/11 Aspect Ratio Cascade (9:16 -> 2.39:1 -> 16:9) OK');

    // 4. Agent Queue Dispatch Check
    const refGrid = advBeats.bible.characters[0]?.variants[0]?.gridImage2x2 ?? '';
    const queueUpdated = await jsonFetch<AgentQueueFile>(
      `/api/projects/${smokeProjectId}/queue`,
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
              prompt: '35mm master shot corner cafe booth smoke verification',
              referenceImages: refGrid ? [refGrid] : [],
              outputRelativePath: `${STUDIO_DIRS.keyframes}/smoke_shot_01_a.png`,
            },
          ],
        }),
      },
    );
    assert.equal(queueUpdated.schemaVersion, 1);
    assert.ok(
      queueUpdated.tasks.some((t) => t.title === 'Smoke Test Keyframe Task'),
      'Enqueued task persisted in 99_系统工程档案/agent_queue.json',
    );
    console.log('[SmokeTest] 4/11 99_系统工程档案/agent_queue.json Dispatch OK');

    // 5. Downloads Focus Auto-Ingest Check (.crdownload ignore + MP4 auto-ingest into shot_02)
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
        projectId: smokeProjectId,
        episodeId: 'ep01',
        shotId: 'shot_02',
      }),
    });
    assert.equal(focusArmed.shotId, 'shot_02', 'Focus Auto-Ingest armed on shot_02');

    const partialFile = path.join(tempWatchDir, 'incomplete_flow.mp4.crdownload');
    await fs.writeFile(partialFile, Buffer.from('incomplete-stream'));

    const droppedMp4 = path.join(tempWatchDir, 'veo3_flow_drop.mp4');
    const synthRes = await runCmd('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x1e293b:s=640x360:d=1:r=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=360:sample_rate=24000:duration=1',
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

    let ingestedFound = false;
    let ingestedPath = '';
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(300);
      const sbCheck = await jsonFetch<Storyboard>(
        `/api/projects/${smokeProjectId}/episodes/ep01/storyboard`,
      );
      const shot2 = sbCheck.shots.find((s) => s.id === 'shot_02');
      const cand = shot2?.videoCandidates.find((vc) => vc.source === 'flow_auto_ingest');
      if (cand) {
        ingestedFound = true;
        ingestedPath = cand.path;
        break;
      }
    }
    assert.equal(ingestedFound, true, 'Focus Auto-Ingest ingested dropped MP4 into shot_02');
    assert.ok(
      ingestedPath.startsWith(`${STUDIO_DIRS.videos}/`),
      `Ingested video stored under ${STUDIO_DIRS.videos}/`,
    );

    await jsonFetch('/api/ingest/focus', { method: 'DELETE' });
    console.log('[SmokeTest] 5/11 Focus Auto-Ingest (.crdownload ignored + MP4 -> 05_Flow动态视频原片/) OK');

    // 6. Multi-Track Audio: Edge-TTS (or offline fallback) & Stem Split
    const ttsRes = await jsonFetch<{
      ok: boolean;
      audioPath: string;
      durationSec: number;
    }>(`/api/projects/${smokeProjectId}/episodes/ep01/shots/shot_01/tts`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(ttsRes.ok, true, 'TTS endpoint returned ok');
    assert.ok(ttsRes.durationSec > 0, 'TTS audio duration > 0');
    assert.ok(
      ttsRes.audioPath.startsWith(`${STUDIO_DIRS.audio}/`),
      `TTS path resides in ${STUDIO_DIRS.audio}/`,
    );

    const stemRes = await jsonFetch<{
      ok: boolean;
      vocalsStemPath: string;
      ambienceStemPath: string;
    }>(`/api/projects/${smokeProjectId}/episodes/ep01/shots/shot_01/stems`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'ffmpeg_fast' }),
    });
    assert.equal(stemRes.ok, true, 'Stem split endpoint returned ok');
    assert.ok(
      stemRes.vocalsStemPath.startsWith(`${STUDIO_DIRS.audio}/`) &&
        stemRes.ambienceStemPath.startsWith(`${STUDIO_DIRS.audio}/`),
      `Audio stems stored under ${STUDIO_DIRS.audio}/`,
    );
    const vocalsStat = await fs.stat(
      path.join(smokeProjectDir, ...stemRes.vocalsStemPath.split('/')),
    );
    const ambienceStat = await fs.stat(
      path.join(smokeProjectDir, ...stemRes.ambienceStemPath.split('/')),
    );
    assert.ok(
      vocalsStat.size > 44 && ambienceStat.size > 44,
      'Vocals & ambience WAV stems non-empty',
    );
    console.log(
      `[SmokeTest] 6/11 Audio TTS (${ttsRes.durationSec.toFixed(2)}s) & Stem Split (-> 06_配音与环境音效/) OK`,
    );

    // 7. Three NLE & Rough-Cut Exporters (FCPXML v1.9, JianYing 5.9, FFmpeg Rough-Cut MP4)
    const expectedExportRoot = path.join(smokeProjectDir, STUDIO_DIRS.exports);

    const fcpxmlRes = await jsonFetch<ExportResult>(
      `/api/projects/${smokeProjectId}/episodes/ep01/export/fcpxml`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(fcpxmlRes.format, 'fcpxml');
    assert.ok(
      path.resolve(fcpxmlRes.outputPath).startsWith(path.resolve(expectedExportRoot)),
      `FCPXML written under ${STUDIO_DIRS.exports}/`,
    );
    const fcpxmlText = await fs.readFile(fcpxmlRes.outputPath, 'utf8');
    assert.ok(fcpxmlText.includes('<!DOCTYPE fcpxml>'), 'Valid FCPXML DOCTYPE');
    assert.ok(fcpxmlText.includes('<fcpxml version="1.9">'), 'Valid FCPXML v1.9 root');
    assert.ok(fcpxmlRes.subtitlePath, 'Companion SRT path returned');

    const jianyingRes = await jsonFetch<ExportResult>(
      `/api/projects/${smokeProjectId}/episodes/ep01/export/jianying`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(jianyingRes.format, 'jianying');
    assert.ok(
      path.resolve(jianyingRes.outputPath).startsWith(path.resolve(expectedExportRoot)),
      `JianYing draft written under ${STUDIO_DIRS.exports}/`,
    );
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
    assert.ok(
      Array.isArray(draftContent.tracks) && draftContent.tracks.length >= 4,
      'JianYing 4+ tracks',
    );
    assert.ok(typeof draftMeta === 'object' && draftMeta !== null, 'Valid draft_meta_info.json');

    const roughCutRes = await jsonFetch<ExportResult>(
      `/api/projects/${smokeProjectId}/episodes/ep01/export/roughcut`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(roughCutRes.format, 'ffmpeg_mp4');
    assert.ok(
      path.resolve(roughCutRes.outputPath).startsWith(path.resolve(expectedExportRoot)),
      `Rough-Cut MP4 written under ${STUDIO_DIRS.exports}/`,
    );
    assert.ok(roughCutRes.relativeUrl, 'Rough-Cut MP4 must return relativeUrl');
    const roughCutHttpRes = await fetch(`${baseUrl}${roughCutRes.relativeUrl}`);
    assert.equal(
      roughCutHttpRes.status,
      200,
      `HTTP GET ${roughCutRes.relativeUrl} must return 200 OK`,
    );
    await roughCutHttpRes.arrayBuffer();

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
    assert.ok(
      vStream && vStream.width === 1920 && vStream.height === 1080,
      '1920x1080 video stream',
    );
    assert.ok(aStream, 'Audio stream present in rough-cut MP4');
    console.log(
      `[SmokeTest] 7/11 Exporters OK -> 07_成片与剪辑工程/ (FCPXML + JianYing + Rough-Cut MP4 HTTP 200, encoder=${roughCutRes.encoderUsed})`,
    );

    // 8. Single-Beat Live Sync & Gemini Markdown Importer
    const firstBeat = advBeats.blueprint.beats[0]!;
    const syncedDialogue = '沈明珠，现在把你右手丝绸袖口挽起来，敢吗？';
    const syncRes = await jsonFetch<{
      blueprint: StoryBlueprint;
      storyboard: Storyboard;
    }>(`/api/projects/${smokeProjectId}/story-blueprint/sync-beat`, {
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

    const importedBp = await jsonFetch<StoryBlueprint>(
      `/api/projects/${smokeProjectId}/story-blueprint/import-markdown`,
      {
        method: 'POST',
        body: JSON.stringify({
          episodeId: 'ep01',
          rawMarkdownOrJson: [
            '全片采用工业化管线，色彩锚定 Kodak Vision3 500T 胶片颗粒质感。',
            'Step 1: 建立本地工程目录',
            '| 文件夹名称 | 用途说明 | 文件命名规范示例 |',
            `| \`${STUDIO_DIRS.mastersCharacters}\` | 存放人物四态母版 | \`CHAR_Zhiyi_2x2.png\` |`,
            'Step 2: 锁定街角咖啡馆对峙机位',
            '高反差冷暖侧逆光锁死 180 度安全轴线。',
          ].join('\n'),
        }),
      },
    );
    assert.equal(importedBp.generatedBy, 'gemini_import');
    assert.ok((importedBp.masterSopSteps?.length ?? 0) >= 2, 'Parsed Gemini Markdown SOP steps');
    console.log('[SmokeTest] 8/11 Live Beat Sync & Gemini Markdown Importer OK');

    // 9. Web Gemini Bridge WebSocket + Step 1..N Coach Desk Full End-to-End Flow + Legacy Path Redirection
    const smokeConversationUrl = 'https://gemini.google.com/app/smoke-director-001';
    const valid1x1PngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

    const uiMessages: WsMessage[] = [];
    const uiRawMessages: string[] = [];
    const bridgeCommands: Array<Record<string, unknown>> = [];

    const uiWs = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const bridgeWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=gemini-bridge`);

    const openWs = (wsClient: WebSocket): Promise<void> =>
      new Promise((resolve, reject) => {
        if (wsClient.readyState === WebSocket.OPEN) {
          resolve();
          return;
        }
        const timer = setTimeout(() => reject(new Error('WebSocket connect timeout')), 5000);
        wsClient.once('open', () => {
          clearTimeout(timer);
          resolve();
        });
        wsClient.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

    uiWs.on('message', (data) => {
      const text = data.toString();
      uiRawMessages.push(text);
      try {
        uiMessages.push(JSON.parse(text) as WsMessage);
      } catch {
        // ignore non-json frames
      }
    });

    bridgeWs.on('message', (data) => {
      const text = data.toString();
      let cmd: Record<string, unknown>;
      try {
        cmd = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return;
      }
      const cmdType = typeof cmd.type === 'string' ? cmd.type : '';
      if (!cmdType || cmdType === 'connected') return;
      bridgeCommands.push(cmd);

      const requestId = typeof cmd.requestId === 'string' ? cmd.requestId : '';
      const stepNumber = typeof cmd.stepNumber === 'number' ? cmd.stepNumber : 1;

      if (cmdType === 'server:ping') {
        bridgeWs.send(
          JSON.stringify({
            type: 'bridge:pong',
            version: '1.0.0',
            geminiTabOpen: true,
            geminiLoggedIn: true,
          }),
        );
        return;
      }

      if (cmdType === 'server:open_gemini') {
        bridgeWs.send(
          JSON.stringify({
            type: 'bridge:open_gemini_done',
            requestId,
            ok: true,
            tabUrl: smokeConversationUrl,
          }),
        );
        return;
      }

      if (cmdType === 'server:open_flow') {
        bridgeWs.send(
          JSON.stringify({
            type: 'bridge:flow_done',
            requestId,
            ok: true,
            injected: true,
          }),
        );
        return;
      }

      if (cmdType === 'server:send_prompt') {
        const expectImage = cmd.expectImage === true;
        bridgeWs.send(
          JSON.stringify({
            type: 'bridge:stream_delta',
            requestId,
            projectId: cmd.projectId,
            episodeId: cmd.episodeId,
            stepNumber,
            markdownSoFar: expectImage
              ? '正在参考本地母版生成高清画面…'
              : `### Step ${stepNumber}：正在实时推演工业制片讲义…`,
            conversationUrl: smokeConversationUrl,
          }),
        );

        setTimeout(() => {
          if (bridgeWs.readyState !== WebSocket.OPEN) return;
          if (expectImage) {
            bridgeWs.send(
              JSON.stringify({
                type: 'bridge:turn_complete',
                requestId,
                markdown: '已生成高清工业定妆与关键帧资产并同步归档。',
                conversationUrl: smokeConversationUrl,
                imagesBase64: [{ mimeType: 'image/png', dataBase64: valid1x1PngBase64 }],
              }),
            );
            return;
          }

          if (stepNumber === 1) {
            const roadmapJson = JSON.stringify(
              {
                logline: '真假千金在深夜霓虹咖啡馆亮出手腕旧疤完成身份反转。',
                openingHook3s: '热拿铁倾倒在桌面，袖口滑落露出月牙烫伤疤。',
                coreConflict: '沈知意步步紧逼，沈明珠强装镇定试图掩盖袖口。',
                midpointReversal: '手腕旧疤在冷蓝霓虹下曝光，监控同步回传董事会。',
                endingCliffhanger: '手机震动亮起董事会紧急罢免通知。',
                directorNotes: '全程 180° 安全轴线，Kodak Vision3 500T 高反差冷暖光。',
                castDrafts: [
                  {
                    id: 'char_zhiyi',
                    name: '沈知意',
                    role: '回归真千金',
                    personalityAndArc: '冷静锋利，步步反制',
                    boneStructurePrompt:
                      '24-year-old East Asian woman, sharp jawline, almond eyes, low sleek ponytail',
                    wardrobeVariants: [
                      {
                        id: 'var_zhiyi_1',
                        name: '黑色风衣主造型',
                        wardrobePrompt: 'tailored black wool trench coat over charcoal turtleneck',
                      },
                    ],
                    heightCm: 170,
                    defaultVoice: 'zh-CN-XiaoxiaoNeural',
                  },
                  {
                    id: 'char_mingzhu',
                    name: '沈明珠',
                    role: '冒牌千金',
                    personalityAndArc: '表面骄矜，内心惶恐',
                    boneStructurePrompt:
                      '24-year-old East Asian woman, soft oval face, arched brows, pearl earrings',
                    wardrobeVariants: [
                      {
                        id: 'var_mingzhu_1',
                        name: '丝绸白裙造型',
                        wardrobePrompt: 'ivory silk blouse with subtle wrist scar hidden under cuff',
                      },
                    ],
                    heightCm: 166,
                    defaultVoice: 'zh-CN-YunxiNeural',
                  },
                ],
                locationDrafts: [
                  {
                    id: 'loc_cafe',
                    name: '街角霓虹咖啡馆卡座',
                    roomPreset: 'neon_cafe_booth',
                    lightingMood: '窗外冷青霓虹 + 桌面暖钨丝台灯',
                    compassNotes: '北侧落地雨窗，南侧安全机位区',
                    dramaticFunction: '封闭卡座压迫感',
                  },
                ],
                propDrafts: [
                  {
                    id: 'prop_coffee',
                    name: '倾倒的白瓷咖啡杯',
                    category: 'token',
                    anchorPrompt: 'overturned white porcelain latte cup spilling dark espresso foam',
                    storySignificance: '烫伤露出旧疤',
                  },
                ],
                beats: [
                  {
                    index: 1,
                    beatType: 'opening_hook',
                    sceneTitle: '咖啡馆对峙',
                    locationDraftId: 'loc_cafe',
                    characterDraftIds: ['char_zhiyi', 'char_mingzhu'],
                    speakerName: '沈知意',
                    narrativeText: '热咖啡撞翻，白瓷杯滚落桌沿。',
                    dialogue: '这杯咖啡，还是你亲手端稳比较好。',
                    subtextAndEmotion: '试探施压',
                    shotSize: 'WS',
                    focalLengthMm: 35,
                    cameraPreset: 'master',
                    interpolationMode: 'start_end',
                    durationSec: 4,
                    blockingSuggestion: '南侧安全机位建立全景',
                    soundAndFoley: '瓷杯碎裂与雨声',
                  },
                  {
                    index: 2,
                    beatType: 'turn',
                    sceneTitle: '咖啡馆对峙',
                    locationDraftId: 'loc_cafe',
                    characterDraftIds: ['char_zhiyi', 'char_mingzhu'],
                    speakerName: '沈明珠',
                    narrativeText: '沈明珠猛缩右手，丝绸袖口浸湿露出旧疤。',
                    dialogue: '别碰我的手！',
                    subtextAndEmotion: '慌乱破防',
                    shotSize: 'CU',
                    focalLengthMm: 85,
                    cameraPreset: 'ots_b',
                    interpolationMode: 'single',
                    durationSec: 4,
                    blockingSuggestion: '85mm 切至手腕特写',
                    soundAndFoley: '布料摩擦与呼吸急促',
                  },
                ],
                steps: [
                  {
                    stepNumber: 1,
                    stageGroup: '一、筹备与规格锁死',
                    title: '建立防丢工程目录与全片规格锁',
                    summary: '锁定 16:9 24fps 与 7 大中文规范目录',
                    acceptanceCriteria: ['01~07 中文目录建档完成', '画幅与胶片规格确认'],
                  },
                  {
                    stepNumber: 2,
                    stageGroup: '一、筹备与规格锁死',
                    title: '拍板故事核与黄金 3 秒钩子',
                    summary: '锁死翻杯露疤的开场动作钩子',
                    acceptanceCriteria: ['3 秒钩子可被摄影机直观拍到'],
                  },
                  {
                    stepNumber: 3,
                    stageGroup: '二、角色与方位母版库',
                    title: '生成主演面部骨相母版图',
                    summary: '锁定沈知意与沈明珠正脸骨相（含旧路径重定向校验）',
                    acceptanceCriteria: ['CHAR_*_Master.png 落盘'],
                    actions: [
                      {
                        id: 'smoke_act_char_master',
                        kind: 'gemini_image',
                        title: '生成「沈知意」骨相定妆母版图',
                        targetFileName: '01_Ingredients_Masters/CHAR_Zhiyi_Master.png',
                        targetRole: 'character_master',
                        targetEntityId: 'char_zhiyi',
                        promptOrCode:
                          'Studio character master portrait of Shen Zhiyi, 85mm prime, dark slate backdrop',
                      },
                    ],
                  },
                  {
                    stepNumber: 4,
                    stageGroup: '三、3D 舞台与分镜关键帧',
                    title: '挂载母版与 3D 草图生成首帧',
                    summary: '自动收集角色母版与 3D 草图生成同构首帧（含旧路径重定向校验）',
                    acceptanceCriteria: ['KF_Shot01_A.png 落盘并同步分镜台'],
                    actions: [
                      {
                        id: 'smoke_act_kf_a',
                        kind: 'gemini_image',
                        title: '生成 Shot01 起幅首帧 (Frame A)',
                        targetFileName: '02_Keyframes_Relit/KF_Shot01_A.png',
                        targetRole: 'shot_keyframe_a',
                        targetEntityId: 'shot_01',
                        promptOrCode:
                          'Cinematic frame A for Shot01 corner cafe confrontation, 35mm master shot',
                      },
                    ],
                  },
                ],
              },
              null,
              2,
            );

            bridgeWs.send(
              JSON.stringify({
                type: 'bridge:turn_complete',
                requestId,
                conversationUrl: smokeConversationUrl,
                markdown: [
                  '全片规格已锁定为 `16:9` · `24fps` · `Kodak Vision3 500T`。',
                  '',
                  '| 目录名 | 用途 | 命名规范 |',
                  '| :--- | :--- | :--- |',
                  `| \`${STUDIO_DIRS.mastersCharacters}\` | 角色与方位母版 | \`CHAR_Zhiyi_Master.png\` |`,
                  `| \`${STUDIO_DIRS.keyframes}\` | 同构首尾关键帧 | \`KF_Shot01_A.png\` |`,
                  '',
                  '### Step 1：建立本地防丢工程目录与全片规格锁',
                  '本轮只讲解 Step 1：确认本地 7 大全中文规范目录创建完成。',
                  '',
                  '```stagecut-roadmap',
                  roadmapJson,
                  '```',
                ].join('\n'),
              }),
            );
            return;
          }

          bridgeWs.send(
            JSON.stringify({
              type: 'bridge:turn_complete',
              requestId,
              conversationUrl: smokeConversationUrl,
              markdown: [
                `### Step ${stepNumber}：导演指导已更新`,
                '',
                '| 检查维度 | 工业标准 |',
                '| :--- | :--- |',
                '| 安全轴线 | 锁定南侧 180° 半区 |',
                '',
                '```stagecut-actions',
                '[]',
                '```',
              ].join('\n'),
            }),
          );
        }, 25);
      }
    });

    try {
      await Promise.all([openWs(uiWs), openWs(bridgeWs)]);
      await sleep(60);

      // Register simulated Chrome MV3 extension via bridge:hello
      bridgeWs.send(
        JSON.stringify({
          type: 'bridge:hello',
          version: '1.0.0',
          geminiTabOpen: true,
          geminiLoggedIn: true,
          activeConversationUrl: smokeConversationUrl,
        }),
      );
      await sleep(80);

      const bridgeStatus = await jsonFetch<GeminiBridgeStatus>('/api/gemini-bridge/status');
      assert.equal(bridgeStatus.connected, true, 'Gemini bridge reported connected: true');
      assert.equal(bridgeStatus.geminiLoggedIn, true, 'Gemini bridge reported geminiLoggedIn: true');

      // Initialize Coach Session over simulated Gemini Web bridge
      const coachSession = await jsonFetch<GeminiCoachSession>(
        `/api/projects/${smokeProjectId}/coach/init`,
        {
          method: 'POST',
          body: JSON.stringify({
            episodeId: 'ep01',
            rawPremise: '真假千金在深夜咖啡馆摊牌，打翻热咖啡露出手腕旧疤',
            filmStockPrompt: 'Kodak Vision3 500T 胶片颗粒质感',
            shotCount: 4,
            preferGeminiWeb: true,
          }),
        },
      );

      const expectedStudioSubdirs = [
        STUDIO_DIRS.scripts,
        STUDIO_DIRS.masters,
        STUDIO_DIRS.mastersCharacters,
        STUDIO_DIRS.mastersLocations,
        STUDIO_DIRS.mastersProps,
        STUDIO_DIRS.mastersUploads,
        STUDIO_DIRS.blockouts,
        STUDIO_DIRS.keyframes,
        STUDIO_DIRS.videos,
        STUDIO_DIRS.audio,
        STUDIO_DIRS.exports,
        STUDIO_DIRS.system,
      ];
      for (const dirRel of expectedStudioSubdirs) {
        const dirStat = await fs.stat(path.join(smokeProjectDir, ...dirRel.split('/')));
        assert.equal(dirStat.isDirectory(), true, `Chinese studio directory created: ${dirRel}`);
      }

      const guideMdStat = await fs.stat(
        path.join(smokeProjectDir, STUDIO_DIRS.scripts, 'ep01_导演总讲义.md'),
      );
      assert.ok(guideMdStat.size > 100, '01_剧本与导演讲义/ep01_导演总讲义.md written');

      assert.equal(coachSession.sourceMode, 'gemini_web', 'Coach sourceMode === gemini_web');
      assert.equal(coachSession.activeStepNumber, 1, 'Coach activeStepNumber === 1');
      assert.ok(coachSession.steps.length >= 4, 'Coach steps.length >= 4');
      assert.equal(
        coachSession.conversationUrl,
        smokeConversationUrl,
        'conversationUrl persisted on coach session',
      );

      // Multi-turn ask & next-step carry same conversationUrl and unlock Step 2
      const cmdCountBeforeAsk = bridgeCommands.filter((c) => c.type === 'server:send_prompt').length;
      const askedSession = await jsonFetch<GeminiCoachSession>(
        `/api/projects/${smokeProjectId}/coach/ask`,
        {
          method: 'POST',
          body: JSON.stringify({
            episodeId: 'ep01',
            stepNumber: 1,
            question: '请确认 16:9 像素锁与冷暖霓虹对比要求',
          }),
        },
      );
      assert.equal(askedSession.conversationUrl, smokeConversationUrl);

      const nextStepSession = await jsonFetch<GeminiCoachSession>(
        `/api/projects/${smokeProjectId}/coach/next-step`,
        {
          method: 'POST',
          body: JSON.stringify({
            episodeId: 'ep01',
            currentStepNumber: 1,
            userNote: 'Step 1 确认完毕',
          }),
        },
      );
      assert.equal(nextStepSession.activeStepNumber, 2, 'Unlocked Step 2 via next-step');
      assert.equal(nextStepSession.steps[0]?.status, 'completed', 'Step 1 marked completed');
      assert.equal(nextStepSession.steps[1]?.status, 'active', 'Step 2 marked active');

      const multiTurnPromptCmds = bridgeCommands
        .filter((c) => c.type === 'server:send_prompt')
        .slice(cmdCountBeforeAsk);
      assert.equal(multiTurnPromptCmds.length, 2, 'Sent 2 follow-up prompts for ask & next-step');
      for (const cmd of multiTurnPromptCmds) {
        assert.equal(
          cmd.conversationUrl,
          smokeConversationUrl,
          'Multi-turn ask/next-step carried persistent conversationUrl',
        );
      }

      // Save a 3D blockout PNG -> verify stored in 03_3D机位构图草图/
      const blockoutRes = await jsonFetch<{ relativePath: string; mediaUrl: string }>(
        `/api/projects/${smokeProjectId}/blockout`,
        {
          method: 'POST',
          body: JSON.stringify({
            episodeId: 'ep01',
            shotId: 'shot_01',
            slot: 'A',
            dataUrl: `data:image/png;base64,${valid1x1PngBase64}`,
          }),
        },
      );
      assert.ok(
        blockoutRes.relativePath.includes(`${STUDIO_DIRS.blockouts}/`),
        `Saved 3D blockout PNG under ${STUDIO_DIRS.blockouts}/ (got ${blockoutRes.relativePath})`,
      );

      // Execute character master image (simulated model gave legacy 01_Ingredients_Masters/...) -> must redirect to 02_角色与场景母版/演员角色/
      const execCharRes = await jsonFetch<{
        session: GeminiCoachSession;
        savedRelativePath: string;
        mediaUrl?: string;
      }>(`/api/projects/${smokeProjectId}/coach/execute-image`, {
        method: 'POST',
        body: JSON.stringify({
          episodeId: 'ep01',
          stepNumber: 3,
          actionId: 'smoke_act_char_master',
        }),
      });
      assert.ok(
        execCharRes.savedRelativePath.startsWith(`${STUDIO_DIRS.mastersCharacters}/`),
        `Legacy 01_Ingredients_Masters redirected to ${STUDIO_DIRS.mastersCharacters}/ (got ${execCharRes.savedRelativePath})`,
      );
      const charPngStat = await fs.stat(
        path.join(smokeProjectDir, ...execCharRes.savedRelativePath.split('/')),
      );
      assert.ok(charPngStat.size > 0, 'Character master PNG written to disk');

      const bibleAfterChar = await jsonFetch<SeriesBible>(
        `/api/projects/${smokeProjectId}/bible`,
      );
      assert.equal(
        bibleAfterChar.characters[0]?.masterImage,
        execCharRes.savedRelativePath,
        'bible.json auto-mounted generated character masterImage',
      );

      // Execute shot keyframe A -> auto-gathers local master refs & mounts storyboard.json
      const cmdCountBeforeKf = bridgeCommands.filter((c) => c.type === 'server:send_prompt').length;
      const execKfRes = await jsonFetch<{
        session: GeminiCoachSession;
        savedRelativePath: string;
      }>(`/api/projects/${smokeProjectId}/coach/execute-image`, {
        method: 'POST',
        body: JSON.stringify({
          episodeId: 'ep01',
          stepNumber: 4,
          actionId: 'smoke_act_kf_a',
        }),
      });
      assert.ok(
        execKfRes.savedRelativePath.startsWith(`${STUDIO_DIRS.keyframes}/`),
        `Legacy 02_Keyframes_Relit redirected to ${STUDIO_DIRS.keyframes}/ (got ${execKfRes.savedRelativePath})`,
      );
      const kfCmd = bridgeCommands
        .filter((c) => c.type === 'server:send_prompt')
        .slice(cmdCountBeforeKf)[0];
      assert.ok(
        Array.isArray(kfCmd?.attachments) && kfCmd.attachments.length >= 1,
        'Auto-collected local master image into attachments for keyframe generation',
      );

      // Also verify attaching explicit 3D blockout PNG works cleanly
      const execKfWithBlockoutRes = await jsonFetch<{
        session: GeminiCoachSession;
        savedRelativePath: string;
      }>(`/api/projects/${smokeProjectId}/coach/execute-image`, {
        method: 'POST',
        body: JSON.stringify({
          episodeId: 'ep01',
          stepNumber: 4,
          actionId: 'smoke_act_kf_a',
          referencePaths: [execCharRes.savedRelativePath, blockoutRes.relativePath],
        }),
      });
      assert.ok(
        execKfWithBlockoutRes.savedRelativePath.startsWith(`${STUDIO_DIRS.keyframes}/`),
        `Explicit blockout keyframe saved under ${STUDIO_DIRS.keyframes}/`,
      );
      const blockoutCmd = bridgeCommands
        .filter((c) => c.type === 'server:send_prompt')
        .slice(cmdCountBeforeKf)[1];
      assert.ok(
        Array.isArray(blockoutCmd?.attachments) &&
          blockoutCmd.attachments.some(
            (a) =>
              typeof a === 'object' &&
              a !== null &&
              typeof (a as { fileName?: unknown }).fileName === 'string' &&
              (a as { fileName: string }).fileName.endsWith('.png'),
          ),
        'Attached 3D blockout PNG forwarded cleanly to extension',
      );

      const kfPngStat = await fs.stat(
        path.join(smokeProjectDir, ...execKfWithBlockoutRes.savedRelativePath.split('/')),
      );
      assert.ok(kfPngStat.size > 0, 'Keyframe PNG written to disk');

      // Confirm legacy English folders were NEVER created at project root
      for (const legacyDir of ['01_Ingredients_Masters', '02_Keyframes_Relit']) {
        const exists = await fs
          .stat(path.join(smokeProjectDir, legacyDir))
          .then(() => true)
          .catch(() => false);
        assert.equal(exists, false, `Legacy directory ${legacyDir} must not be created`);
      }

      const sbAfterKf = await jsonFetch<Storyboard>(
        `/api/projects/${smokeProjectId}/episodes/ep01/storyboard`,
      );
      const shot1AfterKf = sbAfterKf.shots.find((s) => s.id === 'shot_01');
      assert.ok(
        shot1AfterKf &&
          shot1AfterKf.keyframeACandidates.some(
            (c) => c.path === execKfWithBlockoutRes.savedRelativePath,
          ),
        'storyboard.json auto-mounted generated keyframe candidate',
      );

      // Verify manual reply importer & open-flow endpoints both return 200
      const manualImportRes = await jsonFetch<GeminiCoachSession>(
        `/api/projects/${smokeProjectId}/coach/import-step-reply`,
        {
          method: 'POST',
          body: JSON.stringify({
            episodeId: 'ep01',
            stepNumber: 2,
            rawMarkdown: '### Step 2 手动导入校验\n\n确认 3 秒钩子画面张力达标。',
          }),
        },
      );
      assert.equal(manualImportRes.activeStepNumber, 2, 'import-step-reply succeeded');

      const openFlowRes = await jsonFetch<{
        ok: boolean;
        openedViaBridge: boolean;
        message?: string;
      }>('/api/gemini-bridge/open-flow', {
        method: 'POST',
        body: JSON.stringify({
          projectId: smokeProjectId,
          episodeId: 'ep01',
          shotId: 'shot_01',
          prompt: '35mm master shot corner cafe confrontation',
        }),
      });
      assert.equal(openFlowRes.ok, true, 'open-flow returned 200 ok');
      assert.equal(openFlowRes.openedViaBridge, true, 'open-flow routed through bridge');

      await sleep(80);

      // Verify UI WebSocket isolation & real-time events
      const uiReceivedTypes = new Set(uiMessages.map((m) => m.type));
      for (const expectedEvent of [
        'gemini:bridge_status',
        'gemini:stream_chunk',
        'coach:updated',
        'bible:updated',
        'storyboard:updated',
      ] as const) {
        assert.ok(
          uiReceivedTypes.has(expectedEvent),
          `UI WebSocket received real-time event "${expectedEvent}"`,
        );
      }

      const leakedBridgeInternals = uiRawMessages.filter(
        (raw) =>
          raw.includes('"server:send_prompt"') ||
          raw.includes('"server:open_flow"') ||
          raw.includes('"server:open_gemini"') ||
          raw.includes('"server:ping"') ||
          raw.includes('"role":"gemini-bridge"'),
      );
      assert.equal(
        leakedBridgeInternals.length,
        0,
        'UI WebSocket must NOT receive bridge-internal server commands or bridge welcome',
      );
    } finally {
      uiWs.terminate();
      bridgeWs.terminate();
      await sleep(50);
    }

    const delRes = await jsonFetch<{ ok: boolean; deletedId: string }>(
      `/api/projects/${smokeProjectId}`,
      { method: 'DELETE' },
    );
    assert.equal(delRes.ok, true, 'Deleted ephemeral smoke project via API');
    console.log(
      '[SmokeTest] 9/11 Web Gemini Bridge + Coach Desk E2E (01~07 + 99 Dirs, Legacy Redirect, Blockouts, Sync & Cleanup) OK',
    );

    // 10. Chinese Drama Directory Standard & Strict Topology Integrity Check
    const cnTitle = '豪门真假千金·街角咖啡馆';
    const cnProj = await jsonFetch<ProjectMeta>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        title: cnTitle,
        aspectRatio: '9:16',
      }),
    });
    assert.equal(cnProj.id, cnTitle, 'Auto-slugged project.id preserves Chinese title');

    const cnProjDir = projectStore.getProjectDir(cnProj.id);
    const cnProjStat = await fs.stat(cnProjDir);
    assert.equal(cnProjStat.isDirectory(), true, 'Chinese project directory exists on disk');

    const expectedTopDirs = [
      STUDIO_DIRS.scripts,
      STUDIO_DIRS.masters,
      STUDIO_DIRS.blockouts,
      STUDIO_DIRS.keyframes,
      STUDIO_DIRS.videos,
      STUDIO_DIRS.audio,
      STUDIO_DIRS.exports,
      STUDIO_DIRS.system,
    ].sort();

    const assertStrictCnTopology = async (targetDir: string, phaseLabel: string): Promise<void> => {
      const topEntries = await fs.readdir(targetDir, { withFileTypes: true });
      const topFiles = topEntries.filter((e) => !e.isDirectory()).map((e) => e.name);
      assert.equal(
        topFiles.length,
        0,
        `${phaseLabel}: Chinese project root must have 0 loose files (found: ${topFiles.join(', ')})`,
      );

      const topDirs = topEntries
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
      assert.deepEqual(
        topDirs,
        expectedTopDirs,
        `${phaseLabel}: Chinese project root must contain ONLY the 8 canonical Chinese directories`,
      );

      const mastersEntries = await fs.readdir(path.join(targetDir, STUDIO_DIRS.masters), {
        withFileTypes: true,
      });
      const mastersFiles = mastersEntries.filter((e) => !e.isDirectory()).map((e) => e.name);
      assert.equal(mastersFiles.length, 0, `${phaseLabel}: 02_角色与场景母版 must have 0 loose files`);
      const mastersSubdirs = mastersEntries
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
      assert.deepEqual(
        mastersSubdirs,
        ['关键道具', '参考素材', '拍摄场地', '演员角色'],
        `${phaseLabel}: 02_角色与场景母版 must contain ONLY the 4 Chinese subdirectories`,
      );
    };

    await assertStrictCnTopology(cnProjDir, 'Initial createProject');

    const cnCoach = await jsonFetch<GeminiCoachSession>(
      `/api/projects/${encodeURIComponent(cnProj.id)}/coach/init`,
      {
        method: 'POST',
        body: JSON.stringify({
          episodeId: 'ep01',
          rawPremise: '豪门真假千金在深夜街角咖啡馆摊牌，假千金打翻热咖啡露出手腕旧疤',
          filmStockPrompt: 'Kodak Vision3 500T 胶片颗粒质感',
          shotCount: 4,
          preferGeminiWeb: false,
        }),
      },
    );
    assert.equal(cnCoach.projectId, cnProj.id);
    assert.equal(cnCoach.sourceMode, 'offline_guide');

    await assertStrictCnTopology(cnProjDir, 'After POST /coach/init');

    // Write a Chinese-named PNG asset inside Chinese subdirectory and verify encoded /media GET 200 OK
    const cnRelPng = `${STUDIO_DIRS.mastersCharacters}/定妆测试_沈知意.png`;
    const cnAbsPng = path.join(cnProjDir, ...cnRelPng.split('/'));
    await fs.writeFile(cnAbsPng, Buffer.from(valid1x1PngBase64, 'base64'));
    const encodedMediaUrl = projectStore.encodeMediaUrl(cnProj.id, cnRelPng);
    assert.ok(
      encodedMediaUrl.startsWith(`/media/${encodeURIComponent(cnProj.id)}/`),
      'encodeMediaUrl URI-encodes Chinese project & path segments',
    );
    const cnMediaRes = await fetch(`${baseUrl}${encodedMediaUrl}`);
    assert.equal(
      cnMediaRes.status,
      200,
      `HTTP GET ${encodedMediaUrl} must return 200 OK for Chinese project & directory`,
    );
    const cnMediaBuf = await cnMediaRes.arrayBuffer();
    assert.ok(cnMediaBuf.byteLength > 0, 'Returned Chinese-path PNG body is non-empty');

    // Verify path traversal guard blocks `/media/../package.json` (raw wire, %2e%2e, and %2f slash variants)
    const rawTraversalStatus = await rawHttpGetStatus(port, '/media/../package.json');
    assert.equal(rawTraversalStatus, 403, 'Raw /media/../package.json must return 403 Forbidden');

    const rawEncodedDotStatus = await rawHttpGetStatus(port, '/media/%2e%2e/package.json');
    assert.equal(
      rawEncodedDotStatus,
      403,
      'Raw /media/%2e%2e/package.json must return 403 Forbidden',
    );

    const encodedSlashTraversalRes = await fetch(`${baseUrl}/media/..%2fpackage.json`);
    assert.equal(
      encodedSlashTraversalRes.status,
      403,
      'Encoded /media/..%2fpackage.json traversal must return 403 Forbidden',
    );

    console.log(
      '[SmokeTest] 10/11 Chinese Project Directory Standard (01~07 + 99, Zero Root Files, Encoded /media 200 & Traversal 403) OK',
    );

    // 11. Explicit One-Click Google Drive Sync, Bidirectional Colab Pull & Open Folder Check
    const driveStatusInitial = await jsonFetch<GoogleDriveSyncStatus>(
      `/api/projects/${encodeURIComponent(cnProj.id)}/gdrive/status`,
    );
    assert.equal(driveStatusInitial.available, true, 'Isolated Google Drive root is available');
    assert.equal(driveStatusInitial.existsOnDrive, false, 'Project does not exist on Drive before sync');
    assert.equal(
      path.resolve(driveStatusInitial.projectTargetDir),
      path.resolve(path.join(isolatedGdriveRoot, cnTitle)),
      'projectTargetDir matches path.join(isolatedGdriveRoot, cnTitle)',
    );

    // First explicit sync -> push >= 4 files, pull 0, verify strict 8 dirs + 定妆测试_沈知意.png
    const firstSyncRes = await jsonFetch<GoogleDriveSyncResult>(
      `/api/projects/${encodeURIComponent(cnProj.id)}/gdrive/sync`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(firstSyncRes.ok, true, 'First Google Drive sync ok === true');
    assert.ok(firstSyncRes.pushedCount >= 4, `First sync pushedCount >= 4 (got ${firstSyncRes.pushedCount})`);
    assert.equal(firstSyncRes.pulledCount, 0, 'First sync pulledCount === 0');

    await assertStrictCnTopology(driveStatusInitial.projectTargetDir, 'Synced Google Drive target');
    const syncedCharPngStat = await fs.stat(
      path.join(driveStatusInitial.projectTargetDir, ...cnRelPng.split('/')),
    );
    assert.ok(syncedCharPngStat.size > 0, 'Synced 定妆测试_沈知意.png exists inside target GDrive folder');

    // Immediate second sync -> incremental skip (0 pushed, 0 pulled)
    const secondSyncRes = await jsonFetch<GoogleDriveSyncResult>(
      `/api/projects/${encodeURIComponent(cnProj.id)}/gdrive/sync`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(secondSyncRes.ok, true, 'Second Google Drive sync ok === true');
    assert.equal(secondSyncRes.pushedCount, 0, 'Immediate repeat sync pushedCount === 0');
    assert.equal(secondSyncRes.pulledCount, 0, 'Immediate repeat sync pulledCount === 0');

    // Simulate Colab writing a new PNG into target GDrive 04_同构首尾关键帧/colab_relit_frame.png
    const colabRelPath = `${STUDIO_DIRS.keyframes}/colab_relit_frame.png`;
    const colabRemoteAbs = path.join(
      driveStatusInitial.projectTargetDir,
      STUDIO_DIRS.keyframes,
      'colab_relit_frame.png',
    );
    await fs.writeFile(colabRemoteAbs, Buffer.from(valid1x1PngBase64, 'base64'));

    const pullSyncRes = await jsonFetch<GoogleDriveSyncResult>(
      `/api/projects/${encodeURIComponent(cnProj.id)}/gdrive/sync`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(pullSyncRes.ok, true, 'Colab bidirectional pull sync ok === true');
    assert.equal(pullSyncRes.pulledCount, 1, 'Colab new PNG triggers pulledCount === 1');

    const localPulledAbs = path.join(cnProjDir, ...colabRelPath.split('/'));
    const localPulledStat = await fs.stat(localPulledAbs);
    assert.ok(localPulledStat.size > 0, 'Pulled Colab PNG exists under local 04_同构首尾关键帧/');

    const pulledMediaUrl = projectStore.encodeMediaUrl(cnProj.id, colabRelPath);
    const pulledMediaRes = await fetch(`${baseUrl}${pulledMediaUrl}`);
    assert.equal(
      pulledMediaRes.status,
      200,
      `HTTP GET ${pulledMediaUrl} must return 200 OK after Colab pull`,
    );
    const pulledMediaBuf = await pulledMediaRes.arrayBuffer();
    assert.ok(pulledMediaBuf.byteLength > 0, 'Pulled Colab PNG HTTP body is non-empty');

    // Open Google Drive folder endpoint with STAGECUT_SUPPRESS_EXPLORER=1
    const openFolderRes = await jsonFetch<{
      ok: boolean;
      targetDir: string;
      suppressed?: boolean;
    }>(`/api/projects/${encodeURIComponent(cnProj.id)}/gdrive/open-folder`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(openFolderRes.ok, true, 'POST /gdrive/open-folder returns ok: true');
    assert.equal(openFolderRes.suppressed, true, 'POST /gdrive/open-folder honors STAGECUT_SUPPRESS_EXPLORER=1');
    assert.equal(
      path.resolve(openFolderRes.targetDir),
      path.resolve(driveStatusInitial.projectTargetDir),
      'open-folder targetDir matches projectTargetDir',
    );

    // Verify un-overridden default local workspace points to repo projects/ & default Drive root points to AI影视制片工坊
    const currentSettings = await jsonFetch<LocalComputeSettings>('/api/settings');
    assert.equal(
      path.resolve(currentSettings.projectsRootDir ?? ''),
      path.resolve(isolatedRoot),
      'Active isolated settings.projectsRootDir points to isolatedRoot',
    );
    assert.equal(
      path.resolve(currentSettings.googleDriveSyncDir ?? ''),
      path.resolve(isolatedGdriveRoot),
      'Active isolated settings.googleDriveSyncDir points to isolatedGdriveRoot',
    );

    const savedProjectsEnv = process.env.STAGECUT_PROJECTS_ROOT;
    const savedGdriveEnv = process.env.STAGECUT_GDRIVE_SYNC_ROOT;
    try {
      delete process.env.STAGECUT_PROJECTS_ROOT;
      delete process.env.STAGECUT_GDRIVE_SYNC_ROOT;

      const defaultLocalProjects = projectStore.getDefaultProjectsRoot();
      assert.equal(
        path.resolve(defaultLocalProjects),
        path.resolve(path.join(projectStore.REPO_ROOT, 'projects')),
        'Default local workspace root must point to repo projects/',
      );

      const defaultDriveRoot = projectStore.getDefaultGoogleDriveSyncRoot();
      assert.ok(
        defaultDriveRoot.endsWith(STUDIO_DIRS.rootFolderName),
        `Default Google Drive sync root ends with ${STUDIO_DIRS.rootFolderName}`,
      );
      assert.notEqual(
        path.resolve(defaultLocalProjects),
        path.resolve(defaultDriveRoot),
        'Default local workspace and Google Drive sync root are distinct',
      );

      const defaultSettingsPreview = normalizeSettings(
        null,
        projectStore.getDefaultDownloadsDir(),
        projectStore.getDefaultJianyingDraftRoot(),
        defaultLocalProjects,
        defaultDriveRoot,
      );
      assert.equal(
        path.resolve(defaultSettingsPreview.projectsRootDir ?? ''),
        path.resolve(path.join(projectStore.REPO_ROOT, 'projects')),
        'Default normalized settings.projectsRootDir points to repo projects/',
      );
    } finally {
      if (savedProjectsEnv !== undefined) {
        process.env.STAGECUT_PROJECTS_ROOT = savedProjectsEnv;
      }
      if (savedGdriveEnv !== undefined) {
        process.env.STAGECUT_GDRIVE_SYNC_ROOT = savedGdriveEnv;
      }
    }

    const delCnRes = await jsonFetch<{ ok: boolean; deletedId: string }>(
      `/api/projects/${encodeURIComponent(cnProj.id)}`,
      { method: 'DELETE' },
    );
    assert.equal(delCnRes.ok, true, 'Deleted Chinese project via API');

    const remainingDirsAfterDelete = (
      await fs.readdir(isolatedRoot, { withFileTypes: true })
    ).filter((e) => e.isDirectory());
    assert.equal(
      remainingDirsAfterDelete.length,
      0,
      'Isolated root must have zero leftover project directories after API DELETEs',
    );

    console.log(
      '[SmokeTest] 11/11 Explicit Google Drive Sync, Incremental Skip, Colab Pull & Open Folder OK',
    );
  } finally {
    // Shut down server & file watchers cleanly
    for (const client of ctx.wss.clients) {
      client.terminate();
    }
    ctx.wss.close();
    ctx.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => ctx.httpServer.close(() => resolve()));
    await sleep(500);

    // Ensure zero leftover temporary directories or settings mutations
    await fs.rm(tempWatchDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(isolatedRoot, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(isolatedGdriveRoot, { recursive: true, force: true }).catch(() => undefined);

    if (origSettingsRaw === null) {
      await fs.rm(projectStore.SETTINGS_FILE, { force: true }).catch(() => undefined);
      await fs.rmdir(projectStore.CONFIG_ROOT).catch(() => undefined);
    } else {
      await fs.writeFile(projectStore.SETTINGS_FILE, origSettingsRaw, 'utf8');
    }
  }

  console.log('[SmokeTest] ALL 11 END-TO-END CHECKS PASSED CLEANLY!');
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error('[SmokeTest] FAILED:', err);
  process.exit(1);
});
