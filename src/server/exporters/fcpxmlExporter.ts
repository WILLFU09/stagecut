import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { STUDIO_DIRS } from '../../shared/presets';
import type { ExportResult, ProjectMeta, SeriesBible, Storyboard } from '../../shared/types';
import { encodeMediaUrl, sanitizeSlug } from '../services/projectStore';
import {
  buildSrtFromTimeline,
  computeUnmutedBgmIntervals,
  escapeXml,
  EXPORT_FPS,
  formatFcpxmlRational,
  getEpisodeExportDir,
  resolveEpisodeTimeline,
} from './exportHelpers';

export interface ExportFcpxmlParams {
  project: ProjectMeta;
  storyboard: Storyboard;
  bible: SeriesBible;
}

interface FcpxmlAssetEntry {
  id: string;
  name: string;
  absPath: string;
  fileUri: string;
  kind: 'video' | 'image' | 'audio';
  durationFrames: number;
  hasEmbeddedAudio: boolean;
}

/**
 * Generates a DaVinci Resolve / Adobe Premiere Pro compliant multi-track FCPXML v1.9 package
 * (`<!DOCTYPE fcpxml><fcpxml version="1.9">`) + companion UTF-8 `.srt` in
 * `projects/<id>/episodes/<epId>/exports/`.
 *
 * Track architecture:
 * - Primary `<spine>`: V1 `<asset-clip>` (video) or `<video>` (still image fallback)
 * - `lane="1"`: `<title>` synchronized dialogue subtitles
 * - `lane="-1"`: `role="dialogue"` clean dialogue audio (`dialogueTtsPath` > `vocalsStemPath`)
 * - `lane="-2"`: `role="effects"` ducked ambience audio (`ambienceStemPath`)
 */
