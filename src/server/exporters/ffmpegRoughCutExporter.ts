import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { STUDIO_DIRS } from '../../shared/presets';
import type {
  EncoderOverride,
  ExportResult,
  HardwareProfile,
  LocalComputeSettings,
  ProjectMeta,
  SeriesBible,
  Storyboard,
  VideoEncoderId,
} from '../../shared/types';
import { encodeMediaUrl, sanitizeSlug } from '../services/projectStore';
import {
  buildSrtFromTimeline,
  fileExistsNonEmpty,
  getEpisodeExportDir,
  resolveEpisodeTimeline,
  type ResolvedShotTimelineItem,
} from './exportHelpers';

export interface DuckingTimelineItem {
  startSec: number;
  durationSec: number;
  dialogueAbsPath?: string;
  dialogueDurationSec?: number;
  dialogueText?: string;
}

export interface BgmDuckingFilterParams {
  items: ReadonlyArray<DuckingTimelineItem>;
  totalDurationSec: number;
  baseLinearGain: number;
  duckUnderDialogue: boolean;
  muteWindows: ReadonlyArray<{ startSec: number; endSec: number }>;
  duckFactor?: number;
  attackSec?: number;
  releaseSec?: number;
}

/**
 * Pure builder for Track A3 BGM FFmpeg audio filters:
 * - Anchors ducking intervals to each shot's real spoken dialogue duration (`dialogueDurationSec`)
 *   clamped within the shot's timeline slice (falling back to shot duration when unknown).
 * - Merges intervals whose attack/release ramps would overlap to avoid double-ducking pumps.
 * - Emits smooth piecewise-linear `volume='...':eval=frame` attack/release envelopes.
 * - Preserves `BgmMuteWindow` `-∞ dB` silence windows (`volume=0:enable='between(t,s,e)'`).
 */
export function buildBgmDuckingFilterExpressions(params: BgmDuckingFilterParams): string[] {
  const {
    items,
    totalDurationSec,
    baseLinearGain,
    duckUnderDialogue,
    muteWindows,
    duckFactor = 0.3,
    attackSec = 0.15,
    releaseSec = 0.35,
  } = params;

  const totDurStr = Math.max(0.05, totalDurationSec).toFixed(3);
  const filters: string[] = [
    'aresample=48000',
    'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo',
    `atrim=0:${totDurStr}`,
    'asetpts=PTS-STARTPTS',
    `volume=${(baseLinearGain * 2.0).toFixed(3)}`,
  ];

  if (duckUnderDialogue) {
    const rawIntervals: Array<{ startSec: number; endSec: number }> = [];
    for (const it of items) {
      if (!it.dialogueAbsPath && !it.dialogueText?.trim()) continue;
      const start = Math.max(0, Math.min(totalDurationSec, it.startSec));
      const spokenDur =
        typeof it.dialogueDurationSec === 'number' &&
        Number.isFinite(it.dialogueDurationSec) &&
        it.dialogueDurationSec > 0
          ? Math.min(it.durationSec, it.dialogueDurationSec)
          : it.durationSec;
      const end = Math.max(start, Math.min(totalDurationSec, start + spokenDur));
      if (end - start >= 0.05) {
        rawIntervals.push({ startSec: start, endSec: end });
      }
    }

    rawIntervals.sort((a, b) => a.startSec - b.startSec);
    const merged: Array<{ startSec: number; endSec: number }> = [];
    const mergeGap = attackSec + releaseSec;
    for (const iv of rawIntervals) {
      const prev = merged[merged.length - 1];
      if (prev && iv.startSec <= prev.endSec + mergeGap) {
        prev.endSec = Math.max(prev.endSec, iv.endSec);
      } else {
        merged.push({ ...iv });
      }
    }

    const duckStr = duckFactor.toFixed(2);
    const dropStr = (1 - duckFactor).toFixed(2);
    for (const iv of merged) {
      const s0 = Math.max(0, iv.startSec - attackSec);
      const e1 = Math.min(totalDurationSec, iv.endSec + releaseSec);
      const sStr = iv.startSec.toFixed(3);
      const eStr = iv.endSec.toFixed(3);
      const s0Str = s0.toFixed(3);
      const e1Str = e1.toFixed(3);
      const attackSpan = iv.startSec - s0;
      const releaseSpan = e1 - iv.endSec;

      let expr = '1';
      if (releaseSpan >= 0.01) {
        expr = `if(between(t,${eStr},${e1Str}),${duckStr}+${dropStr}*(t-${eStr})/${releaseSpan.toFixed(3)},${expr})`;
      }
      if (attackSpan >= 0.01) {
        expr = `if(between(t,${s0Str},${sStr}),1-${dropStr}*(t-${s0Str})/${attackSpan.toFixed(3)},${expr})`;
      }
      expr = `if(between(t,${sStr},${eStr}),${duckStr},${expr})`;
      filters.push(`volume='${expr}':eval=frame`);
    }
  }

  for (const mw of muteWindows) {
    const s = Math.max(0, mw.startSec).toFixed(2);
    const e = Math.min(totalDurationSec, mw.endSec).toFixed(2);
    if (Number(e) > Number(s)) {
      filters.push(`volume=0:enable='between(t,${s},${e})'`);
    }
  }

  return filters;
}

