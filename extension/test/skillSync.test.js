const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const load = vm.compileFunction(fs.readFileSync(require.resolve('../out/bundledSkillManager'), 'utf8'), ['exports', 'require']);

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'as-skill-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const workspace = path.join(home, 'workspace');
  const root = path.join(home, 'extension');
  fs.mkdirSync(workspace);
  const modules = { fs, path, os: { homedir: () => home }, './i18n': { localize: key => key } };
  const exports = {};
  load(exports, id => modules[id] ?? {});
  const manager = new exports.BundledSkillManager({ extensionPath: root }, { appendLine() {}, show() {} });
  const skills = path.join(root, 'skills');
  const demo = path.join(skills, 'agentsociety-demo');
  fs.mkdirSync(path.join(demo, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(demo, 'SKILL.md'), '---\nname: demo\n---\nv1\n');
  fs.writeFileSync(path.join(demo, 'scripts', 'run.py'), 'print("ok")\n');
  return { manager, home, workspace };
}

test('a bundled skill round-trips through snapshots and rejects path-like tags', t => {
  const { manager, workspace } = setup(t);
  manager.syncBundledSkill(workspace, 'agentsociety-demo');
  const created = manager.createSnapshot(workspace, 'agentsociety-demo', 'stable');
  assert.equal(created.success, true, created.message);
  assert.equal(manager.countSnapshots('agentsociety-demo'), 1);

  const live = path.join(workspace, '.claude', 'skills', 'agentsociety-demo', 'SKILL.md');
  fs.writeFileSync(live, 'modified\n');
  const restored = manager.restoreSnapshot(workspace, 'agentsociety-demo', 'stable');
  assert.equal(restored.success, true, restored.message);
  assert.match(fs.readFileSync(live, 'utf-8'), /v1/);
  const result = manager.restoreSnapshot(workspace, 'agentsociety-demo', '../escape');
  assert.equal(result.success, false);
});

test('failed installation restores the workspace skill', (t) => {
  const { manager, workspace } = setup(t);
  manager.syncBundledSkill(workspace, 'agentsociety-demo');
  const live = path.join(workspace, '.claude', 'skills', 'agentsociety-demo');
  fs.writeFileSync(path.join(live, 'SKILL.md'), 'workspace copy');
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(from) === 'incoming' && to === live) throw new Error('install failed');
    return rename(from, to);
  });
  const result = manager.syncBundledSkill(workspace, 'agentsociety-demo');
  assert.match(result.errors[0].message, /install failed/);
  assert.equal(fs.readFileSync(path.join(live, 'SKILL.md'), 'utf8'), 'workspace copy');
});

test('bulk migration keeps the active user snapshot on the first sync', (t) => {
  const { manager, workspace, home } = setup(t);
  const name = 'agentsociety-demo';
  const snapshot = path.join(home, '.agentsociety', 'skill-versions', name, 'custom');
  fs.mkdirSync(snapshot, { recursive: true });
  fs.writeFileSync(path.join(snapshot, 'SKILL.md'), 'selected snapshot');
  const live = path.join(workspace, '.claude', 'skills', name);
  fs.mkdirSync(path.dirname(live), { recursive: true });
  fs.symlinkSync(snapshot, live, 'dir');
  assert.equal(manager.syncBundledSkills(workspace).errors.length, 0);
  assert.equal(fs.lstatSync(live).isDirectory(), true);
  assert.equal(fs.readFileSync(path.join(live, 'SKILL.md'), 'utf8'), 'selected snapshot');
  assert.equal(manager.syncBundledSkill(workspace, name).errors.length, 0);
  assert.match(fs.readFileSync(path.join(live, 'SKILL.md'), 'utf8'), /v1/);
  assert.equal(fs.readFileSync(path.join(snapshot, 'SKILL.md'), 'utf8'), 'selected snapshot');
});
