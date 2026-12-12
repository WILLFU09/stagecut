/**
 * StageCut v3 — NotebookLM Lore & Continuity Pack + Grounded Q&A Digest Bridge.
 *
 * NotebookLM has no free public consumer API. StageCut compiles all locked project lore
 * (Bible characters/2x2 variants, compass locations, prop ownership, screenplay, storyboard
 * continuity notes) into a single clean Markdown document under `01_剧本与导演讲义/`, and
 * sends grounded questions to the bound `notebooklm.google.com` tab through the MV3 extension,
 * archiving cited answers into `01_剧本与导演讲义/notebooklm_digest.md`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { STUDIO_DIRS } from '../../shared/presets';
import {
  normalizeWorkspaceLinks,
  type ProjectMeta,
  type SeriesBible,
  type Storyboard,
  type WorkspaceLinksFile,
} from '../../shared/types';
import * as geminiBridgeHub from './geminiBridgeHub';
import * as projectStore from './projectStore';

export const LORE_PACK_RELATIVE_PATH = path.posix.join(
  STUDIO_DIRS.scripts,
  'NotebookLM_连戏考据包.md',
);
export const NOTEBOOKLM_DIGEST_RELATIVE_PATH = path.posix.join(
  STUDIO_DIRS.scripts,
  'notebooklm_digest.md',
);

export interface LorePackBuildInput {
  project: ProjectMeta;
  bible: SeriesBible;
  storyboard: Storyboard;
  scriptMarkdown?: string;
}

export function buildLorePackMarkdown(input: LorePackBuildInput): string {
  const { project, bible, storyboard, scriptMarkdown } = input;
  const lines: string[] = [
    `# ${project.title} — StageCut 世界观与连戏考据包 (NotebookLM Source)`,
    '',
    `- **项目 ID**: \`${project.id}\``,
    `- **分集**: \`${storyboard.episodeId}\` (${storyboard.title})`,
    `- **画幅与帧率**: ${project.aspectRatio} · ${project.fps}fps`,
    `- **整体风格锚点**: ${project.stylePrompt || '（待补充）'}`,
    `- **生成时间**: ${new Date().toISOString()}`,
    '',
    '## 一、故事梗概 (Synopsis)',
    project.synopsis?.trim() || '（暂无梗概）',
    '',
    '## 二、角色骨相与服装变体圣经 (Series Bible — Cast)',
  ];

  if (bible.characters.length === 0) {
    lines.push('（暂无角色资产）', '');
  } else {
    for (const ch of bible.characters) {
      lines.push(`### ${ch.name} (\`${ch.id}\` · ${ch.role || '角色'})`);
      lines.push(`- **身高**: ${ch.heightCm} cm | **默认声线**: ${ch.defaultVoice}`);
      lines.push(`- **骨相锁定 (Bone Structure)**: ${ch.boneStructurePrompt || '未填'}`);
      if (ch.variants.length > 0) {
        lines.push('- **服装/状态变体**:');
        for (const v of ch.variants) {
          lines.push(`  - \`${v.id}\` **${v.name}** (${v.status}): ${v.wardrobePrompt || '未填'}`);
        }
      }
      lines.push('');
    }
  }

  lines.push('## 三、场地罗盘与光效圣经 (Compass-Locked Locations)');
  if (bible.locations.length === 0) {
    lines.push('（暂无场地资产）', '');
  } else {
    for (const loc of bible.locations) {
      lines.push(`### ${loc.name} (\`${loc.id}\` · Preset: \`${loc.roomPreset}\`)`);
      lines.push(`- **东南西北罗盘布局**: ${loc.compassNotes || '未填'}`);
      lines.push(`- **光影氛围**: ${loc.lightingMood || '未填'}`);
      if (loc.environmentPrompt) {
        lines.push(`- **场景提示词**: ${loc.environmentPrompt}`);
      }
      lines.push('');
    }
  }

  lines.push('## 四、核心道具与归属台账 (Signature Props)');
  if (bible.props.length === 0) {
    lines.push('（暂无关键道具）', '');
  } else {
    for (const prop of bible.props) {
      lines.push(
        `- **${prop.name}** (\`${prop.id}\`, ${prop.category}, 归属角色: \`${prop.ownerCharacterId || '未指定'}\`): ${prop.anchorPrompt || '未填'}`,
      );
    }
    lines.push('');
  }

  lines.push('## 五、分镜连戏台账 (Shot-by-Shot Continuity Ledger)');
  const orderedShots = [...storyboard.shots].sort((a, b) => a.index - b.index);
  if (orderedShots.length === 0) {
    lines.push('（暂无分镜）', '');
  } else {
    for (const shot of orderedShots) {
      const charSummary = shot.characterIds
        .map((cid) => {
          const ch = bible.characters.find((c) => c.id === cid);
          const vId = shot.variantMap[cid];
          return `${ch?.name ?? cid}${vId ? `[${vId}]` : ''}`;
        })
        .join(', ');
      const propSummary = shot.propIds
        .map((pid) => bible.props.find((p) => p.id === pid)?.name ?? pid)
        .join(', ');
      const locName =
        bible.locations.find((l) => l.id === shot.locationId)?.name ?? shot.locationId;
      lines.push(
        `### 镜 #${String(shot.index).padStart(2, '0')} (\`${shot.id}\`) · ${shot.shotSize} · ${shot.focalLengthMm}mm · ${shot.cameraPreset} · ${shot.durationSec}s`,
      );
      lines.push(`- **场地**: ${locName} | **角色/服装**: ${charSummary || '无'} | **道具**: ${propSummary || '无'}`);
      lines.push(`- **动作调度**: ${shot.actionSummary || '无'}`);
      if (shot.dialogue.trim()) {
        lines.push(`- **台词**: 「${shot.dialogue.trim()}」`);
      }
      if (shot.continuityAudit && shot.continuityAudit.issues.length > 0) {
        lines.push(
          `- **已知连戏审计提示**: ${shot.continuityAudit.issues.map((i) => `[${i.severity}/${i.category}] ${i.message}`).join('；')}`,
        );
      }
      lines.push('');
    }
  }

  if (scriptMarkdown && scriptMarkdown.trim()) {
    lines.push('## 六、分场剧本文本 (Screenplay)', '', scriptMarkdown.trim(), '');
  }

  return `${lines.join('\n').trim()}\n`;
}

async function readExistingScreenplay(projectDir: string, episodeId: string): Promise<string> {
  const candidates = [
    path.join(projectDir, STUDIO_DIRS.scripts, `${episodeId}_script.md`),
    path.join(projectDir, STUDIO_DIRS.scripts, 'script.md'),
    path.join(projectDir, 'episodes', episodeId, 'script.md'),
  ];
  for (const file of candidates) {
    try {
      const text = await fs.readFile(file, 'utf8');
      if (text.trim()) return text;
    } catch {
      // try next candidate
    }
  }
  return '';
}

async function writeTextAtomic(absPath: string, content: string): Promise<void> {
  await projectStore.ensureDirSafe(path.dirname(absPath));
  const tmp = `${absPath}.tmp.${Date.now().toString(36)}`;
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, absPath);
}

/**
 * Reads `99_系统工程档案/workspace_links.json` read-only (owned by cloud track) without cross-track imports.
 */
