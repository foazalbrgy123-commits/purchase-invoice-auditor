// Safe Markdown -> HTML renderer & plain-text stripper for Smart Assistant replies.
// Escapes ALL raw HTML first (zero XSS risk) and eliminates raw ** / ### / | markers.
import { escapeHtml } from './utils.js';

function renderInlineMarkdown(escapedLine) {
  let out = String(escapedLine ?? '');
  // Inline code: `code`
  out = out.replace(/`([^`\n]+)`/g, '<code class="pia-md-code">$1</code>');
  // Bold: **text** or __text__
  out = out.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
  // Italic: *text* (only when not surrounded by spaces/digits multiplication)
  out = out.replace(/(?<!\S)\*([^*\s][^*\n]*?)\*(?!\S)/g, '<em>$1</em>');
  // Safety net: remove any leftover unmatched raw ** markers so they never leak into UI
  out = out.replace(/\*\*/g, '');
  return out;
}

function isTableSeparatorLine(line) {
  const t = String(line || '').trim();
  return /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(t);
}

function isTableRowLine(line) {
  const t = String(line || '').trim();
  return t.includes('|') && t.replace(/\|/g, '').trim().length > 0;
}

function splitTableRow(line) {
  let t = String(line || '').trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  return t.split('|').map((c) => c.trim());
}

/**
 * Converts Markdown-formatted assistant text into safe, styled HTML.
 */
export function renderAssistantMarkdown(rawText) {
  const normalized = String(rawText ?? '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';

  const lines = normalized.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Markdown table: header + separator + body rows
    if (
      i + 1 < lines.length &&
      isTableRowLine(rawLine) &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = splitTableRow(rawLine);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && isTableRowLine(lines[i]) && lines[i].trim() !== '') {
        bodyRows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const thead = `<thead><tr>${headers
        .map((h) => `<th>${renderInlineMarkdown(escapeHtml(h))}</th>`)
        .join('')}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map(
          (row) =>
            `<tr>${headers
              .map((_, idx) => `<td>${renderInlineMarkdown(escapeHtml(row[idx] ?? ''))}</td>`)
              .join('')}</tr>`
        )
        .join('')}</tbody>`;
      blocks.push(`<div class="pia-md-table-wrap"><table class="pia-md-table">${thead}${tbody}</table></div>`);
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+)$/.test(trimmed)) {
      blocks.push('<hr class="pia-md-hr" />');
      i += 1;
      continue;
    }

    // Headings (#, ##, ###)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const cls = level <= 2 ? 'pia-md-h pia-md-h-lg' : 'pia-md-h';
      blocks.push(`<div class="${cls}">${renderInlineMarkdown(escapeHtml(headingMatch[2].trim()))}</div>`);
      i += 1;
      continue;
    }

    // Bullet list (- , * , • )
    if (/^(?:[-*•])\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const m = cur.match(/^(?:[-*•])\s+(.+)$/);
        if (!m) break;
        items.push(`<li>${renderInlineMarkdown(escapeHtml(m[1]))}</li>`);
        i += 1;
      }
      blocks.push(`<ul class="pia-md-list">${items.join('')}</ul>`);
      continue;
    }

    // Numbered list (1. , 1) )
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const m = cur.match(/^\d+[.)]\s+(.+)$/);
        if (!m) break;
        items.push(`<li>${renderInlineMarkdown(escapeHtml(m[1]))}</li>`);
        i += 1;
      }
      blocks.push(`<ol class="pia-md-list pia-md-ol">${items.join('')}</ol>`);
      continue;
    }

    // Paragraph (consecutive plain lines)
    const paraLines = [];
    while (i < lines.length) {
      const curRaw = lines[i];
      const cur = curRaw.trim();
      if (
        !cur ||
        /^(#{1,4})\s+/.test(cur) ||
        /^(?:[-*•])\s+/.test(cur) ||
        /^\d+[.)]\s+/.test(cur) ||
        /^(?:---+|\*\*\*+)$/.test(cur) ||
        (i + 1 < lines.length && isTableRowLine(curRaw) && isTableSeparatorLine(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(renderInlineMarkdown(escapeHtml(cur)));
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push(`<p class="pia-md-p">${paraLines.join('<br />')}</p>`);
    }
  }

  return blocks.join('');
}

/**
 * Strips raw Markdown syntax for clean clipboard copying and WhatsApp sharing.
 */
export function stripMarkdownForShare(rawText) {
  return String(rawText ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/^#{1,4}\s+/gm, '')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/__([^_\n]+?)__/g, '$1')
    .replace(/(?<!\S)\*([^*\s][^*\n]*?)\*(?!\S)/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/gm, '')
    .trim();
}
