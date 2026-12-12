import fs from 'node:fs/promises';
import path from 'node:path';
import { ASPECT_SPECS, STUDIO_DIRS } from '../../../shared/presets';
import type {
  CoachStepNode,
  CoachTargetRole,
  GeminiCoachSession,
  StorySopSpecRow,
} from '../../../shared/types';
import * as googleDriveSyncService from '../googleDriveSyncService';
import * as projectStore from '../projectStore';

export function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

export function asOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function readJsonSafe(filePath: string): Promise<unknown> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export function resolveInsideProjectDir(projectDir: string, relativePath: string): string {
  const cleaned = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const baseResolved = path.resolve(projectDir);
  const absResolved = path.resolve(baseResolved, ...cleaned.split('/'));
  if (absResolved !== baseResolved && !absResolved.startsWith(`${baseResolved}${path.sep}`)) {
    throw new Error(`Security violation: path escapes project directory (${relativePath})`);
  }
  return absResolved;
}

export function getCoachFilePath(projectId: string, episodeId: string): string {
  const safeEp = projectStore.sanitizeSlug(episodeId, 'ep01');
  return path.join(projectStore.getSystemDir(projectId), 'episodes', safeEp, 'gemini_coach.json');
}

export function getLegacyCoachFilePath(projectId: string, episodeId: string): string {
  const safeEp = projectStore.sanitizeSlug(episodeId, 'ep01');
  return path.join(projectStore.getProjectDir(projectId), 'episodes', safeEp, 'gemini_coach.json');
}

export function resolveMastersSubdirByRoleOrFile(fileName: string, role?: CoachTargetRole): string {
  if (role === 'character_master' || role === 'character_grid') {
    return STUDIO_DIRS.mastersCharacters;
  }
  if (role === 'location_master') {
    return STUDIO_DIRS.mastersLocations;
  }
  if (role === 'prop_master') {
    return STUDIO_DIRS.mastersProps;
  }
  if (/^ENV_/i.test(fileName)) return STUDIO_DIRS.mastersLocations;
  if (/^PROP_/i.test(fileName)) return STUDIO_DIRS.mastersProps;
  if (/^CHAR_/i.test(fileName)) return STUDIO_DIRS.mastersCharacters;
  return STUDIO_DIRS.mastersUploads;
}

/**
 * Normalizes legacy English or flat filenames into the canonical 01~07 Chinese directory layout.
 */
export function normalizeTargetArchivePath(rawTarget: string, role?: CoachTargetRole): string {
  const cleaned = rawTarget
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .replace(/^projects\/[^/]+\//i, '');

  const rawFile = path.posix.basename(cleaned) || 'asset.png';
  const safeFile = projectStore.sanitizeFileName(rawFile);

  if (cleaned.startsWith(`${STUDIO_DIRS.scripts}/`)) {
    return path.posix.join(STUDIO_DIRS.scripts, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.mastersCharacters}/`)) {
    return path.posix.join(STUDIO_DIRS.mastersCharacters, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.mastersLocations}/`)) {
    return path.posix.join(STUDIO_DIRS.mastersLocations, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.mastersProps}/`)) {
    return path.posix.join(STUDIO_DIRS.mastersProps, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.mastersUploads}/`)) {
    return path.posix.join(STUDIO_DIRS.mastersUploads, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.masters}/`)) {
    return path.posix.join(resolveMastersSubdirByRoleOrFile(safeFile, role), safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.blockouts}/`)) {
    return path.posix.join(STUDIO_DIRS.blockouts, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.keyframes}/`)) {
    return path.posix.join(STUDIO_DIRS.keyframes, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.videos}/`)) {
    return path.posix.join(STUDIO_DIRS.videos, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.audio}/`)) {
    return path.posix.join(STUDIO_DIRS.audio, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.exports}/`)) {
    return path.posix.join(STUDIO_DIRS.exports, safeFile);
  }

  // Legacy path prefix redirection
  if (/^01_Ingredients_Masters\//i.test(cleaned)) {
    return path.posix.join(resolveMastersSubdirByRoleOrFile(safeFile, role), safeFile);
  }
  if (/^bible\/characters\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.mastersCharacters, safeFile);
  }
  if (/^bible\/locations\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.mastersLocations, safeFile);
  }
  if (/^bible\/props\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.mastersProps, safeFile);
  }
  if (/^(?:bible\/uploads|uploads)\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.mastersUploads, safeFile);
  }
  if (/^(?:05_Blockouts_3D|(?:episodes\/[^/]+\/)?blockouts)\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.blockouts, safeFile);
  }
  if (/^(?:02_Keyframes_Relit|(?:episodes\/[^/]+\/)?keyframes)\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.keyframes, safeFile);
  }
  if (/^(?:03_Flow_Raw_Clips|(?:episodes\/[^/]+\/)?(?:videos|flow_inbox))\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.videos, safeFile);
  }
  if (/^(?:04_Audio_Stems|(?:episodes\/[^/]+\/)?(?:audio|stems))\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.audio, safeFile);
  }
  if (/^(?:06_Exports_Final|(?:episodes\/[^/]+\/)?exports)\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.exports, safeFile);
  }

  // Bare filename fallback routed by role or naming convention
  if (
    role === 'character_master' ||
    role === 'character_grid' ||
    role === 'location_master' ||
    role === 'prop_master'
  ) {
    return path.posix.join(resolveMastersSubdirByRoleOrFile(safeFile, role), safeFile);
  }
  if (role === 'shot_keyframe_a' || role === 'shot_keyframe_b') {
    return path.posix.join(STUDIO_DIRS.keyframes, safeFile);
  }

  if (/^(?:CHAR|ENV|PROP)_/i.test(safeFile)) {
    return path.posix.join(resolveMastersSubdirByRoleOrFile(safeFile, role), safeFile);
  }
  if (/^BLK_/i.test(safeFile)) {
    return path.posix.join(STUDIO_DIRS.blockouts, safeFile);
  }
  if (/^RAW_/i.test(safeFile) || /\.(?:mp4|mov|webm|mkv)$/i.test(safeFile)) {
    return path.posix.join(STUDIO_DIRS.videos, safeFile);
  }
  if (/\.(?:wav|mp3|ogg|flac|m4a|srt)$/i.test(safeFile)) {
    return path.posix.join(STUDIO_DIRS.audio, safeFile);
  }
  if (/^FINAL_/i.test(safeFile) || /\.fcpxml$/i.test(safeFile)) {
    return path.posix.join(STUDIO_DIRS.exports, safeFile);
  }
  if (/\.md$/i.test(safeFile)) {
    return path.posix.join(STUDIO_DIRS.scripts, safeFile);
  }
  return path.posix.join(STUDIO_DIRS.keyframes, safeFile);
}

