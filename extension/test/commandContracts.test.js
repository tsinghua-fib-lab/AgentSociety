const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const extensionRoot = path.resolve(__dirname, '..');
const sourceRoot = path.join(extensionRoot, 'src');

function sourceFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(target);
    }
    return /\.tsx?$/.test(entry.name) ? [target] : [];
  });
}

function parseSource(file) {
  return ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function stringCommandProperty(object) {
  if (!ts.isObjectLiteralExpression(object)) {
    return null;
  }
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) {
      continue;
    }
    const name = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)
      ? property.name.text
      : '';
    if (name === 'command' && ts.isStringLiteral(property.initializer)) {
      return property.initializer.text;
    }
  }
  return null;
}

function collectContracts() {
  const registrations = new Map();
  const translations = {};
  const translationCalls = [];
  const outboundWebviewCommands = new Set();
  const handledHostCommands = new Set();
  const referencedExtensionCommands = new Set();

  for (const file of sourceFiles(sourceRoot)) {
    const source = parseSource(file);
    const isWebview = file.includes(`${path.sep}webview${path.sep}`);
    const visit = (node) => {
      if (file === path.join(sourceRoot, 'i18n.ts') && ts.isVariableDeclaration(node)
        && node.name.getText() === 'translations') {
        for (const locale of node.initializer.properties) {
          translations[locale.name.text] = Object.fromEntries(
            locale.initializer.properties.map(entry => [entry.name.text, entry.initializer.text])
          );
        }
      }
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
        && node.expression.text === (isWebview ? 't' : 'localize')) {
        const [key, ...args] = node.arguments;
        if (key && ts.isStringLiteralLike(key)) {
          translationCalls.push({
            web: isWebview, key: key.text, file: path.relative(extensionRoot, file),
            argumentCount: args.some(ts.isSpreadElement) ? Infinity : args.length,
          });
        }
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        const firstArgument = node.arguments[0];
        if (method === 'registerCommand' && firstArgument && ts.isStringLiteral(firstArgument)) {
          const locations = registrations.get(firstArgument.text) ?? [];
          locations.push(`${path.relative(extensionRoot, file)}:${source.getLineAndCharacterOfPosition(node.pos).line + 1}`);
          registrations.set(firstArgument.text, locations);
        }
        if (
          method === 'executeCommand' &&
          firstArgument &&
          ts.isStringLiteral(firstArgument) &&
          /^(aiSocialScientist|agentsociety)\./.test(firstArgument.text)
        ) {
          referencedExtensionCommands.add(firstArgument.text);
        }
        if (isWebview && method === 'postMessage' && firstArgument) {
          const command = stringCommandProperty(firstArgument);
          if (command) {
            outboundWebviewCommands.add(command);
          }
        }
      }

      if (!isWebview && ts.isObjectLiteralExpression(node)) {
        const command = stringCommandProperty(node);
        if (command && /^(aiSocialScientist|agentsociety)\./.test(command)) {
          referencedExtensionCommands.add(command);
        }
      }

      if (!isWebview && ts.isCaseClause(node) && node.expression && ts.isStringLiteral(node.expression)) {
        handledHostCommands.add(node.expression.text);
      }
      if (
        !isWebview &&
        ts.isBinaryExpression(node) &&
        [ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken].includes(node.operatorToken.kind)
      ) {
        for (const [left, right] of [[node.left, node.right], [node.right, node.left]]) {
          if (
            ts.isStringLiteral(right) &&
            ts.isPropertyAccessExpression(left) &&
            left.name.text === 'command'
          ) {
            handledHostCommands.add(right.text);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return {
    translations,
    translationCalls,
    registrations,
    outboundWebviewCommands,
    handledHostCommands,
    referencedExtensionCommands,
  };
}

function collectManifestCommandReferences(value, references = new Set()) {
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectManifestCommandReferences(entry, references);
    }
    return references;
  }
  if (!value || typeof value !== 'object') {
    return references;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (
      key === 'command' &&
      typeof entry === 'string' &&
      /^(aiSocialScientist|agentsociety)\./.test(entry)
    ) {
      references.add(entry);
    }
    collectManifestCommandReferences(entry, references);
  }
  return references;
}

function loadModule(name, dependencies) {
  const outputText = fs.readFileSync(require.resolve('../out/' + name), 'utf8');
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, require: id => dependencies[id] || {}, process, clearTimeout,
  });
  return exports;
}

// All contract checks share a single parse of the extension and webview sources.
const contracts = collectContracts();

