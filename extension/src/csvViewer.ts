/**
 * CSV / TSV 表格预览（轻量，不做编辑）
 * 支持搜索、列排序、复制 CSV
 */

import { clipboardScript, viewerStyles } from './viewerUi';
import * as vscode from 'vscode';
import * as fs from 'fs';
import { isExtensionZh } from './i18n';

const MAX_FILE_BYTES = 6 * 1024 * 1024;
const MAX_ROWS = 5000;

export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  const input = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted && char === '"' && input[i + 1] === '"') {
      field += '"';
      i++;
    } else if (char === '"' && (quoted || !field)) {
      quoted = !quoted;
    } else if (!quoted && char === delimiter) {
      row.push(field);
      field = '';
    } else if (!quoted && char === '\n') {
      if (row.length || field || input[i - 1] === '"') { rows.push([...row, field]); }
      if (rows.length > MAX_ROWS + 1) { return rows; }
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (row.length || field || input.endsWith('"')) { rows.push([...row, field]); }
  return rows;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export class CsvViewer {
  private static currentPanel: vscode.WebviewPanel | undefined;

  public static async show(filePath: string): Promise<void> {
    const isZh = isExtensionZh();
    const lower = filePath.toLowerCase();
    const delim = lower.endsWith('.tsv') ? '\t' : ',';

    let rows: string[][] = [];
    let error: string | null = null;
    let truncated = false;

    try {
      const stat = fs.statSync(filePath);
      if (stat.size > MAX_FILE_BYTES) {
        error = isZh
          ? `文件过大（>${Math.floor(MAX_FILE_BYTES / 1024 / 1024)}MB），请用编辑器或外部工具打开`
          : `File too large (>${Math.floor(MAX_FILE_BYTES / 1024 / 1024)}MB); open in an external tool`;
      } else {
        const text = fs.readFileSync(filePath, 'utf-8');
        rows = parseDelimited(text, delim);
        if (rows.length > MAX_ROWS + 1) {
          rows = rows.slice(0, MAX_ROWS + 1);
          truncated = true;
        }
      }
    } catch (e: any) {
      error = e.message || String(e);
    }

    const fileName = filePath.split(/[/\\]/).pop() || 'data';

    if (this.currentPanel) {
      this.currentPanel.title = fileName;
      this.currentPanel.reveal(vscode.ViewColumn.One);
      this.currentPanel.webview.html = this.buildHtml(rows, error, truncated, filePath, isZh);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'csvViewer',
      fileName,
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.currentPanel = panel;
    panel.onDidDispose(() => {
      this.currentPanel = undefined;
    });
    panel.webview.html = this.buildHtml(rows, error, truncated, filePath, isZh);
  }

  private static buildHtml(
    rows: string[][],
    error: string | null,
    truncated: boolean,
    filePath: string,
    isZh: boolean
  ): string {
    const title = isZh ? '表格预览' : 'Table Preview';
    const searchLabel = isZh ? '搜索...' : 'Search...';
    const copyLabel = isZh ? '复制当前表格' : 'Copy visible CSV';
    const copyPathLabel = isZh ? '复制路径' : 'Copy Path';
    const rowCount = rows.length > 0 ? rows.length - 1 : 0;
    const colCount = rows.length > 0 ? (rows[0]?.length ?? 0) : 0;
    if (error) {
      return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${title}</title>
      <style>${viewerStyles}</style></head>
      <body><h1>${title}</h1><div class="source-path">${escapeHtml(filePath)}</div><p role="alert">${escapeHtml(error)}</p></body></html>`;
    }

    const head = rows[0] || [];
    const body = rows.slice(1);
    const th = head.map((c, i) =>
      `<th scope="col" aria-sort="none"><button onclick="sortTable(${i})" title="${isZh ? '点击排序' : 'Click to sort'}">${escapeHtml(c) || '#' + (i + 1)} <span aria-hidden="true" class="sort-arrow" id="sortArrow${i}">↕</span></button></th>`
    ).join('');
    const trs = body
      .map((r, rowIdx) => {
        const cells = head.map((_, i) => `<td>${escapeHtml(r[i] ?? '')}</td>`).join('');
        return `<tr data-row="${rowIdx}">${cells}</tr>`;
      })
      .join('');

    const note = truncated
      ? (isZh ? `<p class="note">仅显示前 ${MAX_ROWS} 行。</p>` : `<p class="note">Showing first ${MAX_ROWS} rows only.</p>`)
      : '';


    return `<!DOCTYPE html>
<html lang="${isZh ? 'zh-CN' : 'en'}">
<head>
  <meta charset="UTF-8">
  <title>${title}</title>
  <style>
    ${viewerStyles}
    th button { background: transparent; padding: 6px; border: 0; font-weight: 600; width: 100%; text-align: left; }
    td { white-space: pre-wrap; }
    .note { font-size: 14px; color: var(--vscode-editorWarning-foreground); margin: 8px 0; }
    .wrap { overflow: auto; max-height: max(250px, calc(100vh - 200px)); border: 1px solid var(--viewer-line, #8884); border-radius: 6px; }
    table { border-collapse: collapse; min-width: 100%; font-size: 14px; }
    th { position: sticky; top: 0; background: var(--viewer-surface, Canvas); color: inherit; text-align: left; padding: 8px 10px; border-bottom: 2px solid var(--viewer-line, #8884); white-space: nowrap; z-index: 1; cursor: pointer; user-select: none; }
    th:hover { background: color-mix(in srgb, var(--viewer-action, Highlight) 8%, var(--viewer-surface, Canvas)); }
    .sort-arrow { font-size: 13px; margin-left: 4px; }
    td { padding: 6px 10px; border-bottom: 1px solid var(--viewer-line, #8884); vertical-align: top; max-width: 420px; }
    tr:nth-child(even) td { background: var(--vscode-editor-inactiveSelectionBackground, rgba(127,127,127,.08)); }
    tr.hidden { display: none; }
    .highlight { background: rgba(255, 215, 0, 0.25) !important; }
  </style>
</head>
<body>
  <h1>${title} · ${rowCount} × ${colCount}</h1>
  <div class="source-path">${escapeHtml(filePath)}</div>
  ${note}
  <div class="tools">
    <input type="search" id="searchInput" aria-label="${searchLabel}" placeholder="${searchLabel}" />
    <output aria-live="polite">${rowCount} / ${rowCount}</output>
    <button id="copyPathBtn">${copyPathLabel}</button>
    <button class="primary" id="copyBtn">${copyLabel}</button>
  </div>
  <div class="wrap"><table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table></div>

  <script>
    ${clipboardScript(isZh)}
    const rows = ${JSON.stringify(rows).replace(/</g, '\\u003c')};
    let sortCol = -1;
    let sortAsc = true;

    function sortTable(col) {
      if (sortCol === col) { sortAsc = !sortAsc; } else { sortCol = col; sortAsc = true; }
      const tbody = document.querySelector('tbody');
      const trs = Array.from(tbody.querySelectorAll('tr'));
      trs.sort(function(a, b) {
        const va = (rows[parseInt(a.dataset.row) + 1] || [])[col] || '';
        const vb = (rows[parseInt(b.dataset.row) + 1] || [])[col] || '';
        const na = Number(va), nb = Number(vb);
        if (va.trim() && vb.trim() && Number.isFinite(na) && Number.isFinite(nb)) return sortAsc ? na - nb : nb - na;
        return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
      });
      trs.forEach(function(tr) { tbody.appendChild(tr); });
      document.querySelectorAll('.sort-arrow').forEach(function(s) { s.textContent = '↕'; });
      document.querySelectorAll('th').forEach((cell, i) => cell.setAttribute('aria-sort',
        col !== i ? 'none' : sortAsc ? 'ascending' : 'descending'));
      const arrow = document.getElementById('sortArrow' + col);
      if (arrow) arrow.textContent = sortAsc ? '▲' : '▼';
    }

    document.getElementById('searchInput').addEventListener('input', function() {
      const q = this.value.trim().toLowerCase();
      let visible = 0;
      document.querySelectorAll('tbody tr').forEach(tr => {
        const cells = rows[Number(tr.dataset.row) + 1];
        const matches = !q || cells.some(cell => cell.toLowerCase().includes(q));
        tr.classList.toggle('hidden', !matches);
        if (matches) {
          visible++;
          Array.from(tr.cells).forEach((td, i) => td.classList.toggle('highlight', !!q && (cells[i] || '').toLowerCase().includes(q)));
        }
      });
      document.querySelector('output').textContent = visible + ' / ${rowCount}';
      document.getElementById('copyBtn').disabled = visible === 0;
    });
    document.getElementById('copyBtn').disabled = !rows.length;
    document.getElementById('copyBtn').onclick = function() {
      const visible = Array.from(document.querySelectorAll('tbody tr:not(.hidden)'), tr => rows[Number(tr.dataset.row) + 1]);
      const quote = cell => /[",\\n\\r]/.test(cell) ? '"' + cell.replace(/"/g, '""') + '"' : cell;
      copyText(this, [rows[0], ...visible].map(row => row.map(quote).join(',')).join('\\n'));
    };
    document.getElementById('copyPathBtn').onclick = function() {
      copyText(this, document.querySelector('.source-path').textContent);
    };
  </script>
</body>
</html>`;
  }
}