import crypto from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { STUDIO_DIRS } from '../../shared/presets';
import type {
  ExportResult,
  LocalComputeSettings,
  ProjectMeta,
  SeriesBible,
  Storyboard,
} from '../../shared/types';
import { encodeMediaUrl, sanitizeFileName, sanitizeSlug } from '../services/projectStore';
import {
  buildSrtFromTimeline,
  computeUnmutedBgmIntervals,
  getEpisodeExportDir,
  resolveEpisodeTimeline,
} from './exportHelpers';

export interface ExportJianyingParams {
  project: ProjectMeta;
  storyboard: Storyboard;
  bible: SeriesBible;
  settings: LocalComputeSettings;
}

const MICROSECONDS_PER_SEC = 1_000_000;

function toUs(seconds: number): number {
  return Math.max(0, Math.round(seconds * MICROSECONDS_PER_SEC));
}

function makeUuid(): string {
  return crypto.randomUUID().toUpperCase();
}

function normalizeDraftPath(p: string): string {
  return p.replace(/\\/g, '/');
}

async function isWritableDirectory(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dirPath);
    if (!stat.isDirectory()) return false;
    await fs.access(dirPath, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

interface JianyingVideoMaterial {
  id: string;
  type: 'video' | 'photo';
  path: string;
  material_name: string;
  width: number;
  height: number;
  duration: number;
  has_audio: boolean;
  crop_ratio: string;
  category_name: string;
  check_flag: number;
}

interface JianyingAudioMaterial {
  id: string;
  type: 'extract_music' | 'music';
  path: string;
  name: string;
  duration: number;
  music_id: string;
  category_name: string;
  check_flag: number;
}

interface JianyingTextMaterial {
  id: string;
  type: 'subtitle';
  content: string;
  alignment: number;
  font_size: number;
  text_color: string;
  text_alpha: number;
  letter_spacing: number;
  line_spacing: number;
  check_flag: number;
}

interface JianyingSpeedMaterial {
  id: string;
  type: 'speed';
  speed: number;
  mode: number;
}

interface JianyingCanvasMaterial {
  id: string;
  type: 'canvas_color';
  color: string;
}

interface JianyingSegment {
  id: string;
  material_id: string;
  target_timerange: { start: number; duration: number };
  source_timerange: { start: number; duration: number } | null;
  speed: number;
  volume: number;
  visible: boolean;
  extra_material_refs: string[];
  render_index: number;
  clip?: {
    alpha: number;
    flip: { horizontal: boolean; vertical: boolean };
    rotation: number;
    scale: { x: number; y: number };
    transform: { x: number; y: number };
  };
}

interface JianyingTrack {
  id: string;
  type: 'video' | 'text' | 'audio';
  name: string;
  attribute: number;
  flag: number;
  segments: JianyingSegment[];
}

function buildDraftPairForFolder(params: {
  draftId: string;
  draftName: string;
  draftFolderAbs: string;
  width: number;
  height: number;
  ratioTag: string;
  totalDurationUs: number;
  nowUs: number;
  coverRelAsset: string;
  videoMaterials: Array<Omit<JianyingVideoMaterial, 'path'> & { assetFileName: string }>;
  audioMaterials: Array<Omit<JianyingAudioMaterial, 'path'> & { assetFileName: string }>;
  textMaterials: JianyingTextMaterial[];
  speedMaterials: JianyingSpeedMaterial[];
  canvasMaterials: JianyingCanvasMaterial[];
  tracks: JianyingTrack[];
}): {
  draftContent: Record<string, unknown>;
  draftMetaInfo: Record<string, unknown>;
} {
  const {
    draftId,
    draftName,
    draftFolderAbs,
    width,
    height,
    ratioTag,
    totalDurationUs,
    nowUs,
    coverRelAsset,
    videoMaterials,
    audioMaterials,
    textMaterials,
    speedMaterials,
    canvasMaterials,
    tracks,
  } = params;

  const assetsDir = path.join(draftFolderAbs, 'assets');
  const resolvedVideos: JianyingVideoMaterial[] = videoMaterials.map((v) => {
    const { assetFileName, ...rest } = v;
    return {
      ...rest,
      path: normalizeDraftPath(path.join(assetsDir, assetFileName)),
    };
  });

  const resolvedAudios: JianyingAudioMaterial[] = audioMaterials.map((a) => {
    const { assetFileName, ...rest } = a;
    return {
      ...rest,
      path: normalizeDraftPath(path.join(assetsDir, assetFileName)),
    };
  });

  const draftContent: Record<string, unknown> = {
    id: draftId,
    name: draftName,
    version: 360000,
    new_version: '110.0.0',
    fps: 24.0,
    duration: totalDurationUs,
    render_index_track_mode_on: true,
    canvas_config: {
      width,
      height,
      ratio: ratioTag,
    },
    config: {
      maintrack_adsorb: true,
      subtitle_recognition_id: '',
      video_mute: false,
    },
    platform: {
      os: process.platform === 'darwin' ? 'mac' : 'windows',
      app_id: 3704,
      app_version: '5.9.0',
    },
    materials: {
      videos: resolvedVideos,
      audios: resolvedAudios,
      texts: textMaterials,
      speeds: speedMaterials,
      canvases: canvasMaterials,
      effects: [],
      transitions: [],
      stickers: [],
      sound_channel_mappings: [],
      vocal_separations: [],
    },
    tracks,
  };

  const draftMetaInfo: Record<string, unknown> = {
    draft_id: draftId,
    draft_name: draftName,
    draft_fold_path: normalizeDraftPath(draftFolderAbs),
    draft_root_path: normalizeDraftPath(path.dirname(draftFolderAbs)),
    draft_cover: coverRelAsset
      ? normalizeDraftPath(path.join(assetsDir, coverRelAsset))
      : '',
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_duration: totalDurationUs,
    draft_is_invisible: false,
    draft_timeline_materials_size_: resolvedVideos.length + resolvedAudios.length,
    draft_materials: [
      {
        type: 0,
        value: resolvedVideos.map((v) => ({
          id: v.id,
          file_Path: v.path,
          metetype: v.type,
          duration: v.duration,
          width: v.width,
          height: v.height,
          extra_info: v.material_name,
        })),
      },
      {
        type: 1,
        value: [],
      },
      {
        type: 2,
        value: resolvedAudios.map((a) => ({
          id: a.id,
          file_Path: a.path,
          metetype: 'music',
          duration: a.duration,
          extra_info: a.name,
        })),
      },
    ],
  };

  return { draftContent, draftMetaInfo };
}

/**
 * Exports a plain-text JianYing Pro 5.9 / CapCut multi-track draft directory into:
 * `projects/<id>/episodes/<epId>/exports/jianying_drafts/<id>_<epId>/`
 * and mirrors a ready-to-open copy into `settings.jianyingDraftRoot` when accessible.
 */
export async function exportEpisodeJianying(params: ExportJianyingParams): Promise<ExportResult> {
  const { project, storyboard, bible, settings } = params;
  const safeProjectId = sanitizeSlug(project.id);
  const safeEpisodeId = sanitizeSlug(storyboard.episodeId, 'ep01');
  const exportDir = getEpisodeExportDir(safeProjectId, safeEpisodeId);
  const draftFolderName = `${safeProjectId}_${safeEpisodeId}`;
  const localDraftDir = path.join(exportDir, 'jianying_drafts', draftFolderName);
  const localAssetsDir = path.join(localDraftDir, 'assets');
  const warnings: string[] = [];

  await fs.mkdir(localAssetsDir, { recursive: true });

  const timeline = await resolveEpisodeTimeline({
    project,
    storyboard,
    bible,
    exportDir,
    warnings,
  });

  const { aspectSpec, items, totalDurationSec, activeBgm } = timeline;
  const totalDurationUs = toUs(totalDurationSec);
  const nowUs = Date.now() * 1000;
  const draftId = makeUuid();

  const copiedAssetBySource = new Map<string, string>();
  const stageAssetCopy = async (srcAbs: string, prefix: string): Promise<string> => {
    const normKey = path.normalize(srcAbs);
    const existingName = copiedAssetBySource.get(normKey);
    if (existingName) return existingName;

    const cleanName = `${prefix}_${sanitizeFileName(path.basename(srcAbs))}`;
    await fs.copyFile(srcAbs, path.join(localAssetsDir, cleanName));
    copiedAssetBySource.set(normKey, cleanName);
    return cleanName;
  };

  const videoMaterials: Array<Omit<JianyingVideoMaterial, 'path'> & { assetFileName: string }> = [];
  const audioMaterials: Array<Omit<JianyingAudioMaterial, 'path'> & { assetFileName: string }> = [];
  const textMaterials: JianyingTextMaterial[] = [];
  const speedMaterials: JianyingSpeedMaterial[] = [];
  const canvasMaterials: JianyingCanvasMaterial[] = [];

  const videoSegments: JianyingSegment[] = [];
  const subtitleSegments: JianyingSegment[] = [];
  const dialogueSegments: JianyingSegment[] = [];
  const ambienceSegments: JianyingSegment[] = [];

  let coverAssetName = '';

  for (const item of items) {
    const startUs = toUs(item.startSec);
    const durUs = Math.max(100_000, toUs(item.durationSec));
    const trimInUs = toUs(item.trimInSec);

    const visualFileName = await stageAssetCopy(item.visualAbsPath, `s${item.shotIndex}_v`);
    if (!coverAssetName) {
      coverAssetName = visualFileName;
    }

    const vidMatId = makeUuid();
    const vidSpeedId = makeUuid();
    const vidCanvasId = makeUuid();

    const physicalVideoUs =
      item.visualKind === 'video' && item.visualSourceDurationSec !== undefined
        ? Math.max(100_000, toUs(item.visualSourceDurationSec))
        : undefined;
    const clampedTrimInUs =
      item.visualKind === 'video'
        ? physicalVideoUs !== undefined
          ? Math.min(trimInUs, Math.max(0, physicalVideoUs - 100_000))
          : trimInUs
        : 0;
    const clampedSourceDurUs =
      item.visualKind === 'video' && physicalVideoUs !== undefined
        ? Math.max(100_000, Math.min(durUs, physicalVideoUs - clampedTrimInUs))
        : durUs;
    if (
      item.visualKind === 'video' &&
      physicalVideoUs !== undefined &&
      clampedSourceDurUs < durUs
    ) {
      warnings.push(
        `Shot #${item.shot.index} (${item.shot.id}) trimmed span exceeded physical video length (${item.visualSourceDurationSec!.toFixed(2)}s); clamped JianYing source_timerange to available media.`,
      );
    }

    videoMaterials.push({
      id: vidMatId,
      type: item.visualKind === 'video' ? 'video' : 'photo',
      assetFileName: visualFileName,
      material_name: visualFileName,
      width: aspectSpec.width,
      height: aspectSpec.height,
      duration:
        item.visualKind === 'video'
          ? physicalVideoUs ?? clampedTrimInUs + clampedSourceDurUs
          : 10_800_000_000,
      has_audio: item.visualKind === 'video' && item.visualHasEmbeddedAudio,
      crop_ratio: 'free',
      category_name: 'local',
      check_flag: 63487,
    });
    speedMaterials.push({ id: vidSpeedId, type: 'speed', speed: 1.0, mode: 0 });
    canvasMaterials.push({ id: vidCanvasId, type: 'canvas_color', color: '#000000' });

    const hasSeparateStems = Boolean(item.dialogueAbsPath || item.ambienceAbsPath);
    videoSegments.push({
      id: makeUuid(),
      material_id: vidMatId,
      target_timerange: { start: startUs, duration: clampedSourceDurUs },
      source_timerange: {
        start: clampedTrimInUs,
        duration: clampedSourceDurUs,
      },
      speed: 1.0,
      volume: hasSeparateStems ? 0.0 : 1.0,
      visible: true,
      extra_material_refs: [vidSpeedId, vidCanvasId],
      render_index: 0,
      clip: {
        alpha: 1.0,
        flip: { horizontal: false, vertical: false },
        rotation: 0.0,
        scale: { x: 1.0, y: 1.0 },
        transform: { x: 0.0, y: 0.0 },
      },
    });

    // Track 2: Subtitle text segment
    if (item.dialogueText) {
      const txtMatId = makeUuid();
      const richContent = JSON.stringify({
        text: item.dialogueText,
        styles: [
          {
            fill: { content: { solid: { color: [1, 1, 1] } } },
            range: [0, item.dialogueText.length],
            size: 7,
            strokes: [{ content: { solid: { color: [0, 0, 0] } }, width: 0.08 }],
          },
        ],
      });

      textMaterials.push({
        id: txtMatId,
        type: 'subtitle',
        content: richContent,
        alignment: 1,
        font_size: 7.0,
        text_color: '#FFFFFF',
        text_alpha: 1.0,
        letter_spacing: 0.0,
        line_spacing: 0.02,
        check_flag: 7,
      });

      subtitleSegments.push({
        id: makeUuid(),
        material_id: txtMatId,
        target_timerange: { start: startUs, duration: durUs },
        source_timerange: null,
        speed: 1.0,
        volume: 1.0,
        visible: true,
        extra_material_refs: [],
        render_index: 14000 + item.shotIndex,
        clip: {
          alpha: 1.0,
          flip: { horizontal: false, vertical: false },
          rotation: 0.0,
          scale: { x: 1.0, y: 1.0 },
          transform: { x: 0.0, y: -0.78 },
        },
      });
    }

    // Track 3: Dialogue audio segment
    if (item.dialogueAbsPath) {
      const dlgFileName = await stageAssetCopy(item.dialogueAbsPath, `s${item.shotIndex}_dlg`);
      const dlgMatId = makeUuid();
      const dlgSpeedId = makeUuid();

      audioMaterials.push({
        id: dlgMatId,
        type: 'extract_music',
        assetFileName: dlgFileName,
        name: dlgFileName,
        duration: durUs,
        music_id: '',
        category_name: 'local',
        check_flag: 1,
      });
      speedMaterials.push({ id: dlgSpeedId, type: 'speed', speed: 1.0, mode: 0 });

      dialogueSegments.push({
        id: makeUuid(),
        material_id: dlgMatId,
        target_timerange: { start: startUs, duration: durUs },
        source_timerange: { start: 0, duration: durUs },
        speed: 1.0,
        volume: 1.0,
        visible: true,
        extra_material_refs: [dlgSpeedId],
        render_index: 0,
      });
    }

    // Track 4: Ambience audio segment (ducked under dialogue)
    if (item.ambienceAbsPath) {
      const ambFileName = await stageAssetCopy(item.ambienceAbsPath, `s${item.shotIndex}_amb`);
      const ambMatId = makeUuid();
      const ambSpeedId = makeUuid();

      audioMaterials.push({
        id: ambMatId,
        type: 'music',
        assetFileName: ambFileName,
        name: ambFileName,
        duration: durUs,
        music_id: '',
        category_name: 'local',
        check_flag: 1,
      });
      speedMaterials.push({ id: ambSpeedId, type: 'speed', speed: 1.0, mode: 0 });

      ambienceSegments.push({
        id: makeUuid(),
        material_id: ambMatId,
        target_timerange: { start: startUs, duration: durUs },
        source_timerange: { start: 0, duration: durUs },
        speed: 1.0,
        volume: item.dialogueAbsPath || item.dialogueText ? 0.35 : 0.85,
        visible: true,
        extra_material_refs: [ambSpeedId],
        render_index: 0,
      });
    }
  }

  // 4 distinct tracks: video, text subtitles, audio dialogue, audio ambience
  const tracks: JianyingTrack[] = [
    {
      id: makeUuid(),
      type: 'video',
      name: 'V1_Main_Storyboard',
      attribute: 0,
      flag: 0,
      segments: videoSegments,
    },
    {
      id: makeUuid(),
      type: 'text',
      name: 'S1_Dialogue_Subtitles',
      attribute: 0,
      flag: 0,
      segments: subtitleSegments,
    },
    {
      id: makeUuid(),
      type: 'audio',
      name: 'A1_Character_Dialogue',
      attribute: 0,
      flag: 0,
      segments: dialogueSegments,
    },
    {
      id: makeUuid(),
      type: 'audio',
      name: 'A2_Pure_Ambience',
      attribute: 0,
      flag: 0,
      segments: ambienceSegments,
    },
  ];

  if (activeBgm && totalDurationSec > 0.2) {
    const bgmFileName = await stageAssetCopy(activeBgm.absPath, 'ep_bgm');
    const bgmMatId = makeUuid();
    const bgmSpeedId = makeUuid();
    audioMaterials.push({
      id: bgmMatId,
      type: 'music',
      assetFileName: bgmFileName,
      name: activeBgm.title || bgmFileName,
      duration: Math.max(totalDurationUs, 180_000_000),
      music_id: '',
      category_name: 'local',
      check_flag: 1,
    });
    speedMaterials.push({ id: bgmSpeedId, type: 'speed', speed: 1.0, mode: 0 });

    const bgmIntervals = computeUnmutedBgmIntervals(totalDurationSec, activeBgm.muteWindows);
    const bgmSegments: JianyingSegment[] = [];
    let prevBgmEndUs = 0;
    for (const seg of bgmIntervals) {
      const segStartUs = Math.max(prevBgmEndUs, toUs(seg.startSec));
      const segEndUs = Math.min(totalDurationUs, toUs(seg.startSec + seg.durationSec));
      const segDurUs = segEndUs - segStartUs;
      if (segDurUs < 40_000) continue;
      prevBgmEndUs = segEndUs;
      bgmSegments.push({
        id: makeUuid(),
        material_id: bgmMatId,
        target_timerange: { start: segStartUs, duration: segDurUs },
        source_timerange: { start: segStartUs, duration: segDurUs },
        speed: 1.0,
        volume: Math.max(0.05, Math.min(1.0, activeBgm.linearGain)),
        visible: true,
        extra_material_refs: [bgmSpeedId],
        render_index: 0,
      });
    }

    if (bgmSegments.length > 0) {
      tracks.push({
        id: makeUuid(),
        type: 'audio',
        name: 'A3_Flow_Music_Score',
        attribute: 0,
        flag: 0,
        segments: bgmSegments,
      });
    }
  }

  const ratioTag =
    project.aspectRatio === '9:16'
      ? '9:16'
      : project.aspectRatio === '16:9'
        ? '16:9'
        : '2.39:1';
  const draftName = `${project.title} - ${storyboard.title}`;

  const localBuilt = buildDraftPairForFolder({
    draftId,
    draftName,
    draftFolderAbs: localDraftDir,
    width: aspectSpec.width,
    height: aspectSpec.height,
    ratioTag,
    totalDurationUs,
    nowUs,
    coverRelAsset: coverAssetName,
    videoMaterials,
    audioMaterials,
    textMaterials,
    speedMaterials,
    canvasMaterials,
    tracks,
  });

  const srtPath = path.join(localDraftDir, `${draftFolderName}.srt`);
  const { srtContent } = buildSrtFromTimeline(items);

  await Promise.all([
    fs.writeFile(
      path.join(localDraftDir, 'draft_content.json'),
      `${JSON.stringify(localBuilt.draftContent, null, 2)}\n`,
      'utf8',
    ),
    fs.writeFile(
      path.join(localDraftDir, 'draft_meta_info.json'),
      `${JSON.stringify(localBuilt.draftMetaInfo, null, 2)}\n`,
      'utf8',
    ),
    fs.writeFile(srtPath, srtContent, 'utf8'),
  ]);

  // Mirror draft directory to `settings.jianyingDraftRoot` when non-empty and accessible
  const externalRoot = settings.jianyingDraftRoot.trim();
  if (externalRoot) {
    if (await isWritableDirectory(externalRoot)) {
      try {
        const targetExternalDir = path.join(externalRoot, draftFolderName);
        await fs.mkdir(path.join(targetExternalDir, 'assets'), { recursive: true });
        await fs.cp(localAssetsDir, path.join(targetExternalDir, 'assets'), {
          recursive: true,
          force: true,
        });

        const syncedBuilt = buildDraftPairForFolder({
          draftId,
          draftName,
          draftFolderAbs: targetExternalDir,
          width: aspectSpec.width,
          height: aspectSpec.height,
          ratioTag,
          totalDurationUs,
          nowUs,
          coverRelAsset: coverAssetName,
          videoMaterials,
          audioMaterials,
          textMaterials,
          speedMaterials,
          canvasMaterials,
          tracks,
        });

        await Promise.all([
          fs.writeFile(
            path.join(targetExternalDir, 'draft_content.json'),
            `${JSON.stringify(syncedBuilt.draftContent, null, 2)}\n`,
            'utf8',
          ),
          fs.writeFile(
            path.join(targetExternalDir, 'draft_meta_info.json'),
            `${JSON.stringify(syncedBuilt.draftMetaInfo, null, 2)}\n`,
            'utf8',
          ),
        ]);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        warnings.push(`Failed to mirror draft to jianyingDraftRoot (${externalRoot}): ${reason}`);
      }
    } else {
      warnings.push(
        `Configured jianyingDraftRoot (${externalRoot}) is not present on this machine; saved full plain-text draft inside project exports.`,
      );
    }
  }

  return {
    format: 'jianying',
    projectId: safeProjectId,
    episodeId: safeEpisodeId,
    outputPath: localDraftDir,
    relativeUrl: encodeMediaUrl(
      safeProjectId,
      path.posix.join(STUDIO_DIRS.exports, 'jianying_drafts', draftFolderName, 'draft_content.json'),
    ),
    subtitlePath: srtPath,
    durationSec: totalDurationSec,
    shotCount: items.length,
    createdAt: new Date().toISOString(),
    warnings,
  };
}