test('every contributed extension command has exactly one implementation', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8'));
  const declared = manifest.contributes.commands.map((entry) => entry.command);
  assert.equal(new Set(declared).size, declared.length, 'package.json contains duplicate command ids');

  const { registrations } = contracts;
  const missing = declared.filter((command) => !registrations.has(command));
  const duplicates = declared.filter((command) => (registrations.get(command)?.length ?? 0) !== 1);
  assert.deepEqual(missing, []);
  assert.deepEqual(
    duplicates.map((command) => [command, registrations.get(command)]),
    [],
  );
});

test('every static webview action has an extension-host handler', () => {
  const { outboundWebviewCommands, handledHostCommands } = contracts;
  const missing = [...outboundWebviewCommands]
    .filter((command) => !handledHostCommands.has(command))
    .sort();
  assert.deepEqual(missing, []);
});

test('every menu, walkthrough, and source command reference resolves', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8'));
  const declared = new Set(manifest.contributes.commands.map((entry) => entry.command));
  const manifestReferences = collectManifestCommandReferences(manifest.contributes);
  const { registrations, referencedExtensionCommands } = contracts;

  const menus = manifest.contributes.menus;
  for (const entries of Object.values(menus)) {
    const placements = entries.map(entry => JSON.stringify([entry.command, entry.when]));
    assert.equal(new Set(placements).size, placements.length, 'duplicate menu entry for the same context');
  }
  assert.deepEqual(
    [...manifestReferences].filter((command) => !declared.has(command)).sort(),
    [],
    'manifest UI references an undeclared extension command',
  );
  assert.deepEqual(
    [...referencedExtensionCommands].filter((command) => !registrations.has(command)).sort(),
    [],
    'extension source invokes an unregistered extension command',
  );
});

// Each fixture shares one VS Code host and one ProjectItem class across the tree modules.
function loadProjectTree(mocks) {
  const cache = new Map();
  function load(name) {
    if (cache.has(name)) return cache.get(name);
    const exports = {};
    cache.set(name, exports);
    const filename = require.resolve('../out/' + name);
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, process, clearTimeout, setTimeout,
      require(id) {
        if (!id.startsWith('.')) return mocks[id] ?? require(id);
        const target = path.posix.join(path.posix.dirname(name), id);
        if (target.startsWith('projectTree/')) return load(target);
        return mocks['./' + target] ?? require('../out/' + target);
      },
    }, { filename });
    return exports;
  }
  return load('projectStructureProvider');
}

function projectTreeFixture(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'as2-tree-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = { workspaceFolders: [], onDidChangeWorkspaceFolders: () => ({ dispose() {} }) };
  const vscode = {
    workspace, TreeItem: class {}, ThemeIcon: class {}, ThemeColor: class {},
    TreeItemCollapsibleState: { None: 0, Collapsed: 1 }, Uri: { file: fsPath => ({ fsPath }) },
    EventEmitter: class { fire() {} dispose() {} },
  };
  const dependencies = {
    fs, path, vscode,
    './replicationTree': loadModule('replicationTree', { fs, path, crypto: require('node:crypto') }),
    './envManager': { EnvManager: class { readEnv() { return {}; } } },
    './runtimeConfig': { hasConfiguredLlmApiKey: () => true },
    './services/literatureIndex': require('../out/services/literatureIndex'),
    './workspaceManager': { WorkspaceManager: class { dispose() {} } },
    './shared/outputChannels': { getMainOutputChannel: () => ({ appendLine() {} }) },
    './i18n': { localize: (key, ...args) => [key, ...args].join(' '), isExtensionZh: () => false },
  };
  const { ProjectStructureProvider } = loadProjectTree(dependencies);
  const tree = new ProjectStructureProvider({ subscriptions: [] }, {});
  t.after(() => tree.dispose());
  workspace.workspaceFolders = [{ uri: { fsPath: root } }];
  return { root, tree };
}

const { menus } = require('../package.json').contributes;
// Match only the single viewItem regex used by these actions. VS Code handles trust and view scope.
function matches(name, item) {
  const itemMenu = menus['view/item/context'].find(m => m.command.endsWith('.' + name));
  const pattern = itemMenu.when.match(/viewItem =~ \/([^/]+)\/$/);
  assert.ok(pattern, name);
  return new RegExp(pattern[1]).test(item.contextValue);
}

test('index repair retains source access and protects catalogue files from accidental deletion', async t => {
  const { root, tree } = projectTreeFixture(t);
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
});

