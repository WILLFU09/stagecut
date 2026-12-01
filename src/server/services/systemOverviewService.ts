import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  HardwareProfile,
  ProjectDiagnosticIssue,
  ProjectOverviewCard,
  SeriesBible,
  ShotItem,
  SystemOpenPathTarget,
  SystemOverviewResponse,
} from '../../shared/types';
import { getBridgeStatus } from './geminiBridgeHub';
import * as projectStore from './projectStore';

import { version as APP_VERSION } from '../../../package.json';
const RASTER_IMAGE_RE = /\.(png|jpe?g|webp|gif)$/i;

function isRasterImagePath(rel?: string): rel is string {
  if (!rel) return false;
  const trimmed = rel.trim();
  if (!trimmed || trimmed.toLowerCase().endsWith('.svg')) return false;
  return RASTER_IMAGE_RE.test(trimmed);
}

function coverCandidates(
  bible: SeriesBible,
  shots: ShotItem[],
): Array<string | undefined> {
  const candidates: Array<string | undefined> = [];

  // 1. Active keyframe A / keyframe candidates from storyboard
  for (const shot of shots) {
    const activeA = shot.keyframeACandidates.find((c) => c.id === shot.activeKeyframeAId);
    if (activeA?.path) candidates.push(activeA.path);
    for (const c of shot.keyframeACandidates) candidates.push(c.path);
    const activeB = shot.keyframeBCandidates.find((c) => c.id === shot.activeKeyframeBId);
    if (activeB?.path) candidates.push(activeB.path);
  }

  // 2. Location concept art
  for (const loc of bible.locations) {
    if (loc.conceptImage) candidates.push(loc.conceptImage);
    for (const c of loc.conceptCandidates ?? []) candidates.push(c.path);
  }

  // 3. Character master portrait / 2x2 turnaround sheet
  for (const ch of bible.characters) {
    if (ch.masterImage) candidates.push(ch.masterImage);
    for (const c of ch.masterCandidates ?? []) candidates.push(c.path);
    for (const v of ch.variants) {
      if (v.gridImage2x2) candidates.push(v.gridImage2x2);
      for (const c of v.gridCandidates ?? []) candidates.push(c.path);
    }
  }

  // 4. 3D blockout snapshot fallback
  for (const shot of shots) {
    if (shot.blockoutAPath) candidates.push(shot.blockoutAPath);
    if (shot.blockoutBPath) candidates.push(shot.blockoutBPath);
  }

  return candidates;
}