export function toAsciiCodeSlug(raw: string, fallback: string): string {
  const stripped = raw.replace(/^(?:char|loc|prop|cast)_+/i, '');
  const ascii = stripped
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  return ascii || fallback;
}

export function isRasterImagePath(relPath?: string): boolean {
  if (!relPath) return false;
  return /\.(png|jpe?g|webp)$/i.test(relPath.trim());
}

export function getMimeTypeForImage(relPath: string): string {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/png';
}

export function getExtForMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return '.jpg';
  if (lower.includes('webp')) return '.webp';
  return '.png';
}

export async function resolveExpectedColabDrivePath(
  projectId: string,
  projectDir = projectStore.getProjectDir(projectId),
): Promise<string | undefined> {
  const direct = projectStore.toColabDrivePath(projectDir);
  if (direct) {
    return direct;
  }
  return googleDriveSyncService.resolveProjectColabDrivePath(projectId);
}

export function buildIndustrialDirectorySpec(projectId: string): StorySopSpecRow[] {
  return [
    {
      folderOrKey: STUDIO_DIRS.scripts,
      purpose: '本地极速存放分场拍摄剧本、导演总讲义 Markdown 与规格锁；一键同步到 Google Drive G: 盘生成完全一致的 01 规范目录',
      namingExample: 'ep01_分场剧本.md 、 ep01_导演总讲义.md',
    },
    {
      folderOrKey: STUDIO_DIRS.masters,
      purpose: '本地极速存放演员角色 / 拍摄场地 / 关键道具 / 参考素材四子目录，随时一键同步到 Google Drive G: 盘锁死骨相与方位空景',
      namingExample: '演员角色/CHAR_LeadA_Master.png 、 拍摄场地/ENV_Set_Master.png',
    },
    {
      folderOrKey: STUDIO_DIRS.blockouts,
      purpose: '存放 StageCut 3D 导演台导出的 180° 防跳轴起止机位构图草图（本地即时写入，一键同步到 G: 盘同名 03 目录）',
      namingExample: 'ep01_shot_01_机位草图_A.png',
    },
    {
      folderOrKey: STUDIO_DIRS.keyframes,
      purpose: '存放锁定人物与场地方位的同构首尾关键帧（Frame A / Frame B），同步到 G: 盘后供 Colab 重打光并支持双向拉回',
      namingExample: 'KF_Shot01_A.png 、 KF_Shot03_B.png',
    },
    {
      folderOrKey: STUDIO_DIRS.videos,
      purpose: '存放从 Google Flow (Veo 3.1) 自动捕获或手动导入的原始动态镜头，同步 G: 盘时支持新素材双向增量拉回',
      namingExample: 'RAW_Shot01_Take1.mp4 、 RAW_Shot02_Take1.mp4',
    },
    {
      folderOrKey: STUDIO_DIRS.audio,
      purpose: '存放角色对白 TTS 干声、字幕与 Demucs / FFmpeg 分离的纯净环境底噪轨（同步到 G: 盘生成完全一致的 06 目录）',
      namingExample: 'ep01_shot_01_tts.mp3 、 ep01_shot_01_ambience.wav',
    },
    {
      folderOrKey: STUDIO_DIRS.exports,
      purpose: '存放达芬奇 FCPXML v1.9、剪映 5.9 草稿与 24fps 多轨合成样片（同步到 G: 盘生成完全一致的 07 目录）',
      namingExample: `${projectId}_ep01_roughcut.mp4`,
    },
  ];
}