test('the experiment tree separates single runs and opens the accepted repetition', async t => {
  const { root, tree } = projectTreeFixture(t);
  const experiment = path.join(root, 'hypothesis_1', 'experiment_2');
  const element = { type: 'experiment', directoryPath: experiment, hypothesisId: '1', experimentId: '2' };
  const batch = path.join(experiment, 'batches', 'pilot');
  const save = (directory, name, data) => {
    fs.mkdirSync(directory, { recursive: true });
    const contents = JSON.stringify(data);
    fs.writeFileSync(path.join(directory, name), contents);
    return require('node:crypto').createHash('sha256').update(contents).digest('hex');
  };
  const inputs = {
    config: { file: 'config.json', sha256: save(batch, 'config.json', { agents: [] }) },
    steps: { file: 'steps.yaml', sha256: save(batch, 'steps.yaml', { steps: [] }) },
  };
  const temperatures = { default: 0, coder: 0.7 };
  const planHash = save(batch, 'plan.json', { schema_version: 1, seeds: [0, 1], inputs, temperatures });
  fs.writeFileSync(path.join(batch, 'plan.sha256'), planHash);
  const slot = path.join(batch, 'runs', '0');
  const accepted = path.join(slot, 'attempt-2');
  const firstAttempt = path.join(slot, 'attempt-1');
  save(firstAttempt, 'pid.json', { status: 'failed' });
  save(firstAttempt, 'exit.json', { returncode: 1 });
  save(path.join(slot, 'attempt-3'), 'exit.json', { returncode: 1 });
  save(accepted, 'pid.json', { status: 'completed' });
  const manifestHash = save(accepted, 'run_manifest.json', {
    schema_version: 1, seed: 0, seed_applied: true, runtime: { PYTHONHASHSEED: '0' }, llm: { temperatures }, ...inputs,
  });
  save(slot, 'completed.json', { attempt: 'attempt-2', manifest_sha256: manifestHash });
  save(path.join(accepted, 'replay'), '_schema.json', {});
  fs.symlinkSync(batch, path.join(experiment, 'batches', 'alias'), 'dir');
  const singleRun = path.join(experiment, 'run');
  fs.mkdirSync(path.join(singleRun, 'artifacts'), { recursive: true });
  assert.deepEqual(Array.from(await tree.getChildren(element), item => item.directoryPath), [batch]);

  save(singleRun, 'pid.json', { status: 'completed' });
  fs.writeFileSync(path.join(singleRun, 'stdout.log'), 'finished');
  tree.refreshNow();
  const [single, group] = await tree.getChildren(element);
  assert.deepEqual([single.directoryPath, group.directoryPath], [singleRun, batch]);
  const [completed, pending] = await tree.getChildren(group);
  assert.equal(pending.seedResult.state, 'pending');
  assert.equal(completed.runStatusPath, path.join(accepted, 'pid.json'));
  const children = await tree.getChildren(completed);
  const replay = children.find(item => item.command?.command === 'aiSocialScientist.openReplay');
  assert.deepEqual(JSON.parse(JSON.stringify(replay.command.arguments[0])), {
    hypothesisId: '1', experimentId: '2', filePath: path.join(accepted, 'replay'),
    repetition: { batch: 'pilot', seed: 0, attempt: 2 },
  });

  save(accepted, 'run_manifest.resume.json', { llm: { temperatures: { default: 1, coder: 0.7 } } });
  tree.refreshNow();
  assert.equal((await tree.getChildren(group))[0].seedResult.state, 'unknown');
  fs.unlinkSync(path.join(accepted, 'run_manifest.resume.json'));
  save(slot, 'completed.json', { attempt: '../../other', manifest_sha256: manifestHash });
  tree.refreshNow();
  assert.equal((await tree.getChildren(group))[0].seedResult.state, 'unknown');
  save(batch, inputs.config.file, {});
  tree.refreshNow();
  const [, invalid] = await tree.getChildren(element);
  assert.match(invalid.description, /invalidPlan/);
});

