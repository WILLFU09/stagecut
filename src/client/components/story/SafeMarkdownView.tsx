import { RefreshCw } from 'lucide-react';
import React, { useMemo } from 'react';
import { AccessibleCopyButton } from './GeminiBridgeModal';
import {
  parseInlineMarkdownTokens,
  parseSafeMarkdownBlocks,
  stripCoachInternalBlocks,
  type InlineToken,
  type MarkdownBlock,
} from './storyHelpers';

const InlineMarkdownNodes: React.FC<{ text: string }> = ({ text }) => {
  const tokens: InlineToken[] = useMemo(() => parseInlineMarkdownTokens(text), [text]);
  return (
    <>
      {tokens.map((tok, idx) => {
        switch (tok.type) {
          case 'code':
            return (
              <code key={idx} className="sc-sop-code">
                {tok.value}
              </code>
            );
          case 'bold':
            return <strong key={idx}>{tok.value}</strong>;
          case 'italic':
            return <em key={idx}>{tok.value}</em>;
          case 'link':
            return (
              <a
                key={idx}
                href={tok.href}
                target="_blank"
                rel="noopener noreferrer"
                className="sc-md-link"
              >
                {tok.label}
              </a>
            );
          case 'text':
            return <React.Fragment key={idx}>{tok.value}</React.Fragment>;
        }
      })}
    </>
  );
};

export interface SafeMarkdownViewProps {
  markdown: string;
  isZh: boolean;
}

export const SafeMarkdownView: React.FC<SafeMarkdownViewProps> = ({ markdown, isZh }) => {
  const { parsingHiddenTrailingBlock } = useMemo(
    () => stripCoachInternalBlocks(markdown),
    [markdown],
  );
  const blocks: MarkdownBlock[] = useMemo(() => parseSafeMarkdownBlocks(markdown), [markdown]);

  if (blocks.length === 0 && !parsingHiddenTrailingBlock) {
    return null;
  }

  return (
    <div className="sc-md-root">
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'heading': {
            if (block.level === 1) {
              return (
                <h1 key={idx} className="sc-md-h1">
                  <InlineMarkdownNodes text={block.text} />
                </h1>
              );
            }
            if (block.level === 2) {
              return (
                <h2 key={idx} className="sc-md-h2">
                  <InlineMarkdownNodes text={block.text} />
                </h2>
              );
            }
            if (block.level === 3) {
              return (
                <h3 key={idx} className="sc-md-h3">
                  <InlineMarkdownNodes text={block.text} />
                </h3>
              );
            }
            return (
              <h4 key={idx} className="sc-md-h4">
                <InlineMarkdownNodes text={block.text} />
              </h4>
            );
          }

          case 'paragraph':
            return (
              <p key={idx} className="sc-md-p">
                <InlineMarkdownNodes text={block.text} />
              </p>
            );

          case 'blockquote':
            return (
              <blockquote key={idx} className="sc-md-quote">
                {block.lines.map((line, lIdx) => (
                  <p key={lIdx} className="sc-md-quote__line">
                    <InlineMarkdownNodes text={line} />
                  </p>
                ))}
              </blockquote>
            );

          case 'list': {
            const ListTag = block.ordered ? 'ol' : 'ul';
            return (
              <ListTag key={idx} className="sc-md-list">
                {block.items.map((item, iIdx) => (
                  <li key={iIdx} className="sc-md-list__item">
                    <InlineMarkdownNodes text={item} />
                  </li>
                ))}
              </ListTag>
            );
          }

          case 'table':
            return (
              <div key={idx} className="sc-sop-table-wrap">
                <table className="sc-sop-table">
                  <thead>
                    <tr>
                      {block.headers.map((header, hIdx) => (
                        <th key={hIdx}>
                          <InlineMarkdownNodes text={header} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx}>
                            <InlineMarkdownNodes text={cell} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );

          case 'code':
            return (
              <div key={idx} className="sc-md-codeblock">
                <div className="sc-md-codeblock__head">
                  <span className="sc-md-codeblock__lang">
                    {(block.lang || 'TEXT').toUpperCase()}
                  </span>
                  <AccessibleCopyButton
                    text={block.code}
                    label={isZh ? '复制代码' : 'Copy Code'}
                    copiedLabel={isZh ? '已复制' : 'Copied'}
                    ariaLabel={isZh ? '复制代码块内容' : 'Copy code block'}
                    statusPosition="left"
                  />
                </div>
                <pre className="sc-md-codeblock__pre">
                  <code>{block.code}</code>
                </pre>
              </div>
            );

          case 'hr':
            return <hr key={idx} className="sc-md-hr" />;
        }
      })}

      {parsingHiddenTrailingBlock ? (
        <div className="sc-coach-sync-hint">
          <RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" className="sc-icon-spin" />
          <span>
            {isZh
              ? '正在生成本步结构化交互动作卡…'
              : 'Structuring interactive action cards for this step…'}
          </span>
        </div>
      ) : null}
    </div>
  );
};