export async function exportEpisodeFcpxml(params: ExportFcpxmlParams): Promise<ExportResult> {
  const { project, storyboard, bible } = params;
  const safeProjectId = sanitizeSlug(project.id);
  const safeEpisodeId = sanitizeSlug(storyboard.episodeId, 'ep01');
  const exportDir = getEpisodeExportDir(safeProjectId, safeEpisodeId);
  const warnings: string[] = [];

  const timeline = await resolveEpisodeTimeline({
    project,
    storyboard,
    bible,
    exportDir,
    warnings,
  });

  const { aspectSpec, items, activeBgm } = timeline;

  // Deduplicate asset declarations across shots while keeping sufficient duration bounds
  const assetByKey = new Map<string, FcpxmlAssetEntry>();
  let nextResourceNum = 2;

  const registerAsset = (
    absPath: string,
    kind: 'video' | 'image' | 'audio',
    minFrames: number,
    hasEmbeddedAudio: boolean,
  ): FcpxmlAssetEntry => {
    const key = `${kind}::${path.normalize(absPath)}`;
    const existing = assetByKey.get(key);
    if (existing) {
      if (minFrames > existing.durationFrames) {
        existing.durationFrames = minFrames;
      }
      return existing;
    }
    const created: FcpxmlAssetEntry = {
      id: `r${nextResourceNum}`,
      name: path.basename(absPath),
      absPath,
      fileUri: pathToFileURL(absPath).href,
      kind,
      durationFrames: kind === 'image' ? 0 : Math.max(24, minFrames),
      hasEmbeddedAudio,
    };
    nextResourceNum += 1;
    assetByKey.set(key, created);
    return created;
  };

  // Pre-compute clamped per-item FCPXML clip durations so video assets & clips never claim
  // more frames than the physical source video file actually contains.
  const effectiveItems = items.map((item) => {
    if (item.visualKind === 'video' && item.visualSourceDurationSec !== undefined) {
      const physicalFrames = Math.max(1, Math.round(item.visualSourceDurationSec * EXPORT_FPS));
      const clampedTrimInFrames = Math.min(item.trimInFrames, Math.max(0, physicalFrames - 1));
      const maxPlayableFrames = Math.max(1, physicalFrames - clampedTrimInFrames);
      const clampedDurFrames = Math.min(item.durationFrames, maxPlayableFrames);
      if (clampedDurFrames < item.durationFrames) {
        warnings.push(
          `Shot #${item.shot.index} (${item.shot.id}) requested ${(item.durationFrames / EXPORT_FPS).toFixed(2)}s from trimIn=${(clampedTrimInFrames / EXPORT_FPS).toFixed(2)}s, exceeding physical video length ${item.visualSourceDurationSec.toFixed(2)}s; clamped FCPXML clip to ${(clampedDurFrames / EXPORT_FPS).toFixed(2)}s.`,
        );
      }
      return {
        ...item,
        trimInFrames: clampedTrimInFrames,
        durationFrames: clampedDurFrames,
        assetDurationFrames: physicalFrames,
      };
    }
    return {
      ...item,
      assetDurationFrames: item.trimInFrames + item.durationFrames,
    };
  });

  let actualSpineFrames = 0;
  const spineItems = effectiveItems.map((item) => {
    const startFrames = actualSpineFrames;
    actualSpineFrames += item.durationFrames;
    return { ...item, startFrames };
  });
  const effectiveTotalFrames = Math.max(24, actualSpineFrames);
  const effectiveTotalDurationSec = Number((actualSpineFrames / EXPORT_FPS).toFixed(3));

  for (const item of spineItems) {
    registerAsset(
      item.visualAbsPath,
      item.visualKind,
      item.assetDurationFrames,
      item.visualHasEmbeddedAudio,
    );
    if (item.dialogueAbsPath) {
      registerAsset(item.dialogueAbsPath, 'audio', item.durationFrames, true);
    }
    if (item.ambienceAbsPath) {
      registerAsset(item.ambienceAbsPath, 'audio', item.durationFrames, true);
    }
  }

  if (activeBgm) {
    registerAsset(activeBgm.absPath, 'audio', effectiveTotalFrames, true);
  }

  const formatName = `FFVideoFormat${aspectSpec.width}x${aspectSpec.height}p24`;
  const resourceLines: string[] = [
    `    <format id="r1" name="${escapeXml(formatName)}" frameDuration="100/2400s" width="${aspectSpec.width}" height="${aspectSpec.height}" colorSpace="1-1-1 (Rec. 709)"/>`,
    `    <effect id="r_basic_title" name="Basic Title" uid=".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti"/>`,
  ];

  for (const asset of assetByKey.values()) {
    const durAttr = formatFcpxmlRational(asset.durationFrames);
    if (asset.kind === 'video') {
      const audioAttrs = asset.hasEmbeddedAudio
        ? 'hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000"'
        : 'hasAudio="0"';
      resourceLines.push(
        `    <asset id="${asset.id}" name="${escapeXml(asset.name)}" src="${escapeXml(asset.fileUri)}" start="0s" duration="${durAttr}" hasVideo="1" ${audioAttrs} format="r1"/>`,
      );
    } else if (asset.kind === 'image') {
      resourceLines.push(
        `    <asset id="${asset.id}" name="${escapeXml(asset.name)}" src="${escapeXml(asset.fileUri)}" start="0s" duration="0s" hasVideo="1" format="r1"/>`,
      );
    } else {
      resourceLines.push(
        `    <asset id="${asset.id}" name="${escapeXml(asset.name)}" src="${escapeXml(asset.fileUri)}" start="0s" duration="${durAttr}" hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000"/>`,
      );
    }
  }

  const spineClipLines: string[] = [];

  for (const item of spineItems) {
    const visualAsset = assetByKey.get(`${item.visualKind}::${path.normalize(item.visualAbsPath)}`)!;
    const offsetRat = formatFcpxmlRational(item.startFrames);
    const durRat = formatFcpxmlRational(item.durationFrames);
    const startRat = formatFcpxmlRational(item.trimInFrames);
    const clipLabel = `#${item.shot.index} ${item.shot.title ?? item.shot.id}`;

    const attachedLines: string[] = [];
    const hasExternalAudio = Boolean(item.dialogueAbsPath || item.ambienceAbsPath);

    // Mute camera scratch audio if separated stems / TTS exist
    if (item.visualKind === 'video' && item.visualHasEmbeddedAudio && hasExternalAudio) {
      attachedLines.push(`              <adjust-volume amount="-96dB"/>`);
    }

    // Lane +1: Dialogue subtitle <title>
    if (item.dialogueText) {
      const styleId = `ts_shot_${item.shotIndex}`;
      const titleName = item.speakerName
        ? `${item.speakerName}: ${item.dialogueText.slice(0, 24)}`
        : item.dialogueText.slice(0, 28);
      attachedLines.push(
        `              <title name="${escapeXml(titleName)}" lane="1" offset="${startRat}" ref="r_basic_title" duration="${durRat}" start="0s">`,
        `                <text>`,
        `                  <text-style ref="${styleId}">${escapeXml(item.dialogueText)}</text-style>`,
        `                </text>`,
        `                <text-style-def id="${styleId}">`,
        `                  <text-style font="PingFang SC" fontSize="42" fontFace="Regular" fontColor="1 1 1 1" alignment="center"/>`,
        `                </text-style-def>`,
        `              </title>`,
      );
    }

    // Lane -1: Dialogue stem / TTS (role="dialogue")
    if (item.dialogueAbsPath) {
      const dlgAsset = assetByKey.get(`audio::${path.normalize(item.dialogueAbsPath)}`)!;
      attachedLines.push(
        `              <asset-clip name="${escapeXml(`${item.shot.id}_dialogue`)}" lane="-1" offset="${startRat}" ref="${dlgAsset.id}" duration="${durRat}" start="0s" role="dialogue"/>`,
      );
    }

    // Lane -2: Pure ambience stem (role="effects", ducked under dialogue)
    if (item.ambienceAbsPath) {
      const ambAsset = assetByKey.get(`audio::${path.normalize(item.ambienceAbsPath)}`)!;
      const gainDb = item.dialogueAbsPath || item.dialogueText ? '-8dB' : '-2dB';
      attachedLines.push(
        `              <asset-clip name="${escapeXml(`${item.shot.id}_ambience`)}" lane="-2" offset="${startRat}" ref="${ambAsset.id}" duration="${durRat}" start="0s" role="effects">`,
        `                <adjust-volume amount="${gainDb}"/>`,
        `              </asset-clip>`,
      );
    }

    // Lane -3: Episode-wide Flow Music BGM attached to first spine clip (respecting -∞ dB mute windows)
    if (item.shotIndex === 1 && activeBgm) {
      const bgmAsset = assetByKey.get(`audio::${path.normalize(activeBgm.absPath)}`);
      if (bgmAsset) {
        const bgmIntervals = computeUnmutedBgmIntervals(
          effectiveTotalDurationSec,
          activeBgm.muteWindows,
        );
        const bgmDbStr = `${Math.round(activeBgm.volumeDb)}dB`;
        const maxTimelineFrames = Math.min(actualSpineFrames, bgmAsset.durationFrames);
        let prevClipEndFrame = 0;
        let emittedSegCount = 0;
        for (const seg of bgmIntervals) {
          const segStartFrames = Math.max(prevClipEndFrame, Math.round(seg.startSec * EXPORT_FPS));
          const segEndFrames = Math.min(
            maxTimelineFrames,
            Math.round((seg.startSec + seg.durationSec) * EXPORT_FPS),
          );
          const segDurFrames = segEndFrames - segStartFrames;
          if (segDurFrames < 1) continue;
          prevClipEndFrame = segEndFrames;
          emittedSegCount += 1;
          const anchorOffsetRat = formatFcpxmlRational(item.trimInFrames + segStartFrames);
          const segDurRat = formatFcpxmlRational(segDurFrames);
          const srcStartRat = formatFcpxmlRational(segStartFrames);
          attachedLines.push(
            `              <asset-clip name="${escapeXml(`bgm_${emittedSegCount}_${activeBgm.title}`)}" lane="-3" offset="${anchorOffsetRat}" ref="${bgmAsset.id}" duration="${segDurRat}" start="${srcStartRat}" role="music">`,
            `                <adjust-volume amount="${bgmDbStr}"/>`,
            `              </asset-clip>`,
          );
        }
      }
    }

    if (item.visualKind === 'video') {
      if (attachedLines.length > 0) {
        spineClipLines.push(
          `            <asset-clip name="${escapeXml(clipLabel)}" offset="${offsetRat}" ref="${visualAsset.id}" duration="${durRat}" start="${startRat}" format="r1" audioRole="dialogue">`,
          ...attachedLines,
          `            </asset-clip>`,
        );
      } else {
        spineClipLines.push(
          `            <asset-clip name="${escapeXml(clipLabel)}" offset="${offsetRat}" ref="${visualAsset.id}" duration="${durRat}" start="${startRat}" format="r1" audioRole="dialogue"/>`,
        );
      }
    } else if (attachedLines.length > 0) {
      spineClipLines.push(
        `            <video name="${escapeXml(clipLabel)}" offset="${offsetRat}" ref="${visualAsset.id}" duration="${durRat}" start="0s">`,
        ...attachedLines,
        `            </video>`,
      );
    } else {
      spineClipLines.push(
        `            <video name="${escapeXml(clipLabel)}" offset="${offsetRat}" ref="${visualAsset.id}" duration="${durRat}" start="0s"/>`,
      );
    }
  }

  const sequenceDurationRat = formatFcpxmlRational(effectiveTotalFrames);
  const eventName = `${project.title} (${safeEpisodeId})`;
  const projectName = `${project.title} - ${storyboard.title}`;

  const fcpxmlContent = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE fcpxml>`,
    `<fcpxml version="1.9">`,
    `  <resources>`,
    ...resourceLines,
    `  </resources>`,
    `  <library>`,
    `    <event name="${escapeXml(eventName)}">`,
    `      <project name="${escapeXml(projectName)}">`,
    `        <sequence format="r1" duration="${sequenceDurationRat}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`,
    `          <spine>`,
    ...spineClipLines,
    `          </spine>`,
    `        </sequence>`,
    `      </project>`,
    `    </event>`,
    `  </library>`,
    `</fcpxml>`,
    ``,
  ].join('\n');

  const baseName = `${safeProjectId}_${safeEpisodeId}`;
  const fcpxmlFileName = `${baseName}.fcpxml`;
  const srtFileName = `${baseName}.srt`;
  const fcpxmlAbsPath = path.join(exportDir, fcpxmlFileName);
  const srtAbsPath = path.join(exportDir, srtFileName);

  const { srtContent } = buildSrtFromTimeline(items);

  await Promise.all([
    fs.writeFile(fcpxmlAbsPath, fcpxmlContent, 'utf8'),
    fs.writeFile(srtAbsPath, srtContent, 'utf8'),
  ]);

  return {
    format: 'fcpxml',
    projectId: safeProjectId,
    episodeId: safeEpisodeId,
    outputPath: fcpxmlAbsPath,
    relativeUrl: encodeMediaUrl(safeProjectId, path.posix.join(STUDIO_DIRS.exports, fcpxmlFileName)),
    subtitlePath: srtAbsPath,
    durationSec: effectiveTotalDurationSec,
    shotCount: items.length,
    createdAt: new Date().toISOString(),
    warnings,
  };
}