test('batch commands use the workspace interpreter and only launch valid registered runs', async t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'as2-run-menu-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const put = (file, content = '') => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const launcher = path.join(root, '.agentsociety/bin/ags.py');
  const skill = path.join(root, '.claude/skills/agentsociety-run-experiment/scripts/run.py');
  const directory = path.join(root, 'hypothesis_1/experiment_2');
  const config = path.join(directory, 'init/init_config.json');
  const steps = path.join(directory, 'init/steps.yaml');
  [launcher, skill, config, steps].forEach(file => put(file));
  const folder = { uri: { fsPath: root } };
  const workspace = { workspaceFolders: [folder], isTrusted: true };
  const context = { extensionPath: '/extension', subscriptions: [] };
  const commands = {}, inputs = [], tasks = [], plans = [], errors = [];
  let action = 0;
  const vscode = {
    workspace,
    commands: { registerCommand: (id, fn) => { commands[id] = fn; return {}; } },
    window: {
      showInputBox: async () => inputs.shift(),
      showQuickPick: async options => options[action],
      showInformationMessage() {},
      showErrorMessage: msg => errors.push(msg),
    },
    ProcessExecution: class {
      constructor(exe, args, options) { Object.assign(this, { exe, args: Array.from(args), options }); }
    },
    Task: class {
      constructor(definition, scope, name, source, execution) { Object.assign(this, { definition, scope, name, source, execution }); }
    },
    tasks: { executeTask: async task => { tasks.push(task); } },
  };
  const localize = (key, ...args) => [key, ...args].join(' ');
  let failPlan = false;
  const dependencies = {
    fs, path, vscode, util: require('node:util'), './i18n': { localize },
    './replicationTree': loadModule('replicationTree', { fs, path, crypto: require('node:crypto') }),
    './envManager': { EnvManager: class { readEnv() { return { pythonPath: '/env/bin/python' }; } } },
    './services/agentsocietyPythonResolver': { resolveAgentsocietyPython: options => options.configuredPath },
    child_process: { execFile: (exe, args, options, callback) => {
      plans.push({ exe, args: Array.from(args), options });
      if (failPlan) { callback(new Error('plan failed')); return; }
      const batch = args[args.indexOf('--batch') + 1];
      put(path.join(batch, 'plan.json'), JSON.stringify({ workspace: root }));
      put(path.join(batch, 'plan.sha256'));
      callback(null, '');
    } },
  };
  loadModule('replicationCommands', dependencies).registerReplicationCommands(context);
  const experiment = { type: 'experiment', directoryPath: directory };
  const create = () => commands['aiSocialScientist.experimentRepeat'](experiment);
  const run = batch => commands['aiSocialScientist.runReplicationBatch']({ type: 'replicationBatch', directoryPath: batch });

  // No command is built from shell source, including names with shell metacharacters.
  const name = 'storm $ (east)';
  const batch = path.join(directory, 'batches', name);
  inputs.push(name, '0', '3');
  await create();
  assert.deepEqual(errors, []);
  assert.equal(plans[0].exe, '/env/bin/python');
  assert.equal(plans[0].options.cwd, root);
  assert.deepEqual(plans[0].args, [launcher, 'run-experiment', 'plan-batch', '--batch', batch,
    '--init-config', config, '--steps', steps, '--seed', '0', '--repetitions', '3']);
  assert.equal(tasks.length, 0);
  await run(batch);
  assert.equal(tasks[0].execution.exe, '/env/bin/python');
  assert.equal(tasks[0].scope, folder);
  assert.equal(tasks[0].execution.options.cwd, root);
  assert.deepEqual(tasks[0].execution.args, [launcher, 'run-experiment', 'run-batch', '--batch', batch]);

  inputs.push('../outside', '2', '1');
  await create();
  assert.match(errors.pop(), /invalidName/);
  action = 1;
  failPlan = true;
  inputs.push('new batch', '0', '2');
  await create();
  assert.match(errors.pop(), /plan failed/);
  put(path.join(batch, 'plan.json'), JSON.stringify({ workspace: path.dirname(root) }));
  await run(batch);
  assert.match(errors.pop(), /movedPlan/);
  workspace.isTrusted = false;
  await run(batch);
  assert.match(errors.pop(), /untrusted/);
  assert.equal(tasks.length, 1);
});

