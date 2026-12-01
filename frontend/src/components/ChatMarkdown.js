import React from 'react';

const TABLE_SEPARATOR_RE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*(?::?-{2,}:?)?\s*\|?\s*$/;

/**
 * Parse inline markdown tokens (`code`, **bold**, *italic*) into React nodes
 * without using dangerouslySetInnerHTML.
 */
function renderInline(text, keyPrefix = 'in') {
  if (!text) return null;
  const nodes = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match;
  let idx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function splitTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isListLine(line) {
  return /^\s*(?:[-*•]|\d+\.)\s+/.test(line);
}

function isHeadingLine(line) {
  return /^\s*#{1,4}\s+/.test(line);
}

/**
 * Lightweight, XSS-safe Markdown renderer tailored for the AI Copilot chat panel.
 */
const ChatMarkdown = ({ content }) => {
  const text = String(content || '').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre key={`pre-${i}`} className="ai-md-pre">
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    // GFM Table (header row + separator row)
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      TABLE_SEPARATOR_RE.test(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const keyBase = `tbl-${blocks.length}`;
      blocks.push(
        <div key={keyBase} className="ai-md-table-wrap">
          <table className="ai-md-table">
            <thead>
              <tr>
                {headers.map((h, hIdx) => (
                  <th key={hIdx}>{renderInline(h, `${keyBase}-th-${hIdx}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {headers.map((_, cIdx) => (
                    <td key={cIdx}>{renderInline(row[cIdx] || '', `${keyBase}-td-${rIdx}-${cIdx}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Heading (# to ####)
    const headingMatch = line.match(/^\s*(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const Tag = level <= 2 ? 'h4' : 'h5';
      blocks.push(
        <Tag key={`h-${i}`} className="ai-md-heading">
          {renderInline(headingMatch[2], `h-${i}`)}
        </Tag>
      );
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote key={`bq-${i}`} className="ai-md-quote">
          {renderInline(quoteLines.join(' '), `bq-${i}`)}
        </blockquote>
      );
      continue;
    }

    // Unordered or ordered list
    const isOrdered = /^\s*\d+\.\s+/.test(line);
    if (isListLine(line)) {
      const items = [];
      const matchRe = isOrdered ? /^\s*\d+\.\s+(.*)$/ : /^\s*[-*•]\s+(.*)$/;
      while (i < lines.length && matchRe.test(lines[i])) {
        const m = lines[i].match(matchRe);
        items.push(m[1]);
        i += 1;
      }
      const ListTag = isOrdered ? 'ol' : 'ul';
      const keyBase = `list-${blocks.length}`;
      blocks.push(
        <ListTag key={keyBase} className="ai-md-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `${keyBase}-li-${idx}`)}</li>
          ))}
        </ListTag>
      );
      continue;
    }

    // Paragraph (consume consecutive plain lines)
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !isHeadingLine(lines[i]) &&
      !isListLine(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEPARATOR_RE.test(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }

    const keyBase = `p-${blocks.length}`;
    blocks.push(
      <p key={keyBase} className="ai-md-p">
        {paraLines.map((pLine, pIdx) => (
          <React.Fragment key={pIdx}>
            {pIdx > 0 && <br />}
            {renderInline(pLine, `${keyBase}-${pIdx}`)}
          </React.Fragment>
        ))}
      </p>
    );
  }

  return <div className="ai-md">{blocks}</div>;
};

export default ChatMarkdown;
