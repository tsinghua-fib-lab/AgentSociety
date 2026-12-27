const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const { commands, menus, views, viewsWelcome } = require('../package.json').contributes;
const source = name => fs.readFileSync(path.resolve(__dirname, '../src', name + '.ts'), 'utf8');
const { loadProjectTree } = require('./projectTreeFixture');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'as2-menus-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = { workspaceFolders: [], onDidChangeWorkspaceFolders: () => ({ dispose() {} }) };
  const vscode = {
    workspace, TreeItem: class {}, ThemeIcon: class { constructor(id) { this.id = id; } }, ThemeColor: class {},
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Uri: { file: fsPath => ({ fsPath }) }, EventEmitter: class { fire() {} dispose() {} },
  };
  const env = path.join(root, '.env');
  const modules = {
    fs, path, vscode,
    './envManager': { EnvManager: class {
      createEnvFromExample() { fs.writeFileSync(env, 'placeholder'); }
      readEnv() { return { llmApiKey: fs.existsSync(env) ? fs.readFileSync(env, 'utf8') : '' }; }
    } },
    './runtimeConfig': { hasConfiguredLlmApiKey: config => config.llmApiKey === 'configured' },
    './services/literatureIndex': require('../out/services/literatureIndex'),
    './workspaceManager': { WorkspaceManager: class { dispose() {} } },
    './shared/outputChannels': { getMainOutputChannel: () => ({ appendLine() {} }) },
    './i18n': { localize: key => key, isExtensionZh: () => false },
    './replicationTree': { isLocalResultPath: (_, candidate) => fs.existsSync(candidate),
      findReplicationBatches: (_, dir) => fs.existsSync(path.join(dir, 'batches')) ? ['valid', 'invalid'].map(name => path.join(dir, 'batches', name)) : [],
      readReplicationBatch: (_, dir) => path.basename(dir) === 'valid' ? { seeds: [{ state: 'pending' }] } : undefined },
  };
  const { ProjectStructureProvider } = loadProjectTree(modules);
  const tree = new ProjectStructureProvider({ subscriptions: [] }, {});
  t.after(() => tree.dispose());
  workspace.workspaceFolders = [{ uri: { fsPath: root } }];
  return { root, tree, env, workspace };
}

const menu = (name, place = 'view/item/context') => menus[place].find(m => m.command.endsWith('.' + name));

// Match only the single viewItem regex used by these actions. VS Code handles trust and view scope.
function matches(name, item) {
  const pattern = menu(name).when.match(/viewItem =~ \/([^/]+)\/$/);
  assert.ok(pattern, name);
  return new RegExp(pattern[1]).test(item.contextValue);
}

test('native command titles resolve in both languages and all menus belong to the project tree', () => {
  for (const strings of [require('../package.nls.json'), require('../package.nls.zh-cn.json')]) {
    for (const { command, title } of commands) {
      assert.ok(strings[title.slice(1, -1)]?.trim(), command);
    }
  }
  for (const entry of [...menus['view/title'], ...menus['view/item/context']]) {
    assert.match(entry.when, /view == projectStructureView\b/);
  }
});

test('commands without a selected item are discoverable and workspace actions require a folder', () => {
  for (const name of ['initProject', 'openReplay', 'viewPrefillParams', 'viewStepsYaml', 'openClaudeCodeConfig', 'startBackend', 'restartBackend']) {
    assert.equal(menu(name, 'commandPalette')?.when, 'workspaceFolderCount > 0', name);
  }
  assert.notEqual(menu('selectAiChat', 'commandPalette')?.when, 'false');
  assert.equal(menu('showGatewayUsage', 'view/title'), undefined);
  assert.equal(menu('openHelpPage', 'view/title'), undefined);
  assert.ok(!commands.some(c => c.command.endsWith('.openHelpPage')));
  assert.equal(menu('showGatewayUsage', 'commandPalette').when, 'workspaceFolderCount > 0');
  assert.equal(menu('openWalkthrough', 'view/title').when, 'view == projectStructureView');
});

