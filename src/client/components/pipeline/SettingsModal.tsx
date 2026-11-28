import {
  Activity,
  CheckCircle2,
  Cpu,
  FolderDown,
  Mic,
  RefreshCw,
  Save,
  Server,
  Sliders,
  XCircle,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import {
  SCHEMA_VERSION,
  type EncoderOverride,
  type HardwareProfile,
  type LocalComputeSettings,
  type VoiceCloneEngine,
} from '../../../shared/types';
import { fetchHardware, fetchSettings, updateSettings } from '../../api';
import { useI18n } from '../../i18n';
import { ModalDialog } from '../ModalDialog';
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
  onSaveSettings?: (next: LocalComputeSettings) => Promise<void> | void;
  onRefreshHardware?: () => Promise<void> | void;
  onNotify?: (msg: string) => void;
}

const DEFAULT_SETTINGS: LocalComputeSettings = {
  schemaVersion: SCHEMA_VERSION,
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
  onSaveSettings,
  onRefreshHardware,
  onNotify,
}) => {
  const { lang, t } = useI18n();
  const isZh = lang === 'zh';

  const [draft, setDraft] = useState<LocalComputeSettings>(settings ?? DEFAULT_SETTINGS);
  const [localHw, setLocalHw] = useState<HardwareProfile | null>(hardware);
  const [saving, setSaving] = useState<boolean>(false);
  const [probingHw, setProbingHw] = useState<boolean>(false);

  const [testingComfy, setTestingComfy] = useState<boolean>(false);
  const [comfyTestRes, setComfyTestRes] = useState<LocalConnectionTestDto | null>(null);

  const [testingVoice, setTestingVoice] = useState<boolean>(false);
  const [voiceTestRes, setVoiceTestRes] = useState<LocalConnectionTestDto | null>(null);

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
      onNotify?.(isZh ? '显卡与编码器体检已刷新' : 'Hardware profile refreshed');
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
      onNotify?.(
        isZh
          ? '本地算力与下载夹监听配置已持久化至 config/settings.json'
          : 'Settings saved to config/settings.json',
      );
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotify?.(isZh ? `保存设置失败：${msg}` : `Failed to save settings: ${msg}`);
    } finally {
      setSaving(false);
    }
  };

  const tierBadgeClass =
    localHw?.tier === 'tier2'
      ? 'sc-badge sc-badge--tier2'
      : localHw?.tier === 'tier1'
        ? 'sc-badge sc-badge--tier1'
        : 'sc-badge sc-badge--tier0';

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
            className="sc-btn sc-btn--primary"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            <Save size={14} />
            <span>{saving ? (isZh ? '正在保存...' : 'Saving...') : t('btnSave')}</span>
          </button>
        </>
      }
    >
      {/* 1. Hardware Tier & Blackwell / NVENC / uv Overview */}
      <div className="sc-settings-section">
        <div className="sc-settings-section__header">
          <h3 className="sc-settings-section__title">
            <Cpu size={16} color="var(--accent)" />
            <span>
              {isZh
                ? '硬件自适应分级总览 (Tier 0 / Tier 1 / Tier 2)'
                : 'Hardware Auto-Tiering Overview'}
            </span>
          </h3>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {localHw ? (
              <span className={tierBadgeClass}>{localHw.tier.toUpperCase()}</span>
            ) : null}
            {localHw?.isBlackwell ? (
              <span className="sc-badge sc-badge--blackwell">
                RTX 50 Blackwell · sm_120 (cu128)
              </span>
            ) : null}
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              disabled={probingHw}
              onClick={() => void handleReprobeHardware()}
            >
              <RefreshCw size={12} />
              <span>{t('btnRefreshHw')}</span>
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
                <span className="sc-hw-metric__label">GPU / Compute Backend</span>
                <span className="sc-hw-metric__val">
                  {localHw.gpuName} ({localHw.computeBackend.toUpperCase()})
                </span>
              </div>
              <div className="sc-hw-metric">
                <span className="sc-hw-metric__label">VRAM &amp; CUDA Arch</span>
                <span className="sc-hw-metric__val">
                  {localHw.vramMb > 0
                    ? `${(localHw.vramMb / 1024).toFixed(1)} GB (${localHw.vramMb} MiB)`
                    : isZh
                      ? '共享显存'
                      : 'Shared Memory'}
                  {localHw.cudaArch ? ` · ${localHw.cudaArch}` : ''}
                </span>
              </div>
              <div className="sc-hw-metric">
                <span className="sc-hw-metric__label">FFmpeg Hardware Encoder</span>
                <span className="sc-hw-metric__val">
                  {localHw.ffmpegAvailable
                    ? `${localHw.preferredEncoder} (${localHw.availableEncoders.join(', ')})`
                    : isZh
                      ? '未检测到 FFmpeg'
                      : 'FFmpeg not found'}
                </span>
              </div>
              <div className="sc-hw-metric">
                <span className="sc-hw-metric__label">uv Isolated Python</span>
                <span className="sc-hw-metric__val">
                  {localHw.uvAvailable
                    ? isZh
                      ? `已就绪${localHw.isBlackwell ? ' · 自动启用 cu128 源' : ' · 支持 edge-tts / Demucs'}`
                      : `Ready${localHw.isBlackwell ? ' · cu128 PyTorch index' : ' · edge-tts & Demucs'}`
                    : isZh
                      ? '未安装（自动启用 FFmpeg 离线兜底）'
                      : 'Not installed (FFmpeg fallback active)'}
                </span>
              </div>
            </div>
          </>
        ) : null}
      </div>

      {/* 2. Downloads Focus Auto-Ingest */}
      <div className="sc-settings-section">
        <div className="sc-settings-section__header">
          <h3 className="sc-settings-section__title">
            <FolderDown size={16} color="var(--accent)" />
            <span>
              {isZh
                ? '下载夹焦点自动吸片 (Google Flow Auto-Ingest)'
                : 'Downloads Focus Auto-Ingest'}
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
            <span>{isZh ? '启用焦点自动吸片监听' : 'Enable Focus Auto-Ingest'}</span>
          </label>
        </div>

        <label className="sc-field">
          <span className="sc-field__label">
            {isZh
              ? '系统下载夹监听路径（自动跳过 .crdownload / .part / .tmp 未完成文件）'
              : 'Downloads Watch Folder (skips .crdownload / .part / .tmp partial files)'}
          </span>
          <input
            className="sc-input"
            value={draft.downloadsWatchDir}
            onChange={(e) => setDraft({ ...draft, downloadsWatchDir: e.target.value })}
            placeholder="C:\Users\...\Downloads"
          />
        </label>
      </div>

      {/* 3. JianYing Draft Root & Hardware Encoder Override */}
      <div className="sc-settings-section">
        <div className="sc-settings-section__header">
          <h3 className="sc-settings-section__title">
            <Sliders size={16} color="var(--accent)" />
            <span>
              {isZh
                ? '剪映草稿目录与视频硬件编码器偏好'
                : 'JianYing Draft Root & Video Encoder Override'}
            </span>
          </h3>
        </div>

        <div className="sc-grid-2">
          <label className="sc-field">
            <span className="sc-field__label">
              {isZh ? '剪映专业版 5.9 / CapCut 草稿根目录' : 'JianYing 5.9 / CapCut Draft Root'}
            </span>
            <input
              className="sc-input"
              value={draft.jianyingDraftRoot}
              onChange={(e) => setDraft({ ...draft, jianyingDraftRoot: e.target.value })}
            />
          </label>

          <label className="sc-field">
            <span className="sc-field__label">
              {isZh ? '粗剪导出 H.264 编码器覆盖' : 'Preferred H.264 Video Encoder'}
            </span>
            <select
              className="sc-select"
              value={draft.preferredEncoderOverride}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  preferredEncoderOverride: e.target.value as EncoderOverride,
                })
              }
            >
              <option value="auto">
                {isZh
                  ? `自动选择最优 (${localHw?.preferredEncoder ?? 'libx264'})`
                  : `Auto (${localHw?.preferredEncoder ?? 'libx264'})`}
              </option>
              <option value="h264_nvenc">h264_nvenc (NVIDIA NVENC)</option>
              <option value="h264_videotoolbox">h264_videotoolbox (Apple Silicon)</option>
              <option value="h264_amf">h264_amf (AMD AMF)</option>
              <option value="h264_qsv">h264_qsv (Intel QuickSync)</option>
              <option value="libx264">libx264 (CPU Software Baseline)</option>
            </select>
          </label>
        </div>
      </div>

      {/* 4. Tier 2 Pluggable Local Compute Cards */}
      <div className="sc-settings-section">
        <div className="sc-settings-section__header">
          <h3 className="sc-settings-section__title">
            <Server size={16} color="var(--magenta)" />
            <span>
              {isZh
                ? 'Tier 2 可插拔本地算力扩展（离线自动无感降级回 Tier 0）'
                : 'Tier 2 Pluggable Local Compute (Graceful Fallback to Tier 0)'}
            </span>
          </h3>
          <span className="sc-badge">Zero Paid API Keys</span>
        </div>

        <div className="sc-compute-cards">
          {/* Card A: ComfyUI */}
          <div
            className={`sc-compute-card${
              draft.comfyuiEnabled ? ' sc-compute-card--enabled' : ''
            }`}
          >
            <div className="sc-compute-card__top">
              <strong>
                {isZh ? '本地 ComfyUI 生图服务' : 'Local ComfyUI Keyframe Server'}
              </strong>
              <label className="sc-toggle-row">
                <input
                  type="checkbox"
                  checked={draft.comfyuiEnabled}
                  onChange={(e) =>
                    setDraft({ ...draft, comfyuiEnabled: e.target.checked })
                  }
                />
                <span>{isZh ? '启用' : 'Enabled'}</span>
              </label>
            </div>

            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {isZh
                ? '直连本地/局域网 ComfyUI 渲染分镜首尾帧；未启动时继续使用 agent_queue.json 工单流。'
                : 'Render shot keyframes via local ComfyUI HTTP API; falls back cleanly to Agent Queue.'}
            </span>

            <label className="sc-field">
              <span className="sc-field__label">ComfyUI HTTP URL</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="sc-input"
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
                  <Activity size={14} />
                  <span>
                    {testingComfy
                      ? isZh
                        ? '探测中...'
                        : 'Testing...'
                      : isZh
                        ? '测试连接'
                        : 'Test Connection'}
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
                {comfyTestRes.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                <span>{comfyTestRes.message}</span>
              </div>
            ) : null}
          </div>

          {/* Card B: Voice Clone (CosyVoice / GPT-SoVITS) */}
          <div
            className={`sc-compute-card${
              draft.voiceCloneEnabled ? ' sc-compute-card--enabled' : ''
            }`}
          >
            <div className="sc-compute-card__top">
              <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Mic size={14} />
                <span>
                  {isZh
                    ? '本地零样本语音克隆服务'
                    : 'Local Zero-Shot Voice Clone'}
                </span>
              </strong>
              <label className="sc-toggle-row">
                <input
                  type="checkbox"
                  checked={draft.voiceCloneEnabled}
                  onChange={(e) =>
                    setDraft({ ...draft, voiceCloneEnabled: e.target.checked })
                  }
                />
                <span>{isZh ? '启用' : 'Enabled'}</span>
              </label>
            </div>

            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {isZh
                ? '读取角色卡参考音频调用本地克隆端点产出 stems/<shotId>_cloned.wav；若不可达自动回退 edge-tts。'
                : 'Clones character voice to stems/<shotId>_cloned.wav; auto-degrades to edge-tts when offline.'}
            </span>

            <div className="sc-field">
              <span className="sc-field__label">
                {isZh ? '推理引擎与服务地址' : 'Engine & Endpoint URL'}
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <select
                  className="sc-select"
                  style={{ width: 138 }}
                  value={draft.voiceCloneEngine}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      voiceCloneEngine: e.target.value as VoiceCloneEngine,
                    })
                  }
                >
                  <option value="cosyvoice">CosyVoice</option>
                  <option value="gpt-sovits">GPT-SoVITS</option>
                </select>

                <input
                  className="sc-input"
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
                  <Activity size={14} />
                  <span>
                    {testingVoice
                      ? isZh
                        ? '探测中...'
                        : 'Testing...'
                      : isZh
                        ? '测试连接'
                        : 'Test Connection'}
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
                {voiceTestRes.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                <span>{voiceTestRes.message}</span>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </ModalDialog>
  );
};

export default SettingsModal;
