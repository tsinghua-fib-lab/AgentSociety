/**
 * CSV / TSV 表格预览（轻量，不做编辑）
 * 支持分页、搜索、列排序、按原分隔符复制筛选结果
 */

import { clipboardScript, scriptValue, viewerStyles } from './viewerUi';
import * as vscode from 'vscode';
import * as fs from 'fs';
import { isExtensionZh } from './i18n';

const MAX_FILE_BYTES = 6 * 1024 * 1024;
const MAX_ROWS = 5000;
const MAX_COLUMNS = 1024;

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
    const copyLabel = isZh ? '复制全部结果' : 'Copy all results';
    const copyPathLabel = isZh ? '复制路径' : 'Copy Path';
    const rowCount = rows.length > 0 ? rows.length - 1 : 0;
    const colCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
    if (colCount > MAX_COLUMNS) {
      error = isZh ? '列数超过 1,024，请使用编辑器打开。' : 'More than 1,024 columns. Open the file in the editor.';
    }
    if (error) {
      return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${title}</title>
      <style>${viewerStyles}</style></head>
      <body><h1>${title}</h1><div class="source-path">${escapeHtml(filePath)}</div><p role="alert">${escapeHtml(error)}</p></body></html>`;
    }

    const head = Array.from({ length: colCount }, (_, i) => rows[0]?.[i] || '');
    const th = head.map((c, i) =>
      `<th scope="col" aria-sort="none"><button onclick="sortTable(${i})" title="${isZh ? '点击排序' : 'Click to sort'}">${escapeHtml(c) || '#' + (i + 1)} <span aria-hidden="true" class="sort-arrow" id="sortArrow${i}">↕</span></button></th>`
    ).join('');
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
    th button { background: transparent; padding: 4px 0; border: 0; font-weight: 600; width: 100%; text-align: left; }
    td { white-space: pre-wrap; }
    .note { font-size: 14px; color: var(--vscode-editorWarning-foreground); margin: 8px 0; }
    .wrap { overflow: auto; max-height: max(250px, calc(100vh - 230px)); border: 1px solid var(--viewer-line, #8884); border-radius: 6px; }
    table { border-collapse: separate; border-spacing: 0; min-width: 100%; font-size: 14px; }
    th { position: sticky; top: 0; background: var(--viewer-surface, Canvas); color: inherit; text-align: left; padding: 8px 10px; border-bottom: 2px solid var(--viewer-line, #8884); white-space: nowrap; z-index: 1; cursor: pointer; user-select: none; }
    th:hover { background: color-mix(in srgb, var(--viewer-action, Highlight) 8%, var(--viewer-surface, Canvas)); }
    .sort-arrow { font-size: 13px; margin-left: 4px; }
    td { padding: 6px 10px; border-bottom: 1px solid var(--viewer-line, #8884); vertical-align: top; max-width: 420px; }
    tr:nth-child(even) td { background: color-mix(in srgb, var(--viewer-action, Highlight) 4%, transparent); }
    tbody tr:hover { background: var(--vscode-list-hoverBackground, #8882); }
    .pager { justify-content: flex-end; }
    .pager[hidden] { display: none; }
    .pager output { text-align: center; }
    .pager button { min-width: 7em; }
    #empty { text-align: center; color: var(--viewer-muted, GrayText); }
    th:not([aria-sort=none]) { color: var(--viewer-action, LinkText); }
  </style>
</head>
<body>
  <h1>${title} · ${rowCount} × ${colCount}</h1>
  <div class="source-path">${escapeHtml(filePath)}</div>
  ${note}
  <div class="tools">
    <input type="search" id="searchInput" aria-label="${searchLabel}" placeholder="${searchLabel}" />
    <output id="count" aria-live="polite">${rowCount} / ${rowCount}</output>
    <button id="copyPathBtn">${copyPathLabel}</button>
    <button class="primary" id="copyBtn">${copyLabel}</button>
  </div>
  <div class="wrap">
    <table><thead><tr>${th}</tr></thead><tbody></tbody></table>
    <p id="empty" hidden></p>
  </div>
  <div class="tools pager" hidden>
    <button id="prev">${isZh ? '上一页' : 'Previous'}</button>
    <output id="page" aria-live="polite"></output>
    <button id="next">${isZh ? '下一页' : 'Next'}</button>
  </div>

  <script>
    ${clipboardScript(isZh)}
    const [header, ...rows] = ${scriptValue(rows)};
    const delimiter = ${scriptValue(filePath.toLowerCase().endsWith('.tsv') ? '\t' : ',')};
    const pageSize = ${Math.min(100, Math.floor(10000 / Math.max(1, colCount)))};
    const byId = id => document.getElementById(id);
    let results = rows;
    let sortCol = -1;
    let sortAsc = true;

    function render(page) {
      const tbody = document.querySelector('tbody');
      const start = page * pageSize;
      const fragment = document.createDocumentFragment();
      for (const row of results.slice(start, start + pageSize)) {
        const tr = document.createElement('tr');
        for (let i = 0; i < ${colCount}; i++) {
          tr.insertCell().textContent = row[i] ?? '';
        }
        fragment.append(tr);
      }
      tbody.replaceChildren(fragment);
      document.querySelector('.wrap').scrollTop = 0;
      byId('count').textContent = results.length + ' / ' + rows.length;
      byId('empty').hidden = results.length > 0;
      byId('empty').textContent = rows.length ? '${isZh ? '没有匹配的行' : 'No matching rows'}' : '${isZh ? '暂无数据行' : 'No data rows'}';
      byId('copyBtn').disabled = !results.length;
      const pages = Math.ceil(results.length / pageSize);
      document.querySelector('.pager').hidden = pages <= 1;
      byId('page').textContent = (page + 1) + ' / ' + pages;
      byId('prev').disabled = page === 0;
      byId('next').disabled = page + 1 >= pages;
      byId('prev').onclick = () => render(page - 1);
      byId('next').onclick = () => render(page + 1);
    }

    function filterRows() {
      const query = byId('searchInput').value.trim().toLowerCase();
      results = query ? rows.filter(row => row.some(c => c.toLowerCase().includes(query))) : rows;
      render(0);
    }

    function sortTable(col) {
      sortAsc = sortCol !== col || !sortAsc;
      sortCol = col;
      rows.sort((a, b) => {
        const va = a[col] ?? '', vb = b[col] ?? '';
        const numeric = va.trim() && vb.trim() && Number.isFinite(Number(va)) && Number.isFinite(Number(vb));
        const diff = numeric ? Number(va) - Number(vb) : va.localeCompare(vb);
        return sortAsc ? diff : -diff;
      });
      document.querySelectorAll('th').forEach((cell, i) => {
        cell.setAttribute('aria-sort', col !== i ? 'none' : sortAsc ? 'ascending' : 'descending');
        cell.querySelector('.sort-arrow').textContent = col !== i ? '↕' : sortAsc ? '▲' : '▼';
      });
      filterRows();
    }

    byId('searchInput').oninput = filterRows;
    byId('copyBtn').onclick = function() {
      const quote = cell => cell.includes(delimiter) || /["\\n\\r]/.test(cell) ? '"' + cell.replace(/"/g, '""') + '"' : cell;
      copyText(this, [header, ...results].map(row => row.map(quote).join(delimiter)).join('\\n'));
    };
    byId('copyPathBtn').onclick = function() {
      copyText(this, document.querySelector('.source-path').textContent);
    };
    render(0);
  </script>
</body>
</html>`;
  }
}