export async function readProjectWorkspaceLinks(projectId: string): Promise<WorkspaceLinksFile> {
  const linksPath = path.join(projectStore.getSystemDir(projectId), 'workspace_links.json');
  try {
    const raw = await fs.readFile(linksPath, 'utf8');
    return normalizeWorkspaceLinks(JSON.parse(raw));
  } catch {
    return normalizeWorkspaceLinks({});
  }
}

export async function buildAndSaveLorePack(
  projectId: string,
  episodeIdRaw?: string,
): Promise<{ ok: true; relativePath: string; charCount: number }> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    episodeIdRaw || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const projectDir = projectStore.getProjectDir(project.id);
  const [bible, storyboard, scriptMarkdown] = await Promise.all([
    projectStore.getBible(project.id),
    projectStore.getStoryboard(project.id, episodeId),
    readExistingScreenplay(projectDir, episodeId),
  ]);

  const markdown = buildLorePackMarkdown({ project, bible, storyboard, scriptMarkdown });
  const absTarget = path.join(projectDir, ...LORE_PACK_RELATIVE_PATH.split('/'));
  await writeTextAtomic(absTarget, markdown);

  geminiBridgeHub.broadcastServerWs({
    type: 'media:ingested',
    projectId: project.id,
    episodeId,
    relativePath: LORE_PACK_RELATIVE_PATH,
    message: '已更新 NotebookLM 连戏考据包',
  });

  return {
    ok: true,
    relativePath: LORE_PACK_RELATIVE_PATH,
    charCount: markdown.length,
  };
}