async function buildProjectOverviewCard(
  projectId: string,
): Promise<ProjectOverviewCard | null> {
  const project = await projectStore.getProject(projectId);
  if (!project) return null;

  const [bible, boards, queue] = await Promise.all([
    projectStore.getBible(project.id),
    Promise.all(project.episodes.map((episode) => projectStore.getStoryboard(project.id, episode.id))),
    projectStore.getQueue(project.id),
  ]);

  const projectDir = await fs.realpath(projectStore.getProjectDir(project.id));
  const files = new Map<string, Promise<boolean>>();
  function exists(rel: string | undefined): Promise<boolean> {
    if (!rel || path.isAbsolute(rel)) return Promise.resolve(false);
    const abs = path.resolve(projectDir, rel);
    if (!isWithinAllowedRoot(abs, projectDir)) return Promise.resolve(false);
    const cached = files.get(abs);
    if (cached) return cached;
    const check = fs.realpath(abs).then(async (target) => {
      if (!isWithinAllowedRoot(target, projectDir)) return false;
      const stat = await fs.stat(target);
      return stat.isFile() && stat.size > 0;
    }).catch(() => false);
    files.set(abs, check);
    return check;
  }
  const shots = boards.flatMap((board) => board.shots);
  let coverRelativePath: string | undefined;
  for (const candidate of coverCandidates(bible, shots)) {
    if (isRasterImagePath(candidate) && await exists(candidate)) {
      coverRelativePath = candidate.replace(/\\/g, '/');
      break;
    }
  }
  const coverUrl = coverRelativePath
    ? projectStore.encodeMediaUrl(project.id, coverRelativePath)
    : undefined;

  const characterCount = bible.characters.length;
  const characterReadyCount = (await Promise.all(bible.characters.map((ch) =>
    isRasterImagePath(ch.masterImage) && exists(ch.masterImage)))).filter(Boolean).length;

  const locationCount = bible.locations.length;
  const locationReadyCount = (await Promise.all(bible.locations.map((loc) =>
    isRasterImagePath(loc.conceptImage) && exists(loc.conceptImage)))).filter(Boolean).length;

  const shotAssets = await Promise.all(boards.flatMap((board) => board.shots.map(async (shot) => {
    const frames = await Promise.all(shot.keyframeACandidates.map((c) => isRasterImagePath(c.path) && exists(c.path)));
    const take = shot.videoCandidates.find((c) => c.id === shot.activeVideoId) ?? shot.videoCandidates[0];
    return { episodeId: board.episodeId, frame: frames.some(Boolean), video: await exists(take?.path) };
  })));
  const shotCount = shotAssets.length;
  const keyframeReadyCount = shotAssets.filter((asset) => asset.frame).length;
  const videoReadyCount = shotAssets.filter((asset) => asset.video).length;
  const pendingQueueCount = queue.tasks.filter(
    (t) => t.status === 'pending' || t.status === 'processing',
  ).length;
  const exportReady = videoReadyCount > 0;

  const planned = characterCount + locationCount + boards.length + 2 * shotCount;
  const ready = characterReadyCount + locationReadyCount + boards.filter((b) => b.shots.length).length +
    keyframeReadyCount + videoReadyCount;
  const progressPercent = planned ? Math.round(100 * ready / planned) : 0;

  const diagnostics: ProjectDiagnosticIssue[] = [];

  const missingChars = Math.max(0, characterCount - characterReadyCount);
  if (missingChars > 0) {
    diagnostics.push({
      code: 'missing_character_master',
      severity: 'warning',
      labelZh: `缺 ${missingChars} 位角色定妆图`,
      labelEn: `${missingChars} actor look${missingChars > 1 ? 's' : ''} missing`,
      detailZh: '前往角色布景生成角色正脸与四视图，锁定换机位不换脸',
      detailEn: 'Generate master portraits and 2x2 sheets in Cast & Sets',
      targetTab: 'bible',
      count: missingChars,
    });
  }

  const missingLocs = Math.max(0, locationCount - locationReadyCount);
  if (missingLocs > 0) {
    diagnostics.push({
      code: 'missing_location_concept',
      severity: 'warning',
      labelZh: `缺 ${missingLocs} 处场景概念图`,
      labelEn: `${missingLocs} set concept${missingLocs > 1 ? 's' : ''} missing`,
      detailZh: '补齐拍摄场地概念参考图以统一全片光影与色调',
      detailEn: 'Generate set concept references in Cast & Sets',
      targetTab: 'bible',
      count: missingLocs,
    });
  }

  const emptyEpisode = boards.find((board) => board.shots.length === 0);
  if (emptyEpisode) {
    diagnostics.push({
      code: 'empty_shots',
      episodeId: emptyEpisode.episodeId,
      severity: 'warning',
      labelZh: '待生成分镜脚本',
      labelEn: 'Storyboard not created',
      detailZh: '在剧情导引中完成蓝图确认即可自动生成全集镜头表',
      detailEn: 'Complete outline in Story Studio to materialize shots',
      targetTab: 'story',
    });
  }
  if (shotCount > 0) {
    const missingKf = Math.max(0, shotCount - keyframeReadyCount);
    if (missingKf > 0) {
      diagnostics.push({
        code: 'missing_keyframes',
        episodeId: shotAssets.find((asset) => !asset.frame)?.episodeId,
        severity: 'warning',
        labelZh: `待出 ${missingKf}/${shotCount} 镜关键帧`,
        labelEn: `${missingKf}/${shotCount} keyframes needed`,
        detailZh: '前往分镜看台或剧情导引生成镜头首尾帧',
        detailEn: 'Generate start/end keyframes in Storyboard',
        targetTab: 'storyboard',
        count: missingKf,
      });
    }

    const missingVid = Math.max(0, shotCount - videoReadyCount);
    if (missingVid > 0) {
      diagnostics.push({
        code: 'missing_videos',
        episodeId: shotAssets.find((asset) => !asset.video)?.episodeId,
        severity: 'info',
        labelZh: `待生 ${missingVid}/${shotCount} 条视频`,
        labelEn: `${missingVid}/${shotCount} videos pending`,
        detailZh: '送 Google Flow (Veo 3.1) 拍摄并自动入库',
        detailEn: 'Shoot shots in Google Flow or upload takes',
        targetTab: 'storyboard',
        count: missingVid,
      });
    }
  }

  if (pendingQueueCount > 0) {
    diagnostics.push({
      code: 'pending_queue',
      severity: 'info',
      labelZh: `任务箱 ${pendingQueueCount} 项待执行`,
      labelEn: `${pendingQueueCount} queued AI task${pendingQueueCount > 1 ? 's' : ''}`,
      detailZh: '查看待处理的生图与审核任务队列',
      detailEn: 'Inspect pending tasks in AI Tasks',
      targetTab: 'queue',
      count: pendingQueueCount,
    });
  }

  if (exportReady) {
    diagnostics.push({
      code: 'ready_to_export',
      episodeId: shotAssets.find((asset) => asset.video)?.episodeId,
      severity: 'ready',
      labelZh: `可导出 ${videoReadyCount} 个已完成镜头`,
      labelEn: `${videoReadyCount} shot${videoReadyCount > 1 ? 's' : ''} ready to export`,
      detailZh: '支持一键导出粗剪 MP4、剪映草稿与 FCPXML 工程',
      detailEn: 'Export rough-cut MP4, JianYing draft, or FCPXML',
      targetTab: 'export',
      count: videoReadyCount,
    });
  }

  let stageLabelZh = '筹备构思';
  let stageLabelEn = 'Pre-Production';
  if (shotCount > 0 && videoReadyCount >= shotCount) {
    stageLabelZh = '可导出成片';
    stageLabelEn = 'Ready to Export';
  } else if (videoReadyCount > 0) {
    stageLabelZh = '动态成片拍摄中';
    stageLabelEn = 'Video Production';
  } else if (keyframeReadyCount > 0) {
    stageLabelZh = '分镜关键帧推进中';
    stageLabelEn = 'Keyframing';
  } else if (characterReadyCount > 0 || locationReadyCount > 0) {
    stageLabelZh = '角色与布景定妆中';
    stageLabelEn = 'Cast & Set Design';
  }

  const recommended = diagnostics.find((issue) => issue.severity === 'warning')
    ?? diagnostics.find((issue) => issue.severity === 'ready')
    ?? diagnostics[0];
  const primaryAction = recommended
    ? {
        labelZh: recommended.labelZh,
        labelEn: recommended.labelEn,
        targetTab: recommended.targetTab,
        episodeId: recommended.episodeId,
      }
    : { labelZh: '继续创作', labelEn: 'Continue', targetTab: 'story' as const };

  return {
    id: project.id,
    title: project.title,
    synopsis: project.synopsis,
    aspectRatio: project.aspectRatio,
    fps: project.fps,
    episodeCount: project.episodes.length,
    defaultEpisodeId: project.defaultEpisodeId,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    coverRelativePath,
    coverUrl,
    progressPercent,
    stageLabelZh,
    stageLabelEn,
    stats: {
      characterCount,
      characterReadyCount,
      locationCount,
      locationReadyCount,
      shotCount,
      keyframeReadyCount,
      videoReadyCount,
      pendingQueueCount,
      exportReady,
    },
    diagnostics,
    primaryAction,
  };
}

