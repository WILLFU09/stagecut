import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Plug,
  RefreshCw,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import type { GeminiBridgeStatus } from '../../../shared/types';
import { useI18n } from '../../i18n';
import { ModalDialog } from '../ModalDialog';

export interface AccessibleCopyButtonProps {
  text: string;
  label?: string;
  copiedLabel?: string;
  ariaLabel?: string;
  size?: 'sm' | 'md';
  variant?: 'default' | 'primary' | 'ghost';
  className?: string;
  statusPosition?: 'left' | 'right';
  onCopied?: () => void;
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below when clipboard permission or non-HTTPS restriction occurs
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Reusable accessible CopyButton strictly compliant with modern-web-guidance:
 * - Always `type="button"`, minimum 24x24px target, NEVER disabled
 * - Swaps icon to `<Check>` on copy + renders adjacent `role="status"` live region
 *   controlled strictly via opacity (never `display: none`), appending `\u00A0` on
 *   repeated triggers so VoiceOver re-announces identical status confirmations
 */
export const AccessibleCopyButton: React.FC<AccessibleCopyButtonProps> = ({
  text,
  label,
  copiedLabel,
  ariaLabel,
  size = 'sm',
  variant = 'default',
  className = '',
  statusPosition = 'left',
  onCopied,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';

  const resolvedLabel = label ?? (isZh ? '复制' : 'Copy');
  const resolvedCopiedLabel = copiedLabel ?? (isZh ? '已复制' : 'Copied');

  const [copied, setCopied] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const copyCountRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async (): Promise<void> => {
    const ok = await copyTextWithFallback(text);
    if (!ok) return;

    copyCountRef.current += 1;
    const suffix = copyCountRef.current % 2 === 0 ? '\u00A0' : '';
    setStatusMessage(`${resolvedCopiedLabel}${suffix}`);
    setCopied(true);
    onCopied?.();

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
    }, 2000);
  };

  const variantClass =
    variant === 'primary'
      ? ' sc-btn--primary'
      : variant === 'ghost'
        ? ' sc-btn--ghost'
        : '';
  const sizeClass = size === 'sm' ? ' sc-btn--sm' : '';

  const statusNode = (
    <span
      role="status"
      aria-live="polite"
      className={`sc-copy-status${copied ? ' sc-copy-status--visible' : ''}`}
    >
      {statusMessage}
    </span>
  );

  const buttonNode = (
    <button
      type="button"
      className={`sc-btn sc-copy-btn${variantClass}${sizeClass}${copied ? ' sc-btn--success' : ''}${
        className ? ` ${className}` : ''
      }`}
      aria-label={ariaLabel ?? resolvedLabel}
      onClick={() => void handleCopy()}
    >
      {copied ? (
        <Check size={13} strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
      )}
      {resolvedLabel ? <span>{resolvedLabel}</span> : null}
    </button>
  );

  return (
    <span className="sc-copy-wrap">
      {statusPosition === 'left' ? statusNode : null}
      {buttonNode}
      {statusPosition === 'right' ? statusNode : null}
    </span>
  );
};

export interface GeminiBridgeModalProps {
  open: boolean;
  bridgeStatus: GeminiBridgeStatus | null;
  onClose: () => void;
  onRefreshStatus: () => Promise<void> | void;
  onOpenGeminiTab: (conversationUrl?: string) => Promise<void> | void;
  onNotify: (msg: string) => void;
}

