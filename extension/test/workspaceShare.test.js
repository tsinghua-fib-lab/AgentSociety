const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  buildExportManifest,
  canonicalizeContentHash,
  parseExportManifest,
  planImportTarget,
  shouldExcludeWorkspacePath,
  shouldSkipImportPath,
  validateExportSelection,
} = require('../out/services/workspaceExportManifest');
const {
  collectContentDigests,
  runPythonArchiveCommand,
} = require('../out/services/workspaceArchiveIo');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-share-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sampleManifest() {
  return buildExportManifest({
    workspaceName: 'demo',
    extensionVersion: '1.6.7',
    roots: [{
      archivePath: 'TOPIC.md',
      kind: 'file',
      tier: 'core',
      bytes: 12,
      fileCount: 1,
    }],
    contentHash: 'a'.repeat(64),
    notice: {
      title: 't',
      copyright: 'c',
      redistribution: 'r',
      secrets: 's',
      importer: 'i',
    },
  });
}

test('import accepts current share packages and rejects unsafe ones', () => {
  const manifest = sampleManifest();
  assert.equal(parseExportManifest(manifest).ok, true);
  assert.deepEqual(parseExportManifest({ ...manifest, formatVersion: 1 }), {
    ok: false,
    error: 'unsupported_version',
  });
  assert.equal(parseExportManifest({ ...manifest, workspaceName: '../evil' }).ok, false);
  assert.equal(parseExportManifest({
    ...manifest,
    roots: [{ ...manifest.roots[0], bytes: -1 }],
  }).ok, false);
  assert.equal(parseExportManifest({
    ...manifest,
    roots: [manifest.roots[0], { ...manifest.roots[0] }],
  }).ok, false);
});

test('import skips secrets and export sidecars regardless of manifest claims', () => {
  assert.equal(shouldSkipImportPath('../outside.txt'), true);
  assert.equal(shouldSkipImportPath('/absolute.txt'), true);
  assert.equal(shouldSkipImportPath('.env'), true);
  assert.equal(shouldSkipImportPath('.env.local'), true);
  assert.equal(shouldSkipImportPath('hypothesis_1/.env'), true);
  assert.equal(shouldSkipImportPath('custom/auth.json'), true);
  assert.equal(shouldSkipImportPath('agentsociety_data/cache.db'), true);
  assert.equal(shouldSkipImportPath('.git/config'), true);
  assert.equal(shouldSkipImportPath('_agentsociety/export-manifest.json'), true);
  assert.equal(shouldSkipImportPath('_agentsociety/SHARE.md'), true);
  assert.equal(shouldSkipImportPath('TOPIC.md'), false);
  assert.equal(shouldSkipImportPath('custom/skills/demo/SKILL.md'), false);
  assert.equal(shouldSkipImportPath('papers/note.md'), false);
  assert.equal(shouldSkipImportPath('.claude/skills/demo/SKILL.md'), false);
});

test('export excludes secrets and local IDE state', () => {
  assert.equal(shouldExcludeWorkspacePath('nested/.env.production'), true);
  assert.equal(shouldExcludeWorkspacePath('paper/easypaper_config.yaml'), true);
  assert.equal(shouldExcludeWorkspacePath('.cursor/settings.json'), true);
  assert.equal(shouldExcludeWorkspacePath('.vscode/launch.json'), true);
  assert.equal(shouldExcludeWorkspacePath('.netrc'), true);
  assert.equal(shouldExcludeWorkspacePath('keys/server.pem'), true);
  assert.equal(shouldExcludeWorkspacePath('ssh/id_ed25519'), true);
  assert.equal(shouldExcludeWorkspacePath('custom/skills/demo/SKILL.md'), false);
});

test('inspect reads the export manifest without extracting', async t => {
  const root = tempDir(t);
  const zipPath = path.join(root, 'share.zip');
  const manifest = {
    formatVersion: 2,
    exportKind: 'agentsociety-workspace',
    generator: 'ai-social-scientist',
    exportedAt: '2026-11-21T00:00:00.000Z',
    workspaceName: 'demo',
    extensionVersion: 'test',
    roots: [{ archivePath: 'TOPIC.md', kind: 'file', tier: 'core', bytes: 1, fileCount: 1 }],
    excluded: [],
    secretsOmitted: true,
    contentHash: 'a'.repeat(64),
    notice: { title: 't', copyright: 'c', redistribution: 'r', secrets: 's', importer: 'i' },
  };
  const created = spawnSync(
    process.platform === 'win32' ? 'python' : 'python3',
    [
      '-c',
      'import json, sys, zipfile; zipfile.ZipFile(sys.argv[1], "w").writestr("_agentsociety/export-manifest.json", sys.argv[2])',
      zipPath,
      JSON.stringify(manifest),
    ],
    { encoding: 'utf-8' },
  );
  assert.equal(created.status, 0, created.stderr);
  const result = await runPythonArchiveCommand(
    process.platform === 'win32' ? 'python' : 'python3',
    'inspect',
    zipPath,
    '',
  );
  assert.equal(result.manifest.workspaceName, 'demo');
  assert.equal(fs.existsSync(path.join(root, 'extracted')), false);
});

