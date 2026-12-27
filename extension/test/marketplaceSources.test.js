const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { installSkillDirectory } = require('../out/skillMarketplace/install');
const { parseFrontmatter, normalizeSkillSources } = require('../out/skillMarketplace/utils');

test('skill sources respect explicit opt-out, nested paths and multiline catalog descriptions', () => {
  assert.deepEqual(normalizeSkillSources([]), []);
  const [repo] = normalizeSkillSources([{ owner: 'openai', repo: 'skills', path: '/skills/.curated/' }]);
  assert.equal(repo.skillsPath, 'skills/.curated');
  const info = parseFrontmatter('---\nname: sample\ndescription: >-\n  Inspect results\n  and review.\nmetadata:\n  name: nested\n---\n');
  assert.deepEqual(info, { name: 'sample', description: 'Inspect results and review.' });
});

test('marketplace replacement preserves the installed copy on invalid input or a failed swap', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-source-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'source');
  const target = path.join(dir, 'target');
  const doc = path.join(target, 'SKILL.md');
  fs.mkdirSync(target);
  fs.writeFileSync(doc, 'old');
  fs.mkdirSync(source);
  assert.throws(() => installSkillDirectory(source, target));
  assert.equal(fs.readFileSync(doc, 'utf8'), 'old');
  fs.writeFileSync(path.join(source, 'SKILL.md'), 'new');
  fs.mkdirSync(path.join(source, '.git'));
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(from) === 'next') throw new Error('Swap failed');
    rename(from, to);
  });
  assert.throws(() => installSkillDirectory(source, target), /Swap failed/);
  mock.mock.restore();
  assert.equal(fs.readFileSync(doc, 'utf8'), 'old');
  installSkillDirectory(source, target);
  assert.equal(fs.readFileSync(doc, 'utf8'), 'new');
  assert.deepEqual(fs.readdirSync(target), ['SKILL.md']);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['source', 'target']);
});