export interface ExportRoughCutParams {
  project: ProjectMeta;
  storyboard: Storyboard;
  bible: SeriesBible;
  hardware: HardwareProfile;
  settings: LocalComputeSettings;
  encoderOverride?: EncoderOverride;
  onProgress?: (progress: number, message: string) => void;
}

interface FfmpegRunOutcome {
  ok: boolean;
  stderr: string;
}

function runFfmpegInCwd(
  args: readonly string[],
  cwd: string,
  timeoutMs = 120_000,
): Promise<FfmpegRunOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let stderrBuf = '';

    const child = spawn('ffmpeg', [...args], {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < 8192) {
        stderrBuf += chunk.toString('utf8');
      }
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        resolve({ ok: false, stderr: `${stderrBuf}\nFFmpeg timed out after ${timeoutMs}ms` });
      }
    }, timeoutMs);

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, stderr: err.message });
      }
    });

    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: code === 0, stderr: stderrBuf.trim() });
      }
    });
  });
}

function probeHasAudioStream(mediaAbsPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'a:0',
        '-show_entries',
        'stream=codec_type',
        '-of',
        'csv=p=0',
        mediaAbsPath,
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );

    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.on('error', () => resolve(false));
    child.on('close', (code) => {
      resolve(code === 0 && out.trim().includes('audio'));
    });
  });
}

function buildVideoEncoderArgs(encoder: VideoEncoderId): string[] {
  switch (encoder) {
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '23', '-pix_fmt', 'yuv420p'];
    case 'h264_videotoolbox':
      return ['-c:v', 'h264_videotoolbox', '-b:v', '6M', '-pix_fmt', 'yuv420p'];
    case 'h264_amf':
      return ['-c:v', 'h264_amf', '-quality', 'balanced', '-pix_fmt', 'yuv420p'];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-global_quality', '23', '-pix_fmt', 'yuv420p'];
    case 'libx264':
    default:
      return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p'];
  }
}

function toSafeExporterInputArg(exportDir: string, targetAbsPath: string): string {
  const rel = path.relative(exportDir, targetAbsPath);
  if (rel && !path.isAbsolute(rel)) {
    return rel.replace(/\\/g, '/');
  }
  return targetAbsPath;
}

