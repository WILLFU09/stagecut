import {
  BookOpen,
  Check,
  Copy,
  Film,
  Lightbulb,
  Loader2,
  Sparkles,
  Wand2,
} from 'lucide-react';
import React, { useState } from 'react';
import { ASPECT_SPECS } from '../../../shared/presets';
import type { AspectRatio, ProjectMeta } from '../../../shared/types';
import { useI18n } from '../../i18n';
import { ModalDialog } from '../ModalDialog';
import {
  runScriptWorkshopApi,
  type ScriptWorkshopResponse,
  type WorkshopMode,
} from './exportersApi';
import './exporters.css';

export interface ScriptWorkshopModalProps {
  open: boolean;
  onClose: () => void;
  project?: ProjectMeta | null;
  projectId?: string;
  episodeId?: string;
  onNotify?: (message: string) => void;
  onWorkshopCompleted?: (result: ScriptWorkshopResponse) => void | Promise<void>;
  onSelectEpisode?: (episodeId: string) => void | Promise<void>;
}

const SAMPLE_IDEAS_ZH: ReadonlyArray<{ label: string; genre: string; text: string }> = [
  {
    label: '赛博失忆证人',
    genre: '赛博悬疑反转 / Cyberpunk Noir',
    text: '重案组审讯官发现对面的零号黑客证人，脑中竟然备份着自己昨晚亲手销毁的案发现场记忆。',
  },
  {
    label: '顶楼董事会摊牌',
    genre: '都市商战高能 / Urban Executive Thriller',
    text: '被宣告坠海失踪三年的集团继承人推开摩天楼总裁办大门，将一份录音笔放在正准备签字夺权的副总面前。',
  },
];

const SAMPLE_NOVEL_ZH = `雨夜的街角咖啡馆空无一人，霓虹灯牌在落地窗上投下斑驳的紫红色水影。
林默推门走入卡座，将那枚泛着微光的六棱存储芯按在木桌上。
坐在对面的苏晚没有抬头，指尖轻轻摩挲着滚烫的咖啡杯沿。
林默沉声道：“整座城都在找这枚零号芯片，你故意留线索让我先找到你，到底想换什么？”
苏晚缓缓抬眼，琥珀色瞳孔里映出窗外闪烁的警灯，嘴角勾起一丝冷笑：“不是我想换什么，林警官——是你昨晚删掉的那三分钟监控里，藏着第二个人的影子。”
话音未落，咖啡馆的暖黄台灯骤然熄灭，门外暗巷传来急促的脚步声。`;