test('content hash is stable and changes with file contents', t => {
  const root = tempDir(t);
  fs.mkdirSync(path.join(root, 'nested'));
  fs.writeFileSync(path.join(root, 'TOPIC.md'), 'topic');
  fs.writeFileSync(path.join(root, 'nested', 'data.txt'), 'first');
  const first = canonicalizeContentHash(collectContentDigests(root));
  const second = canonicalizeContentHash(collectContentDigests(root));
  assert.equal(first, second);

  fs.writeFileSync(path.join(root, 'nested', 'data.txt'), 'second');
  assert.notEqual(canonicalizeContentHash(collectContentDigests(root)), first);
});

test('export warns when existing research roots were not selected', () => {
  const validation = validateExportSelection({
    selectedRoots: [{
      archivePath: 'datasets',
      kind: 'directory',
      tier: 'core',
      bytes: 1,
      fileCount: 1,
    }],
  });
  assert.ok(validation.issues.some((issue) => issue.code === 'no_core_research'));
});

test('export copies internal symlinks once and excludes broken, cyclic and external paths', t => {
  const file = require.resolve('../out/services/workspaceExportManager');
  const modules = {
    fs, path, os,
    './workspaceExportManifest': require('../out/services/workspaceExportManifest'),
  };
  const exports = {};
  require('node:vm').compileFunction(fs.readFileSync(file, 'utf8'), ['exports', 'require'])(
    exports, id => modules[id] ?? {}
  );
  const manager = Object.create(exports.WorkspaceExportManager.prototype);
  manager.log = () => {};
  const root = tempDir(t);
  const workspace = path.join(root, 'workspace');
  const papers = path.join(workspace, 'papers');
  const link = path.join(workspace, 'papers-link');
  const target = path.join(root, 'export');
  fs.mkdirSync(papers, { recursive: true });
  fs.writeFileSync(path.join(papers, 'a.md'), 'paper');
  fs.writeFileSync(path.join(root, 'private'), 'secret');
  fs.symlinkSync(papers, link, 'dir');
  fs.symlinkSync(workspace, path.join(papers, 'cycle'), 'dir');
  fs.symlinkSync(path.join(root, 'private'), path.join(papers, 'outside'));
  fs.symlinkSync('missing', path.join(papers, 'broken'));

  const summary = { exportedRoots: ['papers-link'], copiedFiles: 0 };
  manager.copyEntry(link, target, 'papers-link', workspace, summary, new Set());
  assert.equal(summary.copiedFiles, 1);
  assert.deepEqual(fs.readdirSync(target), ['a.md']);
  assert.equal(fs.readFileSync(path.join(target, 'a.md'), 'utf8'), 'paper');
  assert.equal(manager.getDirectorySize(link, 'papers-link', workspace), 5);
  assert.equal(manager.countExportableFiles(link, 'papers-link', workspace), 1);
});

test('import always plans a new named project directory', t => {
  const parent = tempDir(t);
  assert.deepEqual(planImportTarget(parent, 'demo-project'), {
    ok: true,
    targetPath: path.join(parent, 'demo-project'),
  });
  fs.mkdirSync(path.join(parent, 'existing'));
  assert.deepEqual(planImportTarget(parent, 'existing'), {
    ok: false,
    error: 'target_exists',
  });
  assert.deepEqual(planImportTarget(parent, '../escape'), {
    ok: false,
    error: 'invalid_name',
  });
});

test('extract refuses archives that write outside the destination', async t => {
  const root = tempDir(t);
  const zipPath = path.join(root, 'evil.zip');
  const extracted = path.join(root, 'extracted');
  fs.mkdirSync(extracted, { recursive: true });
  const created = spawnSync(
    process.platform === 'win32' ? 'python' : 'python3',
    ['-c', 'import zipfile, sys; zipfile.ZipFile(sys.argv[1], "w").writestr("../evil.txt", "pwned")', zipPath],
    { encoding: 'utf-8' },
  );
  assert.equal(created.status, 0, created.stderr);
  await assert.rejects(
    () => runPythonArchiveCommand(
      process.platform === 'win32' ? 'python' : 'python3',
      'extract',
      zipPath,
      extracted,
    ),
    /unsafe archive path/,
  );
  assert.equal(fs.existsSync(path.join(root, 'evil.txt')), false);
});

test('extract accepts legitimate highly compressible research logs', async t => {
  const root = tempDir(t);
  const zipPath = path.join(root, 'logs.zip');
  const extracted = path.join(root, 'extracted');
  const created = spawnSync(
    process.platform === 'win32' ? 'python' : 'python3',
    [
      '-c',
      'import zipfile, sys; zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED).writestr("events.jsonl", b"0" * 1024 * 1024)',
      zipPath,
    ],
    { encoding: 'utf-8' },
  );
  assert.equal(created.status, 0, created.stderr);
  await runPythonArchiveCommand(
    process.platform === 'win32' ? 'python' : 'python3',
    'extract',
    zipPath,
    extracted,
  );
  assert.equal(fs.statSync(path.join(extracted, 'events.jsonl')).size, 1024 * 1024);
});
