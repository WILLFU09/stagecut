import React, { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import type { DualScreenStage3DProps } from './DualScreenStage3D';

type StageComponent = typeof import('./DualScreenStage3D').DualScreenStage3D;
let loadedStage: StageComponent | null = null;

export function StageViewport(props: DualScreenStage3DProps) {
  const { lang } = useI18n();
  const [Stage, setStage] = useState<StageComponent | null>(() => loadedStage);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (Stage) return;
    let mounted = true;
    void import('./DualScreenStage3D').then(
      (module) => {
        loadedStage = module.DualScreenStage3D;
        if (mounted) setStage(() => module.DualScreenStage3D);
      },
      (reason: unknown) => {
        if (mounted) setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => { mounted = false; };
  }, [Stage, attempt]);

  if (Stage) return <Stage {...props} />;
  return (
    <div className="sc-workspace-notice" role="status">
      {error ? (
        <>
          <strong>{lang === 'zh' ? '3D 片场加载失败' : 'The 3D stage could not load'}</strong>
          <small>{error}</small>
          <button type="button" className="sc-btn" onClick={() => { setError(''); setAttempt((n) => n + 1); }}>
            {lang === 'zh' ? '重新加载片场' : 'Reload stage'}
          </button>
        </>
      ) : (lang === 'zh' ? '正在打开 3D 片场…' : 'Opening the 3D stage…')}
    </div>
  );
}