export const GeminiBridgeModal: React.FC<GeminiBridgeModalProps> = ({
  open,
  bridgeStatus,
  onClose,
  onRefreshStatus,
  onOpenGeminiTab,
  onNotify,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';

  const [refreshing, setRefreshing] = useState(false);
  const [openingGemini, setOpeningGemini] = useState(false);

  const connected = Boolean(bridgeStatus?.connected);
  const loggedIn = Boolean(bridgeStatus?.geminiLoggedIn);
  const extDir = bridgeStatus?.extensionDirPath || 'extensions/stagecut-gemini-bridge';

  const handleRefresh = async (): Promise<void> => {
    setRefreshing(true);
    try {
      await onRefreshStatus();
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenGemini = async (): Promise<void> => {
    setOpeningGemini(true);
    try {
      await onOpenGeminiTab(bridgeStatus?.activeConversationUrl);
    } finally {
      setOpeningGemini(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      title={
        isZh
          ? '连接网页 Gemini（10 秒免 API Key 实时总导演桥接）'
          : 'Connect Gemini Web (10s Zero-API-Key Bridge)'
      }
      onClose={onClose}
      closeLabel={isZh ? '关闭' : 'Close'}
      footer={
        <>
          <button
            type="button"
            className="sc-btn"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw
              size={14}
              strokeWidth={1.75}
              aria-hidden="true"
              className={refreshing ? 'sc-icon-spin' : undefined}
            />
            <span>{isZh ? '刷新联机状态' : 'Refresh Status'}</span>
          </button>
          <button type="button" className="sc-btn sc-btn--primary" onClick={onClose}>
            <span>{isZh ? '完成' : 'Done'}</span>
          </button>
        </>
      }
    >
      {/* Live Bridge Status Banner */}
      {connected && loggedIn ? (
        <div className="sc-bridge-banner sc-bridge-banner--ready" role="status">
          <div className="sc-bridge-banner__head">
            <CheckCircle2 size={16} strokeWidth={1.75} aria-hidden="true" />
            <strong>
              {isZh
                ? '已实时联机网页 Gemini！现在 StageCut 可在后台为您逐步教学并直接出图'
                : 'Connected to Gemini Web! StageCut can now coach step-by-step and generate assets directly.'}
            </strong>
          </div>
          <div className="sc-bridge-banner__meta">
            <span className="sc-badge sc-badge--ready">
              {isZh ? '扩展已在线' : 'Extension Online'}
              {bridgeStatus?.extensionVersion ? ` v${bridgeStatus.extensionVersion}` : ''}
            </span>
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              disabled={openingGemini}
              onClick={() => void handleOpenGemini()}
            >
              <ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>
                {bridgeStatus?.activeConversationUrl
                  ? isZh
                    ? '打开当前 Gemini 对话'
                    : 'Open Active Gemini Chat'
                  : isZh
                    ? '打开网页 Gemini 标签页'
                    : 'Open Gemini Web Tab'}
              </span>
            </button>
          </div>
        </div>
      ) : connected && !loggedIn ? (
        <div className="sc-bridge-banner sc-bridge-banner--warn" role="status">
          <div className="sc-bridge-banner__head">
            <AlertCircle size={16} strokeWidth={1.75} aria-hidden="true" />
            <strong>
              {isZh
                ? '扩展已连接，请点下方打开 Gemini 登录您的 Google 账号（仅需一次）'
                : 'Extension connected — open Gemini below to sign in to your Google account once.'}
            </strong>
          </div>
          <div className="sc-bridge-banner__meta">
            <button
              type="button"
              className="sc-btn sc-btn--primary sc-btn--sm"
              disabled={openingGemini}
              onClick={() => void handleOpenGemini()}
            >
              <ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? '打开并登录网页 Gemini' : 'Open & Sign In to Gemini Web'}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="sc-bridge-banner sc-bridge-banner--idle" role="status">
          <div className="sc-bridge-banner__head">
            <Plug size={16} strokeWidth={1.75} aria-hidden="true" />
            <strong>
              {isZh
                ? '等待浏览器扩展连入…（连入后此横幅会自动变绿，无需关闭弹窗）'
                : 'Waiting for browser extension... (updates automatically when connected)'}
            </strong>
          </div>
          {bridgeStatus?.lastError ? (
            <p className="sc-bridge-banner__error">{bridgeStatus.lastError}</p>
          ) : null}
        </div>
      )}

      {/* 3-Step Ultra-Simple Installation Ledger */}
      <div className="sc-bridge-steps">
        <div className="sc-bridge-step">
          <div className="sc-bridge-step__num">01</div>
          <div className="sc-bridge-step__body">
            <div className="sc-bridge-step__title">
              {isZh
                ? '复制 StageCut 内置扩展的本地目录路径'
                : 'Copy the local StageCut bridge extension directory path'}
            </div>
            <div className="sc-bridge-path-row">
              <code className="sc-bridge-path-code">{extDir}</code>
              <AccessibleCopyButton
                text={extDir}
                label={isZh ? '复制路径' : 'Copy Path'}
                copiedLabel={isZh ? '已复制' : 'Copied'}
                ariaLabel={isZh ? '复制扩展目录路径' : 'Copy extension directory path'}
                statusPosition="left"
                onCopied={() =>
                  onNotify(
                    isZh
                      ? '扩展路径已复制，请粘贴到浏览器「加载已解压的扩展程序」'
                      : 'Extension path copied!',
                  )
                }
              />
            </div>
          </div>
        </div>

        <div className="sc-bridge-step">
          <div className="sc-bridge-step__num">02</div>
          <div className="sc-bridge-step__body">
            <div className="sc-bridge-step__title">
              {isZh ? (
                <>
                  在 Chrome 地址栏打开 <code className="sc-sop-code">chrome://extensions</code>（Edge
                  打开 <code className="sc-sop-code">edge://extensions</code>），开启右上角「
                  <strong>开发者模式</strong>」
                </>
              ) : (
                <>
                  Open <code className="sc-sop-code">chrome://extensions</code> (or{' '}
                  <code className="sc-sop-code">edge://extensions</code>) and enable{' '}
                  <strong>Developer mode</strong> at the top right
                </>
              )}
            </div>
            <div className="sc-bridge-quick-urls">
              <AccessibleCopyButton
                text="chrome://extensions"
                label="chrome://extensions"
                copiedLabel={isZh ? '已复制' : 'Copied'}
                statusPosition="right"
              />
              <AccessibleCopyButton
                text="edge://extensions"
                label="edge://extensions"
                copiedLabel={isZh ? '已复制' : 'Copied'}
                statusPosition="right"
              />
            </div>
          </div>
        </div>

        <div className="sc-bridge-step">
          <div className="sc-bridge-step__num">03</div>
          <div className="sc-bridge-step__body">
            <div className="sc-bridge-step__title">
              {isZh
                ? '点击左上角「加载已解压的扩展程序」，粘贴刚复制的目录并确认。扩展会自动连接本地 127.0.0.1:3210 并自动变绿！'
                : 'Click "Load unpacked", paste the copied folder path, and confirm. The status banner turns green automatically once connected.'}
            </div>
          </div>
        </div>
      </div>
    </ModalDialog>
  );
};
