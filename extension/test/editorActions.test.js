const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

function load(name, vscode = {}, dependencies = {}, globals = {}) {
  const exports = {};
  const source = fs.readFileSync(require.resolve('../out/' + name), 'utf8');
  vm.runInNewContext(source, {
    exports, Buffer, console, ...globals,
    require(id) {
      if (id === 'vscode') return vscode;
      if (id === './webviewTheme') return { currentTheme: () => 'pine' };
      if (id === './i18n') return { isExtensionZh: () => false, localize: key => key };
      if (id in dependencies) return dependencies[id];
      return id.startsWith('./') ? require('../out/' + id.slice(2)) : require(id);
    },
  });
  return exports;
}

test('CSV preview respects quoted records, escaped quotes and TSV delimiters', () => {
  const { parseDelimited } = load('csvViewer');
  assert.equal(JSON.stringify(parseDelimited('\uFEFFid,name\r\n1,"two\r\nlines"\r\n2,"she said ""yes"""\r\n', ',')),
    JSON.stringify([['id', 'name'], ['1', 'two\nlines'], ['2', 'she said "yes"']]));
  assert.equal(JSON.stringify(parseDelimited('a\tb\n1\t', '\t')), '[["a","b"],["1",""]]');
});

test('a stale document or refused edit cannot be reported as a successful save', async () => {
  let text = '{}';
  let edits = 0;
  let saves = 0;
  const document = { version: 7, getText: () => text, save: () => ++saves === 2 };
  const { saveJsonDocument } = load('jsonDocumentEditor', {
    EndOfLine: { CRLF: 2 }, Range: class {}, WorkspaceEdit: class { replace(_uri, _range, content) { this.content = content; } },
    workspace: { applyEdit(edit) {
      if (++edits === 1) return false;
      text = edit.content;
      return true;
    } },
  });
  const next = '{"value":1}';
  assert.equal(await saveJsonDocument(document, 6, next), false);
  assert.equal(edits, 0);
  assert.equal(await saveJsonDocument(document, 7, next), false);
  assert.equal(saves, 0);
  assert.equal(await saveJsonDocument(document, 7, next), false);
  assert.equal(await saveJsonDocument(document, 7, next), true);
  assert.equal(edits, 2);
  document.eol = 2;
  document.save = () => true;
  assert.equal(await saveJsonDocument(document, 7, '{\n  "value": 2\n}'), true);
  assert.equal(text, '{\r\n  "value": 2\r\n}');
});

test('run status reads fresh data, stops polling on completion and releases the timer when hidden', () => {
  let next, hidden, disposed;
  const panel = {
    visible: true, webview: {}, onDidDispose(cb) { disposed = cb; },
    onDidChangeViewState(cb) { hidden = cb; },
  };
  let state = { status: 'running', step_count: 8 };
  const { PidStatusViewer } = load('pidStatusViewer', {}, {
    fs: { readFileSync: () => JSON.stringify(state) },
  }, {
    setTimeout: fn => { next = fn; return 1; },
    clearTimeout: () => { next = undefined; },
  });
  const viewer = new PidStatusViewer(panel);
  viewer.update('pid.json');
  assert.match(panel.webview.html, />8</);
  panel.visible = false;
  hidden();
  assert.equal(next, undefined);
  panel.visible = true;
  hidden();
  state = { status: 'completed', step_count: 42 };
  next();
  assert.match(panel.webview.html, />42</);
  assert.match(panel.webview.html, />completed</);
  assert.equal(next, undefined);
  state = { status: 'completed_with_errors' };
  viewer.update('pid.json');
  assert.equal(next, undefined);
  assert.match(panel.webview.html, /completed with errors/);
  disposed();
});

test('structured previews use inert keys, values and filenames and omit data controls on errors', () => {
  const { structuredDataHtml } = require('../out/structuredDataViewer');
  const label = '</script><b>sample</b>';
  for (const yaml of [undefined, label]) {
    const page = structuredDataHtml({ [label]: label }, null, label, true, yaml);
    assert.ok(!page.includes(label));
    assert.match(page, /type="search"/);
    assert.doesNotMatch(structuredDataHtml({}, label, label, true, yaml), /id="copyBtn"/);
  }
});

test('paper actions operate on the current preview, including after switching files', async () => {
  const opened = [];
  let handler;
  const panel = { onDidDispose() {}, reveal() {}, webview: { onDidReceiveMessage(cb) { handler = cb; } } };
  const { PaperArtifactViewer } = load('paperArtifactViewer', {
    ViewColumn: { One: 1 }, Uri: { file: name => name },
    window: { createWebviewPanel: () => panel, showTextDocument: name => opened.push(name) },
  }, {
    fs: { statSync: () => ({ size: 2 }), readFileSync: () => '{}' },
    './jsonViewer': { JsonViewer: { show: name => opened.push(name) } },
    './yamlViewer': { YamlViewer: { show: name => opened.push(name) } },
  });
  await PaperArtifactViewer.show('first.json');
  handler({ command: 'openRaw' });
  await PaperArtifactViewer.show('next.yaml');
  handler({ command: 'openInEditor', filePath: 'first.json' });
  handler({ command: 'openRaw' });
  assert.deepEqual(opened, ['first.json', 'next.yaml', 'next.yaml']);
});

test('JSONL skips blank lines but reports physical line numbers for malformed records', () => {
  const { parseJsonLines } = load('jsonViewer');
  assert.equal(JSON.stringify(parseJsonLines('{"v":0}\r\n \r\nnull\n"上海"\n', true)), '[{"v":0},null,"上海"]');
  assert.throws(() => parseJsonLines('{}\n\nbad', true), /第 3 行/);
  assert.throws(() => parseJsonLines('\ninvalid', false), /line 2/);
});