test('template and existing placeholder keys give one setup action, then one initialization action', async t => {
  const { tree, env } = fixture(t);
  for (const key of [undefined, 'placeholder', 'configured']) {
    if (key) { fs.writeFileSync(env, key); }
    tree.refreshNow();
    const items = await tree.getChildren();
    assert.deepEqual(Array.from(items, item => item.command?.command),
      [key === 'configured' ? 'aiSocialScientist.initProject' : 'aiSocialScientist.openConfigPage']);
  }
});

test('existing projects without credentials keep local results and skill settings visible', async t => {
  const { root, tree, env } = fixture(t);
  fs.writeFileSync(path.join(root, 'TOPIC.md'), 'Research');
  const items = await tree.getChildren();
  assert.equal(fs.existsSync(env), false);
  const topic = items.find(item => item.type === 'topic');
  assert.equal((await tree.getChildren(topic))[0].command.command, 'markdown.showPreview');
  const skills = items.find(item => item.type === 'skillManagement');
  assert.equal(skills.command.command, 'aiSocialScientist.openSkillMarketplace');
  for (const name of ['openSkillSourcesSettings', 'openClaudeSkillSourcesSettings']) {
    assert.ok(menu(name).when.endsWith('viewItem == ' + skills.contextValue));
  }
});

test('index repair retains source access and protects catalogue files from accidental deletion', async t => {
  const { root, tree } = fixture(t);
  const dir = path.join(root, 'papers');
  fs.mkdirSync(dir);
  const index = path.join(dir, 'literature_index.json');
  for (const name of ['library.bib', 'note.txt']) { fs.writeFileSync(path.join(dir, name), ''); }
  for (const data of ['{', '{"entries":{}}', '{"entries":[null]}', '{"entries":[]}']) {
    fs.writeFileSync(index, data);
    const items = await tree.getChildren({ type: 'papers' });
    const entry = items.find(item => item.filePath === index);
    const valid = data.includes('[]');
    assert.equal(entry.command.command, valid ? 'aiSocialScientist.viewLiteratureIndex' : 'aiSocialScientist.openTreeFileInEditor');
    assert.equal(entry.command.arguments[0].filePath, index);
    assert.ok(matches('openTreeFileInEditor', entry));
    for (const name of ['deleteLiterature', 'renameLiterature']) {
      assert.deepEqual(Array.from(items.filter(item => matches(name, item)), item => item.label), ['note.txt']);
    }
  }
  assert.notEqual(menu('deleteLiterature').group, menu('renameLiterature').group);
});

test('directory actions target the actual group or dataset, including datasets with README files', async t => {
  const { root, tree } = fixture(t);
  const names = ['user_data', 'datasets', 'custom', 'presentation', 'synthesis'];
  for (const name of names) { fs.mkdirSync(path.join(root, name)); }
  const dataset = path.join(root, 'datasets', 'survey');
  fs.mkdirSync(dataset);
  fs.writeFileSync(path.join(dataset, 'metadata.json'), '{}');
  fs.writeFileSync(path.join(dataset, 'README.md'), 'Survey');
  const groups = await tree.getChildren({ type: 'topic' });
  const [row] = await tree.getChildren(groups.find(item => item.type === 'datasets'));
  assert.equal(row.directoryPath, dataset);
  assert.equal((await tree.getChildren(row)).find(item => item.label === 'README.md').command.command, 'markdown.showPreview');
  for (const item of [...groups, row]) {
    for (const name of ['copyFilePath', 'copyAtReference', 'openInExplorer']) { assert.ok(matches(name, item)); }
    assert.ok(fs.statSync(item.directoryPath ?? item.filePath).isDirectory());
  }
});

test('configuration folders expose path actions, steps expose both timeline and source', async t => {
  const { tree, root } = fixture(t);
  const init = path.join(root, 'init');
  fs.mkdirSync(init);
  fs.writeFileSync(path.join(init, 'steps.yaml'), '[]');
  const [group] = await tree.getChildren({ type: 'experiment', directoryPath: root });
  assert.equal(group.directoryPath, init);
  assert.ok(matches('openInExplorer', group));
  const [steps] = await tree.getChildren(group);
  assert.equal(steps.command.command, 'aiSocialScientist.viewStepsYaml');
  assert.ok(matches('viewStepsYaml', steps));
  assert.ok(matches('openTreeFileInEditor', steps));
});

