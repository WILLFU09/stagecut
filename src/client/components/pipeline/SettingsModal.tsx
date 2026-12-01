import {
  Activity,
  Check,
  CheckCircle2,
  CloudUpload,
  Cpu,
  FolderDown,
  FolderOpen,
  FolderSearch,
  Mic,
  Monitor,
  RefreshCw,
  Save,
  Server,
  Sliders,
  XCircle,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { STUDIO_DIRS } from '../../../shared/presets';
import {
  SCHEMA_VERSION,
  type EncoderOverride,
  type HardwareProfile,
  type LocalComputeSettings,
  type ProjectMeta,
  type VoiceCloneEngine,
} from '../../../shared/types';
import { fetchHardware, fetchSettings, openSystemPathApi, updateSettings } from '../../api';
import { useI18n } from '../../i18n';
import { getDesktopBridge, type DesktopPreferences } from '../../runtimeEnv';
import { ConfirmDangerButton } from '../ConfirmDangerButton';
import { ModalDialog } from '../ModalDialog';
import { PorcelainSelect } from '../PorcelainSelect';
import { SegmentedControl } from '../SegmentedControl';
import './pipeline.css';
import {
  testComfyUiApi,
  testVoiceCloneApi,
  type LocalConnectionTestDto,
} from './pipelineApi';

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  hardware: HardwareProfile | null;
  settings: LocalComputeSettings | null;
  activeProject?: ProjectMeta | null;
  onDeleteProject?: (projectId: string) => Promise<void> | void;
  onSaveSettings?: (next: LocalComputeSettings) => Promise<void> | void;
  onRefreshHardware?: () => Promise<void> | void;
  onNotify?: (msg: string) => void;
}

