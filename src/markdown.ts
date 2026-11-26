export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseFileTarget(raw: string): { file: string; line?: number } | null {
  let target = raw.trim();
  if (!target) {
    return null;
  }

  if (target.startsWith('file://')) {
    try {
      const parsed = new URL(target);
      let decodedPath = decodeURIComponent(parsed.pathname);
      if (/^\/[A-Za-z]:\//.test(decodedPath)) {
        decodedPath = decodedPath.slice(1);
      }
      let line: number | undefined;
      if (parsed.hash) {
        const lm = /^#L(\d+)(?:-L?\d+)?$/i.exec(parsed.hash);
        if (lm) {
          line = Number.parseInt(lm[1], 10);
        }
      }
      return { file: decodedPath, line };
    } catch {
      return null;
    }
  }

  if (/^(https?|mailto):/i.test(target) || /^[a-z][a-z0-9+.-]*:/i.test(target)) {
    // Exclude URI schemes other than Windows drive letters like C:\...
    if (!/^[A-Za-z]:[\\/]/.test(target)) {
      return null;
    }
  }

  const lineSuffix = /^(.*):(\d+)(?:-\d+)?$/.exec(target);
  let line: number | undefined;
  if (lineSuffix && lineSuffix[1]) {
    target = lineSuffix[1];
    line = Number.parseInt(lineSuffix[2], 10);
  } else {
    const hashSuffix = /^(.*)#L(\d+)(?:-L?\d+)?$/i.exec(target);
    if (hashSuffix && hashSuffix[1]) {
      target = hashSuffix[1];
      line = Number.parseInt(hashSuffix[2], 10);
    }
  }

  if (
    /^(\/|~\/|\.\.?\/|[A-Za-z]:[\\/])/.test(target) ||
    /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_@.-]+)*\.[A-Za-z0-9_+-]{1,12}$/.test(target)
  ) {
    return { file: target, line };
  }
  return null;
}

function formatTextSegment(escapedText: string): string {
  // Replace Markdown links [label](href) on already-escaped text
  // Note: URLs/paths inside () were escaped (& -> &amp;, etc.) only if they had HTML chars;
  // decode simple &amp; inside link target if needed while rejecting dangerous schemes.
  let out = escapedText.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_full, label: string, rawHref: string) => {
      const href = rawHref.replace(/&amp;/g, '&');
      const fileTarget = parseFileTarget(href);
      if (fileTarget) {
        const lineAttr =
          fileTarget.line !== undefined
            ? ` data-line="${fileTarget.line}"`
            : '';
        return `<a href="#" class="file-link" data-action="open-file" data-file="${escapeHtml(
          fileTarget.file
        )}"${lineAttr}>${label}</a>`;
      }
      if (/^https?:\/\//i.test(href)) {
        const safeUrl = escapeHtml(href);
        return `<a href="${safeUrl}" class="ext-link" data-action="open-url" data-url="${safeUrl}">${label}</a>`;
      }
      return label;
    }
  );

  // Bold **...** and __...__
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  // Strikethrough ~~...~~
  out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  // Italic *...* (avoid matching inside HTML attributes or asterisks with spaces)
  out = out.replace(/(^|[^\w*])\*([^\s*][^*]*?[^\s*]|[^\s*])\*(?!\w)/g, '$1<em>$2</em>');

  return out;
}

