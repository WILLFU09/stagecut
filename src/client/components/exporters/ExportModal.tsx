import {
  Check,
  Clapperboard,
  Copy,
  Cpu,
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
import {
  exportFcpxmlApi,
  exportJianyingApi,
  exportRoughCutApi,
  fetchEpisodeExportsApi,
} from './exportersApi';
import './exporters.css';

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
        onNotify?.(isZh ? '输出路径已复制到剪贴板' : 'Output path copied to clipboard');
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
      onExportCompleted?.(result);

      const label =
        format === 'fcpxml'
          ? 'FCPXML v1.9'
          : format === 'jianying'
            ? isZh
              ? '剪映 5.9 明文草稿'
              : 'JianYing 5.9 Draft'
            : isZh
              ? `粗剪 MP4 (${result.encoderUsed ?? activeEncoderName})`
              : `Rough-Cut MP4 (${result.encoderUsed ?? activeEncoderName})`;

      onNotify?.(isZh ? `${label} 导出成功！` : `${label} exported!`);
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
      title={
        isZh
          ? '三大后期非编工程与硬件加速粗剪导出'
          : 'NLE Multi-Track & Hardware Rough-Cut Exporters'
      }
      onClose={onClose}
      closeLabel={isZh ? '关闭' : 'Close'}
      footer={
        <button type="button" className="sc-btn sc-btn--primary" onClick={onClose}>
          {isZh ? '完成并关闭' : 'Done'}
        </button>
      }
    >
      {/* Top Episode & Hardware Spec Bar */}
      <div className="sc-export-summary">
        <div className="sc-export-summary__meta">
          <strong>
            {project?.title ?? resolvedProjectId} · {resolvedEpisodeId.toUpperCase()}
          </strong>
          <span className="sc-badge">
            {resolvedAspect} ({aspectSpec.width}×{aspectSpec.height} · 24fps)
          </span>
          <span className="sc-badge">
            {isZh
              ? `${shots.length} 镜 · 总长 ${totalSec.toFixed(1)}s`
              : `${shots.length} Shots · ${totalSec.toFixed(1)}s`}
          </span>
          <span className="sc-badge">
            {isZh
              ? `视频 ${videoReadyCount}/${shots.length} · 字幕 ${dialogueCount} 条`
              : `Videos ${videoReadyCount}/${shots.length} · Subs ${dialogueCount}`}
          </span>
        </div>

        <span className="sc-badge sc-badge--tier1">
          <Cpu size={12} />
          <span>
            {isZh ? '当前硬编:' : 'Active Encoder:'} {activeEncoderName}
          </span>
        </span>
      </div>

      {errorMsg ? <div className="sc-export-error">{errorMsg}</div> : null}

      {/* Three Exporter Cards */}
      <div className="sc-export-cards-grid">
        {/* Card 1: DaVinci Resolve / Premiere Pro FCPXML v1.9 */}
        <article className="sc-export-card">
          <div className="sc-export-card__top">
            <div className="sc-export-card__header">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <span className="sc-export-card__icon-wrap">
                  <FileCode2 size={18} />
                </span>
                <div>
                  <h3 className="sc-export-card__title">
                    {isZh ? '① 达芬奇 / PR 多轨 FCPXML' : '① DaVinci / Premiere FCPXML'}
                  </h3>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    FCPXML v1.9 + UTF-8 .srt
                  </span>
                </div>
              </div>
              <span className="sc-badge">100/2400s</span>
            </div>

            <p className="sc-export-card__desc">
              {isZh
                ? '输出严格帧对齐的 FCPXML v1.9 时间线与外挂 SRT 字幕：主轨排布视频/静帧兜底，自动挂载独立角色对白轨与纯净环境音效轨。'
                : 'Generates rational 24fps FCPXML v1.9 + companion .srt with V1 spine video/still fallback, lane -1 dialogue, lane -2 ambience, and lane +1 titles.'}
            </p>

            <div className="sc-export-specs">
              <div className="sc-export-specs__row">
                <span>Spine / Lane +1</span>
                <strong>V1 Video/Still + Basic Title</strong>
              </div>
              <div className="sc-export-specs__row">
                <span>Lane -1 / Lane -2</span>
                <strong>Dialogue + Ducked Effects</strong>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className="sc-btn sc-btn--primary"
              disabled={!resolvedProjectId || busyFormat !== null}
              onClick={() => void triggerExport('fcpxml')}
            >
              {busyFormat === 'fcpxml' ? (
                <Loader2 size={14} className="sc-spin" />
              ) : (
                <Sparkles size={14} />
              )}
              <span>
                {busyFormat === 'fcpxml'
                  ? isZh
                    ? '正在生成 FCPXML...'
                    : 'Exporting FCPXML...'
                  : isZh
                    ? '一键导出 FCPXML + SRT'
                    : 'Export FCPXML + SRT'}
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
                    className="sc-btn sc-btn--sm"
                    onClick={() => void copyPath('fcpxml', fcpxmlRes.outputPath)}
                  >
                    {copiedKey === 'fcpxml' ? <Check size={12} /> : <Copy size={12} />}
                    <span>{isZh ? '复制路径' : 'Copy'}</span>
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
                      <Download size={12} />
                      <span>{isZh ? '下载 .fcpxml' : 'Download .fcpxml'}</span>
                    </a>
                  ) : null}
                  {fcpxmlRes.subtitlePath ? (
                    <button
                      type="button"
                      className="sc-btn sc-btn--sm sc-btn--ghost"
                      onClick={() => void copyPath('fcpxml_srt', fcpxmlRes.subtitlePath!)}
                    >
                      <Copy size={12} />
                      <span>.srt</span>
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </article>

        {/* Card 2: JianYing Pro 5.9 / CapCut Plain-Text Draft */}
        <article className="sc-export-card">
          <div className="sc-export-card__top">
            <div className="sc-export-card__header">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <span className="sc-export-card__icon-wrap">
                  <FolderOpen size={18} />
                </span>
                <div>
                  <h3 className="sc-export-card__title">
                    {isZh ? '② 剪映 5.9 / CapCut 草稿' : '② JianYing 5.9 / CapCut Draft'}
                  </h3>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    draft_content.json + draft_meta_info.json
                  </span>
                </div>
              </div>
              <span className="sc-badge">1e6 µs</span>
            </div>

            <p className="sc-export-card__desc">
              {isZh
                ? '生成免加密明文多轨草稿包（自带本地 assets 媒体副本），微秒级对齐画面轨、花字字幕轨、角色配音轨与自动闪避环境音轨。'
                : 'Exports unencrypted plain-text CapCut / JianYing 5.9 draft folder with bundled assets and 4 microsecond-synced tracks.'}
            </p>

            <div className="sc-export-specs">
              <div className="sc-export-specs__row">
                <span>{isZh ? '轨道结构' : 'Tracks'}</span>
                <strong>Video + Text + Dialogue + Ambience</strong>
              </div>
              <div className="sc-export-specs__row">
                <span>{isZh ? '同步剪映目录' : 'Draft Root Sync'}</span>
                <strong
                  style={{
                    maxWidth: 145,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={localSettings?.jianyingDraftRoot || 'Project Exports'}
                >
                  {localSettings?.jianyingDraftRoot ? 'Auto-Mirror' : 'Local Exports'}
                </strong>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className="sc-btn sc-btn--primary"
              disabled={!resolvedProjectId || busyFormat !== null}
              onClick={() => void triggerExport('jianying')}
            >
              {busyFormat === 'jianying' ? (
                <Loader2 size={14} className="sc-spin" />
              ) : (
                <FolderOpen size={14} />
              )}
              <span>
                {busyFormat === 'jianying'
                  ? isZh
                    ? '正在组装剪映草稿...'
                    : 'Building Draft...'
                  : isZh
                    ? '一键导出剪映明文草稿'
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
                    className="sc-btn sc-btn--sm"
                    onClick={() => void copyPath('jianying', jianyingRes.outputPath)}
                  >
                    {copiedKey === 'jianying' ? <Check size={12} /> : <Copy size={12} />}
                    <span>{isZh ? '复制目录' : 'Copy Dir'}</span>
                  </button>
                </div>
                {jianyingRes.warnings.length > 0 ? (
                  <div className="sc-export-warning">{jianyingRes.warnings[0]}</div>
                ) : null}
              </div>
            ) : null}
          </div>
        </article>

        {/* Card 3: FFmpeg Hardware-Accelerated Rough-Cut MP4 */}
        <article className="sc-export-card sc-export-card--highlight">
          <div className="sc-export-card__top">
            <div className="sc-export-card__header">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <span className="sc-export-card__icon-wrap">
                  <Clapperboard size={18} />
                </span>
                <div>
                  <h3 className="sc-export-card__title">
                    {isZh ? '③ FFmpeg 硬编带字幕粗剪 MP4' : '③ FFmpeg Hardware Rough-Cut MP4'}
                  </h3>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {activeEncoderName} · 48kHz Ducking · Burned SRT
                  </span>
                </div>
              </div>
              <span className="sc-badge sc-badge--ready">{activeEncoderName}</span>
            </div>

            <p className="sc-export-card__desc">
              {isZh
                ? '逐镜归一化偶数画幅并混合对白(1.0)与压低环境音(0.45)，采用导出目录 cwd 隔离烧录硬字幕，100% 免疫 Windows 中文路径与 C: 冒号报错。'
                : 'Normalizes shots to even dimensions, ducks ambience (0.45) under dialogue (1.0), and burns SRT via cwd-isolated FFmpeg with automatic libx264 fallback.'}
            </p>

            <label className="sc-field" style={{ gap: 4 }}>
              <span className="sc-field__label" style={{ fontSize: 11 }}>
                {isZh ? 'H.264 编码器选择（失败自动回退 libx264）' : 'H.264 Encoder (auto-fallback to libx264)'}
              </span>
              <select
                className="sc-select"
                style={{ padding: '5px 8px', fontSize: 12 }}
                value={encoderChoice}
                onChange={(e) => setEncoderChoice(e.target.value as EncoderOverride)}
              >
                <option value="auto">
                  Auto ({localHw?.preferredEncoder ?? 'libx264'})
                </option>
                <option value="h264_nvenc">h264_nvenc (NVIDIA NVENC)</option>
                <option value="h264_videotoolbox">h264_videotoolbox (Apple Silicon)</option>
                <option value="h264_amf">h264_amf (AMD AMF)</option>
                <option value="h264_qsv">h264_qsv (Intel QSV)</option>
                <option value="libx264">libx264 (CPU Software)</option>
              </select>
            </label>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className="sc-btn sc-btn--primary"
              disabled={!resolvedProjectId || busyFormat !== null}
              onClick={() => void triggerExport('ffmpeg_mp4')}
            >
              {busyFormat === 'ffmpeg_mp4' ? (
                <Loader2 size={14} className="sc-spin" />
              ) : (
                <Play size={14} />
              )}
              <span>
                {busyFormat === 'ffmpeg_mp4'
                  ? isZh
                    ? `正在合成粗剪成片 (${activeEncoderName})...`
                    : `Rendering MP4 (${activeEncoderName})...`
                  : isZh
                    ? '一键渲染带字幕粗剪 MP4'
                    : 'Render Subtitled Rough-Cut MP4'}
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
                    className="sc-btn sc-btn--sm"
                    onClick={() => void copyPath('roughcut', roughCutRes.outputPath)}
                  >
                    {copiedKey === 'roughcut' ? <Check size={12} /> : <Copy size={12} />}
                    <span>{isZh ? '复制路径' : 'Copy'}</span>
                  </button>
                </div>
                <div className="sc-export-actions-row">
                  <span className="sc-badge sc-badge--ready">
                    Encoder: {roughCutRes.encoderUsed ?? activeEncoderName}
                  </span>
                  {roughCutRes.relativeUrl ? (
                    <a
                      className="sc-btn sc-btn--sm"
                      href={roughCutRes.relativeUrl}
                      download
                      style={{ textDecoration: 'none' }}
                    >
                      <Download size={12} />
                      <span>{isZh ? '下载 .mp4' : 'Download .mp4'}</span>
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
              {isZh
                ? '粗剪成片即时审片预览 (内嵌硬字幕 + 对白混音闪避)'
                : 'Rendered Rough-Cut MP4 Inline Preview'}
            </strong>
            <span className="sc-badge">
              {aspectSpec.width}×{aspectSpec.height} · {roughCutRes.durationSec}s ·{' '}
              {roughCutRes.encoderUsed ?? activeEncoderName}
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