test('left and right replay actions point at the same seed and attempt', async t => {
  const { tree, root } = fixture(t);
  const repetition = { batch: 'trial', seed: 0, attempt: 2 };
  fs.mkdirSync(path.join(root, 'replay'));
  fs.writeFileSync(path.join(root, 'replay', '_schema.json'), '{}');
  const [leaf] = await tree.getChildren({ type: 'replicationSeed', runDir: root, hypothesisId: '1', experimentId: '2', repetition });
  assert.ok(matches('openReplay', leaf));
  assert.equal(leaf.command.command, 'aiSocialScientist.openReplay');
  for (const key of ['hypothesisId', 'experimentId', 'repetition']) {
    assert.deepEqual(leaf[key], leaf.command.arguments[0][key]);
  }
});

test('empty windows expose open and import links without a tree message covering them', async t => {
  const { workspace, tree } = fixture(t);
  workspace.workspaceFolders = [];
  const view = { message: 'loading' };
  tree.attachTreeView(view);
  assert.equal((await tree.getChildren()).length, 0);
  assert.equal(view.message, undefined);
  assert.equal(views.aiSocialScientist.find(v => v.id === 'projectStructureView').when, undefined);
  const welcome = viewsWelcome.find(entry => entry.view === 'projectStructureView');
  assert.equal(welcome.when, 'workspaceFolderCount == 0');
  for (const strings of [require('../package.nls.json'), require('../package.nls.zh-cn.json')]) {
    const text = strings[welcome.contents.slice(1, -1)];
    assert.match(text, /\(command:workbench\.action\.files\.openFolder\)/);
    assert.match(text, /\(command:aiSocialScientist\.importWorkspaceZip\)/);
  }
});

test('failed plan checks leave inspection available while hiding run actions', async t => {
  const { tree, root } = fixture(t);
  fs.mkdirSync(path.join(root, 'batches'));
  const [valid, invalid] = await tree.getChildren({ type: 'replicationGroups', directoryPath: path.join(root, 'batches') });
  assert.ok(matches('viewReplicationPlan', invalid));
  assert.ok(matches('runReplicationBatch', valid));
  assert.equal(matches('runReplicationBatch', invalid), false);
  for (const name of ['experimentRepeat', 'runReplicationBatch']) {
    assert.match(menu(name).when, /isWorkspaceTrusted &&/);
    assert.equal(menu(name, 'commandPalette').when, 'false');
  }
});

test('bilingual reports preview existing files and leave missing artifacts inactive', async t => {
  const { tree, root } = fixture(t);
  const dir = path.join(root, 'synthesis');
  fs.mkdirSync(dir);
  for (const name of ['synthesis_report_en.html', 'synthesis_report_zh.md']) {
    fs.writeFileSync(path.join(dir, name), 'report');
  }
  const items = await tree.getChildren({ type: 'synthesis', filePath: dir });
  const reports = items.filter(item => ['reportHtml', 'reportMd'].includes(item.type));
  assert.equal(reports.length, 4);
  for (const report of reports) {
    const preview = report.type === 'reportHtml' ? 'aiSocialScientist.openHtmlReport' : 'markdown.showPreview';
    assert.equal(report.command?.command, report.filePath ? preview : undefined);
    assert.equal(matches('openTreeFileInEditor', report), Boolean(report.filePath));
  }
});

