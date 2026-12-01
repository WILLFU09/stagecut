import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { STUDIO_DIRS } from '../../shared/presets';
import type {
  HardwareProfile,
  ShotAudioTracks,
  ShotItem,
  WsMessage,
} from '../../shared/types';
import { probeHardware } from './hardwareProfiler';
import * as projectStore from './projectStore';

function getTtsScriptPath(): string {
  return path.join(projectStore.getPythonToolsDir(), 'tts_edge.py');
}

function getDemucsScriptPath(): string {
  return path.join(projectStore.getPythonToolsDir(), 'demucs_split.py');
}

export type WsBroadcastFn = (
  msg: Omit<WsMessage, 'timestamp'> & { timestamp?: string },
) => void;

export interface SubprocessResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface SubprocessOptions {
  timeoutMs?: number;
  cwd?: string;
  env?: Record<string, string>;
}

export function runSubprocess(
  command: string,
  args: readonly string[],
  options: SubprocessOptions = {},
): Promise<SubprocessResult> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';

    const child = spawn(command, [...args], {
      windowsHide: true,
      cwd: options.cwd,
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        ...(options.env ?? {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        resolve({ code: -1, stdout, stderr: `${stderr}\nProcess timed out after ${timeoutMs}ms` });
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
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

export interface MediaProbeInfo {
  durationSec: number;
  width?: number;
  height?: number;
  hasVideo: boolean;
  hasAudio: boolean;
}

async function probeWavHeaderDuration(absPath: string): Promise<number | null> {
  try {
    const stat = await fs.stat(absPath);
    if (stat.size <= 44) return null;
    const fh = await fs.open(absPath, 'r');
    try {
      const header = Buffer.alloc(44);
      const { bytesRead } = await fh.read(header, 0, 44, 0);
      if (bytesRead < 44) return null;
      const riff = header.toString('ascii', 0, 4);
      const wave = header.toString('ascii', 8, 12);
      if (riff !== 'RIFF' || wave !== 'WAVE') return null;
      const byteRate = header.readUInt32LE(28);
      if (byteRate <= 0) return null;
      return Math.max(0.1, Number(((stat.size - 44) / byteRate).toFixed(3)));
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

export async function probeMediaInfo(absPath: string): Promise<MediaProbeInfo> {
  const res = await runSubprocess(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration:stream=codec_type,width,height,duration',
      '-of',
      'json',
      absPath,
    ],
    { timeoutMs: 8_000 },
  );

  if (res.code === 0 && res.stdout.trim()) {
    try {
      const parsed: unknown = JSON.parse(res.stdout);
      if (typeof parsed === 'object' && parsed !== null) {
        const root = parsed as Record<string, unknown>;
        const formatObj =
          typeof root.format === 'object' && root.format !== null
            ? (root.format as Record<string, unknown>)
            : {};
        let durationSec = Number.parseFloat(String(formatObj.duration ?? '0'));
        if (!Number.isFinite(durationSec) || durationSec <= 0) {
          durationSec = 0;
        }

        let width: number | undefined;
        let height: number | undefined;
        let hasVideo = false;
        let hasAudio = false;

        const streams = Array.isArray(root.streams) ? root.streams : [];
        for (const item of streams) {
          if (typeof item !== 'object' || item === null) continue;
          const s = item as Record<string, unknown>;
          const codecType = typeof s.codec_type === 'string' ? s.codec_type : '';
          if (codecType === 'video') {
            hasVideo = true;
            if (typeof s.width === 'number' && s.width > 0) width = s.width;
            if (typeof s.height === 'number' && s.height > 0) height = s.height;
          } else if (codecType === 'audio') {
            hasAudio = true;
          }
          if (durationSec <= 0 && s.duration !== undefined) {
            const streamDur = Number.parseFloat(String(s.duration));
            if (Number.isFinite(streamDur) && streamDur > 0) {
              durationSec = streamDur;
            }
          }
        }

        return {
          durationSec: durationSec > 0 ? Number(durationSec.toFixed(3)) : 0,
          width,
          height,
          hasVideo,
          hasAudio,
        };
      }
    } catch {
      // Fall through to WAV header fallback
    }
  }

  const wavDur = await probeWavHeaderDuration(absPath);
  return {
    durationSec: wavDur ?? 0,
    hasVideo: /\.(mp4|webm|mov|mkv)$/i.test(absPath),
    hasAudio: wavDur !== null,
  };
}

export function formatSrtTimestamp(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const totalMs = Math.round(clamped * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const remAfterHours = totalMs % 3_600_000;
  const minutes = Math.floor(remAfterHours / 60_000);
  const remAfterMinutes = remAfterHours % 60_000;
  const secs = Math.floor(remAfterMinutes / 1000);
  const millis = remAfterMinutes % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(
    secs,
  ).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export function buildSingleCueSrt(text: string, durationSec: number): string {
  const endTs = formatSrtTimestamp(Math.max(0.8, durationSec));
  const cleanLine =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .join(' ') || ' ';
  return `1\n00:00:00,000 --> ${endTs}\n${cleanLine}\n`;
}

/**
 * Pure PCM WAV fallback generator producing a gentle speech-cadence guide tone
 * (or pure silence when `amplitude === 0`) so Tier 0 offline runs never fail.
 */
export function createPcmWavBuffer(
  durationSec: number,
  options: { sampleRate?: number; channels?: 1 | 2; cadence?: boolean; amplitude?: number } = {},
): Buffer {
  const sampleRate = options.sampleRate ?? 24_000;
  const channels = options.channels ?? 1;
  const cadence = options.cadence ?? true;
  const amplitude = options.amplitude ?? 0.14;

  const frames = Math.max(1, Math.floor(sampleRate * Math.max(0.2, durationSec)));
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = frames * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  if (amplitude > 0) {
    for (let i = 0; i < frames; i += 1) {
      const t = i / sampleRate;
      const fadeEnv = Math.min(1, i / 960, (frames - i) / 1440);
      const syllableEnv = cadence ? 0.52 + 0.48 * Math.sin(2 * Math.PI * 4.2 * t) : 1;
      const formant =
        0.65 * Math.sin(2 * Math.PI * 175 * t) + 0.35 * Math.sin(2 * Math.PI * 350 * t);
      const val = formant * amplitude * syllableEnv * fadeEnv;
      const pcm = Math.max(-32767, Math.min(32767, Math.round(val * 32767)));
      for (let ch = 0; ch < channels; ch += 1) {
        buf.writeInt16LE(pcm, 44 + (i * channels + ch) * 2);
      }
    }
  }

  return buf;
}

async function fileNonEmpty(absPath: string, minBytes = 64): Promise<boolean> {
  try {
    const st = await fs.stat(absPath);
    return st.isFile() && st.size >= minBytes;
  } catch {
    return false;
  }
}

function parseJsonLastLine(stdout: string): Record<string, unknown> | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let idx = lines.length - 1; idx >= 0; idx -= 1) {
    const line = lines[idx];
    if (!line || !line.startsWith('{')) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Keep scanning previous lines
    }
  }
  return null;
}

export interface SynthesizeDialogueTtsParams {
  projectId: string;
  episodeId: string;
  shotId: string;
  text?: string;
  voice?: string;
  rate?: string;
  getHardwareProfile?: (forceRefresh?: boolean) => Promise<HardwareProfile>;
  broadcastWs?: WsBroadcastFn;
}

export interface SynthesizeDialogueTtsResult {
  ok: true;
  projectId: string;
  episodeId: string;
  shotId: string;
  audioPath: string;
  srtPath: string;
  durationSec: number;
  voice: string;
  engine: NonNullable<ShotAudioTracks['dialogueEngine']>;
  fallbackUsed: boolean;
  warnings: string[];
  audioTracks: ShotAudioTracks;
  shot: ShotItem;
}

export async function synthesizeDialogueTts(
  params: SynthesizeDialogueTtsParams,
): Promise<SynthesizeDialogueTtsResult> {
  const safeProject = projectStore.sanitizeSlug(params.projectId);
  const safeEp = projectStore.sanitizeSlug(params.episodeId, 'ep01');
  const safeShot = projectStore.sanitizeSlug(params.shotId, 'shot_01');

  const project = await projectStore.getProject(safeProject);
  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }

  const [bible, initialSb, hw] = await Promise.all([
    projectStore.getBible(safeProject),
    projectStore.getStoryboard(safeProject, safeEp),
    params.getHardwareProfile ? params.getHardwareProfile() : probeHardware(),
  ]);

  const initialShot = initialSb.shots.find((s) => s.id === params.shotId || s.id === safeShot);
  if (!initialShot) {
    throw new Error(`Shot not found: ${params.shotId} in episode ${safeEp}`);
  }

  const speaker = initialShot.speakerCharacterId
    ? bible.characters.find((c) => c.id === initialShot.speakerCharacterId)
    : bible.characters[0];

  const voice =
    params.voice?.trim() || speaker?.defaultVoice?.trim() || 'zh-CN-YunxiNeural';
  const rate = params.rate?.trim() || '+0%';
  const rawDialogue = (params.text ?? initialShot.dialogue ?? '').trim();
  const effectiveText = rawDialogue || initialShot.actionSummary.trim() || 'StageCut dialogue guide';

  const audioDirRel = STUDIO_DIRS.audio;
  const audioDirAbs = path.join(projectStore.getProjectDir(safeProject), audioDirRel);
  await fs.mkdir(audioDirAbs, { recursive: true });

  const mp3Rel = path.posix.join(audioDirRel, `${safeEp}_${safeShot}_tts.mp3`);
  const wavFallbackRel = path.posix.join(audioDirRel, `${safeEp}_${safeShot}_tts_guide.wav`);
  const srtRel = path.posix.join(audioDirRel, `${safeEp}_${safeShot}_tts.srt`);

  const mp3Abs = path.join(projectStore.getProjectDir(safeProject), ...mp3Rel.split('/'));
  const wavFallbackAbs = path.join(
    projectStore.getProjectDir(safeProject),
    ...wavFallbackRel.split('/'),
  );
  const srtAbs = path.join(projectStore.getProjectDir(safeProject), ...srtRel.split('/'));

  const warnings: string[] = [];
  if (!rawDialogue) {
    warnings.push('Shot dialogue was empty; synthesized guide track from action summary.');
  }

  let finalAudioRel = mp3Rel;
  let finalAudioAbs = mp3Abs;
  let scriptDurationSec = 0;
  let edgeTtsSucceeded = false;

  const scriptArgs = [
    getTtsScriptPath(),
    '--text',
    effectiveText,
    '--voice',
    voice,
    '--rate',
    rate,
    '--out-audio',
    mp3Abs,
    '--out-srt',
    srtAbs,
  ];

  if (hw.uvAvailable) {
    const uvRes = await runSubprocess(
      'uv',
      ['run', '--python', '3.11', ...scriptArgs],
      { timeoutMs: 25_000 },
    );
    const parsed = parseJsonLastLine(uvRes.stdout);
    if (uvRes.code === 0 && parsed?.ok === true && (await fileNonEmpty(mp3Abs, 128))) {
      edgeTtsSucceeded = true;
      if (typeof parsed.durationSec === 'number' && parsed.durationSec > 0) {
        scriptDurationSec = parsed.durationSec;
      }
    } else {
      const errDetail =
        (typeof parsed?.error === 'string' && parsed.error) ||
        uvRes.stderr.trim().slice(-240) ||
        `uv edge-tts exited with code ${uvRes.code}`;
      warnings.push(`uv edge-tts unavailable or offline (${errDetail}); falling back to FFmpeg guide audio.`);
    }
  } else {
    const pyRes = await runSubprocess('python', scriptArgs, { timeoutMs: 18_000 });
    const parsed = parseJsonLastLine(pyRes.stdout);
    if (pyRes.code === 0 && parsed?.ok === true && (await fileNonEmpty(mp3Abs, 128))) {
      edgeTtsSucceeded = true;
      if (typeof parsed.durationSec === 'number' && parsed.durationSec > 0) {
        scriptDurationSec = parsed.durationSec;
      }
    } else {
      warnings.push('uv is not installed and local python edge-tts is unavailable; falling back to FFmpeg guide audio.');
    }
  }

  let fallbackUsed = false;
  if (!edgeTtsSucceeded) {
    fallbackUsed = true;
    finalAudioRel = wavFallbackRel;
    finalAudioAbs = wavFallbackAbs;

    const charLen = Array.from(effectiveText).length;
    const guideSec = Math.max(
      1.4,
      Math.min(24, Number((Math.max(charLen * 0.22, initialShot.durationSec * 0.75)).toFixed(2))),
    );

    let ffmpegGenerated = false;
    if (hw.ffmpegAvailable) {
      const expr =
        '0.15*(0.65*sin(2*PI*175*t)+0.35*sin(2*PI*350*t))*(0.52+0.48*sin(2*PI*4.2*t))';
      const fadeOutStart = Math.max(0, guideSec - 0.08).toFixed(2);
      const ffRes = await runSubprocess(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          `aevalsrc=${expr}:s=24000:d=${guideSec}`,
          '-af',
          `afade=t=in:st=0:d=0.05,afade=t=out:st=${fadeOutStart}:d=0.08`,
          '-c:a',
          'pcm_s16le',
          wavFallbackAbs,
        ],
        { timeoutMs: 10_000 },
      );
      ffmpegGenerated = ffRes.code === 0 && (await fileNonEmpty(wavFallbackAbs, 128));
    }

    if (!ffmpegGenerated) {
      await fs.writeFile(
        wavFallbackAbs,
        createPcmWavBuffer(guideSec, { sampleRate: 24_000, channels: 1, cadence: true }),
      );
    }

    await fs.writeFile(srtAbs, buildSingleCueSrt(effectiveText, guideSec), 'utf8');
    scriptDurationSec = guideSec;
  } else if (!(await fileNonEmpty(srtAbs, 8))) {
    await fs.writeFile(srtAbs, buildSingleCueSrt(effectiveText, scriptDurationSec || 2.5), 'utf8');
  }

  const probed = await probeMediaInfo(finalAudioAbs);
  const durationSec =
    probed.durationSec > 0
      ? probed.durationSec
      : scriptDurationSec > 0
        ? Number(scriptDurationSec.toFixed(3))
        : initialShot.durationSec;

  // Reload latest storyboard before saving to avoid clobbering concurrent edits
  const latestSb = await projectStore.getStoryboard(safeProject, safeEp);
  const targetShot =
    latestSb.shots.find((s) => s.id === initialShot.id) ?? initialShot;

  targetShot.audioTracks = {
    ...targetShot.audioTracks,
    dialogueTtsPath: finalAudioRel,
    dialogueDurationSec: durationSec,
    dialogueEngine: 'edge-tts',
  };

  await projectStore.saveStoryboard(safeProject, safeEp, latestSb);

  params.broadcastWs?.({
    type: 'audio:processed',
    projectId: safeProject,
    episodeId: safeEp,
    shotId: targetShot.id,
    relativePath: finalAudioRel,
    message: fallbackUsed
      ? `Guide dialogue WAV synthesized (${durationSec.toFixed(2)}s)`
      : `Edge-TTS dialogue synthesized (${voice}, ${durationSec.toFixed(2)}s)`,
  });

  return {
    ok: true,
    projectId: safeProject,
    episodeId: safeEp,
    shotId: targetShot.id,
    audioPath: finalAudioRel,
    srtPath: srtRel,
    durationSec,
    voice,
    engine: 'edge-tts',
    fallbackUsed,
    warnings,
    audioTracks: targetShot.audioTracks,
    shot: targetShot,
  };
}

export type StemSplitRequestMode = 'auto' | 'demucs_htdemucs' | 'ffmpeg_fast';

export interface SplitShotAudioStemsParams {
  projectId: string;
  episodeId: string;
  shotId: string;
  mode?: StemSplitRequestMode;
  inputRelativePath?: string;
  getHardwareProfile?: (forceRefresh?: boolean) => Promise<HardwareProfile>;
  broadcastWs?: WsBroadcastFn;
}

export interface SplitShotAudioStemsResult {
  ok: true;
  projectId: string;
  episodeId: string;
  shotId: string;
  vocalsStemPath: string;
  ambienceStemPath: string;
  stemMode: 'demucs_htdemucs' | 'ffmpeg_fast';
  fallbackUsed: boolean;
  warnings: string[];
  audioTracks: ShotAudioTracks;
  shot: ShotItem;
}

async function runFfmpegFastStemSplit(params: {
  absInput: string;
  absVocals: string;
  absAmbience: string;
  fallbackDurationSec: number;
  ffmpegAvailable: boolean;
  hasAudioStream: boolean;
  warnings: string[];
}): Promise<void> {
  const {
    absInput,
    absVocals,
    absAmbience,
    fallbackDurationSec,
    ffmpegAvailable,
    hasAudioStream,
    warnings,
  } = params;

  await fs.mkdir(path.dirname(absVocals), { recursive: true });
  await fs.mkdir(path.dirname(absAmbience), { recursive: true });

  if (ffmpegAvailable && hasAudioStream) {
    const [vocalsRes, ambienceRes] = await Promise.all([
      runSubprocess(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          absInput,
          '-vn',
          '-af',
          'aformat=channel_layouts=stereo,pan=mono|c0=0.5*c0+0.5*c1,highpass=f=160,lowpass=f=4000',
          '-ar',
          '44100',
          '-c:a',
          'pcm_s16le',
          absVocals,
        ],
        { timeoutMs: 15_000 },
      ),
      runSubprocess(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          absInput,
          '-vn',
          '-af',
          'aformat=channel_layouts=stereo,pan=stereo|c0=c0-0.75*c1|c1=c1-0.75*c0',
          '-ar',
          '44100',
          '-c:a',
          'pcm_s16le',
          absAmbience,
        ],
        { timeoutMs: 15_000 },
      ),
    ]);

    const vocalsOk = vocalsRes.code === 0 && (await fileNonEmpty(absVocals, 64));
    const ambienceOk = ambienceRes.code === 0 && (await fileNonEmpty(absAmbience, 64));
    if (vocalsOk && ambienceOk) {
      return;
    }

    warnings.push(
      `FFmpeg pan filter exited with (${vocalsRes.code}/${ambienceRes.code}); generated silent stems fallback.`,
    );
  } else if (!hasAudioStream) {
    warnings.push('Input video contains no embedded audio stream; generated silent stems.');
  } else {
    warnings.push('FFmpeg is unavailable on host; generated silent PCM WAV stems.');
  }

  const dur = Math.max(1, fallbackDurationSec || 4);
  await Promise.all([
    fs.writeFile(
      absVocals,
      createPcmWavBuffer(dur, { sampleRate: 24_000, channels: 1, amplitude: 0 }),
    ),
    fs.writeFile(
      absAmbience,
      createPcmWavBuffer(dur, { sampleRate: 24_000, channels: 2, amplitude: 0 }),
    ),
  ]);
}

export async function splitShotAudioStems(
  params: SplitShotAudioStemsParams,
): Promise<SplitShotAudioStemsResult> {
  const safeProject = projectStore.sanitizeSlug(params.projectId);
  const safeEp = projectStore.sanitizeSlug(params.episodeId, 'ep01');
  const safeShot = projectStore.sanitizeSlug(params.shotId, 'shot_01');

  const project = await projectStore.getProject(safeProject);
  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }

  const [initialSb, hw] = await Promise.all([
    projectStore.getStoryboard(safeProject, safeEp),
    params.getHardwareProfile ? params.getHardwareProfile() : probeHardware(),
  ]);

  const initialShot = initialSb.shots.find((s) => s.id === params.shotId || s.id === safeShot);
  if (!initialShot) {
    throw new Error(`Shot not found: ${params.shotId} in episode ${safeEp}`);
  }

  const activeVid =
    initialShot.videoCandidates.find((v) => v.id === initialShot.activeVideoId) ??
    initialShot.videoCandidates[0];

  const sourceRel =
    params.inputRelativePath?.trim() ||
    activeVid?.path ||
    initialShot.audioTracks.dialogueTtsPath ||
    '';

  const projectDir = projectStore.getProjectDir(safeProject);
  const absInput = sourceRel
    ? path.join(projectDir, ...sourceRel.replace(/\\/g, '/').split('/'))
    : '';

  const audioDirRel = STUDIO_DIRS.audio;
  const vocalsRel = path.posix.join(audioDirRel, `${safeEp}_${safeShot}_vocals.wav`);
  const ambienceRel = path.posix.join(audioDirRel, `${safeEp}_${safeShot}_ambience.wav`);
  const absVocals = path.join(projectDir, ...vocalsRel.split('/'));
  const absAmbience = path.join(projectDir, ...ambienceRel.split('/'));

  const warnings: string[] = [];
  const requestedMode: StemSplitRequestMode =
    params.mode === 'demucs_htdemucs' || params.mode === 'ffmpeg_fast' ? params.mode : 'auto';

  const inputExists = absInput ? await fileNonEmpty(absInput, 16) : false;
  if (!inputExists) {
    warnings.push(
      sourceRel
        ? `Source media not found on disk (${sourceRel}); generated silent stems.`
        : 'Shot has no active video candidate yet; generated placeholder silent stems.',
    );
    await runFfmpegFastStemSplit({
      absInput,
      absVocals,
      absAmbience,
      fallbackDurationSec: initialShot.durationSec,
      ffmpegAvailable: false,
      hasAudioStream: false,
      warnings,
    });

    const latestSb = await projectStore.getStoryboard(safeProject, safeEp);
    const shotToSave = latestSb.shots.find((s) => s.id === initialShot.id) ?? initialShot;
    shotToSave.audioTracks = {
      ...shotToSave.audioTracks,
      vocalsStemPath: vocalsRel,
      ambienceStemPath: ambienceRel,
      stemMode: 'ffmpeg_fast',
    };
    await projectStore.saveStoryboard(safeProject, safeEp, latestSb);

    params.broadcastWs?.({
      type: 'audio:processed',
      projectId: safeProject,
      episodeId: safeEp,
      shotId: shotToSave.id,
      relativePath: ambienceRel,
      message: 'Placeholder audio stems prepared',
    });

    return {
      ok: true,
      projectId: safeProject,
      episodeId: safeEp,
      shotId: shotToSave.id,
      vocalsStemPath: vocalsRel,
      ambienceStemPath: ambienceRel,
      stemMode: 'ffmpeg_fast',
      fallbackUsed: true,
      warnings,
      audioTracks: shotToSave.audioTracks,
      shot: shotToSave,
    };
  }

  const probe = await probeMediaInfo(absInput);
  const fallbackDur = probe.durationSec > 0 ? probe.durationSec : initialShot.durationSec;

  const shouldAttemptDemucs =
    probe.hasAudio &&
    (requestedMode === 'demucs_htdemucs' ||
      (requestedMode === 'auto' && hw.tier !== 'tier0' && hw.uvAvailable));

  let actualMode: 'demucs_htdemucs' | 'ffmpeg_fast' = 'ffmpeg_fast';
  let fallbackUsed = false;

  if (shouldAttemptDemucs && hw.uvAvailable) {
    const device =
      hw.computeBackend === 'cuda'
        ? 'cuda'
        : hw.computeBackend === 'mps'
          ? 'mps'
          : 'cpu';

    const uvArgs: string[] = ['run', '--python', '3.11'];
    if (requestedMode === 'auto') {
      // Only run immediately if Demucs wheels are already cached locally so auto runs never stall
      uvArgs.push('--offline');
    }
    if (hw.isBlackwell) {
      uvArgs.push('--extra-index-url', 'https://download.pytorch.org/whl/cu128');
      uvArgs.push('--index-strategy', 'unsafe-best-match');
    }
    uvArgs.push(
      getDemucsScriptPath(),
      '--input',
      absInput,
      '--out-vocals',
      absVocals,
      '--out-ambience',
      absAmbience,
      '--device',
      device,
    );

    const demucsTimeoutMs = requestedMode === 'demucs_htdemucs' ? 90_000 : 35_000;
    const demucsRes = await runSubprocess('uv', uvArgs, { timeoutMs: demucsTimeoutMs });
    const parsed = parseJsonLastLine(demucsRes.stdout);

    if (
      demucsRes.code === 0 &&
      parsed?.ok === true &&
      (await fileNonEmpty(absVocals, 64)) &&
      (await fileNonEmpty(absAmbience, 64))
    ) {
      actualMode = 'demucs_htdemucs';
      if (Array.isArray(parsed.warnings)) {
        for (const w of parsed.warnings) {
          if (typeof w === 'string' && w.trim()) warnings.push(w);
        }
      }
    } else {
      fallbackUsed = true;
      const reason =
        (typeof parsed?.error === 'string' && parsed.error) ||
        demucsRes.stderr.trim().slice(-240) ||
        `Demucs exited with code ${demucsRes.code}`;
      warnings.push(
        `Demucs htdemucs not cached or failed (${reason}); fell back cleanly to ffmpeg_fast.`,
      );
      await runFfmpegFastStemSplit({
        absInput,
        absVocals,
        absAmbience,
        fallbackDurationSec: fallbackDur,
        ffmpegAvailable: hw.ffmpegAvailable,
        hasAudioStream: probe.hasAudio,
        warnings,
      });
    }
  } else {
    if (requestedMode === 'demucs_htdemucs' && !hw.uvAvailable) {
      fallbackUsed = true;
      warnings.push('uv is not available on host; fell back cleanly from Demucs to ffmpeg_fast.');
    }
    await runFfmpegFastStemSplit({
      absInput,
      absVocals,
      absAmbience,
      fallbackDurationSec: fallbackDur,
      ffmpegAvailable: hw.ffmpegAvailable,
      hasAudioStream: probe.hasAudio,
      warnings,
    });
  }

  const latestSb = await projectStore.getStoryboard(safeProject, safeEp);
  const targetShot = latestSb.shots.find((s) => s.id === initialShot.id) ?? initialShot;

  targetShot.audioTracks = {
    ...targetShot.audioTracks,
    vocalsStemPath: vocalsRel,
    ambienceStemPath: ambienceRel,
    stemMode: actualMode,
  };

  await projectStore.saveStoryboard(safeProject, safeEp, latestSb);

  params.broadcastWs?.({
    type: 'audio:processed',
    projectId: safeProject,
    episodeId: safeEp,
    shotId: targetShot.id,
    relativePath: ambienceRel,
    message:
      actualMode === 'demucs_htdemucs'
        ? `Demucs htdemucs stem separation completed (${targetShot.id})`
        : `Fast FFmpeg stem isolation completed (${targetShot.id})`,
  });

  return {
    ok: true,
    projectId: safeProject,
    episodeId: safeEp,
    shotId: targetShot.id,
    vocalsStemPath: vocalsRel,
    ambienceStemPath: ambienceRel,
    stemMode: actualMode,
    fallbackUsed,
    warnings,
    audioTracks: targetShot.audioTracks,
    shot: targetShot,
  };
}
