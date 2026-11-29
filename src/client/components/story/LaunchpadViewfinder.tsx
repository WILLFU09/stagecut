import { Scan } from 'lucide-react';
import React, { useId } from 'react';
import { ASPECT_SPECS } from '../../../shared/presets';
import type { AspectRatio } from '../../../shared/types';
import { useI18n } from '../../i18n';
import { LAUNCHPAD_ASPECT_OPTIONS } from './storyHelpers';
import './launchpad.css';

interface LaunchpadViewfinderProps {
  ratio: AspectRatio;
  onChange: (ratio: AspectRatio) => void;
  headingId: string;
}

export function LaunchpadViewfinder({ ratio, onChange, headingId }: LaunchpadViewfinderProps) {
  const { lang } = useI18n();
  const isZh = lang === 'zh';
  const groupId = useId();
  const spec = ASPECT_SPECS[ratio];
  const style = {
    '--frame-ratio': spec.aspectNum,
    '--selected-format': LAUNCHPAD_ASPECT_OPTIONS.findIndex((option) => option.ratio === ratio),
  } as React.CSSProperties;

  return (
    <figure className="sc-viewfinder" style={style}>
      <div className="sc-viewfinder__scene">
        <img className="sc-viewfinder__still" src="/studio-fjord.webp" alt="" width="1942" height="809" />
        <div className="sc-viewfinder__frame" aria-hidden="true">
          <i /><i /><i /><i />
        </div>
        <div className="sc-viewfinder__title">
          <h1 id={headingId}>{isZh ? '故事工作室' : 'Story studio'}</h1>
          <p>{isZh ? '写下一个想法，或从一段小说开始。' : 'Start with a story idea or a passage from a novel.'}</p>
        </div>
      </div>
      <figcaption className="sc-viewfinder__bar">
        <fieldset className="sc-viewfinder__formats">
          <legend>{isZh ? '画面比例' : 'Aspect ratio'}</legend>
          <div className="sc-viewfinder__segments">
            {LAUNCHPAD_ASPECT_OPTIONS.map((option) => (
              <label key={option.ratio} className="sc-viewfinder__format">
                <input
                  type="radio"
                  className="sc-visually-hidden"
                  name={groupId}
                  value={option.ratio}
                  checked={ratio === option.ratio}
                  onChange={() => onChange(option.ratio)}
                />
                <span>{isZh ? option.labelZh : option.labelEn}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <span className="sc-viewfinder__readout">
          <Scan size={15} aria-hidden="true" />
          <span>{isZh ? '取景预览' : 'Frame preview'}</span>
          <output aria-live="off">{spec.width} × {spec.height}</output>
        </span>
      </figcaption>
    </figure>
  );
}
