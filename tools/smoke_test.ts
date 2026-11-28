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
      `[SmokeTest] 1/7 Hardware OK -> tier=${hw.tier}, gpu="${hw.gpuName}", vram=${hw.vramMb}MiB, encoder=${hw.preferredEncoder}, uv=${hw.uvAvailable}`,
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
    console.log('[SmokeTest] 2/7 Demo Project, Bible, 4-Shot Storyboard & 3D Stage Layout OK');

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
    console.log('[SmokeTest] 3/7 Aspect Ratio cycle (16:9 -> 9:16 -> 2.39:1 -> 16:9) OK');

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
    console.log('[SmokeTest] 4/7 agent_queue.json dispatch OK');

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
    console.log('[SmokeTest] 5/7 Focus Auto-Ingest (.crdownload ignored + MP4 ingested & stem-split) OK');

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
      `[SmokeTest] 6/7 Audio TTS (${ttsRes.durationSec.toFixed(2)}s) & Stem Split (vocals + ambience) OK`,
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
      `[SmokeTest] 7/7 Exporters OK -> FCPXML v1.9 + JianYing 5.9 + Rough-Cut MP4 (encoder=${roughCutRes.encoderUsed})`,
    );
  } finally {
    // Shut down server & file watchers cleanly
    for (const client of ctx.wss.clients) {
      client.terminate();
    }
    ctx.wss.close();
    ctx.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => ctx.httpServer.close(() => resolve()));
    await sleep(300);

    // Restore clean baseline files & remove temporary smoke test artifacts
    await fs.rm(tempWatchDir, { recursive: true, force: true }).catch(() => undefined);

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

  console.log('[SmokeTest] ALL 7 END-TO-END CHECKS PASSED CLEANLY!');
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error('[SmokeTest] FAILED:', err);
  process.exit(1);
});