export async function ensureIndustrialDirectories(projectId: string): Promise<StorySopSpecRow[]> {
  await projectStore.ensureProjectDirectoryTree(projectId);
  return buildIndustrialDirectorySpec(projectId);
}

export function buildDirectorGuideMarkdown(session: GeminiCoachSession): string {
  const spec = ASPECT_SPECS[session.aspectRatio];
  const statusLabels: Record<CoachStepNode['status'], string> = {
    completed: '已完成',
    active: '当前进行中',
    locked: '待解锁',
  };

  const lines: string[] = [
    `# 《${session.projectId}》 · ${session.episodeId} 导演总讲义`,
    ``,
    `- **锁定画幅与像素**：\`${session.aspectRatio}\` (${spec.width} × ${spec.height}) @ \`${session.fps}fps\``,
    `- **胶片色彩母版**：\`${session.filmStockPrompt}\``,
    `- **题材调性**：${session.genre}`,
    `- **当前推进步数**：Step ${String(session.activeStepNumber).padStart(2, '0')} / ${session.steps.length}`,
  ];

  if (session.projectDiskPath) {
    lines.push(`- **本地极速工程目录**：\`${session.projectDiskPath}\``);
  }
  if (session.colabDrivePath) {
    lines.push(`- **Google Colab 挂载路径（同步至 G: 盘后即用）**：\`${session.colabDrivePath}\``);
  }
  if (session.conversationUrl) {
    lines.push(`- **网页 Gemini 连续对话**：${session.conversationUrl}`);
  }

  lines.push(``, `## 一、全片创意与导演总览`, ``, session.overviewMarkdown || session.rawPremise, ``);

  if (session.directorySpec.length > 0) {
    lines.push(
      `## 二、七大标准生产目录（01~07 + 99 系统档案）`,
      ``,
      `| 标准目录 | 用途说明 | 命名规范示例 |`,
      `| :--- | :--- | :--- |`,
      ...session.directorySpec.map(
        (row) => `| \`${row.folderOrKey}\` | ${row.purpose} | \`${row.namingExample}\` |`,
      ),
      ``,
    );
  }

  lines.push(`## 三、Step 01..${String(session.steps.length).padStart(2, '0')} 总导演分步讲义`, ``);

  for (const step of session.steps) {
    lines.push(
      `### Step ${String(step.stepNumber).padStart(2, '0')} · ${step.title}（${statusLabels[step.status]}）`,
      ``,
    );
    if (step.summary) {
      lines.push(`> ${step.summary}`, ``);
    }
    if (step.lessonMarkdown) {
      lines.push(step.lessonMarkdown, ``);
    }
    if (step.acceptanceCriteria.length > 0) {
      lines.push(`**验收清单**`);
      for (const crit of step.acceptanceCriteria) {
        lines.push(`- [ ] ${crit}`);
      }
      lines.push(``);
    }
    if (step.actions.length > 0) {
      lines.push(`**本步指令与目标归档路径**`);
      for (const act of step.actions) {
        const archivePath = act.resultRelativePath ?? act.targetFileName ?? '';
        lines.push(
          `- **${act.title}** (\`${act.kind}\`${archivePath ? ` → \`${archivePath}\`` : ''})`,
        );
        lines.push('```text', act.promptOrCode, '```');
      }
      lines.push(``);
    }
    if (step.turns.length > 0) {
      lines.push(`**现场问答记录**`);
      for (const turn of step.turns) {
        lines.push(`- **${turn.role === 'director' ? '导演提问' : '总导演导师'}**：${turn.content}`);
      }
      lines.push(``);
    }
  }

  return `${lines.join('\n')}\n`;
}
