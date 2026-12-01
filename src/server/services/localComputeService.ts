import fs from 'node:fs/promises';
import path from 'node:path';
import { STUDIO_DIRS } from '../../shared/presets';
import {
  ASPECT_SPECS,
  type HardwareProfile,
  type MediaCandidate,
  type ShotAudioTracks,
  type ShotItem,
  type VoiceCloneEngine,
} from '../../shared/types';
import {
  buildSingleCueSrt,
  createPcmWavBuffer,
  probeMediaInfo,
  synthesizeDialogueTts,
  type WsBroadcastFn,
} from './audioService';
import * as projectStore from './projectStore';

const HEALTH_TIMEOUT_MS = 2_500;

function normalizeBaseUrl(rawUrl: string, fallback: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return fallback;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export interface LocalConnectionTestResult {
  ok: boolean;
  service: 'comfyui' | 'voice-clone';
  engine?: VoiceCloneEngine;
  url: string;
  latencyMs: number;
  message: string;
  details?: Record<string, unknown>;
}

export async function testComfyUiConnection(url: string): Promise<LocalConnectionTestResult> {
  const baseUrl = normalizeBaseUrl(url, 'http://127.0.0.1:8188');
  const startedAt = Date.now();

  try {
    const res = await fetch(`${baseUrl}/system_stats`, {
      method: 'GET',
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - startedAt;

    if (!res.ok) {
      return {
        ok: false,
        service: 'comfyui',
        url: baseUrl,
        latencyMs,
        message: `ComfyUI responded with HTTP ${res.status}`,
      };
    }

    const json: unknown = await res.json().catch(() => null);
    const details = isRecord(json) ? json : undefined;
    let deviceSummary = '';
    if (details && Array.isArray(details.devices) && isRecord(details.devices[0])) {
      const dev0 = details.devices[0];
      if (typeof dev0.name === 'string') {
        deviceSummary = ` (${dev0.name})`;
      }
    }

    return {
      ok: true,
      service: 'comfyui',
      url: baseUrl,
      latencyMs,
      message: `ComfyUI online${deviceSummary} · ${latencyMs}ms`,
      details,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const reason = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      service: 'comfyui',
      url: baseUrl,
      latencyMs,
      message: `ComfyUI unreachable at ${baseUrl} (${reason})`,
    };
  }
}

export async function testVoiceCloneConnection(
  url: string,
  engine: VoiceCloneEngine,
): Promise<LocalConnectionTestResult> {
  const baseUrl = normalizeBaseUrl(url, 'http://127.0.0.1:9880');
  const probePaths =
    engine === 'cosyvoice'
      ? ['/docs', '/openapi.json', '/']
      : ['/docs', '/openapi.json', '/'];

  const startedAt = Date.now();
  let lastError = 'Connection refused';

  for (const probePath of probePaths) {
    try {
      const res = await fetch(`${baseUrl}${probePath}`, {
        method: 'GET',
        signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      });
      const latencyMs = Date.now() - startedAt;
      // FastAPI / Gradio voice servers frequently return 200 on /docs or 404/405 JSON on /
      if (res.status < 500) {
        return {
          ok: true,
          service: 'voice-clone',
          engine,
          url: baseUrl,
          latencyMs,
          message: `${engine === 'cosyvoice' ? 'CosyVoice' : 'GPT-SoVITS'} endpoint reachable · ${latencyMs}ms`,
          details: { status: res.status, probePath },
        };
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ok: false,
    service: 'voice-clone',
    engine,
    url: baseUrl,
    latencyMs: Date.now() - startedAt,
    message: `${engine === 'cosyvoice' ? 'CosyVoice' : 'GPT-SoVITS'} offline at ${baseUrl} (${lastError})`,
  };
}

async function discoverComfyCheckpoint(baseUrl: string): Promise<string> {
  try {
    const res = await fetch(`${baseUrl}/object_info/CheckpointLoaderSimple`, {
      method: 'GET',
      signal: AbortSignal.timeout(3_500),
    });
    if (!res.ok) return 'v1-5-pruned-emaonly.safetensors';
    const json: unknown = await res.json();
    if (!isRecord(json) || !isRecord(json.CheckpointLoaderSimple)) {
      return 'v1-5-pruned-emaonly.safetensors';
    }
    const loader = json.CheckpointLoaderSimple;
    const input = isRecord(loader.input) ? loader.input : {};
    const required = isRecord(input.required) ? input.required : {};
    const ckptTuple = required.ckpt_name;
    if (Array.isArray(ckptTuple) && Array.isArray(ckptTuple[0]) && typeof ckptTuple[0][0] === 'string') {
      return ckptTuple[0][0];
    }
  } catch {
    // Fallback default name
  }
  return 'v1-5-pruned-emaonly.safetensors';
}

function buildComfyTxt2ImgWorkflow(params: {
  checkpointName: string;
  positivePrompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  seed: number;
  steps: number;
  filenamePrefix: string;
}): Record<string, unknown> {
  // Align dimensions to multiples of 8 for SDXL/Flux latent compatibility
  const alignedW = Math.max(512, Math.round(params.width / 8) * 8);
  const alignedH = Math.max(512, Math.round(params.height / 8) * 8);

  return {
    '3': {
      inputs: {
        seed: params.seed,
        steps: params.steps,
        cfg: 7,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: 1,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
      },
      class_type: 'KSampler',
    },
    '4': {
      inputs: {
        ckpt_name: params.checkpointName,
      },
      class_type: 'CheckpointLoaderSimple',
    },
    '5': {
      inputs: {
        width: alignedW,
        height: alignedH,
        batch_size: 1,
      },
      class_type: 'EmptyLatentImage',
    },
    '6': {
      inputs: {
        text: params.positivePrompt,
        clip: ['4', 1],
      },
      class_type: 'CLIPTextEncode',
    },
    '7': {
      inputs: {
        text: params.negativePrompt,
        clip: ['4', 1],
      },
      class_type: 'CLIPTextEncode',
    },
    '8': {
      inputs: {
        samples: ['3', 0],
        vae: ['4', 2],
      },
      class_type: 'VAEDecode',
    },
    '9': {
      inputs: {
        filename_prefix: params.filenamePrefix,
        images: ['8', 0],
      },
      class_type: 'SaveImage',
    },
  };
}

export interface GenerateViaComfyUiParams {
  projectId: string;
  episodeId: string;
  shotId: string;
  slot?: 'A' | 'B';
  prompt?: string;
  negativePrompt?: string;
  comfyuiUrl?: string;
  checkpointName?: string;
  seed?: number;
  steps?: number;
  broadcastWs?: WsBroadcastFn;
}

export interface GenerateViaComfyUiResult {
  ok: true;
  projectId: string;
  episodeId: string;
  shotId: string;
  slot: 'A' | 'B';
  candidate: MediaCandidate;
  shot: ShotItem;
}

export async function generateViaComfyUi(
  params: GenerateViaComfyUiParams,
): Promise<GenerateViaComfyUiResult> {
  const safeProject = projectStore.sanitizeSlug(params.projectId);
  const safeEp = projectStore.sanitizeSlug(params.episodeId, 'ep01');
  const safeShot = projectStore.sanitizeSlug(params.shotId, 'shot_01');
  const slot: 'A' | 'B' = params.slot === 'B' ? 'B' : 'A';

  const [project, settings, initialSb] = await Promise.all([
    projectStore.getProject(safeProject),
    projectStore.getSettings(),
    projectStore.getStoryboard(safeProject, safeEp),
  ]);

  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }
  const initialShot = initialSb.shots.find((s) => s.id === params.shotId || s.id === safeShot);
  if (!initialShot) {
    throw new Error(`Shot not found: ${params.shotId} in episode ${safeEp}`);
  }

  const baseUrl = normalizeBaseUrl(
    params.comfyuiUrl ?? settings.comfyuiUrl,
    'http://127.0.0.1:8188',
  );
  const health = await testComfyUiConnection(baseUrl);
  if (!health.ok) {
    throw new Error(health.message);
  }

  const spec = ASPECT_SPECS[project.aspectRatio];
  const checkpointName =
    params.checkpointName?.trim() || (await discoverComfyCheckpoint(baseUrl));
  const positivePrompt =
    params.prompt?.trim() ||
    `${project.stylePrompt}, ${initialShot.veoPrompt || initialShot.actionSummary}`.trim();
  const negativePrompt =
    params.negativePrompt?.trim() ||
    initialShot.negativePrompt?.trim() ||
    'blurry, watermark, deformed anatomy, extra fingers, text overlay';

  const workflow = buildComfyTxt2ImgWorkflow({
    checkpointName,
    positivePrompt,
    negativePrompt,
    width: spec.previewWidth,
    height: spec.previewHeight,
    seed: params.seed ?? Math.floor(Math.random() * 1_000_000_000),
    steps: params.steps ?? 20,
    filenamePrefix: `stagecut_${safeShot}_${slot}`,
  });

  const submitRes = await fetch(`${baseUrl}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!submitRes.ok) {
    const errText = await submitRes.text().catch(() => submitRes.statusText);
    throw new Error(`ComfyUI /prompt rejected workflow (HTTP ${submitRes.status}): ${errText}`);
  }

  const submitJson: unknown = await submitRes.json();
  const promptId =
    isRecord(submitJson) && typeof submitJson.prompt_id === 'string'
      ? submitJson.prompt_id
      : '';
  if (!promptId) {
    throw new Error('ComfyUI did not return a valid prompt_id');
  }

  const deadline = Date.now() + 90_000;
  let imageMeta: { filename: string; subfolder: string; type: string } | null = null;

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 900));
    const histRes = await fetch(`${baseUrl}/history/${encodeURIComponent(promptId)}`, {
      method: 'GET',
      signal: AbortSignal.timeout(4_000),
    });
    if (!histRes.ok) continue;
    const histJson: unknown = await histRes.json().catch(() => null);
    if (!isRecord(histJson) || !isRecord(histJson[promptId])) continue;

    const entry = histJson[promptId] as Record<string, unknown>;
    const outputs = isRecord(entry.outputs) ? entry.outputs : {};
    for (const nodeOut of Object.values(outputs)) {
      if (!isRecord(nodeOut) || !Array.isArray(nodeOut.images)) continue;
      const firstImg = nodeOut.images[0];
      if (isRecord(firstImg) && typeof firstImg.filename === 'string') {
        imageMeta = {
          filename: firstImg.filename,
          subfolder: typeof firstImg.subfolder === 'string' ? firstImg.subfolder : '',
          type: typeof firstImg.type === 'string' ? firstImg.type : 'output',
        };
        break;
      }
    }
    if (imageMeta) break;
  }

  if (!imageMeta) {
    throw new Error(`Timed out waiting for ComfyUI prompt ${promptId}`);
  }

  const viewQuery = new URLSearchParams({
    filename: imageMeta.filename,
    subfolder: imageMeta.subfolder,
    type: imageMeta.type,
  });
  const viewRes = await fetch(`${baseUrl}/view?${viewQuery.toString()}`, {
    method: 'GET',
    signal: AbortSignal.timeout(15_000),
  });
  if (!viewRes.ok) {
    throw new Error(`Failed to fetch rendered image from ComfyUI (HTTP ${viewRes.status})`);
  }

  const imgBuf = Buffer.from(await viewRes.arrayBuffer());
  const ext = path.extname(imageMeta.filename) || '.png';
  const outFileName = `${safeEp}_${safeShot}_comfy_${slot}_${Date.now()}${ext}`;
  const outRel = path.posix.join(STUDIO_DIRS.keyframes, outFileName);
  const outAbs = path.join(projectStore.getProjectDir(safeProject), ...outRel.split('/'));
  await fs.mkdir(path.dirname(outAbs), { recursive: true });
  await fs.writeFile(outAbs, imgBuf);

  const candidate: MediaCandidate = {
    id: `kf_comfy_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    path: outRel,
    source: 'comfyui',
    prompt: positivePrompt,
    createdAt: new Date().toISOString(),
    width: spec.previewWidth,
    height: spec.previewHeight,
    notes: `Rendered via local ComfyUI (${checkpointName})`,
  };

  const latestSb = await projectStore.getStoryboard(safeProject, safeEp);
  const targetShot = latestSb.shots.find((s) => s.id === initialShot.id) ?? initialShot;

  if (slot === 'A') {
    targetShot.keyframeACandidates.push(candidate);
    targetShot.activeKeyframeAId = candidate.id;
  } else {
    targetShot.keyframeBCandidates.push(candidate);
    targetShot.activeKeyframeBId = candidate.id;
    targetShot.interpolationMode = 'start_end';
  }
  if (targetShot.status === 'planned' || targetShot.status === 'blockout_ready') {
    targetShot.status = 'keyframe_ready';
  }

  await projectStore.saveStoryboard(safeProject, safeEp, latestSb);

  params.broadcastWs?.({
    type: 'media:ingested',
    projectId: safeProject,
    episodeId: safeEp,
    shotId: targetShot.id,
    relativePath: outRel,
    message: `ComfyUI keyframe ${slot} rendered for ${targetShot.id}`,
  });

  return {
    ok: true,
    projectId: safeProject,
    episodeId: safeEp,
    shotId: targetShot.id,
    slot,
    candidate,
    shot: targetShot,
  };
}

function ensureWavContainer(rawAudio: Buffer, sampleRate = 22_050): Buffer {
  if (
    rawAudio.length >= 44 &&
    rawAudio.toString('ascii', 0, 4) === 'RIFF' &&
    rawAudio.toString('ascii', 8, 12) === 'WAVE'
  ) {
    return rawAudio;
  }
  // Wrap raw 16-bit mono PCM stream (common in CosyVoice streaming endpoints) into standard WAV
  const dataSize = rawAudio.length - (rawAudio.length % 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, rawAudio.subarray(0, dataSize)]);
}

async function resolveRefAudioAbsPath(
  projectId: string,
  refAudioPath?: string,
): Promise<string | null> {
  if (!refAudioPath || !refAudioPath.trim()) return null;
  const trimmed = refAudioPath.trim();
  const candidates = path.isAbsolute(trimmed)
    ? [trimmed]
    : [
        path.join(projectStore.getProjectDir(projectId), ...trimmed.replace(/\\/g, '/').split('/')),
        path.resolve(projectStore.getDataRoot(), trimmed),
        path.resolve(projectStore.getResourcesRoot(), trimmed),
        path.resolve(projectStore.getAppRoot(), trimmed),
      ];

  for (const cand of candidates) {
    try {
      const st = await fs.stat(cand);
      if (st.isFile() && st.size > 44) return cand;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export interface SynthesizeViaVoiceCloneParams {
  projectId: string;
  episodeId: string;
  shotId: string;
  text?: string;
  engine?: VoiceCloneEngine;
  voiceCloneUrl?: string;
  refAudioPath?: string;
  promptText?: string;
  fallbackToEdgeTts?: boolean;
  getHardwareProfile?: (forceRefresh?: boolean) => Promise<HardwareProfile>;
  broadcastWs?: WsBroadcastFn;
}

export interface SynthesizeViaVoiceCloneResult {
  ok: true;
  projectId: string;
  episodeId: string;
  shotId: string;
  audioPath: string;
  srtPath: string;
  durationSec: number;
  engine: NonNullable<ShotAudioTracks['dialogueEngine']>;
  fallbackUsed: boolean;
  warnings: string[];
  audioTracks: ShotAudioTracks;
  shot: ShotItem;
}

export async function synthesizeViaVoiceClone(
  params: SynthesizeViaVoiceCloneParams,
): Promise<SynthesizeViaVoiceCloneResult> {
  const safeProject = projectStore.sanitizeSlug(params.projectId);
  const safeEp = projectStore.sanitizeSlug(params.episodeId, 'ep01');
  const safeShot = projectStore.sanitizeSlug(params.shotId, 'shot_01');

  const [project, settings, bible, initialSb] = await Promise.all([
    projectStore.getProject(safeProject),
    projectStore.getSettings(),
    projectStore.getBible(safeProject),
    projectStore.getStoryboard(safeProject, safeEp),
  ]);

  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }
  const initialShot = initialSb.shots.find((s) => s.id === params.shotId || s.id === safeShot);
  if (!initialShot) {
    throw new Error(`Shot not found: ${params.shotId} in episode ${safeEp}`);
  }

  const speaker = initialShot.speakerCharacterId
    ? bible.characters.find((c) => c.id === initialShot.speakerCharacterId)
    : bible.characters[0];

  const engine: VoiceCloneEngine = params.engine ?? settings.voiceCloneEngine;
  const baseUrl = normalizeBaseUrl(
    params.voiceCloneUrl ?? settings.voiceCloneUrl,
    'http://127.0.0.1:9880',
  );
  const textToSpeak =
    (params.text ?? initialShot.dialogue ?? '').trim() ||
    initialShot.actionSummary.trim() ||
    'StageCut cloned voice line';
  const promptText =
    params.promptText?.trim() ??
    speaker?.voiceClonePromptText?.trim() ??
    '这是一段用于角色零样本音色克隆的标准参考语音。';

  let refAudioAbs = await resolveRefAudioAbsPath(
    safeProject,
    params.refAudioPath ?? speaker?.voiceCloneRefAudio,
  );

  const warnings: string[] = [];

  try {
    const audioDirRel = STUDIO_DIRS.audio;
    const audioDirAbs = path.join(projectStore.getProjectDir(safeProject), audioDirRel);
    await fs.mkdir(audioDirAbs, { recursive: true });

    // If character does not have a reference WAV file yet, synthesize a temporary clean reference WAV so zero-shot servers still work
    if (!refAudioAbs) {
      const tempRefAbs = path.join(audioDirAbs, `${safeEp}_${safeShot}_default_ref.wav`);
      await fs.writeFile(
        tempRefAbs,
        createPcmWavBuffer(2.4, { sampleRate: 24_000, channels: 1, cadence: true }),
      );
      refAudioAbs = tempRefAbs;
      warnings.push(
        'Character had no voiceCloneRefAudio configured; used neutral 2.4s reference prompt WAV.',
      );
    }

    let wavBytes: Buffer | null = null;

    if (engine === 'cosyvoice') {
      const refBuf = await fs.readFile(refAudioAbs);
      const form = new FormData();
      form.append('tts_text', textToSpeak);
      form.append('prompt_text', promptText);
      form.append(
        'prompt_wav',
        new Blob([new Uint8Array(refBuf)], { type: 'audio/wav' }),
        path.basename(refAudioAbs),
      );

      const res = await fetch(`${baseUrl}/inference_zero_shot`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(35_000),
      });

      if (res.ok) {
        wavBytes = ensureWavContainer(Buffer.from(await res.arrayBuffer()), 22_050);
      } else {
        // Secondary JSON API compatibility for custom CosyVoice wrappers
        const altRes = await fetch(`${baseUrl}/tts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: textToSpeak,
            prompt_text: promptText,
            ref_audio_path: refAudioAbs,
          }),
          signal: AbortSignal.timeout(35_000),
        });
        if (!altRes.ok) {
          throw new Error(`CosyVoice returned HTTP ${res.status} / ${altRes.status}`);
        }
        wavBytes = ensureWavContainer(Buffer.from(await altRes.arrayBuffer()), 22_050);
      }
    } else {
      // Standard GPT-SoVITS v2 `/tts` endpoint
      const isCjk = /[\u4e00-\u9fff]/.test(textToSpeak);
      const langCode = isCjk ? 'zh' : 'en';
      const promptLang = /[\u4e00-\u9fff]/.test(promptText) ? 'zh' : 'en';

      const res = await fetch(`${baseUrl}/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: textToSpeak,
          text_lang: langCode,
          ref_audio_path: refAudioAbs,
          prompt_text: promptText,
          prompt_lang: promptLang,
          media_type: 'wav',
        }),
        signal: AbortSignal.timeout(35_000),
      });

      if (res.ok) {
        wavBytes = ensureWavContainer(Buffer.from(await res.arrayBuffer()), 32_000);
      } else {
        // Legacy GPT-SoVITS v1 query-string endpoint fallback
        const qs = new URLSearchParams({
          text: textToSpeak,
          text_language: langCode,
          refer_wav_path: refAudioAbs,
          prompt_text: promptText,
          prompt_language: promptLang,
        });
        const v1Res = await fetch(`${baseUrl}/?${qs.toString()}`, {
          method: 'GET',
          signal: AbortSignal.timeout(35_000),
        });
        if (!v1Res.ok) {
          throw new Error(`GPT-SoVITS returned HTTP ${res.status} / ${v1Res.status}`);
        }
        wavBytes = ensureWavContainer(Buffer.from(await v1Res.arrayBuffer()), 32_000);
      }
    }

    if (!wavBytes || wavBytes.length <= 44) {
      throw new Error('Voice clone endpoint returned empty audio payload');
    }

    const clonedRel = path.posix.join(audioDirRel, `${safeEp}_${safeShot}_cloned.wav`);
    const srtRel = path.posix.join(audioDirRel, `${safeEp}_${safeShot}_cloned.srt`);
    const clonedAbs = path.join(projectStore.getProjectDir(safeProject), ...clonedRel.split('/'));
    const srtAbs = path.join(projectStore.getProjectDir(safeProject), ...srtRel.split('/'));

    await fs.writeFile(clonedAbs, wavBytes);
    const probed = await probeMediaInfo(clonedAbs);
    const durationSec =
      probed.durationSec > 0 ? probed.durationSec : Math.max(1.2, initialShot.durationSec);
    await fs.writeFile(srtAbs, buildSingleCueSrt(textToSpeak, durationSec), 'utf8');

    const latestSb = await projectStore.getStoryboard(safeProject, safeEp);
    const targetShot = latestSb.shots.find((s) => s.id === initialShot.id) ?? initialShot;

    targetShot.audioTracks = {
      ...targetShot.audioTracks,
      dialogueTtsPath: clonedRel,
      dialogueDurationSec: durationSec,
      dialogueEngine: engine,
    };

    await projectStore.saveStoryboard(safeProject, safeEp, latestSb);

    params.broadcastWs?.({
      type: 'audio:processed',
      projectId: safeProject,
      episodeId: safeEp,
      shotId: targetShot.id,
      relativePath: clonedRel,
      message: `${engine} cloned voice synthesized (${durationSec.toFixed(2)}s)`,
    });

    return {
      ok: true,
      projectId: safeProject,
      episodeId: safeEp,
      shotId: targetShot.id,
      audioPath: clonedRel,
      srtPath: srtRel,
      durationSec,
      engine,
      fallbackUsed: false,
      warnings,
      audioTracks: targetShot.audioTracks,
      shot: targetShot,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (params.fallbackToEdgeTts !== false) {
      const fallbackRes = await synthesizeDialogueTts({
        projectId: safeProject,
        episodeId: safeEp,
        shotId: initialShot.id,
        text: params.text,
        getHardwareProfile: params.getHardwareProfile,
        broadcastWs: params.broadcastWs,
      });
      return {
        ok: true,
        projectId: fallbackRes.projectId,
        episodeId: fallbackRes.episodeId,
        shotId: fallbackRes.shotId,
        audioPath: fallbackRes.audioPath,
        srtPath: fallbackRes.srtPath,
        durationSec: fallbackRes.durationSec,
        engine: fallbackRes.engine,
        fallbackUsed: true,
        warnings: [
          ...warnings,
          `Local ${engine} voice clone failed (${errMsg}); automatically degraded to Tier 0 edge-tts.`,
          ...fallbackRes.warnings,
        ],
        audioTracks: fallbackRes.audioTracks,
        shot: fallbackRes.shot,
      };
    }
    throw err;
  }
}