export const ScriptWorkshopModal: React.FC<ScriptWorkshopModalProps> = ({
  open,
  onClose,
  project,
  projectId,
  episodeId,
  onNotify,
  onWorkshopCompleted,
  onSelectEpisode,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';

  const resolvedProjectId = project?.id ?? projectId ?? '';
  const currentEpisodeId = episodeId ?? project?.defaultEpisodeId ?? 'ep01';

  const [mode, setMode] = useState<WorkshopMode>('idea2drama');
  const [ideaText, setIdeaText] = useState<string>('');
  const [novelText, setNovelText] = useState<string>('');
  const [episodeTitle, setEpisodeTitle] = useState<string>('');
  const [genre, setGenre] = useState<string>('高张力悬疑反转短剧 / High-Tension Thriller');
  const [targetShotCount, setTargetShotCount] = useState<number>(6);
  const [createNewEpisode, setCreateNewEpisode] = useState<boolean>(true);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(
    project?.aspectRatio ?? '9:16',
  );

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [result, setResult] = useState<ScriptWorkshopResponse | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<boolean>(false);

  const activeText = mode === 'idea2drama' ? ideaText : novelText;

  const handleSubmit = async (): Promise<void> => {
    if (!resolvedProjectId || submitting) return;
    if (!activeText.trim()) {
      setErrorMsg(
        mode === 'idea2drama'
          ? isZh
            ? '请先输入一句话故事核心灵感'
            : 'Please enter a one-line story premise'
          : isZh
            ? '请先粘贴需要改编的小说章节正文'
            : 'Please paste the novel chapter text',
      );
      return;
    }

    setSubmitting(true);
    setErrorMsg('');

    try {
      const res = await runScriptWorkshopApi(resolvedProjectId, {
        mode,
        sourceText: activeText.trim(),
        episodeTitle: episodeTitle.trim() || undefined,
        episodeId: createNewEpisode ? undefined : currentEpisodeId,
        createNewEpisode,
        genre: genre.trim(),
        targetShotCount,
        aspectRatio,
      });

      setResult(res);
      await onWorkshopCompleted?.(res);
      onNotify?.(
        isZh
          ? `已生成 ${res.episodeId} 分镜骨架 (${res.shotCount} 镜) 并派发编剧精修工单！`
          : `Created ${res.episodeId} (${res.shotCount} shots) & queued Agent polish task!`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyAgentCommand = async (): Promise<void> => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.agentCommandPrompt);
      setCopiedCmd(true);
      onNotify?.(
        isZh
          ? '已复制宿主 AI 编剧唤醒指令（可粘贴至 Antigravity / Claude Code / Codex）'
          : 'Copied Host Agent command to clipboard',
      );
      window.setTimeout(() => setCopiedCmd(false), 2000);
    } catch {
      onNotify?.(result.agentCommandPrompt);
    }
  };

  const handleOpenEpisode = async (): Promise<void> => {
    if (!result) return;
    await onSelectEpisode?.(result.episodeId);
    onClose();
  };

  return (
    <ModalDialog
      open={open}
      wide
      title={
        isZh
          ? '双入口 AI 剧本工坊：一句话灵感原创 & 小说章节拆集改编'
          : 'Dual-Entry Script Workshop: Idea2Drama & Novel2Drama'
      }
      onClose={onClose}
      closeLabel={isZh ? '关闭' : 'Close'}
      footer={
        <>
          <button type="button" className="sc-btn" onClick={onClose}>
            {isZh ? '关闭' : 'Close'}
          </button>
          <button
            type="button"
            className="sc-btn sc-btn--primary"
            disabled={!resolvedProjectId || submitting}
            onClick={() => void handleSubmit()}
          >
            {submitting ? <Loader2 size={14} className="sc-spin" /> : <Wand2 size={14} />}
            <span>
              {submitting
                ? isZh
                  ? '正在拆解场次与 180° 机位...'
                  : 'Breaking down scenes & 180° rigs...'
                : mode === 'idea2drama'
                  ? isZh
                    ? '生成原创分镜并派发工单'
                    : 'Generate Original Storyboard & Queue'
                  : isZh
                    ? '拆解小说章节并提取资产入库'
                    : 'Adapt Chapter & Extract Bible Stubs'}
            </span>
          </button>
        </>
      }
    >
      {/* Dual-Entry Tab Switcher */}
      <div className="sc-workshop-tabs">
        <button
          type="button"
          className={`sc-workshop-tab${mode === 'idea2drama' ? ' sc-workshop-tab--active' : ''}`}
          onClick={() => {
            setMode('idea2drama');
            setErrorMsg('');
          }}
        >
          <Lightbulb size={15} />
          <span>{isZh ? '一句话灵感原创 (Idea2Drama)' : 'Idea2Drama (One-Line Premise)'}</span>
        </button>

        <button
          type="button"
          className={`sc-workshop-tab${mode === 'novel2drama' ? ' sc-workshop-tab--active' : ''}`}
          onClick={() => {
            setMode('novel2drama');
            setErrorMsg('');
          }}
        >
          <BookOpen size={15} />
          <span>{isZh ? '小说章节拆集改编 (Novel2Drama)' : 'Novel2Drama (Chapter Breakdown)'}</span>
        </button>
      </div>

      {errorMsg ? <div className="sc-export-error">{errorMsg}</div> : null}

      {/* Mode-Specific Input Area */}
      {mode === 'idea2drama' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="sc-workshop-presets">
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {isZh ? '快速填入示例脑洞:' : 'Sample Loglines:'}
            </span>
            {SAMPLE_IDEAS_ZH.map((sample) => (
              <button
                key={sample.label}
                type="button"
                className="sc-btn sc-btn--sm"
                onClick={() => {
                  setIdeaText(sample.text);
                  setGenre(sample.genre);
                }}
              >
                <Sparkles size={12} />
                <span>{sample.label}</span>
              </button>
            ))}
          </div>

          <label className="sc-field">
            <span className="sc-field__label">
              {isZh
                ? '一句话故事高概念 / 核心冲突钩子 *'
                : 'One-Sentence High-Concept Premise / Hook *'}
            </span>
            <textarea
              className="sc-textarea"
              rows={3}
              value={ideaText}
              onChange={(e) => setIdeaText(e.target.value)}
              placeholder={
                isZh
                  ? '例如：失忆法医在解剖台发现死者的手机里，存着自己十分钟后即将遇害的预言视频……'
                  : 'e.g., A detective discovers the key witness holds a backup of a memory erased ten minutes ago...'
              }
            />
          </label>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <div className="sc-workshop-presets">
              <button
                type="button"
                className="sc-btn sc-btn--sm"
                onClick={() => setNovelText(SAMPLE_NOVEL_ZH)}
              >
                <BookOpen size={12} />
                <span>{isZh ? '填入示例小说段落' : 'Insert Sample Novel Chapter'}</span>
              </button>
              <span className="sc-badge">
                {isZh
                  ? '自动抽取新角色/新场景安全并入 bible.json'
                  : 'Auto-extracts character/location stubs into bible.json'}
              </span>
            </div>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {novelText.length} {isZh ? '字' : 'chars'}
            </span>
          </div>

          <label className="sc-field">
            <span className="sc-field__label">
              {isZh ? '小说章节原文粘贴区 *' : 'Raw Novel Chapter Text *'}
            </span>
            <textarea
              className="sc-textarea"
              rows={6}
              value={novelText}
              onChange={(e) => setNovelText(e.target.value)}
              placeholder={
                isZh
                  ? '粘贴网文或小说章节正文，系统将自动识别人物对白与动作节拍，拆分为绑定 180° 安全机位的分镜表……'
                  : 'Paste raw novel prose and dialogue here to split into scenes, 180°-safe shots, and Series Bible stubs...'
              }
            />
          </label>
        </div>
      )}

      {/* Episode & Shot Controls */}
      <div className="sc-grid-2">
        <label className="sc-field">
          <span className="sc-field__label">{isZh ? '目标剧集分集策略' : 'Target Episode Mode'}</span>
          <select
            className="sc-select"
            value={createNewEpisode ? 'new' : 'current'}
            onChange={(e) => setCreateNewEpisode(e.target.value === 'new')}
          >
            <option value="new">
              {isZh
                ? `新建独立分集 (如 ep0${(project?.episodes.length ?? 1) + 1})`
                : 'Create New Episode'}
            </option>
            <option value="current">
              {isZh
                ? `写入当前选中分集 (${currentEpisodeId})`
                : `Overwrite Active Episode (${currentEpisodeId})`}
            </option>
          </select>
        </label>

        <label className="sc-field">
          <span className="sc-field__label">
            {isZh ? '分集标题（留空自动拟定）' : 'Episode Title (Optional)'}
          </span>
          <input
            className="sc-input"
            value={episodeTitle}
            onChange={(e) => setEpisodeTitle(e.target.value)}
            placeholder={isZh ? '如：第 2 集 · 雨夜暗巷回响' : 'e.g., Ep 02 · Neon Echoes'}
          />
        </label>
      </div>

      <div className="sc-grid-2">
        <label className="sc-field">
          <span className="sc-field__label">{isZh ? '题材与视觉调性' : 'Genre & Tone'}</span>
          <input
            className="sc-input"
            value={genre}
            onChange={(e) => setGenre(e.target.value)}
          />
        </label>

        <div className="sc-grid-2">
          <label className="sc-field">
            <span className="sc-field__label">
              {isZh ? `拆解镜头数 (${targetShotCount} 镜)` : `Shot Count (${targetShotCount})`}
            </span>
            <input
              type="range"
              min={3}
              max={16}
              value={targetShotCount}
              onChange={(e) => setTargetShotCount(Number(e.target.value))}
            />
          </label>

          <label className="sc-field">
            <span className="sc-field__label">{isZh ? '画幅锁定' : 'Aspect Ratio'}</span>
            <select
              className="sc-select"
              value={aspectRatio}
              onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
            >
              {Object.values(ASPECT_SPECS).map((spec) => (
                <option key={spec.ratio} value={spec.ratio}>
                  {spec.ratio} ({spec.width}×{spec.height})
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {/* Breakdown & Agent Queue Result Card */}
      {result ? (
        <div className="sc-workshop-result">
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <strong>
              {isZh
                ? `已立项落盘：${result.episodeTitle} (${result.episodeId})`
                : `Breakdown Ready: ${result.episodeTitle} (${result.episodeId})`}
            </strong>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <span className="sc-badge sc-badge--ready">
                {result.sceneCount} {isZh ? '场' : 'Scenes'} · {result.shotCount}{' '}
                {isZh ? '镜' : 'Shots'}
              </span>
              <span className="sc-badge sc-badge--queued">
                Queue: {result.queuedTask.type}
              </span>
            </div>
          </div>

          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            <div>
              Markdown 剧本: <code>projects/{result.projectId}/{result.scriptRelativePath}</code>
            </div>
            {result.addedCharacters.length > 0 || result.addedLocations.length > 0 ? (
              <div style={{ marginTop: 4 }}>
                {isZh ? '新增入库圣经资产: ' : 'Extracted Bible Stubs: '}
                <strong>
                  {[...result.addedCharacters, ...result.addedLocations].join('、')}
                </strong>
              </div>
            ) : null}
          </div>

          <div className="sc-prompt-box">{result.agentCommandPrompt}</div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              onClick={() => void handleCopyAgentCommand()}
            >
              {copiedCmd ? <Check size={12} /> : <Copy size={12} />}
              <span>
                {isZh
                  ? '一键复制宿主 AI 编剧精修指令'
                  : 'Copy Host Agent Polish Command'}
              </span>
            </button>

            {onSelectEpisode ? (
              <button
                type="button"
                className="sc-btn sc-btn--sm sc-btn--primary"
                onClick={() => void handleOpenEpisode()}
              >
                <Film size={12} />
                <span>
                  {isZh
                    ? `立即打开 ${result.episodeId} 分镜台`
                    : `Open ${result.episodeId} Storyboard`}
                </span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </ModalDialog>
  );
};

export default ScriptWorkshopModal;
