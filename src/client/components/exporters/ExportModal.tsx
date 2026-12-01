import {
  Check,
  Clapperboard,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  Loader2,
  Play,
  Sparkles,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { ASPECT_SPECS } from '../../../shared/presets';
import type {
  AspectRatio,
  EncoderOverride,
  ExportFormat,
  ExportResult,
  HardwareProfile,
  LocalComputeSettings,
  ProjectMeta,
  Storyboard,
} from '../../../shared/types';
import { fetchHardware, fetchSettings, fetchStoryboard } from '../../api';
import { useI18n } from '../../i18n';
import { ModalDialog } from '../ModalDialog';
import { PorcelainSelect } from '../PorcelainSelect';
import './exporters.css';
import {
  exportFcpxmlApi,
  exportJianyingApi,
  exportRoughCutApi,
  fetchEpisodeExportsApi,
} from './exportersApi';

export interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  project?: ProjectMeta | null;
  projectId?: string;
  episodeId?: string;
  aspectRatio?: AspectRatio;
  storyboard?: Storyboard | null;
  hardware?: HardwareProfile | null;
  settings?: LocalComputeSettings | null;
  onNotify?: (message: string) => void;
  onExportCompleted?: (result: ExportResult) => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  onClose,
  project,
  projectId,
  episodeId,
  aspectRatio,
  storyboard,
  hardware,
  settings,
  onNotify,
  onExportCompleted,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';

  const resolvedProjectId = project?.id ?? projectId ?? '';
  const resolvedEpisodeId = episodeId ?? project?.defaultEpisodeId ?? 'ep01';
  const resolvedAspect: AspectRatio = aspectRatio ?? project?.aspectRatio ?? '16:9';
  const aspectSpec = ASPECT_SPECS[resolvedAspect] ?? ASPECT_SPECS['16:9'];

  const [localHw, setLocalHw] = useState<HardwareProfile | null>(hardware ?? null);
  const [localSettings, setLocalSettings] = useState<LocalComputeSettings | null>(
    settings ?? null,
  );
  const [localSb, setLocalSb] = useState<Storyboard | null>(storyboard ?? null);

  const [encoderChoice, setEncoderChoice] = useState<EncoderOverride>('auto');
  const [busyFormat, setBusyFormat] = useState<ExportFormat | null>(null);
  const [justFinished, setJustFinished] = useState<ExportFormat | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string>('');
  const [previewNonce, setPreviewNonce] = useState<number>(() => Date.now());

  const [resultsByFormat, setResultsByFormat] = useState<
    Partial<Record<ExportFormat, ExportResult>>
  >({});

  useEffect(() => {
    if (hardware) setLocalHw(hardware);
  }, [hardware]);

  useEffect(() => {
    if (settings) {
      setLocalSettings(settings);
      setEncoderChoice(settings.preferredEncoderOverride);
    }
  }, [settings]);

  useEffect(() => {
    if (storyboard) setLocalSb(storyboard);
  }, [storyboard]);

  useEffect(() => {
    if (!open || !resolvedProjectId) return;
    let cancelled = false;

    void (async () => {
      try {
        const [exportsList, fetchedHw, fetchedSettings, fetchedSb] = await Promise.all([
          fetchEpisodeExportsApi(resolvedProjectId, resolvedEpisodeId).catch(() => []),
          localHw ? Promise.resolve(localHw) : fetchHardware().catch(() => null),
          localSettings ? Promise.resolve(localSettings) : fetchSettings().catch(() => null),
          storyboard
            ? Promise.resolve(storyboard)
            : fetchStoryboard(resolvedProjectId, resolvedEpisodeId).catch(() => null),
        ]);

        if (cancelled) return;
        if (fetchedHw) setLocalHw(fetchedHw);
        if (fetchedSettings) {
          setLocalSettings(fetchedSettings);
          setEncoderChoice(fetchedSettings.preferredEncoderOverride);
        }
        if (fetchedSb) setLocalSb(fetchedSb);

        const mapped: Partial<Record<ExportFormat, ExportResult>> = {};
        for (const item of exportsList) {
          if (!mapped[item.format]) {
            mapped[item.format] = item;
          }
        }
        setResultsByFormat(mapped);
      } catch {
        // Non-blocking history preload
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, resolvedProjectId, resolvedEpisodeId, storyboard, localHw, localSettings]);

  const activeEncoderName =
    encoderChoice !== 'auto'
      ? encoderChoice
      : (localHw?.preferredEncoder ?? 'libx264');

  const shots = localSb?.shots ?? [];
  const totalSec = shots.reduce((acc, s) => acc + (s.durationSec || 4), 0);
  const videoReadyCount = shots.filter((s) => s.videoCandidates.length > 0).length;
  const dialogueCount = shots.filter((s) => s.dialogue.trim().length > 0).length;

  const copyPath = useCallback(
    async (key: string, text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        onNotify?.(isZh ? '✓ 导出路径已复制' : '✓ Output path copied');
        window.setTimeout(() => {
          setCopiedKey((prev) => (prev === key ? '' : prev));
        }, 2000);
      } catch {
        onNotify?.(text);
      }
    },
    [isZh, onNotify],
  );

  const triggerExport = async (format: ExportFormat): Promise<void> => {
    if (!resolvedProjectId || busyFormat) return;
    setBusyFormat(format);
    setErrorMsg('');

    try {
      let result: ExportResult;
      if (format === 'fcpxml') {
        result = await exportFcpxmlApi(resolvedProjectId, resolvedEpisodeId);
      } else if (format === 'jianying') {
        result = await exportJianyingApi(resolvedProjectId, resolvedEpisodeId);
      } else {
        result = await exportRoughCutApi(resolvedProjectId, resolvedEpisodeId, encoderChoice);
        setPreviewNonce(Date.now());
      }

      setResultsByFormat((prev) => ({ ...prev, [format]: result }));
      setJustFinished(format);
      window.setTimeout(() => {
        setJustFinished((prev) => (prev === format ? null : prev));
      }, 2200);
      onExportCompleted?.(result);

      const label =
        format === 'fcpxml'
          ? isZh
            ? '达芬奇 / Premiere 专业时间线'
            : 'DaVinci / Premiere Timeline'
          : format === 'jianying'
            ? isZh
              ? '剪映 5.9 / CapCut 草稿包'
              : 'JianYing 5.9 / CapCut Draft'
            : isZh
              ? '带字幕 MP4 样片'
              : 'Subtitled MP4 Rough Cut';

      onNotify?.(isZh ? `✓ ${label} 导出完成！` : `✓ ${label} exported!`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
    } finally {
      setBusyFormat(null);
    }
  };

  const fcpxmlRes = resultsByFormat.fcpxml;
  const jianyingRes = resultsByFormat.jianying;
  const roughCutRes = resultsByFormat.ffmpeg_mp4;

  return (
    <ModalDialog
      open={open}
      wide
      title={isZh ? '导出成片与后期剪辑工程' : 'Export Video & Editing Projects'}
      onClose={onClose}
      closeLabel={isZh ? '关闭' : 'Close'}
      footer={
        <button type="button" className="sc-btn sc-btn--primary" onClick={onClose}>
          {isZh ? '完成' : 'Done'}
        </button>
      }
    >
      {/* Top Episode Summary Bar */}
      <div className="sc-export-summary">
        <div className="sc-export-summary__meta">
          <strong>
            {project?.title ?? resolvedProjectId} · {resolvedEpisodeId.toUpperCase()}
          </strong>
          <span className="sc-badge">
            {isZh ? aspectSpec.labelZh : aspectSpec.labelEn}
          </span>
          <span className="sc-badge">
            {isZh
              ? `共 ${shots.length} 镜 · 总长 ${totalSec.toFixed(1)} 秒`
              : `${shots.length} Shots · ${totalSec.toFixed(1)}s`}
          </span>
          <span className="sc-badge">
            {isZh
              ? `已拍视频 ${videoReadyCount}/${shots.length} · 台词字幕 ${dialogueCount} 条`
              : `Videos ${videoReadyCount}/${shots.length} · Subtitles ${dialogueCount}`}
          </span>
        </div>

        <span
          className="sc-badge sc-badge--optical"
          title={`${localHw?.gpuName ?? 'GPU'} · ${activeEncoderName}`}
        >
          <span className="sc-gpu-dot" aria-hidden="true" />
          <span>{isZh ? '显卡加速就绪' : 'GPU Acceleration Ready'}</span>
        </span>
      </div>

      {errorMsg ? <div className="sc-export-error">{errorMsg}</div> : null}

      {/* Three Plain-Language Exporter Cards */}
      <div className="sc-export-cards-grid">
        {/* Card 1: DaVinci Resolve / Premiere Pro Professional Timeline */}
        <article className="sc-export-card">
          <div className="sc-export-card__top">
            <div className="sc-export-card__header">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <span className="sc-export-card__icon-wrap" aria-hidden="true">
                  <FileCode2 size={18} strokeWidth={1.75} />
                </span>
                <div>
                  <h3 className="sc-export-card__title">
                    {isZh
                      ? '达芬奇 / Premiere 专业时间线'
                      : 'DaVinci / Premiere Pro Timeline'}
                  </h3>
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    {isZh ? 'FCPXML 多轨工程 + 外挂字幕 (.srt)' : 'FCPXML v1.9 + UTF-8 .srt'}
                  </span>
                </div>
              </div>
            </div>

            <p className="sc-export-card__desc">
              {isZh
                ? '适合导入达芬奇、Premiere Pro 或 Final Cut Pro 做专业调色精剪：自动摆好主画面轨、角色配音轨、环境音效轨与独立字幕文件。'
                : 'Import straight into DaVinci Resolve, Premiere Pro, or Final Cut Pro with synced video, dialogue, ambience, and subtitle tracks.'}
            </p>

            <div className="sc-export-specs">
              <div className="sc-export-specs__row">
                <span>{isZh ? '包含轨道' : 'Included Tracks'}</span>
                <strong>{isZh ? '画面 + 台词 + 环境音 + 字幕' : 'Video + Voice + Ambience + SRT'}</strong>
              </div>
              <div className="sc-export-specs__row">
                <span>{isZh ? '未拍视频镜头' : 'Missing Video Shots'}</span>
                <strong>{isZh ? '自动用首帧图占位' : 'Auto Keyframe Placeholder'}</strong>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className={`sc-btn ${
                justFinished === 'fcpxml' ? 'sc-btn--success' : 'sc-btn--primary'
              }`}
              disabled={!resolvedProjectId || busyFormat !== null}
              onClick={() => void triggerExport('fcpxml')}
            >
              {busyFormat === 'fcpxml' ? (
                <Loader2 size={14} strokeWidth={1.75} className="sc-spin" aria-hidden="true" />
              ) : justFinished === 'fcpxml' ? (
                <Check size={14} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>
                {busyFormat === 'fcpxml'
                  ? isZh
                    ? '正在生成时间线…'
                    : 'Generating Timeline...'
                  : justFinished === 'fcpxml'
                    ? isZh
                      ? '已导出时间线'
                      : 'Timeline Exported'
                    : isZh
                      ? '导出专业时间线'
                      : 'Export Timeline (.fcpxml)'}
              </span>
            </button>

            {fcpxmlRes ? (
              <div className="sc-export-result">
                <div className="sc-export-path-row">
                  <code className="sc-export-path-code" title={fcpxmlRes.outputPath}>
                    {fcpxmlRes.outputPath}
                  </code>
                    <button
                      type="button"
                      className={`sc-btn sc-btn--sm${
                        copiedKey === 'fcpxml' ? ' sc-btn--success' : ''
                      }`}
                      onClick={() => void copyPath('fcpxml', fcpxmlRes.outputPath)}
                    >
                      {copiedKey === 'fcpxml' ? (
                        <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <Copy size={12} strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span>
                        {copiedKey === 'fcpxml'
                          ? isZh
                            ? '已复制'
                            : 'Copied'
                          : isZh
                            ? '复制路径'
                            : 'Copy'}
                      </span>
                    </button>
                  </div>
                  <div className="sc-export-actions-row">
                    {fcpxmlRes.relativeUrl ? (
                      <a
                        className="sc-btn sc-btn--sm"
                        href={fcpxmlRes.relativeUrl}
                        download
                        style={{ textDecoration: 'none' }}
                      >
                        <Download size={12} strokeWidth={1.75} aria-hidden="true" />
                        <span>{isZh ? '下载工程文件' : 'Download .fcpxml'}</span>
                      </a>
                    ) : null}
                    {fcpxmlRes.subtitlePath ? (
                      <button
                        type="button"
                        className={`sc-btn sc-btn--sm sc-btn--ghost${
                          copiedKey === 'fcpxml_srt' ? ' sc-btn--success' : ''
                        }`}
                        onClick={() => void copyPath('fcpxml_srt', fcpxmlRes.subtitlePath!)}
                      >
                        {copiedKey === 'fcpxml_srt' ? (
                          <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <Copy size={12} strokeWidth={1.75} aria-hidden="true" />
                        )}
                      <span>{isZh ? '复制字幕路径' : 'Copy .srt Path'}</span>
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </article>

        {/* Card 2: JianYing 5.9 / CapCut Draft */}
        <article className="sc-export-card">
          <div className="sc-export-card__top">
            <div className="sc-export-card__header">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <span className="sc-export-card__icon-wrap" aria-hidden="true">
                  <FolderOpen size={18} strokeWidth={1.75} />
                </span>
                <div>
                  <h3 className="sc-export-card__title">
                    {isZh ? '剪映 5.9 / CapCut 草稿包' : 'JianYing 5.9 / CapCut Draft'}
                  </h3>
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    {isZh ? '自带全部媒体素材 · 打开剪映直接改' : 'Bundled Media + 4 Synced Tracks'}
                  </span>
                </div>
              </div>
            </div>

            <p className="sc-export-card__desc">
              {isZh
                ? '适合短剧团队快速包装加特效：一键生成包含全部视频、花字字幕、配音与自动压低环境音的完整剪映草稿文件夹。'
                : 'Ready-to-edit JianYing 5.9 / CapCut draft folder with bundled clips, editable captions, dialogue, and ducked ambience.'}
            </p>

            <div className="sc-export-specs">
              <div className="sc-export-specs__row">
                <span>{isZh ? '草稿内容' : 'Draft Contents'}</span>
                <strong>{isZh ? '画面 + 可改字幕 + 双音轨' : 'Clips + Editable Text + Audio'}</strong>
              </div>
              <div className="sc-export-specs__row">
                <span>{isZh ? '剪映目录同步' : 'Folder Sync'}</span>
                <strong>
                  {localSettings?.jianyingDraftRoot
                    ? isZh
                      ? '自动同步至剪映'
                      : 'Auto-Synced'
                    : isZh
                      ? '保存在项目导出夹'
                      : 'Saved in Project Exports'}
                </strong>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className={`sc-btn ${
                justFinished === 'jianying' ? 'sc-btn--success' : 'sc-btn--primary'
              }`}
              disabled={!resolvedProjectId || busyFormat !== null}
              onClick={() => void triggerExport('jianying')}
            >
              {busyFormat === 'jianying' ? (
                <Loader2 size={14} strokeWidth={1.75} className="sc-spin" aria-hidden="true" />
              ) : justFinished === 'jianying' ? (
                <Check size={14} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <FolderOpen size={14} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>
                {busyFormat === 'jianying'
                  ? isZh
                    ? '正在打包剪映草稿…'
                    : 'Packaging Draft...'
                  : justFinished === 'jianying'
                    ? isZh
                      ? '已生成草稿包'
                      : 'Draft Ready'
                    : isZh
                      ? '导出剪映草稿包'
                      : 'Export JianYing Draft'}
              </span>
            </button>

            {jianyingRes ? (
              <div className="sc-export-result">
                <div className="sc-export-path-row">
                  <code className="sc-export-path-code" title={jianyingRes.outputPath}>
                    {jianyingRes.outputPath}
                  </code>
                  <button
                    type="button"
                    className={`sc-btn sc-btn--sm${
                      copiedKey === 'jianying' ? ' sc-btn--success' : ''
                    }`}
                    onClick={() => void copyPath('jianying', jianyingRes.outputPath)}
                  >
                    {copiedKey === 'jianying' ? (
                      <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Copy size={12} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>
                      {copiedKey === 'jianying'
                        ? isZh
                          ? '已复制'
                          : 'Copied'
                        : isZh
                          ? '复制文件夹路径'
                          : 'Copy Folder'}
                    </span>
                  </button>
                </div>
                {jianyingRes.warnings.length > 0 ? (
                  <div className="sc-export-warning">{jianyingRes.warnings[0]}</div>
                ) : null}
              </div>
            ) : null}
          </div>
        </article>

        {/* Card 3: Direct Subtitled MP4 Rough Cut */}
        <article className="sc-export-card sc-export-card--highlight">
          <div className="sc-export-card__top">
            <div className="sc-export-card__header">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <span className="sc-export-card__icon-wrap" aria-hidden="true">
                  <Clapperboard size={18} strokeWidth={1.75} />
                </span>
                <div>
                  <h3 className="sc-export-card__title">
                    {isZh ? '直接生成带字幕 MP4 样片' : 'Render Subtitled MP4 Rough Cut'}
                  </h3>
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    {isZh ? '无需剪辑软件 · 导出即可直接播放分享' : 'Instant Playable MP4 with Subtitles'}
                  </span>
                </div>
              </div>
              <span className="sc-badge sc-badge--ready">
                {isZh ? '推荐审片' : 'Recommended'}
              </span>
            </div>

            <p className="sc-export-card__desc">
              {isZh
                ? '直接把整集镜头拼接成一条完整 MP4 视频：说话时自动压低背景环境音，并在画面底部烧录清晰对白字幕。'
                : 'Renders all shots into a single ready-to-share MP4 video with balanced dialogue, ducked ambience, and burned-in subtitles.'}
            </p>

            <details className="sc-disclosure">
              <summary>
                {isZh
                  ? `高级：指定视频编码器（当前默认自动加速）`
                  : `Advanced: Video Encoder (${activeEncoderName})`}
              </summary>
              <div className="sc-field" style={{ marginTop: 8 }}>
                <PorcelainSelect
                  size="sm"
                  ariaLabel={isZh ? '指定视频编码器' : 'Video Encoder'}
                  value={encoderChoice}
                  onChange={(val) => setEncoderChoice(val as EncoderOverride)}
                  options={[
                    {
                      value: 'auto',
                      label: isZh
                        ? `自动选择最快方式 (${localHw?.preferredEncoder ?? 'libx264'})`
                        : `Automatic (${localHw?.preferredEncoder ?? 'libx264'})`,
                    },
                    { value: 'h264_nvenc', label: 'NVIDIA NVENC (h264_nvenc)' },
                    { value: 'h264_videotoolbox', label: 'Apple VideoToolbox' },
                    { value: 'h264_amf', label: 'AMD AMF (h264_amf)' },
                    { value: 'h264_qsv', label: 'Intel QuickSync (h264_qsv)' },
                    { value: 'libx264', label: 'CPU 通用软件编码 (libx264)' },
                  ]}
                />
              </div>
            </details>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className={`sc-btn ${
                justFinished === 'ffmpeg_mp4' ? 'sc-btn--success' : 'sc-btn--primary'
              }`}
              disabled={!resolvedProjectId || busyFormat !== null}
              onClick={() => void triggerExport('ffmpeg_mp4')}
            >
              {busyFormat === 'ffmpeg_mp4' ? (
                <Loader2 size={14} strokeWidth={1.75} className="sc-spin" aria-hidden="true" />
              ) : justFinished === 'ffmpeg_mp4' ? (
                <Check size={14} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Play size={14} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>
                {busyFormat === 'ffmpeg_mp4'
                  ? isZh
                    ? '正在合成样片…'
                    : 'Rendering MP4...'
                  : justFinished === 'ffmpeg_mp4'
                    ? isZh
                      ? '样片已生成'
                      : 'MP4 Rendered'
                    : isZh
                      ? '一键合成 MP4 样片'
                      : 'Render Subtitled MP4'}
              </span>
            </button>

            {roughCutRes ? (
              <div className="sc-export-result">
                <div className="sc-export-path-row">
                  <code className="sc-export-path-code" title={roughCutRes.outputPath}>
                    {roughCutRes.outputPath}
                  </code>
                  <button
                    type="button"
                    className={`sc-btn sc-btn--sm${
                      copiedKey === 'roughcut' ? ' sc-btn--success' : ''
                    }`}
                    onClick={() => void copyPath('roughcut', roughCutRes.outputPath)}
                  >
                    {copiedKey === 'roughcut' ? (
                      <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Copy size={12} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>
                      {copiedKey === 'roughcut'
                        ? isZh
                          ? '已复制'
                          : 'Copied'
                        : isZh
                          ? '复制路径'
                          : 'Copy'}
                    </span>
                  </button>
                </div>
                <div className="sc-export-actions-row">
                  {roughCutRes.relativeUrl ? (
                    <a
                      className="sc-btn sc-btn--sm"
                      href={roughCutRes.relativeUrl}
                      download
                      style={{ textDecoration: 'none' }}
                    >
                      <Download size={12} strokeWidth={1.75} aria-hidden="true" />
                      <span>{isZh ? '下载 MP4 样片' : 'Download .mp4'}</span>
                    </a>
                  ) : null}
                </div>
                {roughCutRes.warnings.length > 0 ? (
                  <div className="sc-export-warning">{roughCutRes.warnings[0]}</div>
                ) : null}
              </div>
            ) : null}
          </div>
        </article>
      </div>

      {/* Inline Video Preview of Rendered Rough-Cut MP4 */}
      {roughCutRes?.relativeUrl ? (
        <div className="sc-roughcut-preview">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong>
              {isZh ? '样片直接试看（已合成配音与字幕）' : 'MP4 Rough Cut Preview'}
            </strong>
            <span className="sc-badge sc-mono">
              {aspectSpec.width}×{aspectSpec.height} · {roughCutRes.durationSec}s
            </span>
          </div>
          <video
            key={`${roughCutRes.relativeUrl}_${previewNonce}`}
            className="sc-roughcut-preview__video"
            src={`${roughCutRes.relativeUrl}?t=${previewNonce}`}
            controls
            preload="metadata"
          />
        </div>
      ) : null}
    </ModalDialog>
  );
};

export default ExportModal;