test('opening chat and setting a default are independent actions', async () => {
  let selected = 'Codex';
  let preference = '';
  let workspaceOverride;
  const opened = [], updates = [], choices = [];
  const config = {
    get: () => workspaceOverride ?? preference,
    inspect: () => ({ workspaceValue: workspaceOverride }),
    update: (_key, value, scope) => {
      updates.push(scope);
      if (scope === 'workspace') { workspaceOverride = value; } else { preference = value; }
    },
  };
  const vscode = {
    workspace: { getConfiguration: () => config },
    ConfigurationTarget: { Global: 'global', Workspace: 'workspace' },
    extensions: { getExtension: id => id === 'openai.chatgpt'
      ? { packageJSON: { contributes: { commands: [{ command: 'chatgpt.openSidebar' }] } } }
      : undefined },

    commands: {
      getCommands: () => ['claude-vscode.editor.open'],
      executeCommand: command => opened.push(command),
    },
    window: {
      showQuickPick: items => {
        choices.push(Array.from(items, item => item.label));
        return items.find(item => item.label === selected);
      },
    },
  };
  const agentTools = require('../out/aiCli/agentTools');
  const { AIChatInvoker } = loadModule('aiChatInvoker', {
    vscode, './i18n': { localize: key => key }, './aiCli/agentTools': agentTools,
  });
  const chat = new AIChatInvoker({ get() {} });
  assert.equal(await chat.invokeChat(), true);
  assert.deepEqual(choices[0], ['Claude Code', 'Codex']);
  assert.deepEqual(updates, []);
  assert.deepEqual(opened, ['chatgpt.openSidebar']);
  selected = 'Claude Code';
  await chat.pickProvider();
  assert.deepEqual(updates, ['global']);
  assert.equal(opened.length, 1);
  await chat.invokeChat();
  assert.equal(choices.length, 2);
  assert.equal(opened.at(-1), 'claude-vscode.editor.open');
  workspaceOverride = 'claude-code';
  selected = 'Codex';
  await chat.pickProvider();
  assert.deepEqual(updates, ['global', 'workspace']);
  assert.equal(workspaceOverride, 'codex');
});

test('AI Chat uses enabled tools, prefers the editor and opens agy directly in a trusted workspace', async () => {
  let enabled = ['codex'];
  let preferred = 'claude-code';
  let installed = true;
  const commands = [], terminals = [], inspected = [];
  let toolsShown = 0;
  const workspace = {
    isTrusted: true, workspaceFolders: [{ uri: { fsPath: '/project with spaces' } }],
    getConfiguration: () => ({
      get: () => preferred, inspect: () => ({}), update: (_, value) => { preferred = value; },
    }),
  };
  const vscode = {
    workspace, ConfigurationTarget: { Global: 1 },
    extensions: { getExtension: () => undefined },
    commands: { getCommands: () => ['claude-vscode.editor.open', 'chatgpt.openSidebar'], executeCommand: id => commands.push(id) },
    window: {
      createTerminal: options => { terminals.push(options); return { show() {} }; },
      showQuickPick: items => items.find(item => item.label === 'Antigravity CLI'),
    },
  };
  const deps = { vscode, './aiCli/agentTools': require('../out/aiCli/agentTools') };
  const { AIChatInvoker } = loadModule('aiChatInvoker', {
    ...deps, './i18n': { localize: key => key },
    './services/agentTerminal': { agentExecutable: tool => { inspected.push(tool); return installed ? '/bin/' + deps['./aiCli/agentTools'].agents[tool].command : undefined; } },
    './services/agentLauncher': loadModule('services/agentLauncher', {
      vscode, '../aiCli/agentTools': deps['./aiCli/agentTools'], './agentTerminal': require('../out/services/agentTerminal'),
    }),
  });
  const chat = new AIChatInvoker({ get: () => enabled }, () => toolsShown++);
  assert.equal(await chat.invokeChat(), true);
  assert.deepEqual(commands, ['chatgpt.openSidebar']);
  assert.equal(await chat.invokeChat('antigravity'), false);
  assert.deepEqual(inspected, []);
  enabled = ['codex', 'antigravity'];
  await chat.pickProvider();
  assert.equal(preferred, 'antigravity');
  assert.equal(terminals.length, 0);
  assert.equal(await chat.invokeChat(), true);
  assert.equal(terminals[0].name, 'Antigravity CLI');
  assert.equal(terminals[0].shellPath, '/bin/agy');
  assert.equal(terminals[0].cwd, workspace.workspaceFolders[0].uri);
  assert.equal(terminals[0].env, undefined);
  assert.equal(terminals[0].shellArgs.length, 0);
  installed = false;
  assert.equal(await chat.invokeChat(), false);
  assert.deepEqual(commands, ['chatgpt.openSidebar']);
  assert.equal(await chat.invokeChat('antigravity'), false);
  workspace.isTrusted = false;
  installed = true;
  assert.equal(await chat.invokeChat('antigravity'), false);
  assert.equal(toolsShown, 4);
  assert.equal(terminals.length, 1);
  workspace.isTrusted = true;
  enabled = ['codex'];
  vscode.commands.getCommands = () => [];
  assert.equal(await chat.invokeChat(), true);
  assert.equal(terminals[1].shellPath, '/bin/codex');
});

