/**
 * StageCut v3 — Pure 3-sheet production workbook & RFC 4180 CSV builder.
 *
 * Tab names contain zero spaces so Google Sheets A1 range expressions never require single-quote
 * escaping (`gsheets/SKILL.md`), and batch operations always emit `"data": string[][]` (never
 * `"values"`, which the strict `gsheets` JSON decoder rejects).
 */
import { evaluateStage180Safety } from '../../shared/continuityMath';
import type {
  ProjectMeta,
  SeriesBible,
  ShotItem,
  StageLayout,
  Storyboard,
} from '../../shared/types';

export const PRODUCTION_SHEET_TABS = {
  shots: 'Sheet_1_分镜统筹表',
  bible: 'Sheet_2_母版资产清单',
  budget: 'Sheet_3_进度与算力预算',
} as const;

export interface GsheetsBatchWriteOp {
  op: 'write';
  range: string;
  data: string[][];
}

export interface ProductionWorkbookPayload {
  title: string;
  shotsTab: { name: string; rows: string[][] };
  bibleTab: { name: string; rows: string[][] };
  budgetTab: { name: string; rows: string[][] };
  batchRequests: GsheetsBatchWriteOp[];
}

function effectiveShotDurationSec(shot: ShotItem): number {
  if (
    typeof shot.trimInSec === 'number' &&
    typeof shot.trimOutSec === 'number' &&
    shot.trimOutSec > shot.trimInSec
  ) {
    return Number((shot.trimOutSec - shot.trimInSec).toFixed(2));
  }
  return Number(Math.max(0.5, shot.durationSec || 4).toFixed(2));
}

function pickBestDailiesScore(shot: ShotItem): string {
  const scores: number[] = [];
  for (const v of shot.videoCandidates) {
    if (typeof v.dailiesReview?.score === 'number') scores.push(v.dailiesReview.score);
  }
  for (const k of shot.keyframeACandidates) {
    if (typeof k.dailiesReview?.score === 'number') scores.push(k.dailiesReview.score);
  }
  if (scores.length === 0) return '';
  return String(Math.max(...scores));
}

function formatGateStage(shot: ShotItem): string {
  if (shot.dailiesStatus === 'passed' || shot.status === 'approved') return 'Gate 3 已定稿';
  if (shot.dailiesStatus === 'retake_requested') return 'Gate 3 待重拍';
  if (shot.videoCandidates.length > 0) return 'Gate 3 待审片';
  if (shot.keyframeACandidates.length > 0) return 'Gate 2 故事板就绪';
  if (shot.blockoutAPath) return 'Gate 2 3D构图就绪';
  return '待制作';
}

