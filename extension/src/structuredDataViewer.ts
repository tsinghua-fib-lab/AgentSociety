import { clipboardScript, scriptValue, viewerStyles } from './viewerUi';

export function structuredDataHtml(
  data: unknown, error: string | null, filePath: string, zh: boolean, yaml?: string
): string {
  const format = yaml !== undefined ? 'YAML' : /\.jsonl$/i.test(filePath) ? 'JSONL' : 'JSON';
  const search = zh ? '搜索键名或值' : 'Find a key or value';
  const title = format + (zh ? ' 预览' : ' preview');
  return `<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><head>
  <meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title><style>${viewerStyles}
    #tree { font: 14px/1.85 var(--vscode-editor-font-family, monospace); }
    #tree details > div { margin-left: 7px; padding-left: 14px; border-left: 1px solid var(--vscode-panel-border, #8884); }
    #tree summary:hover, .leaf:hover { background: var(--vscode-list-hoverBackground, #8882); }
    .more { background: transparent; border: 0; padding: 4px 0; color: var(--viewer-action, LinkText); }
    .leaf { white-space: pre-wrap; }
    .key { color: var(--viewer-action, LinkText); }
    .count, .snippet { color: var(--viewer-muted, var(--vscode-descriptionForeground)); }
    .snippet { display: inline-block; max-width: 70%; margin-left: 14px; white-space: nowrap;
      vertical-align: bottom; overflow: hidden; text-overflow: ellipsis; }
    details[open] > summary .snippet { display: none; }
  </style></head><body>
    <h1>${title}</h1>
    <div class="source-path"></div>
    <div class="tools">
      <button id="copyPathBtn">${zh ? '复制路径' : 'Copy path'}</button>
      ${error ? '' : `<button id="expandBtn">${zh ? '全部展开' : 'Expand all'}</button>
      <button id="collapseBtn">${zh ? '全部折叠' : 'Collapse all'}</button>
      ${yaml === undefined ? '' : `<button id="copyJsonBtn">${zh ? '复制' : 'Copy'} JSON</button>`}
      <button id="copyBtn" class="primary">${zh ? '复制' : 'Copy'} ${format}</button>`}
    </div>
    ${error ? '<p role="alert"></p>' : `<div class="tools"><input type="search" placeholder="${search}" aria-label="${search}">
      <output aria-live="polite"></output></div><main id="tree"></main>`}
    <script>
    ${clipboardScript(zh)}
    const path = ${scriptValue(filePath)};
    document.querySelector('.source-path').textContent = path;
    document.getElementById('copyPathBtn').onclick = function() { copyText(this, path); };
    ${error ? `document.querySelector('[role=alert]').textContent = ${scriptValue(error)};` : `
    const data = JSON.parse(${scriptValue(JSON.stringify(data))});
    const tree = document.getElementById('tree');
    const input = document.querySelector('input');
    const count = document.querySelector('output');
    const jsonLines = ${format === 'JSONL'};
    const copyJson = function() {
      const text = jsonLines ? data.map(record => JSON.stringify(record)).join('\\n') : JSON.stringify(data, null, 2);
      copyText(this, text);
    };
    ${yaml === undefined ? "document.getElementById('copyBtn').onclick = copyJson;" : `
    document.getElementById('copyBtn').onclick = function() { copyText(this, ${scriptValue(yaml)}); };
    document.getElementById('copyJsonBtn').onclick = copyJson;`}

    function element(tag, cls, text) {
      const el = document.createElement(tag);
      el.className = cls;
      el.textContent = text;
      return el;
    }
    function node(key, value, depth) {
      const label = element('span', 'key', key);
      if (!value || typeof value !== 'object') {
        const row = element('div', 'leaf', '');
        row.append(label, ': ' + JSON.stringify(value));
        return row;
      }
      const keys = Object.keys(value);
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.append(label, element('span', 'count', Array.isArray(value) ? ' [' + keys.length + ']' : ' {' + keys.length + '}'));
      if (jsonLines && !Array.isArray(value) && /^[0-9]+$/.test(key)) {
        const fields = [];
        for (const k of keys) {
          const item = value[k];
          if (item == null || typeof item === 'object' || item === '') continue;
          fields.push(k.slice(0, 30) + ': ' + String(item).slice(0, 80));
          if (fields.length === 2) break;
        }
        if (fields.length) summary.append(element('span', 'snippet', fields.join(' · ')));
      }
      details.append(summary);
      function load() {
        if (details.childElementCount > 1) return;
        const group = document.createElement('div');
        let offset = 0;
        const more = element('button', 'more', '${zh ? '显示更多' : 'Show more'}');
        function appendBatch() {
          more.remove();
          const end = Math.min(offset + 100, keys.length);
          while (offset < end) {
            const k = keys[offset++];
            group.append(node(k, value[k], depth - 1));
          }
          if (offset < keys.length) group.append(more);
        }
        more.onclick = appendBatch;
        appendBatch();
        details.append(group);
      }
      details.ontoggle = () => { if (details.open) load(); };
      if (depth > 0) { load(); details.open = true; }
      return details;
    }
    const root = node('$', data, 1);
    tree.append(root);
    function expand(depth) {
      input.value = '';
      count.textContent = '';
      tree.replaceChildren(node('$', data, depth));
    }
    document.getElementById('collapseBtn').onclick = () => expand(0);
    document.getElementById('expandBtn').onclick = () => expand(Infinity);
    input.oninput = () => {
      const query = input.value.toLowerCase().trim();
      if (!query) { expand(1); return; }
      const results = document.createDocumentFragment();
      let found = 0;
      function visit(value, path, key) {
        const branch = value && typeof value === 'object';
        if (key.toLowerCase().includes(query) || (!branch && String(value).toLowerCase().includes(query))) {
          if (++found <= 200) results.append(node(path, value, 0));
        }
        if (!branch) return;
        const array = Array.isArray(value);
        for (const k of Object.keys(value)) {
          // Array offsets locate a result but are not searchable field names.
          visit(value[k], path + (array ? '[' + k + ']' : '.' + k), array ? '' : k);
        }
      }
      visit(data, '$', '');
      if (!found) results.append(element('div', 'count', '${zh ? '没有匹配项，试试其他键名或值。' : 'No matches. Try another key or value.'}'));
      tree.replaceChildren(results);
      const unit = ${zh ? "'项匹配'" : "found === 1 ? 'match' : 'matches'"};
      count.textContent = found + ' ' + unit + (found > 200 ? ' ${zh ? '（仅显示前 200 项）' : '(first 200 shown)'}' : '');
    };
    `}
    </script></body></html>`;
}