test('hypothesis progress and chart groups retain their source, order and preview actions', async t => {
  const { root, tree } = fixture(t);
  const dir = path.join(root, 'presentation', 'hypothesis_2');
  const charts = path.join(dir, 'charts');
  fs.mkdirSync(path.join(charts, 'series'), { recursive: true });
  for (const name of ['b.csv', 'z.svg', 'a.json', 'metadata.json', 'notes.md', 'x.png']) {
    fs.writeFileSync(path.join(charts, name), '');
  }
  const state = path.join(root, '.agentsociety', 'analysis', 'hypothesis_2', 'state.yaml');
  fs.mkdirSync(path.dirname(state), { recursive: true });
  fs.writeFileSync(state, 'current_phase: explore');

  const [hypothesis] = await tree.getChildren({ type: 'presentation' });
  const children = await tree.getChildren(hypothesis);
  const steps = await tree.getChildren(children.find(item => item.type === 'analysisPhaseGroup'));
  assert.equal(steps.length, 5);
  assert.equal(steps[1].command.arguments[0].statePath, state);
  assert.equal(steps[1].command.arguments[0].focusPhase, 'explore');
  const items = await tree.getChildren(children.find(item => item.filePath === charts));
  assert.deepEqual(Array.from(items, item => item.label), ['series', 'x.png', 'z.svg', 'b.csv', 'a.json', 'notes.md']);
  assert.equal(items[3].command.command, 'aiSocialScientist.viewCsvFile');
  assert.equal(items[4].command.command, 'aiSocialScientist.viewJsonFile');
  assert.equal(items[5].command.command, 'markdown.showPreview');
});

test('timestamped synthesis reports prefer translations and preserve standalone formats', async t => {
  const { tree, root } = fixture(t);
  const dir = path.join(root, 'synthesis');
  fs.mkdirSync(dir);
  for (const suffix of ['.md', '_en.md', '_zh.md', '.html']) {
    fs.writeFileSync(path.join(dir, 'synthesis_report_202604_02' + suffix), 'report');
  }
  const items = await tree.getChildren({ type: 'synthesis', filePath: dir });
  const published = Array.from(items.filter(item => item.filePath), item => path.basename(item.filePath));
  assert.deepEqual(published.filter(name => name.endsWith('.md')), [
    'synthesis_report_202604_02_zh.md', 'synthesis_report_202604_02_en.md',
  ]);
  assert.ok(published.includes('synthesis_report_202604_02.html'));
});

test('color preview cancels without writes and applies only the chosen user preference', async () => {
  let run, disposePanel, showPanel, setting = 'pine', accept = false;
  const messages = [], writes = [];
  const vscode = {
    commands: { registerCommand(id, fn) { assert.equal(id, 'aiSocialScientist.selectColorTheme'); run = fn; } },
    ConfigurationTarget: { Global: 1 },
    window: {
      async showQuickPick(items, options) {
        assert.deepEqual(Array.from(items, item => item.theme), require('../package.json').contributes.configuration.properties['aiSocialScientist.colorTheme'].enum);
        options.onDidSelectItem(items[1]);
        assert.equal(messages.at(-1).theme, 'ocean');
        assert.equal(writes.length, 0);
        return accept ? items[2] : undefined;
      },
    },
    workspace: {
      onDidChangeConfiguration() {},
      getConfiguration: () => ({
        get: () => setting,
        update: async (key, value, target) => { writes.push([key, value, target]); setting = value; },
      }),
    },
  };
  const api = {};
  vm.runInNewContext(ts.transpileModule(source('webviewTheme'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports: api, require: id => id === 'vscode' ? vscode : { localize: key => key } });
  api.registerColorTheme({ subscriptions: [] });
  api.syncWebviewTheme({
    visible: true, webview: { postMessage: message => messages.push(message) },
    onDidDispose(fn) { disposePanel = fn; },
    onDidChangeViewState(fn) { showPanel = fn; return { dispose() {} }; },
  });
  await run();
  assert.equal(messages.at(-1).theme, 'pine');
  assert.deepEqual(writes, []);
  accept = true;
  await run();
  assert.deepEqual(writes, [['colorTheme', 'iris', 1]]);
  showPanel();
  assert.equal(messages.at(-1).theme, 'iris');
  disposePanel();
  setting = 'unknown';
  assert.equal(api.currentTheme(), 'pine');
});

test('data folders use natural order, skip hidden files and only offer previews for supported leaves', async t => {
  const { root, tree } = fixture(t);
  const dir = path.join(root, 'user_data');
  for (const name of ['batch10', 'batch2', 'photos.png', '.cache']) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
  }
  for (const name of ['.private.json', '~$data.csv', 'report10.tsv', 'report2.tsv', 'log.JSONL', 'notes.markdown', 'run.py']) {
    fs.writeFileSync(path.join(dir, name), '');
  }
  const nodes = await tree.getChildren({ type: 'userdata' });
  assert.deepEqual(Array.from(nodes, n => n.label), ['batch2', 'batch10', 'photos.png', 'log.JSONL', 'notes.markdown', 'report2.tsv', 'report10.tsv', 'run.py']);
  assert.deepEqual(Array.from(nodes, n => n.iconPath.id), ['folder', 'folder', 'folder', 'json', 'markdown', 'table', 'table', 'python']);
  for (const item of nodes) {
    assert.equal(matches('previewDataFile', item), /\.(tsv|JSONL)$/.test(item.label));
  }
  assert.equal(nodes[2].command, undefined);
  assert.ok(matches('openTreeFileInEditor', nodes[3]));
  assert.equal(nodes[4].command.command, 'markdown.showPreview');
});