export function buildProductionWorkbook(params: {
  project: ProjectMeta;
  bible: SeriesBible;
  storyboard: Storyboard;
  stageLayoutsByScene?: Readonly<Record<string, StageLayout>>;
}): ProductionWorkbookPayload {
  const { project, bible, storyboard, stageLayoutsByScene } = params;
  const charById = new Map(bible.characters.map((c) => [c.id, c]));
  const locById = new Map(bible.locations.map((l) => [l.id, l]));
  const propById = new Map(bible.props.map((p) => [p.id, p]));
  const sceneById = new Map(storyboard.scenes.map((s) => [s.id, s]));

  // Tab 1: Shot-by-shot breakdown & shooting schedule
  const shotHeaders = [
    '镜号',
    '镜头ID',
    '场次',
    '景别/焦段',
    '机位预设',
    '180°轴线校验',
    '时长(s)',
    '首尾帧模式',
    '出场角色与造型',
    '拍摄场地与罗盘光效',
    '关键道具',
    '对白台词',
    '配音时长(s)',
    'Veo3.1提示词',
    '门禁状态',
    'AI审片最高分',
    '连续性审计',
    '导演/制片批注',
  ];

  const shotRows: string[][] = [shotHeaders];
  storyboard.shots.forEach((shot, idx) => {
    const scene = sceneById.get(shot.sceneId);
    const layout = stageLayoutsByScene?.[shot.sceneId];
    const prevShot = idx > 0 ? storyboard.shots[idx - 1] : null;
    const axis = layout ? evaluateStage180Safety(layout, prevShot, shot) : null;
    const castLabels = shot.characterIds.map((cid) => {
      const ch = charById.get(cid);
      if (!ch) return cid;
      const varId = shot.variantMap[cid];
      const variant = varId ? ch.variants.find((v) => v.id === varId) : ch.variants[0];
      return variant ? `${ch.name}(${variant.name})` : ch.name;
    });
    const loc = locById.get(shot.locationId);
    const props = shot.propIds.map((pid) => propById.get(pid)?.name ?? pid);
    const auditText = shot.continuityAudit
      ? `${shot.continuityAudit.passed ? '通过' : '告警'} (${shot.continuityAudit.score}分)`
      : axis
        ? axis.safe
          ? '180°安全'
          : '越轴风险'
        : '待检';

    shotRows.push([
      `#${String(shot.index).padStart(2, '0')}`,
      shot.id,
      scene ? `S${scene.index} ${scene.title}` : shot.sceneId,
      `${shot.shotSize} ${shot.focalLengthMm}mm`,
      shot.cameraPreset,
      axis ? (axis.safe ? `安全 (${axis.side})` : `越轴 (${axis.side})`) : '未布机',
      String(effectiveShotDurationSec(shot)),
      shot.interpolationMode === 'start_end' ? 'A→B 首尾帧' : '单首帧',
      castLabels.join('、'),
      loc ? `${loc.name}｜${loc.lightingMood}` : shot.locationId,
      props.join('、'),
      shot.dialogue,
      shot.audioTracks.dialogueDurationSec !== undefined
        ? shot.audioTracks.dialogueDurationSec.toFixed(2)
        : '',
      shot.veoPrompt,
      formatGateStage(shot),
      pickBestDailiesScore(shot),
      auditText,
      shot.retakeNote ?? '',
    ]);
  });

  // Tab 2: Gate 1 Series Bible inventory (Cast, 2x2 Wardrobes, 3D Sets, Key Props)
  const bibleRows: string[][] = [
    ['资产类别', '资产ID', '名称', '子项/场地预设', '当前状态', '母版路径', '造型/罗盘锁定描述'],
  ];
  for (const ch of bible.characters) {
    bibleRows.push([
      '演员骨相',
      ch.id,
      ch.name,
      ch.role ?? '角色',
      ch.masterImage ? 'ready' : 'draft',
      ch.masterImage ?? '',
      ch.boneStructurePrompt,
    ]);
    for (const v of ch.variants) {
      bibleRows.push([
        '2×2服装变体',
        v.id,
        `${ch.name} · ${v.name}`,
        ch.id,
        v.gridImage2x2 ? 'ready' : v.status,
        v.gridImage2x2 ?? '',
        v.wardrobePrompt,
      ]);
    }
  }
  for (const loc of bible.locations) {
    bibleRows.push([
      '拍摄场地',
      loc.id,
      loc.name,
      loc.roomPreset,
      loc.conceptImage ? 'ready' : (loc.status ?? 'draft'),
      loc.conceptImage ?? '',
      `${loc.compassNotes}｜${loc.lightingMood}`,
    ]);
  }
  for (const prop of bible.props) {
    bibleRows.push([
      '关键道具',
      prop.id,
      prop.name,
      prop.category,
      prop.referenceImage ? 'ready' : (prop.status ?? 'draft'),
      prop.referenceImage ?? '',
      prop.anchorPrompt,
    ]);
  }

  // Tab 3: Live KPI & zero-API-key Flow / Veo generation budget (uses native Sheets formulas)
  const lastShotRow = Math.max(2, shotRows.length);
  const lastBibleRow = Math.max(2, bibleRows.length);
  const shotsTab = PRODUCTION_SHEET_TABS.shots;
  const bibleTab = PRODUCTION_SHEET_TABS.bible;
  const pendingKeyframes = storyboard.shots.filter((s) => s.keyframeACandidates.length === 0).length;
  const pendingStartEndB = storyboard.shots.filter(
    (s) => s.interpolationMode === 'start_end' && s.keyframeBCandidates.length === 0,
  ).length;
  const pendingVideos = storyboard.shots.filter(
    (s) => s.dailiesStatus !== 'passed' && s.status !== 'approved',
  ).length;

  const budgetRows: string[][] = [
    ['统筹指标', '实时数值 / 公式', '制片说明'],
    ['剧集名称', project.title, `画幅 ${project.aspectRatio} · ${project.fps}fps`],
    ['当前分集', `${storyboard.episodeId} · ${storyboard.title}`, `共 ${storyboard.scenes.length} 场`],
    ['总镜头数', `=COUNTA(${shotsTab}!B2:B${lastShotRow})`, '本集分镜总数'],
    ['预计总片长 (秒)', `=SUM(${shotsTab}!G2:G${lastShotRow})`, '按剪辑有效时长汇总'],
    [
      'Gate 1 母版就绪数',
      `=COUNTIF(${bibleTab}!E2:E${lastBibleRow},"ready")`,
      `共 ${Math.max(0, bibleRows.length - 1)} 项角色/造型/场景/道具`,
    ],
    [
      'Gate 3 已定稿镜头数',
      `=COUNTIF(${shotsTab}!O2:O${lastShotRow},"Gate 3 已定稿")`,
      '导演审片 Pass 镜头',
    ],
    [
      '180° 越轴风险镜头数',
      `=COUNTIF(${shotsTab}!F2:F${lastShotRow},"越轴*")`,
      '开拍 Veo 视频前需清零',
    ],
    [
      '预计剩余 Flow 生图批次',
      String(pendingKeyframes + pendingStartEndB),
      'Nano Banana Pro 4-up 批次（零 API Key 网页订阅）',
    ],
    [
      '预计剩余 Veo 3.1 视频生成条数',
      String(pendingVideos),
      '未定稿镜头预计生成轮次（零 API Key 网页订阅）',
    ],
  ];

  const batchRequests: GsheetsBatchWriteOp[] = [
    { op: 'write', range: `${shotsTab}!A1`, data: shotRows },
    { op: 'write', range: `${bibleTab}!A1`, data: bibleRows },
    { op: 'write', range: `${PRODUCTION_SHEET_TABS.budget}!A1`, data: budgetRows },
  ];

  return {
    title: `${project.title} · StageCut 制片统筹总表`,
    shotsTab: { name: shotsTab, rows: shotRows },
    bibleTab: { name: bibleTab, rows: bibleRows },
    budgetTab: { name: PRODUCTION_SHEET_TABS.budget, rows: budgetRows },
    batchRequests,
  };
}

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

