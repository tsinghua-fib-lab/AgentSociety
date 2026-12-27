const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/workspaceManager.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exportsObject = {};
vm.runInNewContext(compiled, {
  exports: exportsObject, process,
  require: (name) => {
    if (['fs', 'path'].includes(name)) return require(name);
    if (name === './runtimeConfig') return { hasConfiguredLlmApiKey: () => true };
    if (name === './envManager') return { EnvManager: class { readEnv() { return {}; } } };
    return {};
  },
});

function managerFor(root) {
  const manager = Object.create(exportsObject.WorkspaceManager.prototype);
  manager.getWorkspacePath = () => root;
  manager.log = () => {};
  manager.ensureWorkspaceGitRepository = () => ({ initialized: false });
  manager.autoCommit = () => {};
  manager.syncClaudeCodeResources = () => ({ success: true, created: [] });
  manager.copyOfficialOfficeSkills = async () => ({ success: true, downloaded: [] });
  manager.seedClaudePluginMarketplaces = () => ({ success: true, written: false });
  manager.initCustomModules = () => assert.fail('must not regenerate existing custom modules');
  fs.writeFileSync(path.join(root, '.env'), '');
  return manager;
}

test('initialization repairs a skills-only custom directory and remains idempotent', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'as2-init-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'custom/skills/my-skill'), { recursive: true });
  const skill = path.join(root, 'custom/skills/my-skill/SKILL.md');
  fs.writeFileSync(skill, 'user-authored skill');
  const manager = managerFor(root);
  const result = await manager.init({ topic: 'Test topic' });
  assert.equal(result.success, true, result.message);
  for (const relative of ['custom/agents', 'custom/envs']) {
    assert.equal(fs.statSync(path.join(root, relative)).isDirectory(), true);
    assert.ok(result.filesCreated.includes(`${relative}/`));
  }
  const agent = path.join(root, 'custom/agents/my_agent.py');
  fs.writeFileSync(agent, '# user code');
  const second = await manager.init({ topic: 'Another topic' });
  assert.equal(second.success, true, second.message);
  assert.equal(second.filesCreated.some(file => file.startsWith('custom/')), false);
  assert.equal(fs.readFileSync(skill, 'utf8'), 'user-authored skill');
  assert.equal(fs.readFileSync(agent, 'utf8'), '# user code');
  assert.match(fs.readFileSync(path.join(root, 'TOPIC.md'), 'utf8'), /Test topic/);
});

test('initialization reports a conflicting file without replacing it', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'as2-init-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'custom'));
  const conflict = path.join(root, 'custom/agents');
  fs.writeFileSync(conflict, 'keep this file');
  const result = await managerFor(root).init({ topic: 'Test' });
  assert.equal(result.success, false);
  assert.match(result.message, /custom\/agents must be a directory/);
  assert.equal(fs.readFileSync(conflict, 'utf8'), 'keep this file');
});

test('paper-toolkit marketplace is pinned to v0.1.2', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'as2-marketplace-test-'));
  try {
    const manager = Object.create(exportsObject.WorkspaceManager.prototype);
    manager.getWorkspacePath = () => root;
    manager.log = () => {};
    const result = manager.seedClaudePluginMarketplaces(root);
    assert.equal(result.success, true, result.message);

    const settings = JSON.parse(
      fs.readFileSync(path.join(root, '.claude', 'settings.json'), 'utf-8'),
    );
    assert.deepEqual(settings.extraKnownMarketplaces['paper-toolkit'].source, {
      source: 'github',
      repo: 'Yokumii/paper-toolkit',
      ref: 'v0.1.2',
    });
    assert.equal(settings.enabledPlugins['paper-toolkit@paper-toolkit'], true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('bundled EasyPaper appears in the plugin catalog and repair keeps workspace additions', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'as2-easypaper-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manager = Object.create(exportsObject.WorkspaceManager.prototype);
  manager.pluginsSourcePath = path.resolve(__dirname, '../plugins');
  manager.log = () => {};
  const source = path.join(manager.pluginsSourcePath, 'easypaper');
  const manifest = JSON.parse(fs.readFileSync(path.join(source, '.claude-plugin/plugin.json'), 'utf8'));
  assert.equal(manifest.name, 'easypaper');
  assert.ok(manifest.description);
  manager.installBundledPlugins(root);
  const skills = path.join(root, '.claude/skills');
  const commands = path.join(root, '.claude/commands');
  for (const skill of fs.readdirSync(path.join(source, 'skills'))) {
    assert.ok(fs.statSync(path.join(skills, skill, 'SKILL.md')).isFile());
  }
  assert.deepEqual(fs.readdirSync(commands).sort(), fs.readdirSync(path.join(source, 'commands')).sort());
  const local = path.join(skills, 'easypaper-setup-environment/local-notes.md');
  fs.writeFileSync(local, 'Keep my notes');
  manager.installBundledPlugins(root);
  assert.equal(fs.readFileSync(local, 'utf8'), 'Keep my notes');
});

test('initialization keeps project Claude settings and custom Codex skills links', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'as2-existing-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manager = Object.create(exportsObject.WorkspaceManager.prototype);
  manager.log = () => {};
  const file = path.join(root, '.claude', 'settings.json');
  const link = path.join(root, '.codex', 'skills');
  fs.mkdirSync(path.dirname(file));
  fs.mkdirSync(path.dirname(link));
  fs.mkdirSync(path.join(root, 'my-skills'));
  fs.symlinkSync('../my-skills', link, 'dir');
  const local = '{"enabledPlugins":{"paper-toolkit@paper-toolkit":false}}\n';
  fs.writeFileSync(file, local);
  assert.equal(manager.seedClaudePluginMarketplaces(root).written, false);
  assert.equal(fs.readFileSync(file, 'utf8'), local);
  manager.ensureCodexSkillsLink(root, path.dirname(file));
  assert.equal(fs.readlinkSync(link), '../my-skills');
});