test('Quick Start targets this extension directly on desktop and a cold web workbench', async () => {
  const { publisher, name, contributes } = require('../package.json');
  const extensionId = publisher + '.' + name;
  const target = extensionId + '#' + contributes.walkthroughs[0].id;
  for (const web of [false, true]) {
    let run, ready = !web;
    const opened = [];
    const vscode = {
      env: { uiKind: web ? 2 : 1 }, UIKind: { Web: 2 },
      commands: {
        registerCommand(id, handler) {
          assert.equal(id, 'aiSocialScientist.openWalkthrough');
          run = handler;
        },
        async executeCommand(command, category, toSide) {
          assert.equal(command, 'workbench.action.openWalkthrough');
          assert.equal(category, target);
          assert.equal(toSide, false);
          opened.push(ready ? category : 'built-in');
          await Promise.resolve();
          ready = true;
        },
      },
    };
    const api = {};
    vm.runInNewContext(ts.transpileModule(source('quickStart'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText, { exports: api, require: () => vscode });
    api.registerQuickStart(extensionId);
    await run();
    assert.equal(opened.at(-1), target);
    opened.length = 0;
    await run();
    assert.deepEqual(opened, [target]);
  }
});

test('Quick Start links to guided setup and checks results before completing tasks', () => {
  const { steps } = require('../package.json').contributes.walkthroughs[0];
  const step = id => steps.find(entry => entry.id === id);
  for (const strings of [require('../package.nls.json'), require('../package.nls.zh-cn.json')]) {
    for (const id of ['configure', 'testModel', 'tools']) {
      assert.match(strings[step(id).description.slice(1, -1)], /\(command:aiSocialScientist\.openSetupWizard\)/);
    }
  }
  for (const id of ['testModel', 'initProject', 'backend']) {
    assert.ok(step(id).completionEvents.every(event => event.startsWith('onContext:')));
  }
});

test('both Quick Start translations use packaged steps and registered commands', () => {
  const { walkthroughs } = require('../package.json').contributes;
  const actions = new Set(commands.map(entry => entry.command));
  const root = path.resolve(__dirname, '..');
  assert.equal(walkthroughs.length, 1);
  for (const lang of ['en', 'zh-CN']) {
    const strings = require(lang === 'en' ? '../package.nls.json' : '../package.nls.zh-cn.json');
    for (const step of walkthroughs[0].steps) {
      const media = strings[step.media.markdown.slice(1, -1)];
      assert.ok(media.startsWith('resources/walkthrough/' + lang + '/'));
      const body = fs.readFileSync(path.join(root, media), 'utf8');
      const description = strings[step.description.slice(1, -1)];
      assert.ok(description && body.trim());
      for (const [, command] of (body + description).matchAll(/\(command:(aiSocialScientist\.[\w.]+)\)/g)) {
        assert.ok(actions.has(command), command);
      }
    }
  }
});