async function renderNormalizedSegment(params: {
  item: ResolvedShotTimelineItem;
  segFileName: string;
  exportDir: string;
  width: number;
  height: number;
  encoder: VideoEncoderId;
}): Promise<{ ok: boolean; encoderUsed: VideoEncoderId; stderr: string }> {
  const { item, segFileName, exportDir, width, height, encoder } = params;
  const durStr = item.durationSec.toFixed(3);
  const trimInStr = item.trimInSec.toFixed(3);

  const vFilterParts = [
    `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=0x080c14`,
    'setsar=1',
    'fps=24',
  ];
  if (item.visualKind === 'video') {
    // Freeze the final frame when requested duration exceeds available source tail
    // (matches TimelineDock browser preview and never loops trimmed-out 0..trimInSec footage!).
    vFilterParts.push(`tpad=stop_mode=clone:stop_duration=${durStr}`, `trim=duration=${durStr}`, 'setpts=PTS-STARTPTS');
  }
  vFilterParts.push('format=yuv420p');
  const vFilter = vFilterParts.join(',');

  const visualInputArg = toSafeExporterInputArg(exportDir, item.visualAbsPath);
  const inputArgs: string[] = [];

  if (item.visualKind === 'video') {
    if (item.trimInSec > 0) {
      inputArgs.push('-ss', trimInStr);
    }
    inputArgs.push('-t', durStr, '-i', visualInputArg);
  } else {
    inputArgs.push('-loop', '1', '-framerate', '24', '-t', durStr, '-i', visualInputArg);
  }

  let audioMapArgs: string[] = [];

  if (item.dialogueAbsPath && item.ambienceAbsPath) {
    // Dialogue (1.0 gain) + Ducked Ambience (0.45 gain).
    // Because both padded stereo streams stay active across the whole duration, `amix=inputs=2`
    // divides sum by 2 on every FFmpeg version (4.x–7.x), so 2.0/2 = 1.0 and 0.90/2 = 0.45!
    const dlgArg = toSafeExporterInputArg(exportDir, item.dialogueAbsPath);
    const ambArg = toSafeExporterInputArg(exportDir, item.ambienceAbsPath);
    inputArgs.push('-i', dlgArg, '-stream_loop', '-1', '-t', durStr, '-i', ambArg);

    const filterComplex = [
      `[0:v]${vFilter}[vout]`,
      `[1:a]aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad=whole_dur=${durStr},atrim=0:${durStr},asetpts=PTS-STARTPTS,volume=2.0[dlg]`,
      `[2:a]aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad=whole_dur=${durStr},atrim=0:${durStr},asetpts=PTS-STARTPTS,volume=0.90[amb]`,
      `[dlg][amb]amix=inputs=2:duration=first:dropout_transition=0,alimiter=limit=0.96[aout]`,
    ].join(';');

    audioMapArgs = ['-filter_complex', filterComplex, '-map', '[vout]', '-map', '[aout]'];
  } else if (item.dialogueAbsPath) {
    const dlgArg = toSafeExporterInputArg(exportDir, item.dialogueAbsPath);
    inputArgs.push('-i', dlgArg);
    const filterComplex = [
      `[0:v]${vFilter}[vout]`,
      `[1:a]aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad=whole_dur=${durStr},atrim=0:${durStr},asetpts=PTS-STARTPTS,volume=1.0[aout]`,
    ].join(';');
    audioMapArgs = ['-filter_complex', filterComplex, '-map', '[vout]', '-map', '[aout]'];
  } else if (item.ambienceAbsPath) {
    const ambArg = toSafeExporterInputArg(exportDir, item.ambienceAbsPath);
    inputArgs.push('-stream_loop', '-1', '-t', durStr, '-i', ambArg);
    const filterComplex = [
      `[0:v]${vFilter}[vout]`,
      `[1:a]aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad=whole_dur=${durStr},atrim=0:${durStr},asetpts=PTS-STARTPTS,volume=0.85[aout]`,
    ].join(';');
    audioMapArgs = ['-filter_complex', filterComplex, '-map', '[vout]', '-map', '[aout]'];
  } else if (
    item.visualKind === 'video' &&
    item.visualHasEmbeddedAudio &&
    (await probeHasAudioStream(item.visualAbsPath))
  ) {
    const filterComplex = [
      `[0:v]${vFilter}[vout]`,
      `[0:a]aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad=whole_dur=${durStr},atrim=0:${durStr},asetpts=PTS-STARTPTS[aout]`,
    ].join(';');
    audioMapArgs = ['-filter_complex', filterComplex, '-map', '[vout]', '-map', '[aout]'];
  } else {
    inputArgs.push(
      '-f',
      'lavfi',
      '-t',
      durStr,
      '-i',
      'anullsrc=channel_layout=stereo:sample_rate=48000',
    );
    audioMapArgs = ['-vf', vFilter, '-map', '0:v:0', '-map', '1:a:0'];
  }

  const buildFullArgs = (enc: VideoEncoderId): string[] => [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    ...inputArgs,
    ...audioMapArgs,
    '-t',
    durStr,
    ...buildVideoEncoderArgs(enc),
    '-c:a',
    'aac',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-b:a',
    '160k',
    segFileName,
  ];

  const primaryRes = await runFfmpegInCwd(buildFullArgs(encoder), exportDir);
  if (primaryRes.ok && (await fileExistsNonEmpty(path.join(exportDir, segFileName)))) {
    return { ok: true, encoderUsed: encoder, stderr: '' };
  }

  if (encoder !== 'libx264') {
    const fallbackRes = await runFfmpegInCwd(buildFullArgs('libx264'), exportDir);
    if (fallbackRes.ok && (await fileExistsNonEmpty(path.join(exportDir, segFileName)))) {
      return { ok: true, encoderUsed: 'libx264', stderr: primaryRes.stderr };
    }
    return { ok: false, encoderUsed: 'libx264', stderr: fallbackRes.stderr || primaryRes.stderr };
  }

  return { ok: false, encoderUsed: encoder, stderr: primaryRes.stderr };
}