const DEFAULT_SETTINGS: LocalComputeSettings = {
  schemaVersion: SCHEMA_VERSION,
  projectsRootDir: '',
  googleDriveSyncDir: '',
  downloadsWatchDir: '',
  autoIngestDownloads: true,
  jianyingDraftRoot: '',
  preferredEncoderOverride: 'auto',
  comfyuiUrl: 'http://127.0.0.1:8188',
  comfyuiEnabled: false,
  voiceCloneEngine: 'cosyvoice',
  voiceCloneUrl: 'http://127.0.0.1:9880',
  voiceCloneEnabled: false,
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  hardware,
  settings,
  activeProject,
  onDeleteProject,
  onSaveSettings,
  onRefreshHardware,
  onNotify,
}) => {
  const { lang, t } = useI18n();
  const isZh = lang === 'zh';

  const [draft, setDraft] = useState<LocalComputeSettings>(settings ?? DEFAULT_SETTINGS);
  const [localHw, setLocalHw] = useState<HardwareProfile | null>(hardware);
  const [saving, setSaving] = useState<boolean>(false);
  const [savedFlash, setSavedFlash] = useState<boolean>(false);
  const [probingHw, setProbingHw] = useState<boolean>(false);
  const [probedOk, setProbedOk] = useState<boolean>(false);

  const [testingComfy, setTestingComfy] = useState<boolean>(false);
  const [comfyTestRes, setComfyTestRes] = useState<LocalConnectionTestDto | null>(null);

  const [testingVoice, setTestingVoice] = useState<boolean>(false);
  const [voiceTestRes, setVoiceTestRes] = useState<LocalConnectionTestDto | null>(null);
  const desktopBridge = getDesktopBridge();
  const [desktopPrefs, setDesktopPrefs] = useState<DesktopPreferences | null>(null);

  useEffect(() => {
    if (open && desktopBridge) {
      void desktopBridge
        .getDesktopPreferences()
        .then(setDesktopPrefs)
        .catch(() => undefined);
    }
  }, [open, desktopBridge]);

  const handlePickDirectory = async (
    field: 'projectsRootDir' | 'googleDriveSyncDir' | 'downloadsWatchDir' | 'jianyingDraftRoot',
    title: string,
  ): Promise<void> => {
    if (!desktopBridge) return;
    const currentVal = draft[field]?.trim() || undefined;
    try {
      const picked = await desktopBridge.selectDirectory({ title, defaultPath: currentVal });
      if (picked) {
        setDraft((prev) => ({ ...prev, [field]: picked }));
      }
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenConfiguredDir = async (
    target: 'projectsRoot' | 'googleDriveSyncDir' | 'downloadsDir' | 'jianyingDraftRoot' | 'dataRoot',
    explicitPath?: string,
  ): Promise<void> => {
    const trimmed = explicitPath?.trim();
    if (desktopBridge && trimmed) {
      const res = await desktopBridge.openPath(trimmed);
      if (res.ok) {
        onNotify?.(isZh ? '已在文件管理器中打开目录' : 'Opened directory');
        return;
      }
    }
    try {
      await openSystemPathApi(trimmed ? { path: trimmed } : { target });
      onNotify?.(isZh ? '已在文件管理器中打开目录' : 'Opened directory');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUpdateDesktopPref = async (
    patch: Partial<Pick<DesktopPreferences, 'minimizeToTray' | 'launchAtLogin'>>,
  ): Promise<void> => {
    if (!desktopBridge) return;
    try {
      const next = await desktopBridge.updateDesktopPreferences(patch);
      setDesktopPrefs(next);
      onNotify?.(isZh ? '✓ 桌面端偏好已更新' : '✓ Desktop preference updated');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (settings) {
      setDraft(settings);
    } else if (open) {
      void fetchSettings()
        .then(setDraft)
        .catch(() => undefined);
    }
  }, [settings, open]);

  useEffect(() => {
    setLocalHw(hardware);
  }, [hardware]);

  const handleReprobeHardware = async (): Promise<void> => {
    setProbingHw(true);
    try {
      if (onRefreshHardware) {
        await onRefreshHardware();
      } else {
        const refreshed = await fetchHardware(true);
        setLocalHw(refreshed);
      }
      setProbedOk(true);
      window.setTimeout(() => setProbedOk(false), 1800);
      onNotify?.(isZh ? '✓ 显卡与视频加速状态已刷新' : '✓ GPU status refreshed');
    } finally {
      setProbingHw(false);
    }
  };

  const handleTestComfy = async (): Promise<void> => {
    setTestingComfy(true);
    setComfyTestRes(null);
    try {
      const res = await testComfyUiApi(draft.comfyuiUrl);
      setComfyTestRes(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setComfyTestRes({
        ok: false,
        service: 'comfyui',
        url: draft.comfyuiUrl,
        latencyMs: 0,
        message: msg,
      });
    } finally {
      setTestingComfy(false);
    }
  };

  const handleTestVoiceClone = async (): Promise<void> => {
    setTestingVoice(true);
    setVoiceTestRes(null);
    try {
      const res = await testVoiceCloneApi(draft.voiceCloneUrl, draft.voiceCloneEngine);
      setVoiceTestRes(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setVoiceTestRes({
        ok: false,
        service: 'voice-clone',
        engine: draft.voiceCloneEngine,
        url: draft.voiceCloneUrl,
        latencyMs: 0,
        message: msg,
      });
    } finally {
      setTestingVoice(false);
    }
  };

  const handleSave = async (): Promise<void> => {
    setSaving(true);
    try {
      const saved = await updateSettings(draft);
      setDraft(saved);
      await onSaveSettings?.(saved);
      setSavedFlash(true);
      onNotify?.(isZh ? '✓ 偏好设置已保存' : '✓ Preferences saved');
      window.setTimeout(() => {
        setSavedFlash(false);
        onClose();
      }, 320);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotify?.(isZh ? `保存设置失败：${msg}` : `Failed to save settings: ${msg}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      wide
      title={t('modalSettingsTitle')}
      onClose={onClose}
      closeLabel={t('btnClose')}
      footer={
        <>
          <button type="button" className="sc-btn" onClick={onClose}>
            {t('btnCancel')}
          </button>
          <button
            type="button"
            className={`sc-btn ${savedFlash ? 'sc-btn--success' : 'sc-btn--primary'}`}
            disabled={saving}
            onClick={() => void handleSave()}
          >
            {savedFlash ? (
              <Check size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Save size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>
              {savedFlash
                ? isZh
                  ? '已保存'
                  : 'Saved'
                : saving
                  ? isZh
                    ? '正在保存…'
                    : 'Saving...'
                  : t('btnSave')}
            </span>
          </button>
        </>
      }
    >
      {/* 1. GPU & Hardware Acceleration Overview */}
      <div className="sc-settings-section">
        <div className="sc-settings-section__header">
          <h3 className="sc-settings-section__title">
            <Cpu size={16} strokeWidth={1.75} color="var(--accent)" aria-hidden="true" />
            <span>
              {isZh ? '本机显卡与视频导出加速' : 'GPU & Video Acceleration'}
            </span>
          </h3>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {localHw ? (
              <span className="sc-badge sc-badge--optical">
                {isZh ? '显卡加速就绪' : 'GPU Ready'}
              </span>
            ) : null}
            <button
              type="button"
              className={`sc-btn sc-btn--sm${probedOk ? ' sc-btn--success' : ''}`}
              disabled={probingHw}
              onClick={() => void handleReprobeHardware()}
            >
              {probedOk ? (
                <Check size={12} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>
                {probedOk ? (isZh ? '已刷新' : 'Updated') : t('btnRefreshHw')}
              </span>
            </button>
          </div>
        </div>

        {localHw ? (
          <>
            <div className="sc-prompt-box">
              {isZh ? localHw.summaryZh : localHw.summaryEn}
            </div>
            <div className="sc-hw-specs-grid">
              <div className="sc-hw-metric">
                <span className="sc-hw-metric__label">
                  {isZh ? '显卡型号' : 'Graphics Card'}
                </span>
                <span className="sc-hw-metric__val">
                  {localHw.gpuName} ({localHw.computeBackend.toUpperCase()})
                </span>
              </div>
              <div className="sc-hw-metric">
                <span className="sc-hw-metric__label">
                  {isZh ? '可用显存' : 'Video Memory'}
                </span>
                <span className="sc-hw-metric__val sc-mono">
                  {localHw.vramMb > 0
                    ? `${(localHw.vramMb / 1024).toFixed(1)} GB (${localHw.vramMb} MiB)`
                    : isZh
                      ? '系统共享内存'
                      : 'Shared Memory'}
                </span>
              </div>
              <div className="sc-hw-metric">
                <span className="sc-hw-metric__label">
                  {isZh ? '默认视频硬件编码' : 'Video Encoder'}
                </span>
                <span className="sc-hw-metric__val sc-mono">
                  {localHw.ffmpegAvailable
                    ? localHw.preferredEncoder
                    : isZh
                      ? '未检测到 FFmpeg'
                      : 'FFmpeg not found'}
                </span>
              </div>
              <div className="sc-hw-metric">
                <span className="sc-hw-metric__label">
                  {isZh ? '本地配音与人声分离环境' : 'Local Voice & Stem Engine'}
                </span>
                <span className="sc-hw-metric__val">
                  {localHw.uvAvailable
                    ? isZh
                      ? '已就绪（支持自动配音与高精分轨）'
                      : 'Ready (TTS & Stem Separation)'
                    : isZh
                      ? '基础离线模式（自动启用快速分轨）'
                      : 'Standard Mode (Fast Stem Fallback)'}
                </span>
              </div>
            </div>
          </>
        ) : null}
      </div>

      {/* 1b. Google Drive One-Click Sync Target & Fast Local Workspace */}
      <div className="sc-settings-section">
        <div className="sc-settings-section__header">
          <h3 className="sc-settings-section__title">
            <CloudUpload size={16} strokeWidth={1.75} color="var(--accent)" aria-hidden="true" />
            <span>
              {isZh
                ? 'Google Drive 一键同步与本地工作区目录'
                : 'Google Drive Sync & Local Workspace'}
            </span>
          </h3>
        </div>

        <label className="sc-field">
          <span className="sc-field__label">
            {isZh
              ? 'Google Drive 一键同步目标目录（G: 盘）'
              : 'Google Drive Sync Target Directory'}
          </span>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              className="sc-input sc-mono"
              style={{ flex: 1, minWidth: 0 }}
              aria-label={
                isZh
                  ? 'Google Drive 一键同步目标目录（G: 盘）'
                  : 'Google Drive Sync Target Directory'
              }
              value={draft.googleDriveSyncDir ?? ''}
              onChange={(e) => setDraft({ ...draft, googleDriveSyncDir: e.target.value })}
              placeholder={`G:\\我的云端硬盘\\${STUDIO_DIRS.rootFolderName}`}
            />
            {desktopBridge ? (
              <button
                type="button"
                className="sc-btn sc-btn--sm"
                onClick={() =>
                  void handlePickDirectory(
                    'googleDriveSyncDir',
                    isZh ? '选择 Google Drive 同步目录' : 'Select Google Drive Sync Folder',
                  )
                }
              >
                <FolderSearch size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>{isZh ? '选择文件夹' : 'Browse'}</span>
              </button>
            ) : null}
          </div>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
            {isZh
              ? '点击工作台「同步到 G 盘」按键时，会把整部戏按 01~07 中文规范目录镜像备份到这里（同步后手机与 Google Colab 均可直接读取）。'
              : 'Clicking "Sync Drive" mirrors the entire project into 01–07 Chinese folders here for mobile and Google Colab access.'}
          </span>
        </label>

        <label className="sc-field" style={{ marginTop: 12 }}>
          <span
            className="sc-field__label"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <FolderOpen size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {isZh ? '剧集工程本地工作区目录' : 'Local Projects Workspace Directory'}
            </span>
          </span>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              className="sc-input sc-mono"
              style={{ flex: 1, minWidth: 200 }}
              aria-label={
                isZh ? '剧集工程本地工作区目录路径' : 'Local Projects Workspace Directory Path'
              }
              value={draft.projectsRootDir ?? ''}
              onChange={(e) => setDraft({ ...draft, projectsRootDir: e.target.value })}
              placeholder="./projects"
            />
            {desktopBridge ? (
              <button
                type="button"
                className="sc-btn sc-btn--sm"
                onClick={() =>
                  void handlePickDirectory(
                    'projectsRootDir',
                    isZh ? '选择剧集库目录' : 'Select Projects Library Folder',
                  )
                }
              >
                <FolderSearch size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>{isZh ? '选择文件夹' : 'Browse'}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              onClick={() => void handleOpenConfiguredDir('projectsRoot', draft.projectsRootDir)}
            >
              <FolderOpen size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? '打开目录' : 'Open'}</span>
            </button>
          </div>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
            {isZh
              ? '平时本地极速读写不卡顿，所有剧集默认保存在本机硬盘。'
              : 'Keeps daily reading and writing blazing fast on your local disk without cloud-drive stalls.'}
          </span>
        </label>
      </div>

      {/* 2. Downloads Focus Auto-Ingest */}
      <div className="sc-settings-section">
        <div className="sc-settings-section__header">
          <h3 className="sc-settings-section__title">
            <FolderDown size={16} strokeWidth={1.75} color="var(--accent)" aria-hidden="true" />
            <span>
              {isZh ? '下载视频自动入库' : 'Downloads Video Auto-Ingest'}
            </span>
          </h3>

          <label className="sc-toggle-row">
            <input
              type="checkbox"
              checked={draft.autoIngestDownloads}
              onChange={(e) =>
                setDraft({ ...draft, autoIngestDownloads: e.target.checked })
              }
            />
            <span>{isZh ? '拍片下载完成后自动归入镜头' : 'Auto-catch downloaded videos'}</span>
          </label>
        </div>

        {draft.autoIngestDownloads ? (
          <label className="sc-field">
            <span className="sc-field__label">
              {isZh
                ? '浏览器默认下载文件夹路径（未下载完的临时文件会自动跳过）'
                : 'Browser Downloads Folder Path (skips incomplete downloads automatically)'}
            </span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                className="sc-input"
                style={{ flex: 1, minWidth: 0 }}
                value={draft.downloadsWatchDir}
                onChange={(e) => setDraft({ ...draft, downloadsWatchDir: e.target.value })}
                placeholder="C:\Users\...\Downloads"
              />
              {desktopBridge ? (
                <button
                  type="button"
                  className="sc-btn sc-btn--sm"
                  onClick={() =>
                    void handlePickDirectory(
                      'downloadsWatchDir',
                      isZh ? '选择下载监听文件夹' : 'Select Downloads Folder',
                    )
                  }
                >
                  <FolderSearch size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{isZh ? '选择文件夹' : 'Browse'}</span>
                </button>
              ) : null}
            </div>
          </label>
        ) : null}
      </div>

      {/* 3. JianYing Draft Root & Hardware Encoder Override */}
      <div className="sc-settings-section">
        <div className="sc-settings-section__header">
          <h3 className="sc-settings-section__title">
            <Sliders size={16} strokeWidth={1.75} color="var(--accent)" aria-hidden="true" />
            <span>
              {isZh ? '剪映草稿目录与导出加速方式' : 'JianYing Folder & Export Acceleration'}
            </span>
          </h3>
        </div>

        <div className="sc-grid-2">
          <label className="sc-field">
            <span className="sc-field__label">
              {isZh
                ? '剪映专业版 / CapCut 草稿目录（填写后导出草稿自动同步过去）'
                : 'JianYing / CapCut Drafts Folder (Optional Auto-Sync)'}
            </span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                className="sc-input"
                style={{ flex: 1, minWidth: 0 }}
                value={draft.jianyingDraftRoot}
                onChange={(e) => setDraft({ ...draft, jianyingDraftRoot: e.target.value })}
                placeholder={
                  isZh
                    ? '选填：如 C:\\Users\\...\\JianyingPro Drafts'
                    : 'Optional path to JianyingPro Drafts'
                }
              />
              {desktopBridge ? (
                <button
                  type="button"
                  className="sc-btn sc-btn--sm"
                  onClick={() =>
                    void handlePickDirectory(
                      'jianyingDraftRoot',
                      isZh ? '选择剪映草稿根目录' : 'Select JianYing Drafts Folder',
                    )
                  }
                >
                  <FolderSearch size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{isZh ? '选择' : 'Browse'}</span>
                </button>
              ) : null}
            </div>
          </label>

          <div className="sc-field">
            <span className="sc-field__label">
              {isZh ? '合成 MP4 样片加速方式' : 'MP4 Export Acceleration'}
            </span>
            <PorcelainSelect
              ariaLabel={isZh ? '合成 MP4 样片加速方式' : 'MP4 Export Acceleration'}
              value={draft.preferredEncoderOverride}
              onChange={(val) =>
                setDraft({
                  ...draft,
                  preferredEncoderOverride: val as EncoderOverride,
                })
              }
              options={[
                {
                  value: 'auto',
                  label: isZh
                    ? `自动选择最快方式 (${localHw?.preferredEncoder ?? 'libx264'})`
                    : `Automatic Best (${localHw?.preferredEncoder ?? 'libx264'})`,
                },
                { value: 'h264_nvenc', label: 'NVIDIA 显卡硬件加速 (h264_nvenc)' },
                { value: 'h264_videotoolbox', label: 'Apple 芯片硬件加速 (VideoToolbox)' },
                { value: 'h264_amf', label: 'AMD 显卡硬件加速 (h264_amf)' },
                { value: 'h264_qsv', label: 'Intel 核显硬件加速 (QuickSync)' },
                { value: 'libx264', label: 'CPU 通用软件编码 (libx264)' },
              ]}
            />
          </div>
        </div>
      </div>

      {/* 4. Optional Local Compute Extensions (Progressive Disclosure: hide URLs when disabled!) */}
      <div className="sc-settings-section">
        <div className="sc-settings-section__header">
          <h3 className="sc-settings-section__title">
            <Server size={16} strokeWidth={1.75} color="var(--optical)" aria-hidden="true" />
            <span>
              {isZh
                ? '高级扩展：连接本机 ComfyUI 绘图或声音克隆（选填）'
                : 'Optional Local Extensions: ComfyUI & Voice Clone'}
            </span>
          </h3>
          <span className="sc-badge">{isZh ? '完全免费 · 本地直连' : '100% Local & Free'}</span>
        </div>

        <div className="sc-compute-cards">
          {/* Card A: ComfyUI */}
          <div
            className={`sc-compute-card${
              draft.comfyuiEnabled ? ' sc-compute-card--enabled' : ''
            }`}
          >
            <div className="sc-compute-card__top">
              <strong>{isZh ? '本地 ComfyUI 自动出图' : 'Local ComfyUI Image Server'}</strong>
              <label className="sc-toggle-row">
                <input
                  type="checkbox"
                  checked={draft.comfyuiEnabled}
                  onChange={(e) =>
                    setDraft({ ...draft, comfyuiEnabled: e.target.checked })
                  }
                />
                <span>{isZh ? '启用' : 'Enable'}</span>
              </label>
            </div>

            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {isZh
                ? '如你在本机运行了 ComfyUI，开启后可直接渲染分镜首尾帧；不开启时默认由 AI 任务箱完成出图。'
                : 'Connect a local ComfyUI server for keyframe rendering; when off, AI Tasks handles generation.'}
            </span>

            {draft.comfyuiEnabled ? (
              <>
                <label className="sc-field">
                  <span className="sc-field__label">
                    {isZh ? '本地服务地址' : 'ComfyUI Server URL'}
                  </span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="sc-input sc-mono"
                      value={draft.comfyuiUrl}
                      onChange={(e) => setDraft({ ...draft, comfyuiUrl: e.target.value })}
                      placeholder="http://127.0.0.1:8188"
                    />
                    <button
                      type="button"
                      className="sc-btn"
                      disabled={testingComfy}
                      onClick={() => void handleTestComfy()}
                    >
                      <Activity size={14} strokeWidth={1.75} aria-hidden="true" />
                      <span>
                        {testingComfy
                          ? isZh
                            ? '检测中…'
                            : 'Checking...'
                          : isZh
                            ? '测试连接'
                            : 'Test'}
                      </span>
                    </button>
                  </div>
                </label>

                {comfyTestRes ? (
                  <div
                    className={`sc-ping-result ${
                      comfyTestRes.ok ? 'sc-ping-result--ok' : 'sc-ping-result--err'
                    }`}
                  >
                    {comfyTestRes.ok ? (
                      <CheckCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <XCircle size={14} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>{comfyTestRes.message}</span>
                  </div>
                ) : null}
              </>
            ) : null}
          </div>

          {/* Card B: Voice Clone */}
          <div
            className={`sc-compute-card${
              draft.voiceCloneEnabled ? ' sc-compute-card--enabled' : ''
            }`}
          >
            <div className="sc-compute-card__top">
              <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Mic size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>{isZh ? '本地角色声音克隆' : 'Local Voice Cloning'}</span>
              </strong>
              <label className="sc-toggle-row">
                <input
                  type="checkbox"
                  checked={draft.voiceCloneEnabled}
                  onChange={(e) =>
                    setDraft({ ...draft, voiceCloneEnabled: e.target.checked })
                  }
                />
                <span>{isZh ? '启用' : 'Enable'}</span>
              </label>
            </div>

            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {isZh
                ? '连接本机 CosyVoice 或 GPT-SoVITS 定制演员专属声线；未开启时自动使用系统内置多角色配音。'
                : 'Connect local CosyVoice or GPT-SoVITS; when off, built-in character voices are used automatically.'}
            </span>

            {draft.voiceCloneEnabled ? (
              <>
                <div className="sc-field">
                  <span className="sc-field__label">
                    {isZh ? '声音引擎与服务地址' : 'Voice Engine & URL'}
                  </span>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <SegmentedControl
                      size="sm"
                      ariaLabel={isZh ? '声音引擎' : 'Voice Engine'}
                      value={draft.voiceCloneEngine}
                      onChange={(val) =>
                        setDraft({
                          ...draft,
                          voiceCloneEngine: val as VoiceCloneEngine,
                        })
                      }
                      options={[
                        { value: 'cosyvoice', label: 'CosyVoice' },
                        { value: 'gpt-sovits', label: 'GPT-SoVITS' },
                      ]}
                    />

                    <input
                      className="sc-input sc-mono"
                      style={{ flex: 1, minWidth: 160 }}
                      value={draft.voiceCloneUrl}
                      onChange={(e) => setDraft({ ...draft, voiceCloneUrl: e.target.value })}
                      placeholder="http://127.0.0.1:9880"
                    />

                    <button
                      type="button"
                      className="sc-btn"
                      disabled={testingVoice}
                      onClick={() => void handleTestVoiceClone()}
                    >
                      <Activity size={14} strokeWidth={1.75} aria-hidden="true" />
                      <span>
                        {testingVoice
                          ? isZh
                            ? '检测中…'
                            : 'Checking...'
                          : isZh
                            ? '测试连接'
                            : 'Test'}
                      </span>
                    </button>
                  </div>
                </div>

                {voiceTestRes ? (
                  <div
                    className={`sc-ping-result ${
                      voiceTestRes.ok ? 'sc-ping-result--ok' : 'sc-ping-result--err'
                    }`}
                  >
                    {voiceTestRes.ok ? (
                      <CheckCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <XCircle size={14} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>{voiceTestRes.message}</span>
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      </div>

      {/* 4b. Desktop Window & Tray Preferences (Electron Desktop Only) */}
      {desktopBridge ? (
        <div className="sc-settings-section">
          <div className="sc-settings-section__header">
            <h3 className="sc-settings-section__title">
              <Monitor size={16} strokeWidth={1.75} color="var(--accent)" aria-hidden="true" />
              <span>{isZh ? '桌面端托盘与启动行为' : 'Desktop Tray & Startup'}</span>
            </h3>
            <span className="sc-badge">
              {desktopBridge.runtimeMode === 'desktop-portable'
                ? isZh
                  ? '便携版'
                  : 'Portable'
                : isZh
                  ? '安装版'
                  : 'Installed'}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label className="sc-toggle-row">
              <input
                type="checkbox"
                checked={desktopPrefs?.minimizeToTray ?? true}
                onChange={(e) =>
                  void handleUpdateDesktopPref({ minimizeToTray: e.target.checked })
                }
              />
              <span>
                {isZh
                  ? '点击关闭按钮时最小化到系统托盘（保持 Chrome 扩展与下载入库后台在线）'
                  : 'Minimize to system tray on close (keeps Chrome bridge & auto-ingest live)'}
              </span>
            </label>

            <label className="sc-toggle-row">
              <input
                type="checkbox"
                checked={desktopPrefs?.launchAtLogin ?? false}
                onChange={(e) =>
                  void handleUpdateDesktopPref({ launchAtLogin: e.target.checked })
                }
              />
              <span>{isZh ? '开机自动启动 StageCut 导演工作台' : 'Launch StageCut at login'}</span>
            </label>
          </div>
        </div>
      ) : null}

      {/* 5. Isolated Project Danger Zone (Only shown when an active project is open) */}
      {activeProject && onDeleteProject ? (
        <div className="sc-settings-section">
          <div className="sc-settings-section__header">
            <div>
              <h3 className="sc-settings-section__title" style={{ marginBottom: 4 }}>
                <span>
                  {isZh ? '当前剧集工程管理' : 'Active Project Management'}
                </span>
              </h3>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                {isZh
                  ? `删除《${activeProject.title}》将一并移除本地工程目录 ${
                      draft.projectsRootDir?.trim()
                        ? `${draft.projectsRootDir.trim()}\\${activeProject.id}`
                        : `projects/${activeProject.id}`
                    }，操作不可恢复。`
                  : `Deleting "${activeProject.title}" permanently removes ${
                      draft.projectsRootDir?.trim()
                        ? `${draft.projectsRootDir.trim()}/${activeProject.id}`
                        : `projects/${activeProject.id}`
                    } from disk.`}
              </span>
            </div>

            <ConfirmDangerButton
              label={isZh ? '删除当前剧集' : 'Delete Project'}
              confirmLabel={isZh ? '确认永久删除' : 'Confirm Delete'}
              cancelLabel={isZh ? '取消' : 'Cancel'}
              title={isZh ? '删除当前剧集工程' : 'Delete Active Project'}
              onConfirm={async () => {
                await onDeleteProject(activeProject.id);
                onClose();
              }}
            />
          </div>
        </div>
      ) : null}
    </ModalDialog>
  );
};

export default SettingsModal;