function flattenMessages(messages, prefix = '') {
  return Object.fromEntries(Object.entries(messages).flatMap(([key, message]) =>
    typeof message === 'string' ? [[prefix + key, message]]
      : Object.entries(flattenMessages(message, prefix + key + '.'))
  ));
}

function assertLocalePair(zh, en, placeholders) {
  for (const key of new Set([...Object.keys(zh), ...Object.keys(en)])) {
    assert.ok(zh[key]?.trim(), 'Missing zh-CN translation: ' + key);
    assert.ok(en[key]?.trim(), 'Missing en-US translation: ' + key);
    const tokens = text => [...new Set(text.match(placeholders))].sort();
    assert.deepEqual(tokens(zh[key]), tokens(en[key]), 'Mismatched placeholders: ' + key);
  }
}

test('Chinese and English UI keys and placeholders agree, including locale-specific plurals', () => {
  const host = contracts.translations;
  assertLocalePair(host['zh-CN'], host['en-US'], /\{\d+\}/g);
  const zh = flattenMessages(require('../src/webview/i18n/locales/zh-CN.json'));
  const en = flattenMessages(require('../src/webview/i18n/locales/en-US.json'));
  // i18next chooses "_other" for every Chinese count, including one.
  for (const key of Object.keys(en).filter(key => key.endsWith('_one'))) {
    const other = key.replace(/_one$/, '_other');
    assert.ok(en[other], 'Missing plural: ' + other);
    zh[key] ??= zh[other];
  }
  assertLocalePair(zh, en, /\{\{[^}]+\}\}/g);
  for (const { web, key, argumentCount, file } of contracts.translationCalls) {
    const text = web ? en[key] ?? en[key + '_other'] : host['en-US'][key];
    assert.ok(text, file + ' references unknown translation ' + key);
    if (!web) {
      for (const [, index] of text.matchAll(/\{(\d+)\}/g)) {
        assert.ok(Number(index) < argumentCount, file + ' omits argument ' + index + ' for ' + key);
      }
    }
  }
});

test('manifest labels, settings and walkthrough command links resolve in both languages', () => {
  const zh = require('../package.nls.zh-cn.json');
  const en = require('../package.nls.json');
  const manifest = require('../package.json');
  const keys = new Set(Array.from(JSON.stringify(manifest).matchAll(/"%([^"%]+)%"/g), match => match[1]));
  assert.deepEqual(keys, new Set(Object.keys(en)));
  assertLocalePair(zh, en, /command:[\w.-]+/g);
  for (const setting of Object.values(manifest.contributes.configuration.properties)) {
    for (const label of [setting.description, setting.markdownDescription].filter(Boolean)) {
      assert.match(label, /^%[^%]+%$/);
    }
  }
});

test('snapshot commands follow the active language and validate tags before writing', async () => {
  const commands = new Map();
  let language = 'en-US';
  const prompts = [];
  const vscode = {
    Disposable: { from() {} },
    commands: { registerCommand: (id, handler) => commands.set(id, handler) },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: '/workspace' } }],
      getConfiguration: () => ({ get: () => language }),
    },
    window: {
      showWarningMessage: text => prompts.push(text),
      showInputBox: ({ prompt, validateInput }) => {
        prompts.push(prompt);
        assert.ok(validateInput('..'));
        assert.equal(validateInput('test-01'), null);
        return undefined;
      },
    },
  };
  const i18n = loadModule('i18n', { vscode });
  const bundled = loadModule('bundledSkillManager', { path, './i18n': i18n });
  const { registerSkillSnapshotCommands } = loadModule('skillSnapshotCommands', {
    vscode, './i18n': i18n, './bundledSkillManager': bundled,
  });
  registerSkillSnapshotCommands({ listManagedSkills: () => ['agentsociety-demo'], listSnapshots: () => [] });
  await commands.get('aiSocialScientist.snapshotCurrentSkill')('agentsociety-demo');
  language = 'zh-CN';
  await commands.get('aiSocialScientist.restoreSkillSnapshot')('agentsociety-demo');
  assert.match(prompts[0], /Name the snapshot/);
  assert.match(prompts[1], /agentsociety-demo.*暂无快照/);
});