function escapeCsvCell(raw: string, neutralizeFormulas: boolean): string {
  const safe =
    neutralizeFormulas && CSV_FORMULA_PREFIX_RE.test(raw) && !/^-\d+(?:\.\d+)?$/.test(raw)
      ? `'${raw}`
      : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Serialises a 2D table to UTF-8 CSV (with optional UTF-8 BOM so Excel / Numbers / Google Sheets
 * render CJK columns cleanly). Untrusted leading `= + - @` formula prefixes are neutralised by
 * default so dialogue or prompts starting with `=` never execute as spreadsheet formulas.
 */
export function serializeRowsToCsv(
  rows: readonly (readonly string[])[],
  options: { includeBom?: boolean; neutralizeFormulas?: boolean } = {},
): string {
  const includeBom = options.includeBom !== false;
  const neutralize = options.neutralizeFormulas !== false;
  const lines = rows.map((row) => row.map((cell) => escapeCsvCell(cell ?? '', neutralize)).join(','));
  return `${includeBom ? '\uFEFF' : ''}${lines.join('\r\n')}\r\n`;
}

/**
 * Sanitises a local screenplay Markdown before `gdocs mutate sync` / `import-md` per
 * `gdocs/references/markdown_sync.md`:
 * - `file:///` links are blocked by Google Docs' browser Same-Origin Policy -> keep link label only.
 * - `.svg` image embeds fail Google Drive's image converter -> replace with text caption note.
 */
export function sanitizeMarkdownForGdocsSync(markdown: string): string {
  // 1) Strip `.svg` image embeds `![alt](path/to/foo.svg)` before general link rewriting.
  const withoutSvg = markdown.replace(
    /!\[([^\]]*)\]\(([^)\s]+\.svg(?:\?[^)]*)?)\)/gi,
    (_m, alt: string) => (alt.trim() ? `*[图示：${alt.trim()}]*` : '*[SVG 图示已略过]*'),
  );
  // 2) Unwrap `[label](file:///...)` and `![alt](file:///...)` to plain label text.
  return withoutSvg.replace(/!?\[([^\]]*)\]\(\s*file:\/\/[^)]+\)/gi, (_m, label: string) =>
    label.trim() || '本地文件',
  );
}