export async function getSystemOverview(
  getHardwareProfile: (forceRefresh?: boolean) => Promise<HardwareProfile>,
): Promise<SystemOverviewResponse> {
  const [settings, hw, projectsList] = await Promise.all([
    projectStore.getSettings(),
    getHardwareProfile(),
    projectStore.listProjects(),
  ]);
  const bridge = getBridgeStatus();
  const runtime = projectStore.getRuntimePaths();
  const projectsRoot = projectStore.getProjectsRoot();

  const cards = (
    await Promise.all(
      projectsList.map((p) => buildProjectOverviewCard(p.id)),
    )
  ).filter((card): card is ProjectOverviewCard => card !== null);

  const connectorsReadyCount = bridge.connectors
    ? Object.values(bridge.connectors).filter((c) => c.ready).length
    : 0;

  return {
    ok: true,
    version: APP_VERSION,
    runtimeMode: runtime.runtimeMode,
    platform: process.platform,
    paths: {
      appRoot: runtime.appRoot,
      resourcesRoot: runtime.resourcesRoot,
      clientDistRoot: runtime.clientDistRoot,
      dataRoot: runtime.dataRoot,
      configRoot: runtime.configRoot,
      settingsFile: runtime.settingsFile,
      projectsRoot,
      extensionDirPath: runtime.extensionDirPath,
      pythonToolsDir: runtime.pythonToolsDir,
    },
    environment: {
      engineReady: true,
      bridgeConnected: bridge.connected,
      bridgeLoggedIn: bridge.geminiLoggedIn,
      bridgeConnectorsReadyCount: connectorsReadyCount,
      connectors: bridge.connectors,
      ffmpegAvailable: hw.ffmpegAvailable,
      preferredEncoder: hw.preferredEncoder,
      hardwareTier: hw.tier,
      gpuName: hw.gpuName,
      uvAvailable: hw.uvAvailable,
      voiceCloneEnabled: settings.voiceCloneEnabled,
      comfyuiEnabled: settings.comfyuiEnabled,
    },
    projects: cards,
    updatedAt: new Date().toISOString(),
  };
}

function normalizeForPrefixCompare(absPath: string): string {
  const resolved = path.resolve(absPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isWithinAllowedRoot(candidateAbs: string, allowedRootAbs: string): boolean {
  const normCandidate = normalizeForPrefixCompare(candidateAbs);
  const normRoot = normalizeForPrefixCompare(allowedRootAbs);
  if (normCandidate === normRoot) return true;
  const suffix = normRoot.endsWith(path.sep) ? '' : path.sep;
  return normCandidate.startsWith(`${normRoot}${suffix}`);
}

export class SystemPathError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'SystemPathError';
    this.statusCode = statusCode;
  }
}