/**
 * Renders a hardware-accelerated subtitled H.264 `.mp4` rough cut:
 * - Per-shot normalization to `24fps` `yuv420p` `48000Hz` stereo AAC at exact `ASPECT_SPECS` even dimensions
 * - Mixes dialogue (`1.0` gain) + ducked ambience (`0.45` gain) or embedded/silent stereo fallback
 * - Writes `concat_list.txt` & `roughcut_subs.srt` directly inside `exports/` and runs `ffmpeg`
 *   with `cwd: exportDir` + pure ASCII relative filenames so Windows drive colons (`C:`) and
 *   Chinese directory names (`综合`) never break `libass`!
 */
export async function exportEpisodeRoughCutMp4(
  params: ExportRoughCutParams,
): Promise<ExportResult> {
  const { project, storyboard, bible, hardware, settings, encoderOverride, onProgress } = params;

  if (!hardware.ffmpegAvailable) {
    throw new Error('FFmpeg executable is not available on PATH; cannot render rough-cut MP4.');
  }

  const safeProjectId = sanitizeSlug(project.id);
  const safeEpisodeId = sanitizeSlug(storyboard.episodeId, 'ep01');
  const exportDir = getEpisodeExportDir(safeProjectId, safeEpisodeId);
  const warnings: string[] = [];

  await fs.mkdir(exportDir, { recursive: true });

  const timeline = await resolveEpisodeTimeline({
    project,
    storyboard,
    bible,
    exportDir,
    warnings,
  });

  const { aspectSpec, items, totalDurationSec, activeBgm } = timeline;
  if (items.length === 0) {
    throw new Error(`Episode ${safeEpisodeId} has 0 shots to render.`);
  }

  const effectiveOverride = encoderOverride ?? settings.preferredEncoderOverride;
  let activeEncoder: VideoEncoderId =
    effectiveOverride !== 'auto' ? effectiveOverride : hardware.preferredEncoder;
  let downgradedToSoftware = false;

  const segFileNames: string[] = [];

  try {
    for (let idx = 0; idx < items.length; idx += 1) {
      const item = items[idx]!;
      const segName = `_seg_${String(idx + 1).padStart(3, '0')}.mp4`;
      onProgress?.(
        Math.round(((idx + 0.2) / (items.length + 1)) * 100),
        `Normalizing shot #${item.shot.index} (${aspectSpec.width}x${aspectSpec.height})...`,
      );

      const segRes = await renderNormalizedSegment({
        item,
        segFileName: segName,
        exportDir,
        width: aspectSpec.width,
        height: aspectSpec.height,
        encoder: activeEncoder,
      });

      if (!segRes.ok) {
        throw new Error(
          `Failed normalizing shot #${item.shot.index} (${item.shot.id}): ${segRes.stderr}`,
        );
      }

      if (segRes.encoderUsed !== activeEncoder) {
        warnings.push(
          `Hardware encoder ${activeEncoder} returned non-zero on shot #${item.shot.index}; automatically fell back to libx264.`,
        );
        activeEncoder = 'libx264';
        downgradedToSoftware = true;
      }

      segFileNames.push(segName);
    }

    // Write pure ASCII relative filenames inside `exportDir`
    const concatFileName = 'concat_list.txt';
    const srtFileName = 'roughcut_subs.srt';
    const outputFileName = `${safeProjectId}_${safeEpisodeId}_roughcut.mp4`;

    const concatContent = `${segFileNames.map((f) => `file '${f}'`).join('\n')}\n`;
    const { srtContent, cueCount } = buildSrtFromTimeline(items);

    const concatAbsPath = path.join(exportDir, concatFileName);
    const srtAbsPath = path.join(exportDir, srtFileName);
    const outputAbsPath = path.join(exportDir, outputFileName);

    await Promise.all([
      fs.writeFile(concatAbsPath, concatContent, 'utf8'),
      fs.writeFile(srtAbsPath, srtContent, 'utf8'),
    ]);

    onProgress?.(85, `Concatenating & burning subtitles via ${activeEncoder}...`);

    const subtitleVf = "subtitles=roughcut_subs.srt:force_style='FontSize=18,Outline=2,MarginV=28'";

    const buildFinalArgs = (enc: VideoEncoderId, burnSubtitles: boolean): string[] => {
      const vfArgs =
        burnSubtitles && cueCount > 0 ? ['-vf', subtitleVf] : ['-vf', 'format=yuv420p'];
      return [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatFileName,
        ...vfArgs,
        ...buildVideoEncoderArgs(enc),
        '-c:a',
        'aac',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-b:a',
        '160k',
        '-movflags',
        '+faststart',
        outputFileName,
      ];
    };

    let finalRes = await runFfmpegInCwd(buildFinalArgs(activeEncoder, true), exportDir);

    if (!finalRes.ok && activeEncoder !== 'libx264') {
      if (!downgradedToSoftware) {
        warnings.push(
          `Hardware encoder ${activeEncoder} failed during final rough-cut pass; automatically retried with libx264.`,
        );
      }
      activeEncoder = 'libx264';
      finalRes = await runFfmpegInCwd(buildFinalArgs('libx264', true), exportDir);
    }

    // Secondary resilience fallback if stripped FFmpeg binary lacks `libass` subtitles filter
    if (!finalRes.ok && cueCount > 0) {
      const noSubRes = await runFfmpegInCwd(buildFinalArgs(activeEncoder, false), exportDir);
      if (noSubRes.ok) {
        warnings.push(
          'Host FFmpeg build does not include libass subtitles filter; rendered rough-cut MP4 with companion roughcut_subs.srt alongside.',
        );
        finalRes = noSubRes;
      }
    }

    if (!finalRes.ok || !(await fileExistsNonEmpty(outputAbsPath))) {
      throw new Error(`Rough-cut MP4 render failed: ${finalRes.stderr}`);
    }

    // Optional Track A3 pass: mix Flow Music BGM with dialogue auto-ducking & -∞ dB silence windows
    if (activeBgm && totalDurationSec > 0.2) {
      onProgress?.(94, `Mixing Track A3 BGM (${activeBgm.title}) with silence cut windows...`);
      const preBgmFileName = `_pre_bgm_${safeEpisodeId}.mp4`;
      const preBgmAbsPath = path.join(exportDir, preBgmFileName);
      try {
        await fs.rename(outputAbsPath, preBgmAbsPath);
        const bgmArg = toSafeExporterInputArg(exportDir, activeBgm.absPath);
        const totDurStr = totalDurationSec.toFixed(3);
        const bgmFilters = buildBgmDuckingFilterExpressions({
          items,
          totalDurationSec,
          baseLinearGain: activeBgm.linearGain,
          duckUnderDialogue: activeBgm.duckUnderDialogue,
          muteWindows: activeBgm.muteWindows,
        });

        const mixFilterComplex = [
          `[0:a]aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,volume=2.0[basea]`,
          `[1:a]${bgmFilters.join(',')}[bgma]`,
          `[basea][bgma]amix=inputs=2:duration=first:dropout_transition=0,alimiter=limit=0.96[aout]`,
        ].join(';');

        const mixArgs = [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          preBgmFileName,
          '-stream_loop',
          '-1',
          '-t',
          totDurStr,
          '-i',
          bgmArg,
          '-filter_complex',
          mixFilterComplex,
          '-map',
          '0:v:0',
          '-map',
          '[aout]',
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-b:a',
          '160k',
          '-movflags',
          '+faststart',
          outputFileName,
        ];

        const mixRes = await runFfmpegInCwd(mixArgs, exportDir);
        if (!mixRes.ok || !(await fileExistsNonEmpty(outputAbsPath))) {
          await fs.rename(preBgmAbsPath, outputAbsPath);
          warnings.push(`BGM Track A3 mix skipped (${mixRes.stderr.slice(0, 160)}).`);
        } else {
          await fs.rm(preBgmAbsPath, { force: true }).catch(() => {});
        }
      } catch (mixErr) {
        if (!(await fileExistsNonEmpty(outputAbsPath)) && (await fileExistsNonEmpty(preBgmAbsPath))) {
          await fs.rename(preBgmAbsPath, outputAbsPath).catch(() => {});
        }
        warnings.push(
          `BGM Track A3 mix skipped: ${mixErr instanceof Error ? mixErr.message : String(mixErr)}`,
        );
      }
    }

    onProgress?.(100, 'Rough-cut MP4 export complete.');

    return {
      format: 'ffmpeg_mp4',
      projectId: safeProjectId,
      episodeId: safeEpisodeId,
      outputPath: outputAbsPath,
      relativeUrl: encodeMediaUrl(safeProjectId, path.posix.join(STUDIO_DIRS.exports, outputFileName)),
      subtitlePath: srtAbsPath,
      encoderUsed: activeEncoder,
      durationSec: totalDurationSec,
      shotCount: items.length,
      createdAt: new Date().toISOString(),
      warnings,
    };
  } finally {
    // Clean up temporary per-shot segment files and concat list while preserving roughcut_subs.srt
    await Promise.all([
      ...segFileNames.map((seg) => fs.rm(path.join(exportDir, seg), { force: true }).catch(() => {})),
      fs.rm(path.join(exportDir, 'concat_list.txt'), { force: true }).catch(() => {}),
    ]);
  }
}