function renderInline(raw: string): string {
  const parts: string[] = [];
  let i = 0;
  let buffer = '';

  while (i < raw.length) {
    if (raw[i] === '`') {
      let tickLen = 0;
      while (i + tickLen < raw.length && raw[i + tickLen] === '`') {
        tickLen++;
      }
      const fence = '`'.repeat(tickLen);
      let closeIdx = -1;
      let searchPos = i + tickLen;
      while (searchPos < raw.length) {
        const idx = raw.indexOf(fence, searchPos);
        if (idx === -1) {
          break;
        }
        const beforeOk = idx === 0 || raw[idx - 1] !== '`';
        const afterOk =
          idx + tickLen >= raw.length || raw[idx + tickLen] !== '`';
        if (beforeOk && afterOk) {
          closeIdx = idx;
          break;
        }
        searchPos = idx + 1;
      }

      if (closeIdx !== -1) {
        if (buffer) {
          parts.push(formatTextSegment(escapeHtml(buffer)));
          buffer = '';
        }
        const codeText = raw.slice(i + tickLen, closeIdx).trim();
        const fileTarget = parseFileTarget(codeText);
        if (fileTarget) {
          const lineAttr =
            fileTarget.line !== undefined
              ? ` data-line="${fileTarget.line}"`
              : '';
          parts.push(
            `<a href="#" class="file-link" data-action="open-file" data-file="${escapeHtml(
              fileTarget.file
            )}"${lineAttr}><code>${escapeHtml(codeText)}</code></a>`
          );
        } else {
          parts.push(`<code>${escapeHtml(codeText)}</code>`);
        }
        i = closeIdx + tickLen;
        continue;
      }
    }
    buffer += raw[i];
    i++;
  }

  if (buffer) {
    parts.push(formatTextSegment(escapeHtml(buffer)));
  }

  return parts.join('');
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|')) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed.split('|').map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) {
    return false;
  }
  const cells = splitTableRow(trimmed);
  return (
    cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c))
  );
}

export function renderMarkdown(
  md: string,
  codeBlockCollector?: string[]
): string {
  if (!md) {
    return '';
  }

  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const html: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 1. Fenced code block (``` or ````...)
    const fenceOpen = /^(\s*)(`{3,})(.*)$/.exec(line);
    if (fenceOpen) {
      const fence = fenceOpen[2];
      const lang = fenceOpen[3].trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const cur = lines[i];
        const closeRe = new RegExp(`^\\s*${fence}+\\s*$`);
        if (closeRe.test(cur)) {
          i++;
          break;
        }
        codeLines.push(cur);
        i++;
      }
      const codeText = codeLines.join('\n');
      const blockId = codeBlockCollector ? codeBlockCollector.length : 0;
      if (codeBlockCollector) {
        codeBlockCollector.push(codeText);
      }
      const langLabel = lang ? escapeHtml(lang) : 'código';
      html.push(
        `<div class="code-card">` +
          `<div class="code-header">` +
          `<span class="code-lang">${langLabel}</span>` +
          `<span class="code-actions">` +
          `<button type="button" class="code-btn" data-action="copy-code" data-block-id="${blockId}">Copiar</button>` +
          `<button type="button" class="code-btn" data-action="insert-code" data-block-id="${blockId}">Insertar</button>` +
          `</span>` +
          `</div>` +
          `<pre><code>${escapeHtml(codeText)}</code></pre>` +
          `</div>`
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // 2. Heading (# .. ####)
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const lvl = heading[1].length;
      html.push(`<h${lvl}>${renderInline(heading[2].trim())}</h${lvl}>`);
      i++;
      continue;
    }

    // 3. Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      html.push('<hr/>');
      i++;
      continue;
    }

    // 4. GFM Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      lines[i + 1].includes('|') &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const ths = headers.map((h) => `<th>${renderInline(h)}</th>`).join('');
      const trs = rows
        .map(
          (r) =>
            `<tr>${headers
              .map((_, idx) => `<td>${renderInline(r[idx] ?? '')}</td>`)
              .join('')}</tr>`
        )
        .join('');
      html.push(
        `<div class="table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`
      );
      continue;
    }

    // 5. Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      html.push(
        `<blockquote>${renderMarkdown(quoteLines.join('\n'), codeBlockCollector)}</blockquote>`
      );
      continue;
    }

    // 6. Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i++;
      }
      html.push(
        `<ul>${items.map((it) => `<li>${renderInline(it)}</li>`).join('')}</ul>`
      );
      continue;
    }

    // 7. Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      html.push(
        `<ol>${items.map((it) => `<li>${renderInline(it)}</li>`).join('')}</ol>`
      );
      continue;
    }

    // 8. Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^\s*`{3,}/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(
        lines[i].includes('|') &&
        i + 1 < lines.length &&
        lines[i + 1].includes('|') &&
        isTableSeparator(lines[i + 1])
      )
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    if (paraLines.length > 0) {
      html.push(`<p>${paraLines.map(renderInline).join('<br/>')}</p>`);
    } else {
      i++;
    }
  }

  return html.join('\n');
}
