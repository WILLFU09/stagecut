import { readFileSync } from 'node:fs';
import path from 'node:path';
import { getPythonToolsDir } from './runtimePaths';

let engine: string | undefined;

function colorMatchCells(projectId: string, episodeId: string, drivePath?: string): string[] {
  engine ??= readFileSync(path.join(getPythonToolsDir(), 'colab_color_match.py'), 'utf8');
  const settings = [
    '# StageCut color-match notebook v1',
    'from google.colab import drive',
    'drive.mount("/content/drive")',
    '',
    `PROJECT_ID = ${JSON.stringify(projectId)}`,
    `EPISODE_ID = ${JSON.stringify(episodeId)}`,
    `PROJECT_DIR = ${JSON.stringify(drivePath ?? '')}  # 当前剧集在已挂载 Drive 中的完整路径`,
    'SHOT_IDS = None  # 处理本集全部镜头；也可填写 ["shot_01", "shot_02"]',
    'REFERENCE_SHOT_ID = None  # 默认以第一个所选镜头为校色参考',
    'FRAME = "A"  # 首帧 A 或尾帧 B',
    'CANDIDATE_IDS = {}  # 默认用镜头当前选用的图，也可填写 {"shot_01": "候选图ID"}',
    'if not PROJECT_DIR:',
    '    raise ValueError("请把项目在 Colab 左侧 Drive 文件面板中的完整目录填入 PROJECT_DIR，再运行本单元。")',
  ].join('\n');
  const run = [
    'receipts = color_match_project(PROJECT_DIR, PROJECT_ID, EPISODE_ID, SHOT_IDS, FRAME, REFERENCE_SHOT_ID, CANDIDATE_IDS)',
    'print(f"已生成 {len(receipts)} 个关键帧和对应回执。Drive 桌面端完成下载后，在 StageCut 点击「同步到 G 盘」即可回填镜头。")',
  ].join('\n');
  return [settings, engine, run];
}

export function buildColorMatchSnippet(projectId: string, episodeId: string, drivePath?: string): string {
  return colorMatchCells(projectId, episodeId, drivePath).join('\n\n');
}

export function buildColorMatchNotebook(projectId: string, episodeId: string, drivePath?: string) {
  const [settings, source, run] = colorMatchCells(projectId, episodeId, drivePath);
  const codeCell = (id: string, code: string) => ({
    id, cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: code,
  });
  return {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
      language_info: { name: 'python' },
    },
    cells: [
      {
        id: 'instructions', cell_type: 'markdown', metadata: {},
        source: [
          '# StageCut 镜头校色',
          '在 StageCut 为待处理镜头选用首帧或尾帧，点击「同步到 G 盘」，等 Google Drive 同步完毕后再运行本笔记本。',
          '第一单元可指定镜号、参考镜头与 A/B 帧。默认以所选第一镜为参考，轻调各通道和曝光，将输出 PNG 和来源回执存入项目的 `04_同构首尾关键帧/colab/`。原图保留。',
        ].join('\n\n'),
      },
      codeCell('settings', settings), codeCell('color-engine', source), codeCell('run', run),
    ],
  };
}
