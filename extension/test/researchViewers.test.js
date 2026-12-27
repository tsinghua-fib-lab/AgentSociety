const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const ts = require('typescript');

function fixture(t, viewer) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'as2-research-view-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const panels = [], errors = [], warnings = [], textDocuments = [];
  const vscode = {
    workspace: { workspaceFolders: [{ uri: { fsPath: root } }], textDocuments, asRelativePath: file => path.relative(root, file) },
    ViewColumn: { One: 1 },
    commands: { executeCommand() {} },
    window: {
      createWebviewPanel() {
        const panel = {
          webview: { onDidReceiveMessage(fn) { panel.receive = fn; }, postMessage() {} },
          onDidDispose(fn) { panel.dispose = fn; }, reveal() {},
        };
        panels.push(panel);
        return panel;
      },
      showInformationMessage() {},
      showErrorMessage(text) { errors.push(text); },
      showWarningMessage(text, options, action) { warnings.push(text); return options?.modal ? action : undefined; },
    },
  };
  const modules = {
    fs, path, vscode, 'js-yaml': require('js-yaml'),
    './i18n': { isExtensionZh: () => false },
    './atReference': { filePathToAtReference: (_, file) => '@' + file },
  };
  const source = fs.readFileSync(path.join(__dirname, '../src', viewer + '.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.compileFunction(outputText, ['exports', 'require'])(exports, id => modules[id] || {});
  return { root, panels, errors, warnings, textDocuments, ...exports };
}

const source = '# Keep this comment\nstart_t: "2026-02-01T12:00:00"\ncustom: pilot\nsteps:\n  - type: run\n    num_steps: 3\n';

test('saving steps preserves original YAML and updates only the edited experiment', async t => {
  const { root, panels, StepsViewer } = fixture(t, 'stepsViewer');
  const first = path.join(root, 'one.yaml'), second = path.join(root, 'two.yaml');
  for (const file of [first, second]) {
    fs.writeFileSync(file, source);
    await StepsViewer.show({}, file);
  }
  assert.equal(panels.length, 2);
  assert.ok(panels[0].webview.html.includes(JSON.stringify(source)));
  const updated = source.replace('num_steps: 3', 'num_steps: 8');
  await panels[0].receive({ command: 'save', content: updated });
  assert.equal(fs.readFileSync(first, 'utf8'), updated);
  assert.equal(fs.readFileSync(second, 'utf8'), source);
  assert.ok(panels[0].webview.html.includes(JSON.stringify(updated)));
  panels[0].dispose();
  await StepsViewer.show({}, first);
  assert.equal(panels.length, 3);
});

test('invalid drafts, dirty native editors and changed files do not overwrite the last version', async t => {
  const { root, panels, errors, warnings, textDocuments, StepsViewer } = fixture(t, 'stepsViewer');
  const file = path.join(root, 'steps.yaml');
  fs.writeFileSync(file, source);
  await StepsViewer.show({}, file);
  const save = content => panels[0].receive({ command: 'save', content });
  for (const broken of ['steps: [', 'steps: {}', 'steps: [null]']) {
    await save(broken);
    assert.equal(fs.readFileSync(file, 'utf8'), source);
  }
  assert.equal(errors.length, 3);
  textDocuments.push({ uri: { fsPath: file }, isDirty: true });
  await save(source + '# draft');
  assert.equal(fs.readFileSync(file, 'utf8'), source);
  textDocuments.pop();
  fs.writeFileSync(file, source + '# external edit');
  await save(source + '# draft');
  assert.equal(fs.readFileSync(file, 'utf8'), source + '# external edit');
  assert.equal(warnings.length, 2);
});

test('deleting a stale literature row refreshes the index without removing another paper', async t => {
  const { root, panels, warnings, LiteratureIndexViewer } = fixture(t, 'literatureIndexViewer');
  const file = path.join(root, 'literature_index.json');
  const entries = ['A', 'B'].map(title => ({ title, file_path: title + '.md' }));
  for (const row of entries) { fs.writeFileSync(path.join(root, row.file_path), row.title); }
  fs.writeFileSync(file, JSON.stringify({ entries }));
  await LiteratureIndexViewer.show({ subscriptions: [] }, file);
  const reordered = JSON.stringify({ entries: entries.reverse() });
  fs.writeFileSync(file, reordered);
  await panels[0].receive({ command: 'deleteEntry', entryId: '0', title: 'A' });
  assert.equal(fs.readFileSync(file, 'utf8'), reordered);
  assert.equal(warnings.length, 2);
  for (const row of entries) { assert.ok(fs.existsSync(path.join(root, row.file_path))); }
  await panels[0].receive({ command: 'deleteEntry', entryId: '1', title: 'A' });
  assert.ok(fs.existsSync(path.join(root, 'B.md')));
  assert.equal(fs.existsSync(path.join(root, 'A.md')), false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).entries.length, 1);
});