export interface OpenAllowedPathInput {
  target?: SystemOpenPathTarget;
  projectId?: string;
  subDir?: string;
  path?: string;
}

export interface OpenAllowedPathResult {
  ok: true;
  targetPath: string;
  suppressed?: boolean;
}

export async function openAllowedSystemPath(
  input: OpenAllowedPathInput,
): Promise<OpenAllowedPathResult> {
  const settings = await projectStore.getSettings();
  const runtime = projectStore.getRuntimePaths();
  const projectsRoot = projectStore.getProjectsRoot();

  const allowedRoots = [
    runtime.dataRoot,
    projectsRoot,
    runtime.extensionDirPath,
    settings.downloadsWatchDir,
    settings.jianyingDraftRoot,
    settings.googleDriveSyncDir,
  ]
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .map((p) => path.resolve(p.trim()));

  let resolvedTarget = '';
  let projectScope: string | undefined;

  if (input.target) {
    switch (input.target) {
      case 'projectsRoot':
        resolvedTarget = path.resolve(projectsRoot);
        break;
      case 'dataRoot':
        resolvedTarget = path.resolve(runtime.dataRoot);
        break;
      case 'extensionDir':
        resolvedTarget = path.resolve(runtime.extensionDirPath);
        break;
      case 'downloadsDir':
        resolvedTarget = path.resolve(
          settings.downloadsWatchDir || projectStore.getDefaultDownloadsDir(),
        );
        break;
      case 'jianyingDraftRoot':
        resolvedTarget = path.resolve(
          settings.jianyingDraftRoot || projectStore.getDefaultJianyingDraftRoot(),
        );
        break;
      case 'googleDriveSyncDir':
        resolvedTarget = path.resolve(
          settings.googleDriveSyncDir || projectStore.getDefaultGoogleDriveSyncRoot(),
        );
        break;
      case 'project': {
        const pid = input.projectId?.trim();
        if (!pid) {
          throw new SystemPathError('Missing projectId for target="project"', 400);
        }
        const project = await projectStore.getProject(pid);
        if (!project) {
          throw new SystemPathError(`Project not found: ${pid}`, 404);
        }
        const projectDir = projectStore.getProjectDir(project.id);
        const cleanSub = (input.subDir ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        resolvedTarget = cleanSub
          ? path.resolve(projectDir, ...cleanSub.split('/'))
          : projectDir;
        if (!isWithinAllowedRoot(resolvedTarget, projectDir)) {
          throw new SystemPathError('Forbidden subDir path traversal', 403);
        }
        projectScope = projectDir;
        break;
      }
      default:
        throw new SystemPathError(`Unsupported target: ${String(input.target)}`, 400);
    }
  } else if (typeof input.path === 'string' && input.path.trim().length > 0) {
    const candidate = path.resolve(input.path.trim());
    const allowed = allowedRoots.some((root) => isWithinAllowedRoot(candidate, root));
    if (!allowed) {
      throw new SystemPathError(
        'Forbidden path: outside StageCut allowed directories whitelist',
        403,
      );
    }
    resolvedTarget = candidate;
  } else {
    throw new SystemPathError('Either "target" or an allowlisted "path" is required', 400);
  }

  const canonicalTarget = await fs.realpath(resolvedTarget).catch(() => undefined);
  if (!canonicalTarget) {
    throw new SystemPathError(`Directory does not exist on disk: ${resolvedTarget}`, 404);
  }
  if (!(await fs.stat(canonicalTarget)).isDirectory()) {
    throw new SystemPathError('Select a directory to open', 400);
  }
  const scopes = projectScope ? [projectsRoot] : allowedRoots;
  const matchingRoots = scopes.filter((root) => isWithinAllowedRoot(resolvedTarget, root));
  const canonicalRoots = await Promise.all(matchingRoots.map((root) => fs.realpath(root)));
  if (!canonicalRoots.some((root) => isWithinAllowedRoot(canonicalTarget, root)) ||
      (projectScope && !isWithinAllowedRoot(canonicalTarget, await fs.realpath(projectScope)))) {
    throw new SystemPathError('Directory resolves outside of the allowed folders', 403);
  }
  resolvedTarget = canonicalTarget;

  if (process.env.STAGECUT_SUPPRESS_EXPLORER === '1') {
    return { ok: true, targetPath: resolvedTarget, suppressed: true };
  }

  const command =
    process.platform === 'win32'
      ? 'explorer.exe'
      : process.platform === 'darwin'
        ? 'open'
        : 'xdg-open';

  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, [resolvedTarget], { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });

  return { ok: true, targetPath: resolvedTarget };
}
