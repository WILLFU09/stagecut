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
import React, { useEffect, useState } from 'react';
import type { AspectRatio, ProjectMeta } from '../../../shared/types';
import { useI18n } from '../../i18n';
import { ModalDialog } from '../ModalDialog';
import './exporters.css';
import {
  runScriptWorkshopApi,
  type ScriptWorkshopResponse,
  type WorkshopMode,
} from './exportersApi';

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
    label: '午夜电梯怀表',
    genre: '高能悬疑反转 / Mystery Twist',
    text: '失忆调查员在停摆的午夜电梯里捡起停在 23:47 的染血怀表，轿厢镜面映出自己正是按下急停的人。',
  },
  {
    label: '顶楼董事会摊牌',
    genre: '都市商战高能 / Urban Executive Thriller',
    text: '被宣告坠海失踪三年的集团继承人推开摩天楼总裁办大门，将一份录音笔放在正准备签字夺权的副总面前。',
  },
];

const SAMPLE_NOVEL_ZH = `深夜的街角咖啡馆空无一人，暖黄台灯在木纹桌面上投下清晰的明暗边界。
沈知意推门走入卡座，将那份泛黄的火灾鉴定档案袋轻轻推到桌面中央。
坐在对面的沈明珠没有抬头，指尖却下意识攥紧了遮住右手腕的丝绸长袖口。
沈知意沉声道：“顶着我的名字在沈家住了二十年，今晚这杯咖啡喝完，该物归原主了。”
沈明珠猛地抬头欲要反驳，手肘却失手撞翻滚烫的热美式——深褐咖啡浸湿白袖，她本能缩手擦拭的刹那，腕间那道月牙形旧疤赫然暴露在灯光下。`;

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
  const [genre, setGenre] = useState<string>('高张力悬疑反转短剧');
  const [targetShotCount, setTargetShotCount] = useState<number>(6);
  const [createNewEpisode, setCreateNewEpisode] = useState<boolean>(true);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(
    project?.aspectRatio ?? '9:16',
  );

  // Auto-sync aspectRatio from active project (UX Rule 1: 系统能判断的，不留给用户)
  useEffect(() => {
    if (project?.aspectRatio) {
      setAspectRatio(project.aspectRatio);
    }
  }, [project?.aspectRatio]);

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
            ? '请先输入一句话故事灵感，或点击上方的示例灵感快速体验'
            : 'Please enter a one-line story idea first'
          : isZh
            ? '请先粘贴需要拆解的小说或剧本正文'
            : 'Please paste the novel chapter or scene text first',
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
          ? `✓ 已自动拆好 ${res.episodeId}（共 ${res.shotCount} 个镜头）！`
          : `✓ Created ${res.episodeId} (${res.shotCount} shots)!`,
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
          ? '✓ 已复制 AI 编剧润色指令，粘贴给 AI 助手即可深度打磨台词与分镜'
          : '✓ Copied AI screenwriter polish command',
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
      title={isZh ? '写剧本 / 拆小说（AI 自动排分镜）' : 'Script & Novel-to-Storyboard Workshop'}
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
            {submitting ? (
              <Loader2 size={14} strokeWidth={1.75} className="sc-spin" aria-hidden="true" />
            ) : (
              <Wand2 size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>
              {submitting
                ? isZh
                  ? '正在拆解镜头与排布机位…'
                  : 'Breaking down scenes & shots...'
                : mode === 'idea2drama'
                  ? isZh
                    ? '生成剧本与分镜表'
                    : 'Generate Script & Storyboard'
                  : isZh
                    ? '自动拆成分镜并提取角色场地'
                    : 'Adapt Chapter & Extract Cast/Sets'}
            </span>
          </button>
        </>
      }
    >
      {/* Segmented Dual-Entry Switcher */}
      <div className="sc-segmented sc-segmented--full" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'idea2drama'}
          className={`sc-segmented__btn${mode === 'idea2drama' ? ' sc-segmented__btn--active' : ''}`}
          onClick={() => {
            setMode('idea2drama');
            setErrorMsg('');
          }}
        >
          <Lightbulb size={15} strokeWidth={1.75} aria-hidden="true" />
          <span>{isZh ? '一句话写原创短剧' : 'One-Line Idea to Drama'}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mode === 'novel2drama'}
          className={`sc-segmented__btn${mode === 'novel2drama' ? ' sc-segmented__btn--active' : ''}`}
          onClick={() => {
            setMode('novel2drama');
            setErrorMsg('');
          }}
        >
          <BookOpen size={15} strokeWidth={1.75} aria-hidden="true" />
          <span>{isZh ? '粘贴小说自动拆镜' : 'Adapt Novel Chapter'}</span>
        </button>
      </div>

      {errorMsg ? <div className="sc-export-error">{errorMsg}</div> : null}

      {/* Mode-Specific Input Area */}
      {mode === 'idea2drama' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="sc-workshop-presets">
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {isZh ? '点选示例快速体验：' : 'Try a sample idea:'}
            </span>
            {SAMPLE_IDEAS_ZH.map((sample) => (
              <button
                key={sample.label}
                type="button"
                className="sc-btn sc-btn--sm sc-btn--pill"
                onClick={() => {
                  setIdeaText(sample.text);
                  setGenre(sample.genre);
                }}
              >
                <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>{sample.label}</span>
              </button>
            ))}
          </div>

          <label className="sc-field">
            <span className="sc-field__label">
              {isZh ? '一句话故事灵感 / 核心冲突 *' : 'One-Sentence Story Idea *'}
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
                className="sc-btn sc-btn--sm sc-btn--pill"
                onClick={() => setNovelText(SAMPLE_NOVEL_ZH)}
              >
                <BookOpen size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>{isZh ? '填入示例小说段落' : 'Insert Sample Novel Passage'}</span>
              </button>
              <span className="sc-badge">
                {isZh
                  ? '新角色与新场地会自动补充进「角色与布景」'
                  : 'Auto-adds new characters & sets into Cast & Sets'}
              </span>
            </div>
            <span className="sc-tabular" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {novelText.length} {isZh ? '字' : 'chars'}
            </span>
          </div>

          <label className="sc-field">
            <span className="sc-field__label">
              {isZh ? '粘贴小说章节或剧本正文 *' : 'Paste Novel Chapter or Scene Prose *'}
            </span>
            <textarea
              className="sc-textarea"
              rows={6}
              value={novelText}
              onChange={(e) => setNovelText(e.target.value)}
              placeholder={
                isZh
                  ? '直接粘贴小说正文，系统会自动识别人物对白与动作节拍，拆成排好正反打安全机位的分镜卡片……'
                  : 'Paste novel prose and dialogue here to split into scenes, shots, and cast/set cards...'
              }
            />
          </label>
        </div>
      )}

      {/* Episode & Shot Controls */}
      <div className="sc-grid-2">
        <label className="sc-field">
          <span className="sc-field__label">{isZh ? '保存到哪一集' : 'Save Destination'}</span>
          <select
            className="sc-select"
            value={createNewEpisode ? 'new' : 'current'}
            onChange={(e) => setCreateNewEpisode(e.target.value === 'new')}
          >
            <option value="new">
              {isZh
                ? `新建独立一集（如 第 ${(project?.episodes.length ?? 1) + 1} 集）`
                : 'Create as New Episode'}
            </option>
            <option value="current">
              {isZh
                ? `覆盖当前正在看的分集 (${currentEpisodeId})`
                : `Replace Current Episode (${currentEpisodeId})`}
            </option>
          </select>
        </label>

        <label className="sc-field">
          <span className="sc-field__label">
            {isZh ? '本集标题（选填，留空自动起名）' : 'Episode Title (Optional)'}
          </span>
          <input
            className="sc-input"
            value={episodeTitle}
            onChange={(e) => setEpisodeTitle(e.target.value)}
            placeholder={isZh ? '例如：第 2 集 · 雨夜暗巷回响' : 'e.g., Ep 02 · Neon Echoes'}
          />
        </label>
      </div>

      <div className="sc-grid-2">
        <label className="sc-field">
          <span className="sc-field__label">{isZh ? '题材与风格基调' : 'Genre & Tone'}</span>
          <input
            className="sc-input"
            value={genre}
            onChange={(e) => setGenre(e.target.value)}
          />
        </label>

        <div className="sc-grid-2">
          <label className="sc-field">
            <span className="sc-field__label sc-tabular">
              {isZh ? `预计拆解镜头数：${targetShotCount} 镜` : `Target Shots: ${targetShotCount}`}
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
            <span className="sc-field__label">{isZh ? '画面比例' : 'Aspect Ratio'}</span>
            <select
              className="sc-select"
              value={aspectRatio}
              onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
            >
              <option value="9:16">{isZh ? '9:16 竖屏短剧' : '9:16 Vertical'}</option>
              <option value="16:9">{isZh ? '16:9 横屏短片' : '16:9 Widescreen'}</option>
              <option value="2.39:1">{isZh ? '2.39:1 电影宽银幕' : '2.39:1 Scope'}</option>
            </select>
          </label>
        </div>
      </div>

      {/* Breakdown Result Card */}
      {result ? (
        <div className="sc-workshop-result">
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <strong>
              {isZh
                ? `✓ 已生成分集：${result.episodeTitle} (${result.episodeId})`
                : `✓ Episode Ready: ${result.episodeTitle} (${result.episodeId})`}
            </strong>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <span className="sc-badge sc-badge--ready">
                {result.sceneCount} {isZh ? '场' : 'Scenes'} · {result.shotCount}{' '}
                {isZh ? '镜' : 'Shots'}
              </span>
            </div>
          </div>

          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            <div>
              {isZh ? '剧本文件：' : 'Screenplay: '}
              <code>projects/{result.projectId}/{result.scriptRelativePath}</code>
            </div>
            {result.addedCharacters.length > 0 || result.addedLocations.length > 0 ? (
              <div style={{ marginTop: 4 }}>
                {isZh ? '已自动补充的新角色与新场地：' : 'Added Cast & Sets: '}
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
              className={`sc-btn sc-btn--sm${copiedCmd ? ' sc-btn--success' : ''}`}
              onClick={() => void handleCopyAgentCommand()}
            >
              {copiedCmd ? (
                <Check size={12} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Copy size={12} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>
                {copiedCmd
                  ? isZh
                    ? '已复制润色指令'
                    : 'Command Copied'
                  : isZh
                    ? '复制 AI 编剧深度润色指令'
                    : 'Copy AI Polish Command'}
              </span>
            </button>

            {onSelectEpisode ? (
              <button
                type="button"
                className="sc-btn sc-btn--sm sc-btn--primary"
                onClick={() => void handleOpenEpisode()}
              >
                <Film size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>
                  {isZh
                    ? `立即去排 ${result.episodeId} 分镜`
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