export async function askNotebookLmForProject(params: {
  projectId: string;
  question: string;
  notebookUrl?: string;
}): Promise<{
  ok: true;
  dispatched: boolean;
  message: string;
  relativePath?: string;
  markdown?: string;
  citations?: string[];
}> {
  const project = await projectStore.getProject(params.projectId);
  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }
  const question = params.question.trim();
  if (!question) {
    throw new Error('请输入要向 NotebookLM 核查的剧情或连戏问题。');
  }

  const links = await readProjectWorkspaceLinks(project.id);
  const targetUrl =
    (params.notebookUrl?.trim() && params.notebookUrl.startsWith('https://notebooklm.google.com/')
      ? params.notebookUrl.trim()
      : undefined) ??
    links.notebookLmUrl ??
    'https://notebooklm.google.com/';

  if (!geminiBridgeHub.isBridgeConnected()) {
    return {
      ok: true,
      dispatched: false,
      message:
        '浏览器扩展未联机。请先点击「生成考据包」上传至 NotebookLM，并在启用 StageCut 扩展后重试提问。',
    };
  }

  try {
    const res = await geminiBridgeHub.sendNotebookLmAsk({
      notebookUrl: targetUrl,
      question,
    });
    const projectDir = projectStore.getProjectDir(project.id);
    const digestAbs = path.join(projectDir, ...NOTEBOOKLM_DIGEST_RELATIVE_PATH.split('/'));
    const section = [
      `## 考据核查 · ${new Date().toISOString()}`,
      '',
      `**问题**：${question}`,
      res.tabUrl ? `**笔记本**：${res.tabUrl}` : '',
      '',
      '### 引用结论 (LOCKED CANONICAL FACTS)',
      res.markdown.trim() || '（NotebookLM 未返回正文）',
      '',
      res.citations.length > 0
        ? `**来源引用标注**：${res.citations.join(' · ')}`
        : '',
      '',
      '---',
      '',
    ]
      .filter((line) => line !== undefined)
      .join('\n');

    let existing = '';
    try {
      existing = await fs.readFile(digestAbs, 'utf8');
    } catch {
      existing = `# ${project.title} — NotebookLM 零幻觉连戏考据摘要\n\n`;
    }
    await writeTextAtomic(digestAbs, `${existing.trimEnd()}\n\n${section}`);

    geminiBridgeHub.broadcastServerWs({
      type: 'media:ingested',
      projectId: project.id,
      relativePath: NOTEBOOKLM_DIGEST_RELATIVE_PATH,
      message: `NotebookLM 考据摘要已落盘（${res.citations.length} 条引用）`,
    });

    return {
      ok: true,
      dispatched: true,
      relativePath: NOTEBOOKLM_DIGEST_RELATIVE_PATH,
      markdown: res.markdown,
      citations: res.citations,
      message: `已从 NotebookLM 获取带引用考据结论并保存至 ${NOTEBOOKLM_DIGEST_RELATIVE_PATH}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: true,
      dispatched: false,
      message: msg,
    };
  }
}
