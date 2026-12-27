// Run with node --test test/webviewViews.browser.cjs after building webviews.
// Uses the frontend's Playwright installation. All host responses stay in memory.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { chromium } = createRequire(path.resolve(__dirname, '../../frontend/package.json'))('@playwright/test');

const dist = process.env.WEBVIEW_DIST || path.resolve(__dirname, '../out/webview');
const replayHost = fs.readFileSync(path.resolve(__dirname, '../src/replayWebviewProvider.ts'), 'utf8');
const replayCss = replayHost.match(/<style>([\s\S]*?)<\/style>/)[1];
let browser;

before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
    args: ['--enable-unsafe-swiftshader'],
  });
});
after(async () => browser?.close());

async function openView(t, name, { immediateStart = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 360, height: 760 } });
  const errors = [];
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (/Link error|Compilation error/.test(message.text())) errors.push(message.text());
  });
  await page.route('**/*', route => route.abort());
  await page.setContent(`<!doctype html><html lang="en"><head>
    <style>${name === 'replay' ? replayCss : ''}</style></head>
    <body class="vscode-light"><div id="root"></div></body></html>`);
  await page.evaluate(immediateStart => {
    window.__AS_LANG__ = 'en-US';
    window.requests = [];
    window.acquireVsCodeApi = () => ({
      getState: () => undefined,
      setState: () => {},
      postMessage(message) {
        window.requests.push(message);
        const send = data => window.postMessage(data, '*');
        if (immediateStart && message.command === 'startSavedBackend') {
          send({ command: 'startBackendResult', success: true });
        }
        if (message.command === 'ready') send({ type: 'init', data: { experimentId: '1' } });
        if (message.command === 'fetchAgentProfiles') {
          send({ type: 'agentProfiles', data: [{ id: 7, name: 'Alice', profile: { occupation: 'Researcher' } }] });
        }
        if (message.command === 'fetchTimeline') {
          send({ type: 'timeline', data: [2, 5].map(step => ({ step, t: '2026-01-01T00:00:00Z' })) });
        }
        if (message.type === 'getSkillSources') {
          send({ type: 'skillSourcesLoaded', payload: { target: message.payload, defaults: [], sources: [] } });
        }
        if (message.type === 'saveSkillSources') send({ type: 'skillSourcesSaved', payload: message.payload });
        if (message.type === 'listAgentSkills') {
          send({ type: 'agentSkillsLoaded', payload: ['survey', 'interview'].map(name => ({
            name, path: '/example/' + name, description: '', source: 'built-in',
          })) });
        }
      },
    });
  }, immediateStart);
  await page.addScriptTag({ path: path.join(dist, name + '.js') });
  return page;
}

test('replay renders WebGL, seeks by marker, and preserves the marker after refresh', async t => {
  const page = await openView(t, 'replay');
  const slider = page.getByRole('slider', { name: 'Replay step' });
  await slider.press('ArrowRight');
  await page.waitForFunction(() => window.requests.some(m => m.command === 'fetchStepBundle' && m.step === 5));
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.waitForFunction(() => window.requests.filter(m => m.command === 'fetchStepBundle' && m.step === 5).length === 2);
  await page.getByRole('combobox', { name: /Find an agent/ }).fill('Alice');
  await page.keyboard.press('Enter');
  await page.getByText('Researcher').waitFor();
  await page.locator('canvas').first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
  assert.doesNotMatch(await page.locator('body').innerText(), /Compilation error/);
});

test('runtime skill search trims whitespace and Escape restores the list', async t => {
  const page = await openView(t, 'skillMarketplace');
  const input = page.getByRole('textbox', { name: /Search runtime skills/ });
  await input.fill('  SURVEY  ');
  await page.getByRole('heading', { name: 'survey' }).waitFor();
  const other = page.getByRole('heading', { name: 'interview' });
  await other.waitFor({ state: 'hidden' });
  await input.press('Escape');
  await other.waitFor();
  await page.getByRole('button', { name: /· survey/ }).press('Enter');
  await page.getByRole('menuitem').last().press('Enter');
  await page.waitForFunction(() => window.requests.some(m => m.type === 'openSkillFolder' && m.payload.path === '/example/survey'));
});

test('skill management keeps tools and rows aligned across desktop tabs with long labels', async t => {
  const page = await openView(t, 'skillMarketplace');
  await page.setViewportSize({ width: 1120, height: 760 });
  await page.getByRole('heading', { name: 'survey' }).waitFor();
  await page.evaluate(() => {
    const items = ['short', 'long-name-'.repeat(30)].map(name => ({
      id: name, name, description: name.repeat(8), source: 'built-in', path: '/' + name,
      origin: 'workspace', files: [], tags: [], author: 'Lab',
    }));
    for (const [type, payload] of Object.entries({
      agentSkillsLoaded: items, claudeCodeSkillsLoaded: items,
      marketplaceSkillsLoaded: { agent: { skills: items } },
      mcpServersLoaded: [{ id: 'docs', name: 'Documentation', transport: 'stdio', command: 'example' }],
    })) window.postMessage({ type, payload }, '*');
  });
  await page.getByRole('heading', { name: 'short' }).waitFor();
  for (const width of [1120, 850, 681, 620]) {
    await page.setViewportSize({ width, height: 760 });
    const bounds = [];
    for (const name of [/Simulation/, /Claude/, /Marketplace/, /MCP/]) {
      const selector = page.locator('.skills-navigation select');
      if (await selector.isVisible()) {
        await selector.selectOption({ index: bounds.length });
      } else {
        await page.getByRole('tab', { name }).click();
      }
      const panel = page.getByRole('tabpanel');
      const list = panel.locator('.skills-list');
      await list.waitFor();
      const { x, y, width: listWidth } = await list.boundingBox();
      bounds.push([x, y, listWidth]);
      if (name.source !== 'MCP') {
        const rows = panel.locator('.skill-entry');
        const first = await rows.first().boundingBox();
        const last = await rows.last().boundingBox();
        assert.ok(Math.abs(first.height - last.height) <= 1);
        assert.equal(await rows.last().locator('.skill-entry-title button').evaluate(node => node.scrollWidth > node.clientWidth), true);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    for (const rect of bounds) assert.deepEqual(rect, bounds[0]);
  }
});

test('skill views preserve searches, custom descriptions and full-width desktop layout', async t => {
  const page = await openView(t, 'skillMarketplace');
  await page.setViewportSize({ width: 1120, height: 810 });
  await page.getByRole('heading', { name: 'survey' }).waitFor();
  await page.evaluate(() => window.postMessage({
    type: 'agentSkillsLoaded',
    payload: ['built-in', 'custom'].map(source => ({
      name: 'daily-guidance', source, path: '/' + source, skill_id: source + '@daily-guidance',
      description: source === 'custom' ? 'My schedule' : 'Runtime instructions',
    })),
  }, '*'));
  const entries = page.locator('.skill-entry');
  await page.getByRole('heading', { name: 'Daily planning' }).waitFor();
  assert.equal(await entries.last().locator('.skill-entry-title').innerText(), 'daily-guidance');
  assert.equal(await entries.last().locator('.skill-entry-summary').innerText(), 'My schedule');
  const first = await entries.first().boundingBox();
  const second = await entries.last().boundingBox();
  assert.equal(first.y, second.y);
  assert.ok(first.width > 450 && second.x >= first.x + first.width);
  const search = page.locator('.skills-search input').first();
  await search.fill('daily-guidance');
  await page.getByRole('button', { name: 'List view' }).click();
  assert.equal(await search.inputValue(), 'daily-guidance');
  assert.equal(await entries.count(), 2);
  assert.equal((await entries.last().boundingBox()).x, first.x);
  assert.ok((await entries.last().boundingBox()).y > first.y);
  await search.fill('adjust');
  await entries.nth(1).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Card view' }).click();
  assert.equal(await search.inputValue(), 'adjust');
  await search.press('Escape');
  await entries.nth(1).waitFor();
  assert.equal((await entries.last().boundingBox()).x, second.x);
  await entries.first().click({ position: { x: 25, y: 22 } });
  await page.getByRole('dialog').getByText('Runtime instructions').waitFor();
});

test('skill source filtering, same-name detail previews and keyboard navigation are independent', async t => {
  const page = await openView(t, 'skillMarketplace');
  await page.setViewportSize({ width: 1120, height: 810 });
  await page.evaluate(() => window.postMessage({
    type: 'agentSkillsLoaded',
    payload: ['built-in', 'env', 'custom'].map(source => ({
      name: 'survey', description: source.repeat(100), source, path: '/' + source,
      skill_id: source + '@survey', has_skill_md: true,
    })),
  }, '*'));
  const entries = page.locator('.skill-entry');
  await entries.nth(2).waitFor();
  const positions = () => entries.evaluateAll(rows => rows.map(row => row.getBoundingClientRect().top));
  const before = await positions();
  assert.equal(await page.evaluate(() => window.requests.some(m => m.type === 'fetchAgentSkillDetail')), false);
  for (const [index, source] of ['built-in', 'env'].entries()) {
    const button = entries.nth(index).getByRole('button', { name: 'survey', exact: true });
    await button.press('Enter');
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    const request = await page.evaluate(() => window.requests.at(-1));
    assert.equal(request.type, 'fetchAgentSkillDetail');
    assert.equal(request.payload.source, source);
    await page.evaluate(payload => window.postMessage({
      type: 'agentSkillDetailLoaded', payload: { ...payload, skill_md: 'Preview ' + payload.source },
    }, '*'), request.payload);
    await dialog.getByText('Preview ' + source).waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await positions(), before);
  }
  await page.locator('.skills-search .ant-select').click();
  await page.locator('.ant-select-item-option').filter({ hasText: 'Workspace' }).click();
  await entries.nth(1).waitFor({ state: 'hidden' });
  assert.equal(await entries.count(), 1);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await entries.nth(2).waitFor();
  await page.getByRole('button', { name: 'Scan workspace' }).click();
  assert.equal(await page.evaluate(() => window.requests.at(-1).type), 'scanAgentSkills');
  await page.getByRole('button', { name: 'Import skill' }).click();
  assert.equal(await page.evaluate(() => window.requests.at(-1).type), 'importAgentSkill');
});

test('Claude search keeps the project switch, the user copy and plugin commands distinct', async t => {
  const page = await openView(t, 'skillMarketplace');
  await page.setViewportSize({ width: 1080, height: 760 });
  await page.getByRole('textbox').fill('not-in-this-tab');
  await page.evaluate(() => {
    const skill = { name: 'survey', path: '/template', description: 'template', hasSkillMd: true };
    window.postMessage({ type: 'builtinSkillsLoaded', payload: [skill] }, '*');
    window.postMessage({ type: 'claudeCodeSkillsLoaded', payload: [
      { ...skill, origin: 'workspace', description: 'project-only', path: '/project', files: [], active: true },
      { ...skill, origin: 'global', description: 'user-only', path: '/user', files: [], active: false },
    ] }, '*');
    window.postMessage({ type: 'bundledPluginsLoaded', payload: [
      { name: 'paper-tools', skills: [], commands: [{ name: 'feedback' }] },
    ] }, '*');
  });
  await page.getByRole('tab', { name: /Claude/ }).click();
  const input = page.getByRole('textbox');
  assert.equal(await input.inputValue(), '');
  const switches = page.getByRole('switch', { name: 'survey' });
  await switches.nth(1).waitFor();
  const tab = page.getByRole('tab', { name: /Claude/ });
  const label = await tab.textContent();
  await input.fill('project-only');
  await switches.nth(1).waitFor({ state: 'hidden' });
  assert.equal(await switches.first().isChecked(), true);
  await switches.first().click();
  assert.deepEqual(await page.evaluate(() => window.requests.at(-1)), {
    type: 'setClaudeSkillActive', payload: { name: 'survey', origin: 'workspace', active: false },
  });
  await input.fill('user-only');
  await page.getByText('user-only', { exact: true }).waitFor();
  assert.equal(await switches.first().isChecked(), false);
  await switches.first().click();
  assert.equal(await page.evaluate(() => window.requests.at(-1).payload.origin), 'global');
  await input.fill('/feedback');
  await page.getByRole('heading', { name: 'paper-tools' }).waitFor();
  assert.equal(await page.locator('.skill-entry').count(), 1);
  assert.equal(await tab.textContent(), label);
  await input.fill('no-match');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await switches.nth(1).waitFor();
});

test('marketplace presets are opt-in, target-specific and refresh only when the catalog is visible', async t => {
  const page = await openView(t, 'skillMarketplace');
  await page.setViewportSize({ width: 1120, height: 810 });
  const requests = type => page.evaluate(type => window.requests.filter(r => r.type === type).map(r => r.payload), type);
  await page.getByRole('heading', { name: 'survey' }).waitFor();
  assert.deepEqual(await requests('refreshMarketplace'), []);
  const open = page.getByRole('button', { name: 'Sources', exact: true });
  await open.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('switch', { name: 'tsinghua-fib-lab/AgentSociety' }).waitFor();
  assert.equal(await dialog.getByRole('switch').count(), 1);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('tab', { name: /Claude/ }).click();
  await open.click();
  const source = dialog.getByRole('switch', { name: 'anthropics/knowledge-work-plugins' });
  await source.click();
  await dialog.locator('[role=switch][aria-checked=true]').waitFor();
  const [added] = await requests('saveSkillSources');
  assert.equal(added.target, 'claudeCode');
  assert.equal(added.sources[0].skillsPath, 'data/skills');
  await source.click();
  await dialog.locator('[role=switch][aria-checked=true]').waitFor({ state: 'hidden' });
  assert.deepEqual((await requests('saveSkillSources')).at(-1).sources, []);
  assert.deepEqual(await requests('refreshMarketplace'), []);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('tab', { name: /Marketplace/ }).click();
  await page.getByText('Install to Claude', { exact: true }).click();
  await page.waitForFunction(() => window.requests.filter(r => r.type === 'refreshMarketplace').length === 2);
  assert.deepEqual(await requests('refreshMarketplace'), ['agent', 'claudeCode']);
  await page.evaluate(() => {
    for (const target of ['claude', 'agent']) window.postMessage({ type: 'marketplaceSkillsLoaded',
      payload: { [target]: { skills: [{ name: target, id: target, tags: [] }], errors: [] } } }, '*');
  });
  await page.getByRole('heading', { name: 'claude', exact: true }).waitFor();
  await page.getByText('Install to runtime', { exact: true }).click();
  await page.getByRole('heading', { name: 'agent', exact: true }).waitFor();
  assert.equal((await requests('refreshMarketplace')).length, 2);
});

test('module editor distinguishes examples from schemas, protects drafts and validates snippets', async t => {
  const page = await openView(t, 'prefillParams');
  await page.setViewportSize({ width: 1120, height: 810 });
  await page.evaluate(() => {
    const doc = '**JSON Schema:**\n```json\n{"properties":{}}\n```\n**Example initialization config:**\n```json\n{"count":4}\n```';
    const info = { class_name: 'CommonsTragedyEnv', description: 'Sample', init_description: doc };
    window.postMessage({ command: 'initialData', classes: {
      env_modules: { CommonsTragedyEnv: info, CustomEnv: { ...info, class_name: 'CustomEnv', is_custom: true } },
      agents: { PersonAgent: { ...info, class_name: 'PersonAgent', init_description: '' } },
    }, prefillParams: { env_modules: { CustomEnv: { saved: true } } } }, '*');
  });
  const editor = page.locator('.module-editor textarea').first();
  const use = page.getByRole('button', { name: 'Use example' });
  const save = page.getByRole('button', { name: 'Save prefill' });
  await use.waitFor();
  assert.equal(await editor.inputValue(), '');
  assert.equal(await save.isDisabled(), true);
  await use.click();
  assert.deepEqual(JSON.parse(await editor.inputValue()), { count: 4 });
  await page.getByRole('tab', { name: 'Snippet' }).click();
  assert.deepEqual(JSON.parse(await page.locator('.module-tabs pre').innerText()), {
    module_type: 'CommonsTragedyEnv', kwargs: { count: 4 },
  });
  await page.getByRole('tab', { name: 'Parameters' }).click();
  await editor.fill('[]');
  assert.equal(await save.isDisabled(), true);
  await page.getByRole('tab', { name: 'Snippet' }).click();
  assert.equal(await page.locator('.module-tabs pre').count(), 0);
  await page.getByRole('tab', { name: 'Parameters' }).click();
  await editor.fill('{"count":8}');
  await page.locator('.module-option').last().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await editor.press('Control+s');
  const sent = await page.evaluate(() => window.requests.at(-1));
  assert.deepEqual(sent, { command: 'saveClassPrefill', kind: 'env_module', type: 'CommonsTragedyEnv', params: { count: 8 } });
  await page.evaluate(m => window.postMessage({ ...m, command: 'saveResult', success: true }, '*'), sent);
  await page.locator('.module-option').last().click();
  await page.getByRole('heading', { name: 'CustomEnv' }).waitFor();
  assert.equal(await use.isDisabled(), true);
  assert.deepEqual(JSON.parse(await editor.inputValue()), { saved: true });
  await page.locator('.module-picker input').fill('CustomEnv');
  await page.locator('.module-header .ant-segmented-item').last().click();
  await page.getByRole('heading', { name: 'Person', exact: true }).waitFor();
  assert.equal(await use.count(), 0);
  assert.equal(await page.locator('.module-picker input').inputValue(), '');
  for (const width of [1120, 820, 720, 360]) {
    await page.setViewportSize({ width, height: 810 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
});

test('marketplace target and MCP controls keep their own actions and filters', async t => {
  const page = await openView(t, 'skillMarketplace');
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.getByRole('tab', { name: /Marketplace/ }).click();
  await page.evaluate(() => {
    const skill = { name: 'fieldwork', id: 'fieldwork', description: 'notes', tags: [], author: 'Lab' };
    window.postMessage({ type: 'marketplaceSkillsLoaded', payload: {
      agent: { skills: [{ ...skill, installedVersion: '1', version: '2', updateAvailable: true }] },
      claude: { skills: [skill] },
    } }, '*');
    window.postMessage({ type: 'mcpServersLoaded', payload: [
      { id: 'one', name: 'Docs', url: 'https://example.org', transport: 'http', enabledClaude: true, enabledCodex: false },
    ] }, '*');
  });
  await page.getByRole('button', { name: 'Review update' }).click();
  assert.equal(await page.evaluate(() => window.requests.at(-1).type), 'getSkillUpdateDiff');
  await page.getByText('Install to Claude', { exact: true }).click();
  await page.getByRole('button', { name: /Install$/ }).click();
  assert.equal(await page.evaluate(() => window.requests.at(-1).type), 'installClaudeCodeSkill');
  await page.getByRole('tab', { name: /MCP/ }).click();
  await page.getByRole('textbox').fill('missing');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByRole('button', { name: 'Check endpoint' }).click();
  assert.equal(await page.evaluate(() => window.requests.at(-1).type), 'probeMcpServer');
  await page.getByRole('switch', { name: 'Docs · Codex' }).click();
  assert.deepEqual(await page.evaluate(() => window.requests.at(-1)), {
    type: 'toggleMcpServerApp', payload: { id: 'one', app: 'codex', enabled: true },
  });
});

test('the built-in MCP card links to one configuration and the local library without generic probes', async t => {
  const page = await openView(t, 'skillMarketplace');
  await page.setViewportSize({ width: 1120, height: 810 });
  await page.getByRole('tab', { name: /MCP/ }).click();
  const update = servers => page.evaluate(payload => window.postMessage({ type: 'mcpServersLoaded', payload }, '*'), servers);
  await update([]);
  await page.getByText('Literature settings', { exact: true }).click();
  assert.equal(await page.evaluate(() => window.requests.at(-1).type), 'openLiteratureMcpConfig');
  await update([{ id: 'lit', name: 'Literature Search', builtin: 'literature', transport: 'http',
    enabledClaude: true, enabledCodex: false, url: 'https://example.org/mcp/' }]);
  const card = page.locator('.skill-server', { hasText: 'Literature Search' });
  await card.waitFor();
  assert.equal(await card.getByRole('switch').count(), 0);
  assert.equal(await card.getByRole('button').count(), 2);
  await card.getByRole('button', { name: /library/i }).click();
  assert.equal(await page.evaluate(() => window.requests.at(-1).type), 'openLiteratureLibrary');
});

test('library preview, row menu and checked exports target independent papers', async t => {
  const vm = require('node:vm');
  const ts = require('typescript');
  const source = fs.readFileSync(path.resolve(__dirname, '../src/literatureIndexViewer.ts'), 'utf8');
  const deps = {
    vscode: { workspace: { workspaceFolders: [{ uri: { fsPath: '/example' } }] } },
    './i18n': { isExtensionZh: () => false },
    './viewerUi': require('../out/viewerUi'),
    './atReference': { filePathToAtReference: (_, file) => '@' + file },
  };
  const viewer = {};
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.compileFunction(js, ['exports', 'require'])(viewer, name => deps[name] || {});
  const panel = { webview: {} };
  const entries = Array.from({ length: 12 }, (_, i) => ({
    title: 'Paper ' + i, file_path: 'papers/' + i + (i ? '.md' : '.pdf'),
    authors: ['Researcher'], abstract: i ? '' : 'Evidence <b>as text</b>',
  }));
  viewer.LiteratureIndexViewer.updateWebview(panel, { entries }, '/example/index.json');
  const page = await browser.newPage({ viewport: { width: 1120, height: 810 } });
  t.after(() => page.close());
  page.setDefaultTimeout(4000);
  await page.evaluate(() => {
    window.requests = [];
    window.acquireVsCodeApi = () => ({ getState() {}, setState() {}, postMessage: m => window.requests.push(m) });
  });
  await page.setContent(panel.webview.html);
  const last = () => page.evaluate(() => window.requests.at(-1));
  const papers = page.locator('.paper');
  assert.equal(await papers.count(), 10);
  assert.equal(await page.locator('.abstract').textContent(), 'Evidence <b>as text</b>');
  await page.locator('#selectAll').check();
  await papers.nth(1).locator('.entry-title').click();
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.locator('#reader h2').textContent(), 'Paper 2');
  await page.keyboard.press('Shift+F10');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.className), 'more');
  await papers.first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open PDF' }).click();
  assert.deepEqual(await last(), { command: 'openFile', filePath: 'papers/0.pdf' });
  assert.equal(await page.locator('#reader h2').textContent(), 'Paper 2');
  await papers.nth(3).locator('.more').click();
  await page.getByRole('menuitem', { name: /Delete/ }).click();
  assert.deepEqual(await last(), { command: 'deleteEntry', entryId: '3' });
  await page.locator('#nextPage').click();
  await papers.last().locator('input').check();
  await page.locator('summary').first().click();
  await page.locator('#copyBibBtn').click();
  assert.deepEqual((await last()).entryIds, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11]);
  await page.locator('#settingsBtn').click();
  assert.equal((await last()).command, 'literatureSettings');
});

test('literature service checks only the current endpoint on request and links to the library', async t => {
  const page = await openView(t, 'configPage');
  await page.setViewportSize({ width: 1120, height: 810 });
  const send = data => page.evaluate(m => window.postMessage(m, '*'), data);
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: {} });
  await send({ command: 'navigateAdvanced', tab: 'literature' });
  const key = page.locator('#literatureSearchApiKey');
  const validate = page.locator('.as-literature .as-validate');
  const checks = () => page.evaluate(() => window.requests
    .filter(m => m.command === 'validateLiteratureSearch').map(m => m.requestId));
  const respond = requestId => send({
    command: 'literatureValidationResult', requestId, success: true,
    statusTool: 'Literature-literature_status', toolCount: 8, records: 0,
  });
  await key.waitFor();
  assert.equal(await validate.isDisabled(), true);
  await key.fill('example-key');
  await validate.click();
  const [first] = await checks();
  await respond(first);
  const records = page.locator('.lit-connection').getByText('0 searchable records');
  await records.waitFor();

  await validate.click();
  const pending = (await checks()).at(-1);
  await page.locator('#literatureSearchMcpUrl').fill('https://example.org/mcp/');
  await respond(pending);
  // Wait past the default debounce for changed settings.
  await page.waitForTimeout(1700);
  assert.equal(await records.count(), 0);
  assert.deepEqual(await checks(), [first, pending]);
  await validate.click();
  await send({ command: 'literatureValidationResult', requestId: (await checks()).at(-1),
    success: false, error: 'Check the key' });
  await page.locator('.lit-connection [role=alert]', { hasText: 'Check the key' }).waitFor();
  await validate.click();
  await respond((await checks()).at(-1));
  await records.waitFor();

  const save = page.locator('[data-guide=save]', { hasText: 'Save literature settings' });
  await save.click();
  assert.deepEqual(await page.evaluate(() => window.requests.at(-1)), {
    command: 'saveLiteratureConfig',
    config: { literatureSearchApiKey: 'example-key', literatureSearchMcpUrl: 'https://example.org/mcp/' },
  });
  await key.fill('new-draft');
  await send({ command: 'literatureSaveResult', success: true });
  await page.locator('.lit-draft').waitFor();
  assert.equal(await key.inputValue(), 'new-draft');
  await save.click();
  await send({ command: 'literatureSaveResult', success: true });
  await page.locator('.lit-draft').waitFor({ state: 'hidden' });
  assert.equal(await save.isDisabled(), true);
  await page.locator('.lit-service-head button').click();
  assert.equal(await page.evaluate(() => window.requests.at(-1).command), 'openLiteratureLibrary');
});

test('configuration shortcuts survive workspace refresh, and reset requires confirmation', async t => {
  const page = await openView(t, 'configPage');
  const messages = [{ command: 'navigateAdvanced', tab: 'claude' },
    { command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } },
    { command: 'initialConfig', config: { llmModel: 'example', llmApiBase: 'https://example.invalid', llmApiKey: 'demo' } }];
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await page.evaluate(events => events.forEach(e => window.postMessage(e, '*')), messages);
  const strings = require('../src/webview/i18n/locales/en-US.json').configPage;
  await page.getByRole('tab', { name: strings.pageTabs.cli, selected: true }).waitFor();
  await page.getByRole('button', { name: strings.more }).click();
  await page.getByText(strings.resetWorkspaceDefaults, { exact: true }).click();
  await page.getByRole('dialog').getByText('Cancel').click();
  await page.getByRole('tab', { name: strings.pageTabs.overview }).click();
  await page.getByRole('button', { name: /example/ }).press('Enter');
  await page.getByRole('tab', { name: strings.pageTabs.simulation, selected: true }).waitFor();
});

test('settings keep unknown fields, unsaved drafts and conflicts visible', async t => {
  const page = await openView(t, 'simSettings');
  const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestData'));
  await send({ command: 'initialData', text: '{"keep":17}', version: 1,
    agentClasses: { Resident: { class_name: 'ResidentAgent' } }, envModules: {} });
  await page.getByRole('checkbox', { name: /Resident/ }).press('Space');
  const labels = require('../src/webview/i18n/locales/en-US.json');
  const save = page.getByRole('button', { name: labels.simSettings.save });
  await page.keyboard.press('Control+s');
  const request = await page.evaluate(() => window.requests.at(-1));
  assert.equal(request.version, 1);
  assert.deepEqual(JSON.parse(request.content), { keep: 17, agentClasses: ['Resident'] });
  assert.equal(await page.getByText(labels.simSettings.saved).count(), 0);
  await send({ command: 'saveResult', success: false, text: '{"keep":17}', version: 1 });
  await page.getByText(labels.documentEditor.failed).waitFor();
  await send({ command: 'update', text: '{"keep":42}', version: 2 });
  await page.getByText(labels.documentEditor.changed).waitFor();
  assert.ok(await save.isDisabled());
  await page.getByRole('button', { name: labels.documentEditor.reload }).click();
  assert.equal(await page.getByRole('checkbox', { name: /Resident/ }).isChecked(), false);
});

test('device sign-in never resizes the desktop toolbar or overlaps its actions', async t => {
  const page = await openView(t, 'configPage');
  const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: {} });
  const labels = require('../src/webview/i18n/locales/en-US.json').configPage.webImport;
  for (const width of [1366, 820, 480]) {
    await page.setViewportSize({ width, height: 768 });
    const start = page.getByRole('button', { name: labels.button });
    await start.waitFor();
    const header = page.locator('.as-config-head');
    const before = await header.boundingBox();
    if (width === 820) {
      const save = await header.locator('[data-guide="save"]').boundingBox();
      await page.mouse.move(save.x + save.width / 2, save.y + save.height / 2);
      const hint = page.getByRole('tooltip');
      await hint.waitFor();
      assert.equal(await hint.evaluate(el => getComputedStyle(el).pointerEvents), 'none');
    }
    await start.click();
    await send({ command: 'casdoorDeviceAuthStarted', userCode: 'SAMPLE',
      verificationUri: 'https://example.invalid/' + 'a'.repeat(96) });
    const dialog = page.getByRole('dialog', { name: labels.deviceTitle });
    await dialog.getByText('SAMPLE').waitFor();
    assert.deepEqual(await header.boundingBox(), before);
    assert.equal(await dialog.evaluate(el => el.scrollWidth - el.clientWidth), 0);
    await send({ command: 'casdoorDeviceAuthFailed', error: 'Offline' });
    const startIndex = await page.evaluate(() => window.requests.length);
    await dialog.getByRole('button', { name: labels.retry }).click();
    await page.waitForFunction(i => window.requests.slice(i).some(m => m.command === 'startCasdoorDeviceAuth'), startIndex);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(i => window.requests.slice(i).map(m => m.command)
      .filter(cmd => cmd === 'startCasdoorDeviceAuth' || cmd === 'cancelCasdoorDeviceAuth'), startIndex),
    ['startCasdoorDeviceAuth', 'cancelCasdoorDeviceAuth']);
  }
});

test('model drafts survive tab changes and Python discovery waits for the environment tab', async t => {
  const page = await openView(t, 'configPage');
  const strings = require('../src/webview/i18n/locales/en-US.json').configPage;
  await page.setViewportSize({ width: 1150, height: 720 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await page.evaluate(() => {
    window.postMessage({ command: 'workspaceInfo', workspaceInfo: {
      hasWorkspace: true, hasCompletedInitialSetup: true,
    } }, '*');
    window.postMessage({ command: 'initialConfig', config: {} }, '*');
  });
  const select = name => page.getByRole('tab', { name, exact: true }).click();
  const scans = () => page.evaluate(() => window.requests.filter(m => m.command === 'discoverPythonEnvironments').length);
  await select(strings.pageTabs.simulation);
  const url = page.locator('#llmApiBase');
  await url.fill('https://draft.invalid/v1');
  await select(strings.pageTabs.specialized);
  await select(strings.advanced.embedding.shortTitle);
  assert.equal(await scans(), 0);
  await select(strings.python.title);
  await page.waitForFunction(() => window.requests.some(m => m.command === 'discoverPythonEnvironments'));
  assert.equal(await scans(), 1);
  await select(strings.pageTabs.simulation);
  assert.equal(await url.inputValue(), 'https://draft.invalid/v1');
  for (const width of [1150, 820, 640]) {
    await page.setViewportSize({ width, height: 720 });
    const key = await page.locator('#llmApiKey').boundingBox();
    const endpoint = await url.boundingBox();
    if (width >= 760) {
      assert.ok(key.x >= endpoint.x + endpoint.width);
    } else {
      assert.ok(key.y >= endpoint.y + endpoint.height);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  }
});

test('manual Python validation cancels any scheduled check, even if the reply is slow', async t => {
  const page = await openView(t, 'configPage');
  const { pageTabs, python } = require('../src/webview/i18n/locales/en-US.json').configPage;
  await page.setViewportSize({ width: 950, height: 800 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await page.evaluate(() => {
    window.postMessage({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } }, '*');
    window.postMessage({ command: 'initialConfig', config: {} }, '*');
  });
  const select = name => page.getByRole('tab', { name, exact: true }).click();
  await select(pageTabs.specialized);
  await select(python.title);
  await page.locator('#pythonPath').fill('/example/python');
  await page.locator('.as-validate:visible').click();
  await page.waitForTimeout(1800);
  const requests = await page.evaluate(() => window.requests.filter(m => m.command === 'validatePython'));
  assert.equal(requests.length, 1);
});

test('an unavailable runtime keeps the skill error local and retry restores the list', async t => {
  const page = await openView(t, 'skillMarketplace');
  await page.getByRole('heading', { name: 'survey' }).waitFor();
  await page.evaluate(() => window.postMessage({ type: 'agentSkillsFailed', payload: 'Disconnected' }, '*'));
  const error = page.getByRole('status').filter({ hasText: 'Disconnected' });
  await error.getByRole('button', { name: 'Open settings' }).click();
  assert.deepEqual(await page.evaluate(() => window.requests.at(-1)), { type: 'openConfigPage' });
  await error.getByRole('button', { name: 'Retry' }).click();
  await page.getByRole('heading', { name: 'survey' }).waitFor();
  await error.waitFor({ state: 'hidden' });
});

test('setup offers direct editing and keeps guided setup optional', async t => {
  const page = await openView(t, 'configPage');
  const strings = require('../src/webview/i18n/locales/en-US.json').configPage;
  await page.setViewportSize({ width: 1150, height: 720 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await page.evaluate(() => {
    window.postMessage({ command: 'workspaceInfo', workspaceInfo: {
      hasWorkspace: true, hasCompletedInitialSetup: false,
    } }, '*');
    window.postMessage({ command: 'initialConfig', config: {} }, '*');
  });
  const button = name => page.getByRole('button', { name });
  await page.getByRole('tab', { name: strings.pageTabs.simulation, exact: true }).click();
  await page.getByRole('tab', { name: strings.pageTabs.simulation, selected: true }).waitFor();
  await page.locator('#llmApiBase').fill('https://sample.invalid/v1');
  await page.locator('#llmApiKey').fill('example');
  await button(strings.llm.hideConnection).click();
  assert.equal(await page.locator('#llmApiKey').isVisible(), false);
  await button(strings.llm.editConnection).press('Enter');
  assert.equal(await page.locator('#llmApiKey').inputValue(), 'example');
  await button(strings.more).click();
  await page.getByText(strings.setupGuide.rerunWizard, { exact: true }).click();
  await button(strings.setupGuide.exitWizard).click();
  await page.getByRole('tab', { name: strings.pageTabs.overview }).waitFor();
  assert.equal(await page.evaluate(() => window.requests.some(m => m.command === 'saveConfig')), false);
});

test('backend auto-start persists independently of drafts and leaves the current service alone', async t => {
  const page = await openView(t, 'configPage');
  const strings = require('../src/webview/i18n/locales/en-US.json').configPage;
  const send = data => page.evaluate(message => window.postMessage(message, '*'), data);
  const control = page.getByRole('switch', { name: strings.backend.autoStartLabel });
  const sync = (enabled, error) => send({ command: 'backendAutoStart', enabled, workspace: true, error });
  await page.setViewportSize({ width: 860, height: 740 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await sync(true);
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: { llmApiKey: 'demo', llmApiBase: 'https://example.invalid/v1' } });
  await send({ command: 'backendStatus', backendStatus: { isRunning: true } });
  await page.getByText(strings.backend.workspaceHint).waitFor();
  assert.equal(await control.isChecked(), true);
  await control.click();
  const changes = () => page.evaluate(() => window.requests.filter(m => m.command === 'setBackendAutoStart'));
  assert.deepEqual(await changes(), [{ command: 'setBackendAutoStart', enabled: false }]);
  await sync(true, 'Read-only settings');
  await page.getByText('Read-only settings').waitFor();
  assert.equal(await control.isChecked(), true);
  await control.press('Space');
  await sync(false);
  await page.locator('.as-backend-auto-start [aria-checked="false"]').waitFor();
  await sync(true);
  await page.locator('.as-backend-auto-start [aria-checked="true"]').waitFor();
  assert.equal((await changes()).length, 2);
  const commands = await page.evaluate(() => window.requests.map(m => m.command));
  assert.ok(!commands.some(m => ['saveConfig', 'startBackend', 'startSavedBackend', 'stopBackend'].includes(m)));
});

test('wizard keeps failures actionable, saves once and waits for the backend', async t => {
  const page = await openView(t, 'configPage');
  const guide = require('../src/webview/i18n/locales/en-US.json').configPage.setupGuide;
  const button = name => page.getByRole('button', { name });
  const send = data => page.evaluate(message => window.postMessage(message, '*'), data);
  const last = command => page.evaluate(key => window.requests.findLast(m => m.command === key), command);
  await page.setViewportSize({ width: 1150, height: 720 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true } });
  await send({ command: 'initialConfig', config: { llmModel: 'example-model', llmApiBase: 'https://example.invalid/v1' } });
  await button(guide.actionManual).click();
  await page.getByText(guide.keyHint).waitFor();
  assert.equal(await button(guide.chooseModel).isDisabled(), true);
  assert.equal(await page.locator('#llmModel').count(), 0);
  await page.locator('#llmApiKey').fill('dummy-key');
  await button(guide.chooseModel).click();
  assert.equal(await page.locator('#llmApiKey').count(), 0);
  assert.equal(await last('validateConfig'), undefined);
  await button(guide.actionValidate).click();
  const validation = { command: 'validationResult', llmType: 'default' };
  const first = await last('validateConfig');
  await send({ ...validation, requestId: first.requestId, success: false, error: 'Key rejected' });
  await page.getByText('Key rejected').waitFor();
  await page.getByText(guide.failureQuestion).click();
  await page.getByText(guide.accessHelp).waitFor();
  await button(guide.retry).click();
  const retry = await last('validateConfig');
  assert.notEqual(retry.requestId, first.requestId);
  await send({ ...validation, requestId: retry.requestId, success: true });
  await page.getByText(guide.checkedHint).waitFor();
  assert.equal(await last('saveConfig'), undefined);
  await button(guide.review).click();
  await page.getByText(guide.saveTitle).waitFor();
  assert.equal((await page.locator('body').innerText()).includes('dummy-key'), false);
  await button(guide.actionSave).click();
  const save = await last('saveConfig');
  assert.equal(save.guided, true);
  assert.ok(!('backendAutoStart' in save.config));
  assert.equal(save.config.llmApiKey, 'dummy-key');
  await send({ command: 'saveResult', success: false, error: 'Cannot write file' });
  await page.getByText('Cannot write file').waitFor();
  await button(guide.actionSave).click();
  await send({ command: 'saveResult', success: true, needsInit: true });
  await button(guide.initialize).click();
  assert.ok(await last('initializeProject'));
  await send({ command: 'projectInitializationResult', success: false });
  await page.getByText(guide.initPending).waitFor();
  await button(guide.initialize).click();
  await send({ command: 'projectInitializationResult', success: true });
  await button(guide.start).click();
  assert.deepEqual(await last('startSavedBackend'), { command: 'startSavedBackend' });
  await send({ command: 'startBackendResult', success: false, error: 'Service unavailable' });
  await page.getByText('Service unavailable').waitFor();
  assert.equal(await page.getByText(guide.doneTitle).count(), 0);
  await button(guide.retryStart).click();
  await send({ command: 'startBackendResult', success: true });
  await page.getByText(guide.doneTitle).waitFor();
  assert.equal(await page.evaluate(() => window.requests.filter(m => m.command === 'saveConfig').length), 2);
  assert.equal(await last('discoverPythonEnvironments'), undefined);
  await button(guide.overview).click();
  assert.ok(await last('markInitialSetupCompleted'));
});

test('recommended setup reviews credentials, resumes from Quick Start and tracks deferred tasks', async t => {
  const page = await openView(t, 'configPage');
  const { setupGuide: guide, webImport } = require('../src/webview/i18n/locales/en-US.json').configPage;
  const button = name => page.getByRole('button', { name });
  const send = data => page.evaluate(message => window.postMessage(message, '*'), data);
  await page.setViewportSize({ width: 820, height: 720 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'openSetupWizard' });
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: {} });
  await button(webImport.button).click();
  await send({ command: 'webConfigImported', config: {
    llmModel: 'example-model', llmApiBase: 'https://example.invalid/v1', llmApiKey: 'dummy-key',
  }, modelOptions: { openaiCompatible: ['example-model'], claudeCode: [] } });
  await page.getByRole('dialog').getByRole('button', { name: webImport.confirmApply }).click();
  await page.getByText(guide.credentialsReady).waitFor();
  assert.equal(await page.locator('#llmApiKey').getAttribute('type'), 'password');
  await button(guide.chooseModel).click();
  await page.locator('.as-guide .ant-tag-success').waitFor();
  assert.equal(await page.evaluate(() => window.requests.some(m => m.command === 'fetchClaudeModels')), false);
  await send({ command: 'openSetupWizard' });
  await button(guide.actionValidate).click();
  const { requestId } = await page.evaluate(() => window.requests.findLast(m => m.command === 'validateConfig'));
  await send({ command: 'validationResult', llmType: 'default', requestId, success: true });
  await button(guide.review).click();
  await button(guide.actionSave).click();
  await send({ command: 'saveResult', success: true, needsInit: true });
  await send({ command: 'backendAutoStart', enabled: false, workspace: false });
  await button(guide.later).click();
  const toggle = page.locator('.as-guide .as-backend-auto-start [role="switch"]');
  await toggle.click();
  assert.deepEqual(await page.evaluate(() => window.requests.findLast(m => m.command === 'setBackendAutoStart')),
    { command: 'setBackendAutoStart', enabled: true });
  await send({ command: 'backendAutoStart', enabled: true, workspace: false });
  await button(guide.python).click();
  await page.locator('.as-walkthrough').getByRole('button', { name: guide.returnWizard }).click();
  assert.equal(await toggle.isChecked(), true);
  await button(guide.laterStart).click();
  await page.getByText(guide.topicLater).waitFor();
  await page.getByText(guide.backendLater).waitFor();
  assert.equal(await page.locator('.as-guide-topics button:visible').count(), 6);
  await button(guide.topicLabel).click();
  await button(guide.initialize).waitFor();
  const messages = await page.evaluate(() => window.requests.map(m => m.command));
  assert.equal(messages.filter(m => m === 'validateConfig').length, 1);
  assert.ok(!messages.some(m => ['startSavedBackend', 'initializeProject', 'markInitialSetupCompleted'].includes(m)));
});

test('wizard reuses a verified connection and does not restart an existing backend', async t => {
  const page = await openView(t, 'configPage');
  const strings = require('../src/webview/i18n/locales/en-US.json').configPage;
  const guide = strings.setupGuide;
  const button = name => page.getByRole('button', { name });
  const send = data => page.evaluate(message => window.postMessage(message, '*'), data);
  await page.setViewportSize({ width: 780, height: 720 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', modelValidated: true, config: {
    llmApiBase: 'https://example.invalid/v1', llmApiKey: 'dummy-key', llmModel: 'example-model',
  } });
  await send({ command: 'backendStatus', backendStatus: { isRunning: true } });
  await button(strings.more).click();
  await page.getByText(guide.rerunWizard, { exact: true }).click();
  await button(guide.useCurrent).click();
  await page.getByText(guide.credentialsReady).waitFor();
  await button(guide.chooseModel).click();
  await button(guide.review).click();
  await page.locator('.as-guide-actions').getByRole('button', { name: guide.actionPrev }).click();
  await button(guide.review).click();
  await button(guide.actionSave).click();
  await send({ command: 'saveResult', success: true, needsInit: false });
  await button(guide.finish).click();
  await button(guide.literature).click();
  await page.getByRole('tab', { name: strings.pageTabs.literature, selected: true }).waitFor();
  const commands = await page.evaluate(() => window.requests.map(m => m.command));
  assert.equal(commands.filter(command => command === 'saveConfig').length, 1);
  for (const command of ['startBackend', 'startSavedBackend', 'initializeProject', 'validateConfig']) {
    assert.equal(commands.includes(command), false, command);
  }
});

test('desktop settings share centered bounds and keep custom model controls accessible', async t => {
  const page = await openView(t, 'configPage');
  const strings = require('../src/webview/i18n/locales/en-US.json').configPage;
  const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: { llmApiKey: 'example', llmModel: 'sample-model' } });
  const select = key => page.getByRole('tab', { name: strings.pageTabs[key], exact: true }).click();
  for (const width of [1366, 925, 840, 720, 640]) {
    await page.setViewportSize({ width, height: 768 });
    for (const key of ['overview', 'simulation', 'specialized', 'literature', 'cli']) {
      await select(key);
      const box = await page.locator('.as-status-list:visible, .as-default-model:visible, .as-settings-section:visible').boundingBox();
      const header = await page.locator('.as-config-head').boundingBox();
      const wrapped = await page.locator('.as-config-head h1, .as-status-label:visible, .as-settings-tabs [role=tab]:visible, .as-settings-actions button').evaluateAll(nodes =>
        nodes.filter(node => {
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          while (walker.nextNode()) {
            range.selectNodeContents(walker.currentNode);
            const lines = Array.from(range.getClientRects(), rect => Math.round(rect.top));
            if (new Set(lines).size > 1) return true;
          }
          return false;
        }).map(node => node.textContent));
      assert.deepEqual(wrapped, [], key + ' at ' + width);
      assert.ok(Math.abs(box.width - header.width) < 1, key);
      assert.ok(Math.abs(box.x + box.width / 2 - width / 2) < 1, key);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
  }
  await select('specialized');
  await page.locator('.as-coder-default').getByText('sample-model', { exact: true }).waitFor();
  await page.getByRole('button', { name: strings.coder.customize }).click();
  await page.locator('#coderLlmModel').waitFor();
  await select('simulation');
  await page.locator('.as-default-model:visible').getByText(strings.thinking.advanced, { exact: true }).click();
  await page.locator('.as-default-model:visible').getByText(strings.thinking.on, { exact: true }).click();
  await page.locator('.as-default-model:visible').getByText(strings.thinking.advanced, { exact: true }).click();
  await page.getByText(strings.llm.thinking + ' · ' + strings.thinking.on, { exact: true }).waitFor();
});

test('gateway provider drafts survive pagination and usage loads on demand', async t => {
  const page = await openView(t, 'configPage');
  const { configPage, claudeCodeConfig } = require('../src/webview/i18n/locales/en-US.json');
  const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
  await page.setViewportSize({ width: 900, height: 740 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: {} });
  await page.getByRole('tab', { name: configPage.pageTabs.cli, exact: true }).click();
  await send({ command: 'aiCliGatewayStatus', status: { enabled: true, running: true, routeClaude: true } });
  await send({ command: 'gatewayProvidersList', providers: Array.from({ length: 9 }, (_, id) => ({
    id: String(id), name: id === 0 ? 'Studio '.repeat(60) : 'Studio ' + id, apiKey: 'example', baseUrl: 'https://example.invalid/v1', apiKind: 'openai',
    activeClaude: id === 0, activeCodex: false,
  })) });
  const usageRequests = () => page.evaluate(() => window.requests.filter(m => m.command === 'gatewayGetUsage').length);
  const list = page.locator('.as-provider-list');
  const edit = list.getByRole('button', { name: claudeCodeConfig.providerEdit }).first();
  await edit.waitFor();
  const row = list.locator('.as-provider-title').first();
  const bounds = await row.evaluate(el => Array.from(el.children, child => child.getBoundingClientRect().toJSON()));
  assert.equal(bounds.length, 3);
  assert.ok(bounds.every(box => box.top < bounds[0].bottom && box.bottom > bounds[0].top));
  const editWidth = (await edit.boundingBox()).width;
  const queriedProviders = () => page.evaluate(() =>
    window.requests.filter(m => m.command === 'fetchClaudeModels').map(m => m.providerId));
  assert.deepEqual(await queriedProviders(), []);
  await edit.click();
  await page.waitForFunction(() => window.requests.some(m => m.command === 'fetchClaudeModels'));
  assert.deepEqual(await queriedProviders(), ['0']);
  const close = list.getByRole('button', { name: claudeCodeConfig.providerCloseEditor }).first();
  assert.equal((await close.boundingBox()).width, editWidth);
  const name = list.getByPlaceholder(claudeCodeConfig.providerNamePlaceholder);
  await name.fill('unsaved studio');
  await page.locator('.as-pager .ant-pagination-item-3').click();
  await list.getByText('Studio 8', { exact: true }).waitFor();
  assert.equal(await name.isVisible(), false);
  await page.locator('.as-pager .ant-pagination-item-1').click();
  assert.equal(await name.inputValue(), 'unsaved studio');
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await usageRequests(), 0);
  await page.getByRole('button', { name: claudeCodeConfig.usageDivider }).click();
  await page.waitForFunction(() => window.requests.some(m => m.command === 'gatewayGetUsage'));
  assert.equal(await usageRequests(), 1);
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await name.inputValue(), 'unsaved studio');
});

test('catalog pagination preserves selections across filtering and saving', async t => {
  const page = await openView(t, 'simSettings');
  await page.setViewportSize({ width: 1100, height: 740 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestData'));
  await page.evaluate(() => window.postMessage({ command: 'initialData', text: '{}', version: 1,
    agentClasses: Object.fromEntries(Array.from({ length: 18 }, (_, i) => ['Resident' + i, { class_name: 'Resident' + i }])),
    envModules: {} }, '*'));
  await page.locator('.as-pager .ant-pagination-item-3').click();
  await page.getByRole('checkbox', { name: 'Resident17' }).check();
  await page.getByRole('textbox').fill('Resident0');
  await page.getByRole('checkbox', { name: 'Resident0' }).check();
  await page.keyboard.press('Control+s');
  const request = await page.evaluate(() => window.requests.at(-1));
  assert.deepEqual(JSON.parse(request.content).agentClasses, ['Resident17', 'Resident0']);
});

test('skill search starts at the first page of matches', async t => {
  const page = await openView(t, 'skillMarketplace');
  await page.setViewportSize({ width: 1080, height: 720 });
  await page.getByRole('heading', { name: 'survey' }).waitFor();
  await page.evaluate(() => window.postMessage({
    type: 'agentSkillsLoaded',
    payload: Array.from({ length: 14 }, (_, i) => ({
      name: 'skill-' + String(i).padStart(2, '0'), path: '/example/' + i, description: '', source: 'built-in',
    })),
  }, '*'));
  const skills = page.getByRole('heading', { name: /^skill-/ });
  await page.locator('.as-pager .ant-pagination-item-3').click();
  assert.equal(await skills.count(), 2);
  await page.getByRole('textbox').fill('skill-0');
  await page.getByRole('heading', { name: 'skill-00' }).waitFor();
  assert.equal(await skills.count(), 6);
});

test('agent table keeps the final records reachable on a partial page', async t => {
  const page = await openView(t, 'initConfig');
  await page.setViewportSize({ width: 960, height: 720 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestData'));
  await page.evaluate(() => window.postMessage({ command: 'initialData', version: 1, text: JSON.stringify({
    env_modules: [], agents: Array.from({ length: 21 }, (_, i) => ({
      agent_id: i + 1, agent_type: 'Resident', kwargs: { name: 'Resident ' + (i + 1) },
    })),
  }) }, '*'));
  await page.getByText('Resident 1', { exact: true }).waitFor();
  assert.equal(await page.locator('.ant-table-row').count(), 10);
  await page.locator('.ant-pagination-item-3').click();
  await page.getByText('Resident 21', { exact: true }).waitFor();
  assert.equal(await page.locator('.ant-table-row').count(), 1);
});

test('provider help stays optional and switching providers keeps wizard fields in place', async t => {
  const page = await openView(t, 'configPage');
  const { llm, setupGuide: guide } = require('../src/webview/i18n/locales/en-US.json').configPage;
  await page.setViewportSize({ width: 1150, height: 760 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await page.evaluate(() => {
    window.postMessage({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true } }, '*');
    window.postMessage({ command: 'initialConfig', config: { llmApiBase: 'https://api.openai.com/v1', llmModel: '' } }, '*');
  });
  await page.getByRole('button', { name: guide.actionManual }).click();
  const provider = page.locator('.as-provider-picker .ant-select');
  const base = page.locator('#llmApiBase');
  const key = page.locator('#llmApiKey');
  const help = page.locator('.as-model-credentials .ant-form-item-tooltip .anticon');
  const choose = async label => {
    await provider.click();
    const menu = page.locator('.ant-select-dropdown:visible').first();
    await menu.waitFor();
    assert.equal(await menu.evaluate(el => el.offsetWidth), await provider.evaluate(el => el.offsetWidth));
    await provider.locator('input').fill(label);
    await menu.locator('.ant-select-item-option-content').filter({ hasText: label }).click();
    await page.waitForFunction(expected =>
      document.querySelector('.as-provider-picker .ant-select-content')?.title === expected, label);
    await page.getByText(label === llm.presetCustom ? guide.baseHint : guide.keyHint, { exact: true }).waitFor();
    assert.equal(await page.locator('.as-guide .ant-alert:visible').count(), 0);
  };
  await choose(llm.presetDeepseek);
  const fields = page.locator('.as-model-credentials');
  const y = await fields.evaluate(row => row.offsetTop);
  const width = (await provider.boundingBox()).width;
  for (const label of [llm.presetZhipu, llm.presetMoonshot, llm.presetMinimax, llm.presetSiliconflow,
    llm.presetOpenrouter, llm.presetCustom, llm.presetOpenai]) {
    await key.fill('previous-provider-key');
    await choose(label);
    assert.equal(await key.inputValue(), '');
    assert.equal(await fields.evaluate(row => row.offsetTop), y);
    assert.equal((await provider.boundingBox()).width, width);
  }
  await choose(llm.presetBailian);
  assert.equal(await fields.evaluate(row => row.offsetTop), y);
  assert.equal((await provider.boundingBox()).width, width);
  assert.equal(await provider.locator('.ant-select-content').getAttribute('title'), llm.presetBailian);
  assert.equal(await page.getByText(llm.presetBailianHint).isVisible(), false);
  await base.focus();
  await page.keyboard.press('Tab');
  await page.getByText(llm.presetBailianHint).waitFor();
  await key.focus();
  await page.getByText(llm.presetBailianHint).waitFor({ state: 'hidden' });
  await choose(llm.presetFiblab);
  await help.hover();
  await page.getByText(llm.presetFiblabHint).waitFor();
  await page.mouse.move(0, 0);
  await key.fill('example-key');
  await page.getByText(guide.credentialsReady).waitFor();
  await page.getByRole('button', { name: guide.chooseModel }).click();
  await page.getByText(guide.modelHint).waitFor();
  await page.locator('.as-guide-actions').getByRole('button', { name: guide.actionPrev }).click();
  assert.equal(await key.inputValue(), 'example-key');
  assert.equal(await provider.locator('.ant-select-content').getAttribute('title'), llm.presetFiblab);
  assert.equal(await page.getByText(guide.keyHint).count(), 0);
});

test('model list follows credentials, ignores late replies and supports refresh across steps', async t => {
  const page = await openView(t, 'configPage');
  const { setupGuide: guide, llm } = require('../src/webview/i18n/locales/en-US.json').configPage;
  await page.setViewportSize({ width: 980, height: 780 });
  const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
  const button = name => page.getByRole('button', { name });
  const back = page.locator('.as-guide-actions').getByRole('button', { name: guide.actionPrev });
  const requests = () => page.evaluate(() => window.requests.filter(m => m.command === 'fetchClaudeModels'));
  const reply = ({ providerId, requestId }, id) =>
    send({ command: 'claudeModelsResult', providerId, requestId, success: true, models: [{ id }] });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'initialConfig', config: { llmApiBase: 'https://example.invalid/v1' } });
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true } });
  await button(guide.actionManual).click();
  for (const key of ['first-same', 'second-same']) {
    await page.locator('#llmApiKey').fill(key);
    await button(guide.chooseModel).click();
    await page.waitForFunction(k => window.requests.some(m => m.command === 'fetchClaudeModels' && m.apiKey === k), key);
    if (key === 'first-same') await back.click();
  }
  const [first, second] = await requests();
  await reply(second, 'current-model');
  await reply(first, 'obsolete-model');
  await page.locator('.as-guide .ant-tag-success').waitFor();
  await back.click();
  await button(guide.chooseModel).click();
  await page.locator('#llmModel').click();
  const menu = page.locator('.ant-select-dropdown:visible .ant-select-item-option');
  await menu.getByText('current-model', { exact: true }).click();
  await button(llm.fetchModels).click();
  assert.equal((await requests()).length, 3);
  await reply((await requests())[2], 'updated-model');
  await page.locator('#llmModel').click();
  await menu.getByText('updated-model', { exact: true }).click();
});

test('advanced model choices preserve the format and enforce temperature limits', async t => {
  const page = await openView(t, 'configPage');
  const { thinking, pageTabs } = require('../src/webview/i18n/locales/en-US.json').configPage;
  await page.setViewportSize({ width: 950, height: 800 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await page.evaluate(() => {
    window.postMessage({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } }, '*');
    window.postMessage({ command: 'initialConfig', config: {} }, '*');
  });
  await page.getByRole('tab', { name: pageTabs.simulation, exact: true }).click();
  await page.getByText(thinking.advanced, { exact: true }).click();
  const panel = page.locator('.as-model-options:visible');
  for (const mode of [thinking.on, thinking.off, thinking.inheritDefault]) {
    await panel.getByText(mode, { exact: true }).first().click();
    await panel.locator('.ant-segmented-item-selected').getByText(mode, { exact: true }).waitFor();
  }
  const temperature = panel.locator('#llmTemperature');
  for (const value of ['-0.1', '0', '2.1', '2', 'abc', '']) {
    await temperature.fill(value);
    await panel.getByText(thinking.temperatureRange).waitFor({ state: ['0', '2', ''].includes(value) ? 'hidden' : 'visible' });
  }
  const choose = async (id, label) => {
    await panel.locator('#' + id).click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').getByText(label, { exact: true }).click();
  };
  for (const format of ['thinking.type', 'enable_thinking', 'chat_template_kwargs.enable_thinking', thinking.standard, 'reasoning.enabled']) {
    await choose('llmThinkingFormat', format);
  }
  await choose('llmApiType', 'Anthropic Messages');
  await panel.locator('#llmThinkingFormat').waitFor({ state: 'hidden' });
  await choose('llmApiType', 'OpenAI Chat Completions');
  await panel.getByText('reasoning.enabled', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 950);
});

test('model help explains blocked validation on demand and clears outdated fetch errors', async t => {
  const page = await openView(t, 'configPage');
  const { configPage, claudeCodeConfig } = require('../src/webview/i18n/locales/en-US.json');
  await page.setViewportSize({ width: 960, height: 760 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await page.evaluate(() => {
    window.postMessage({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } }, '*');
    window.postMessage({ command: 'initialConfig', config: { llmApiBase: 'https://example.invalid/v1' } }, '*');
  });
  await page.getByRole('tab', { name: configPage.pageTabs.simulation, exact: true }).click();
  const reason = page.getByText(configPage.notifications.apiKeyMissing, { exact: true });
  assert.equal(await reason.isVisible(), false);
  await page.locator('.as-model-controls .as-blocked-action').focus();
  await reason.waitFor();
  const key = page.locator('#llmApiKey');
  await key.fill('dummy-key');
  await reason.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'fetchClaudeModels'));
  await page.evaluate(() => {
    const { providerId, requestId } = window.requests.findLast(m => m.command === 'fetchClaudeModels');
    window.postMessage({ command: 'claudeModelsResult', providerId, requestId, success: false, error: 'auth_failed' }, '*');
  });
  const error = page.getByRole('alert').filter({ hasText: claudeCodeConfig.modelsFetchErrors.auth_failed });
  await error.waitFor();
  await key.fill('replacement-key');
  assert.equal(await error.isVisible(), false);
});

test('guide explains manual setup and opens each optional setting without saving', async t => {
  const page = await openView(t, 'configPage');
  const strings = require('../src/webview/i18n/locales/en-US.json').configPage;
  const guide = strings.setupGuide;
  await page.setViewportSize({ width: 980, height: 800 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await page.evaluate(() => {
    window.postMessage({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true } }, '*');
    window.postMessage({ command: 'initialConfig', config: {} }, '*');
  });
  const button = name => page.getByRole('button', { name });
  await page.getByText(guide.importQuestion).click();
  await page.getByText(guide.importHelp).waitFor();
  await button(guide.actionManual).click();
  await page.getByText(guide.credentialsQuestion).click();
  await page.getByText(guide.keyHelp).waitFor();
  await button(guide.exitWizard).click();
  const send = data => page.evaluate(message => window.postMessage(message, '*'), data);
  await send({ command: 'initialConfig', config: { llmApiKey: 'example', llmApiBase: 'https://example.invalid/v1' } });
  for (const [topic, label] of Object.entries({
    models: strings.coder.shortTitle, embedding: strings.advanced.embedding.shortTitle,
    python: strings.python.title, easypaper: 'EasyPaper', literature: strings.pageTabs.literature, claude: strings.pageTabs.cli,
  })) {
    await button(strings.more).click();
    await page.getByRole('menuitem', { name: guide.rerunWizard }).click();
    await page.getByText(guide.optionalSettings, { exact: true }).click();
    await page.locator('.as-guide-topics').getByRole('button', { name: guide[topic] }).click();
    await page.locator('.as-guide').waitFor({ state: 'hidden' });
    await page.getByRole('tab', { name: label, selected: true }).first().waitFor();
    const tour = page.locator('.as-walkthrough');
    const total = ['models', 'embedding'].includes(topic) ? 5 : 4;
    const next = tour.getByRole('button', { name: guide.next, exact: true });
    for (let n = 1; n <= total - 2; n++) {
      await tour.getByText(`${n} / ${total}`, { exact: false }).waitFor();
      await page.locator('.as-guide-highlight:visible').first().waitFor();
      if (n === 1 && topic === 'models') {
        assert.equal(await next.isDisabled(), true);
        await button(strings.coder.customize).click();
      }
      await next.click();
    }
    await tour.getByText(`${total - 1} / ${total}`, { exact: false }).waitFor();
    await page.locator('.as-guide-highlight:visible').first().waitFor();
    if (topic !== 'easypaper' && topic !== 'claude') {
      await tour.getByText(guide.actions.validate[topic], { exact: true }).waitFor();
      if (topic === 'literature') {
        await page.locator('#literatureSearchApiKey').fill('example');
      }
      const validate = page.locator('.as-validate:visible').first();
      const last = () => page.evaluate(() => window.requests.findLast(m => m.command.startsWith('validate')));
      assert.equal(await next.isDisabled(), true);
      await validate.click();
      let request = await last();
      assert.ok(Number.isInteger(request.requestId));
      const result = { command: topic === 'literature' ? 'literatureValidationResult' : 'validationResult',
        llmType: topic === 'models' ? 'coder' : topic, success: true, requestId: request.requestId };
      if (topic === 'python') {
        assert.equal(request.command, 'validatePython');
        await page.locator('#pythonPath').fill('/second/python');
        await validate.click();
        request = await last();
        assert.notEqual(request.requestId, result.requestId);
        await send(result);
        await tour.getByText(guide.actions.validate.python, { exact: true }).waitFor();
      }
      await send({ ...result, requestId: request.requestId });
      await tour.getByText(guide.actions.verified).waitFor();
    }
    await next.click();
    await tour.getByText(`${total} / ${total}`, { exact: false }).waitFor();
    await page.locator('.as-guide-highlight:visible').first().waitFor();
    await tour.getByRole('button', { name: guide.returnWizard }).click();
    await button(guide.exitWizard).click();
  }
  const commands = await page.evaluate(() => window.requests.map(m => m.command));
  assert.equal(commands.filter(key => key.startsWith('validate')).length, 5);
  for (const command of ['saveConfig', 'markInitialSetupCompleted']) {
    assert.equal(commands.includes(command), false, command);
  }
});

test('model and validation controls keep their widths across long labels, loading and retry', async t => {
  const page = await openView(t, 'configPage');
  const strings = require('../src/webview/i18n/locales/en-US.json').configPage;
  const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
  await page.setViewportSize({ width: 960, height: 720 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: {
    llmApiBase: 'https://example.invalid/v1', llmApiKey: 'dummy', llmModel: 'sample-'.repeat(40),
  } });
  await page.getByRole('tab', { name: strings.pageTabs.simulation, exact: true }).click();
  const model = page.locator('.as-default-model');
  const controls = model.locator('.as-model-controls .ant-select, .as-model-controls .ant-btn');
  const widths = () => controls.evaluateAll(nodes => nodes.map(el => el.offsetWidth));
  const action = model.locator('.as-validate');
  await action.waitFor();
  const initial = await widths();
  assert.equal(initial.length, 3);
  for (const success of [false, true]) {
    await action.click();
    await action.getByText(strings.validating).waitFor();
    assert.deepEqual(await widths(), initial);
    const requestId = await page.evaluate(() => window.requests.findLast(m => m.command === 'validateConfig').requestId);
    await send({ command: 'validationResult', llmType: 'default', requestId, success, error: success ? undefined : 'Try again' });
    await action.getByText(success ? strings.validationSuccess : strings.revalidate).waitFor();
    assert.deepEqual(await widths(), initial);
  }
  const edit = page.getByRole('button', { name: strings.llm.editConnection });
  const before = (await edit.boundingBox()).width;
  await edit.click();
  assert.equal((await page.getByRole('button', { name: strings.llm.hideConnection }).boundingBox()).width, before);
});

const ts = require('typescript');
const vm = require('node:vm');
function loadViewer(name, modules) {
  const src = fs.readFileSync(path.resolve(__dirname, '../src', name + '.ts'), 'utf8');
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.compileFunction(outputText, ['exports', 'require'])(exports, key => modules[key]);
  return exports;
}

test('copy feedback never changes the structured data toolbar, including on clipboard denial', async t => {
  const { structuredDataHtml } = loadViewer('structuredDataViewer', { './viewerUi': loadViewer('viewerUi', {}) });
  const page = await browser.newPage({ viewport: { width: 760, height: 640 } });
  t.after(() => page.close());
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async text => { window.copied = text; } },
  }));
  await page.setContent(structuredDataHtml({ name: 'city' }, null, '/demo/data.yaml', false, 'name: city'));
  const widths = () => page.locator('.tools button').evaluateAll(nodes => nodes.map(el => el.offsetWidth));
  const before = await widths();
  await page.locator('#copyBtn').click();
  assert.equal(await page.evaluate(() => window.copied), 'name: city');
  assert.deepEqual(await widths(), before);
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('denied'); }; });
  await page.locator('#copyPathBtn').click();
  assert.match(await page.locator('.copy-notice').innerText(), /permission/);
  assert.deepEqual(await widths(), before);
});

test('color themes preview in place without losing the wizard draft or overriding high contrast', async t => {
  const page = await openView(t, 'configPage');
  const strings = require('../src/webview/i18n/locales/en-US.json').configPage;
  const button = name => page.getByRole('button', { name });
  await page.setViewportSize({ width: 1150, height: 760 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await page.evaluate(() => {
    window.postMessage({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true } }, '*');
    window.postMessage({ command: 'initialConfig', config: {} }, '*');
  });
  await button(strings.more).click();
  await page.getByRole('menuitem', { name: strings.colorTheme }).click();
  await page.waitForFunction(() => window.requests.some(m => m.command === 'selectColorTheme'));
  await button(strings.setupGuide.actionManual).click();
  await page.locator('#llmApiKey').fill('unsaved');
  await page.locator('.as-guide-stage').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const field = page.locator('#llmApiBase');
  const bounds = await field.boundingBox();
  for (const mode of ['light', 'dark', 'high-contrast']) {
    await page.evaluate(mode => {
      document.body.className = 'vscode-' + mode;
      document.body.style.cssText = '--vscode-textLink-foreground:#ffcc55;--vscode-button-background:#112233;--vscode-editor-background:#171717;--vscode-editor-foreground:#fafafa';
    }, mode);
    const colors = new Set();
    for (const theme of ['pine', 'ocean', 'iris', 'clay', 'vscode']) {
      await page.evaluate(theme => window.postMessage({ type: 'extensionThemeChanged', theme }, '*'), theme);
      await page.waitForFunction(theme => document.body.dataset.asTheme === theme, theme);
      colors.add(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--as-accent').trim()));
      assert.deepEqual(await field.boundingBox(), bounds);
      assert.equal(await page.locator('#llmApiKey').inputValue(), 'unsaved');
    }
    assert.equal(colors.size, mode === 'high-contrast' ? 1 : 5);
  }
  assert.equal(await page.evaluate(() => window.requests.some(m =>
    ['fetchClaudeModels', 'saveConfig', 'validateConfig'].includes(m.command))), false);
});

test('guided save and start waits for a successful write and checks the topic again', async t => {
  const page = await openView(t, 'configPage', { immediateStart: true });
  const strings = require('../src/webview/i18n/locales/en-US.json').configPage;
  const guide = strings.setupGuide;
  const button = name => page.getByRole('button', { name });
  const send = data => page.evaluate(message => window.postMessage(message, '*'), data);
  const count = key => page.evaluate(key => window.requests.filter(m => m.command === key).length, key);
  await page.setViewportSize({ width: 1150, height: 720 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasTopic: true } });
  await send({ command: 'initialConfig', config: { llmModel: 'test', llmApiBase: 'https://example.invalid/v1' } });
  await button(guide.actionManual).click();
  await page.locator('#llmApiKey').fill('dummy-key');
  await button(guide.chooseModel).click();
  await button(guide.actionValidate).click();
  const validation = await page.evaluate(() => window.requests.find(m => m.command === 'validateConfig'));
  await send({ command: 'validationResult', llmType: 'default', requestId: validation.requestId, success: true });
  await button(guide.review).click();
  await button(strings.saveAndStart).click();
  assert.equal(await count('startSavedBackend'), 0);
  await send({ command: 'saveResult', success: false, error: 'Cannot write' });
  await page.getByText('Cannot write').waitFor();
  assert.equal(await count('startSavedBackend'), 0);
  await button(strings.saveAndStart).click();
  await send({ command: 'saveResult', success: true, needsInit: true });
  await button(guide.initialize).waitFor();
  assert.equal(await count('startSavedBackend'), 0);
  await page.locator('.as-guide-actions').getByRole('button', { name: guide.actionPrev }).click();
  assert.equal(await button(strings.saveAndStart).count(), 0);
  // The shortcut is available again only after the topic exists.
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasTopic: true } });
  await button(strings.saveAndStart).click();
  await send({ command: 'saveResult', success: true, needsInit: false });
  await page.getByText(guide.doneTitle).waitFor();
  assert.equal(await count('startSavedBackend'), 1);
  assert.equal(await count('saveConfig'), 3);
  assert.equal(await count('validateConfig'), 1);
});

test('Web import requires a fresh opt-in for each CLI on each import', async t => {
  const page = await openView(t, 'configPage');
  const labels = require('../src/webview/i18n/locales/en-US.json').configPage.webImport;
  const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
  await page.setViewportSize({ width: 1150, height: 720 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: {} });
  const dialog = page.getByRole('dialog', { name: labels.confirmTitle });
  const claude = dialog.getByRole('checkbox', { name: labels.applyClaude });
  const codex = dialog.getByRole('checkbox', { name: labels.applyCodex });
  for (const choice of [null, codex, claude, null]) {
    await page.getByRole('button', { name: labels.button }).click();
    await send({ command: 'webConfigImported', config: { llmModel: 'sample' },
      gatewayProvider: { name: 'Test', baseUrl: 'https://example.invalid', model: 'test', codexModel: 'test' } });
    await dialog.waitFor();
    assert.equal(await claude.isChecked(), false);
    assert.equal(await codex.isChecked(), false);
    if (choice) await choice.check();
    await dialog.getByRole('button', { name: labels.confirmApply }).click();
    const message = await page.evaluate(() => window.requests.findLast(m => m.command === 'gatewayUpsertWebImportProvider'));
    assert.deepEqual(message, { command: 'gatewayUpsertWebImportProvider', applyClaude: choice === claude, applyCodex: choice === codex });
    await send({ command: 'webConfigApplyResult', success: true });
    await dialog.waitFor({ state: 'hidden' });
  }
});

test('table pages preserve cross-page order, extra fields, source delimiters and empty states', async t => {
  const { CsvViewer } = loadViewer('csvViewer', { './viewerUi': loadViewer('viewerUi', {}) });
  const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
  t.after(() => page.close());
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async text => { window.copied = text; } },
  }));
  const rows = Array.from({ length: 205 }, (_, i) => [String(i), '城市\t"City"']);
  rows[204].push('</script> extra');
  await page.setContent(CsvViewer.buildHtml([['id', 'name'], ...rows], null, false, 'demo.tsv', false));
  assert.equal(await page.locator('tbody tr').count(), 100);
  await page.locator('#next').click();
  assert.equal(await page.locator('td').first().textContent(), '100');
  await page.locator('th button').first().click({ clickCount: 2 });
  assert.equal(await page.locator('td').first().textContent(), '204');
  await page.locator('input').fill('city');
  await page.locator('#copyBtn').click();
  const lines = (await page.evaluate(() => window.copied)).split('\n');
  assert.equal(lines.length, 206);
  assert.equal(lines[1], '204\t"城市\t""City"""\t</script> extra');
  await page.locator('input').fill('extra');
  assert.equal(await page.locator('td').last().textContent(), '</script> extra');
  assert.ok(await page.locator('#next').isHidden());
  await page.locator('input').fill('missing');
  assert.ok(await page.locator('#empty').isVisible());
  assert.ok(await page.locator('#copyBtn').isDisabled());
});

test('JSONL searches all records before expansion and copies in line format', async t => {
  const { structuredDataHtml } = loadViewer('structuredDataViewer', { './viewerUi': loadViewer('viewerUi', {}) });
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async text => { window.copied = text; } },
  }));
  const rows = Array.from({ length: 201 }, (_, id) => ({ id }));
  await page.setContent(structuredDataHtml(rows, null, 'demo.jsonl', false));
  assert.equal(await page.locator('details').count(), 101);
  assert.equal(await page.locator('.snippet').first().textContent(), 'id: 0');
  await page.locator('input').fill('200');
  assert.match(await page.locator('#tree').innerText(), /\$\[200\]\.id/);
  assert.equal(await page.locator('output').textContent(), '1 match');
  await page.locator('input').fill('');
  await page.getByText('Show more').click();
  assert.equal(await page.locator('details').count(), 201);
  await page.locator('#copyBtn').click();
  assert.equal(await page.evaluate(() => window.copied), rows.map(row => JSON.stringify(row)).join('\n'));
});

async function participantPage(t, pairs) {
  const page = await openView(t, 'initConfig');
  await page.setViewportSize({ width: 960, height: 720 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestData'));
  await page.evaluate(rows => window.postMessage({ command: 'initialData', version: 2, text: JSON.stringify({
    agents: [{ agent_id: 1, agent_type: 'Resident', kwargs: { name: 'Participant 1' } }],
    env_modules: [{ module_type: 'SimpleSocialSpace', kwargs: {
      agent_id_name_pairs: rows, extra: [5, 'text', false],
    } }],
  }) }, '*'), pairs);
  await page.getByText('SimpleSocialSpace', { exact: true }).click();
  await page.getByRole('button', { name: 'Add participant' }).waitFor();
  return page;
}

test('participants keep ID, name and one delete action aligned and save intact pairs', async t => {
  const pairs = Array.from({ length: 4 }, (_, i) => [i + 1, 'Participant ' + (i + 1)]);
  const page = await participantPage(t, pairs);
  const rows = page.locator('.as-participant-row:not(.as-participant-labels)');
  assert.equal(await rows.count(), 4);
  assert.equal(await rows.locator('button').count(), 4);
  await page.getByLabel('Participant name, row 4').fill('Long name '.repeat(18));
  for (const width of [680, 960, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const positions = await rows.evaluateAll(items => items.map(el =>
      [...el.querySelectorAll('input,button')].map(control => {
        const rect = control.getBoundingClientRect();
        return [rect.x, rect.y + rect.height / 2];
      })));
    for (const row of positions) {
      assert.equal(row.length, 3);
      assert.deepEqual(row.map(([x]) => x), positions[0].map(([x]) => x));
      assert.ok(row.every(([, y]) => Math.abs(y - row[0][1]) <= 1));
    }
    const buttons = await page.locator('.as-param-row > button').evaluateAll(items =>
      items.map(el => el.getBoundingClientRect().x));
    assert.equal(new Set(buttons).size, 1);
    const column = await page.locator('.as-param-remove').evaluateAll(controls =>
      controls.map(el => el.getBoundingClientRect().x));
    assert.equal(column.length, 9); // Module, four participants, three ordinary values and one agent.
    assert.ok(Math.max(...column) - Math.min(...column) <= 1, JSON.stringify(column));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  await page.getByRole('button', { name: 'Remove participant in row 2' }).click();
  assert.equal(await rows.count(), 3);
  await page.getByRole('button', { name: 'Add participant' }).click();
  assert.equal(await page.getByLabel('Participant ID, row 4').inputValue(), '2');
  await page.getByLabel('Participant name, row 4').fill('New member');
  await page.getByLabel('Participant ID, row 4').fill('42');
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.requests.some(m => m.command === 'save'));
  const msg = await page.evaluate(() => window.requests.find(m => m.command === 'save'));
  assert.deepEqual(JSON.parse(msg.content).env_modules[0].kwargs, {
    agent_id_name_pairs: [pairs[0], pairs[2], [4, 'Long name '.repeat(18)], [42, 'New member']],
    extra: [5, 'text', false],
  });
});

test('adding a participant reveals the new page and removing its only row returns to the previous page', async t => {
  const page = await participantPage(t, Array.from({ length: 10 }, (_, i) => [i + 1, 'P' + i]));
  await page.getByRole('button', { name: 'Add participant' }).click();
  assert.equal(await page.getByLabel('Participant ID, row 11').inputValue(), '11');
  await page.getByRole('button', { name: 'Remove participant in row 11' }).click();
  assert.equal(await page.getByLabel('Participant ID, row 10').inputValue(), '10');
});

test('gateway budget works before first use, keeps drafts, warns on plans and can be disabled', async t => {
  const page = await openView(t, 'configPage');
  const { claudeCodeConfig: strings } = require('../src/webview/i18n/locales/en-US.json');
  const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
  await page.setViewportSize({ width: 960, height: 780 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: {} });
  await send({ command: 'showGatewayUsage' });
  await send({ command: 'gatewayUsageData', records: [], budget: null });
  const dialog = page.getByRole('dialog');
  const button = name => dialog.getByRole('button', { name });
  await button(strings.budgetSet).click();
  assert.equal(await button(strings.budgetSave).isDisabled(), true);
  await dialog.getByText(strings.budgetDaily, { exact: true }).click();
  const amount = dialog.getByLabel(strings.budgetLimit);
  await amount.fill('10');
  await send({ command: 'gatewayUsageData', records: [], budget: null });
  await button(strings.budgetSave).click();
  const saved = () => page.evaluate(() => window.requests.filter(m => m.command === 'gatewaySaveBudget').at(-1).budget);
  assert.deepEqual(await saved(), { period: 'day', limitUsd: 10 });
  await send({ command: 'gatewayBudgetSaved', failed: true });
  await page.getByText(strings.budgetFailed).waitFor();
  assert.equal(Number(await amount.inputValue()), 10);
  await button(strings.budgetSave).click();
  const budget = { period: 'day', limitUsd: 10, spent: 8, missing: 0, historyFull: false, level: 80 };
  await send({ command: 'gatewayBudgetSaved', budget });
  const records = [{ ts: new Date().toISOString(), model: 'test', app: 'codex', source: 'proxy',
    inputTokens: 300, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0, reportedCostUsd: 8 }];
  await send({ command: 'gatewayUsageData', records, budget });
  await dialog.getByText('$2.00 left', { exact: true }).waitFor();
  await dialog.getByText(/exceed the current budget by \$798.00/).waitFor();
  await dialog.getByText('Claude', { exact: true }).first().click();
  await dialog.getByText('$2.00 left', { exact: true }).waitFor();
  await send({ command: 'gatewayUsageData', records, budget: { ...budget, missing: 1 } });
  await dialog.getByText(/lack usage or pricing/).waitFor();
  assert.equal(await dialog.getByText('$2.00 left', { exact: true }).count(), 0);
  await button(strings.budgetEdit).click();
  await button(strings.budgetOff).click();
  assert.equal(await saved(), null);
  await send({ command: 'gatewayBudgetSaved', budget: null });
  await button(strings.budgetSet).waitFor();
});

test('gateway pricing shows partial costs, saves overrides on acknowledgement and keeps failed edits', async t => {
  const page = await openView(t, 'configPage');
  const { claudeCodeConfig: s } = require('../src/webview/i18n/locales/en-US.json');
  const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
  await page.setViewportSize({ width: 1080, height: 850 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: {} });
  await send({ command: 'showGatewayUsage' });
  const records = ['alpha', 'beta', 'gamma'].map((model, i) => ({
    model, requestId: model, ts: new Date(Date.now() - (2 - i) * 86400000).toISOString(),
    app: 'codex', source: 'proxy', inputTokens: i === 1 ? 0 : 1000000,
    outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
  }));
  const remote = { alpha: { inputPerMillion: 2, outputPerMillion: 4 } };
  await page.waitForFunction(() => window.requests.some(m => m.command === 'gatewayGetUsage'));
  await send({ command: 'gatewayUsageData', records, prices: { custom: {}, remote } });
  const usage = page.getByRole('dialog').first();
  const plan = usage.getByRole('spinbutton', { name: s.usagePlan });
  const estimate = usage.locator('div[aria-live="polite"]').filter({ hasText: /average cost of/ });
  await estimate.getByText('$200.00', { exact: true }).waitFor();
  assert.match(await estimate.innerText(), /1 of 3 requests/);
  await plan.fill('10');
  await estimate.getByText('$20.00', { exact: true }).waitFor();
  const cost = usage.getByText(s.usageChartCost, { exact: true }).last();
  await cost.waitFor();
  assert.equal(await cost.locator('..').locator('input').isDisabled(), false);
  await cost.click();
  const chart = usage.getByRole('slider', { name: s.usageTrendTitle });
  await chart.waitFor();
  assert.equal(await chart.locator('circle').count(), 1);
  const edit = page.getByRole('dialog', { name: s.usagePricingTitle, exact: true });
  const open = () => usage.getByRole('button', { name: s.usagePricingTitle }).first().click();
  await open();
  await edit.getByText(s.usagePriceRemote, { exact: true }).waitFor();
  await edit.getByRole('row').filter({ hasText: 'gamma' }).getByRole('button').click();
  const inputs = edit.getByRole('spinbutton');
  await inputs.nth(0).fill('1.25');
  await inputs.nth(1).fill('0');
  await edit.getByRole('button', { name: s.usagePricingRefresh }).click();
  await edit.getByText(s.usagePriceRefreshing).waitFor();
  await send({ command: 'gatewayPricingData', refreshed: true, sources: [], remote, custom: {} });
  await edit.getByText(s.usagePriceOffline).waitFor();
  assert.equal(Number(await inputs.first().inputValue()), 1.25);
  const save = () => edit.getByRole('button', { name: s.usagePricingSave }).click();
  await save();
  await page.waitForFunction(() => window.requests.some(m => m.command === 'gatewaySavePricing'));
  const custom = await page.evaluate(() => window.requests.find(m => m.command === 'gatewaySavePricing').pricing);
  assert.deepEqual(JSON.parse(JSON.stringify(custom)), { gamma: { inputPerMillion: 1.25, outputPerMillion: 0 } });
  await send({ command: 'gatewayPricingSaved', failed: true });
  await edit.getByText(s.usagePricingFailed).waitFor();
  assert.equal(Number(await inputs.first().inputValue()), 1.25);
  await save();
  await send({ command: 'gatewayPricingSaved', custom, remote });
  await edit.waitFor({ state: 'hidden' });
  assert.equal(await chart.locator('circle').count(), 2);
  await estimate.getByText('$16.25', { exact: true }).waitFor();
  assert.match(await estimate.innerText(), /2 of 3 requests/);
  await open();
  assert.equal(Number(await inputs.first().inputValue()), 1.25);
  await edit.getByRole('button', { name: s.usagePricingReset }).click();
  await save();
  await page.waitForFunction(() => window.requests.some(m =>
    m.command === 'gatewaySavePricing' && Object.keys(m.pricing).length === 0));
  await send({ command: 'gatewayPricingSaved', custom: {}, remote });
  await edit.waitFor({ state: 'hidden' });
  await send({ command: 'gatewayUsageData', records, prices: { custom: {}, remote: {} } });
  await chart.waitFor({ state: 'hidden' });
  await usage.getByText(s.usagePlanNeedRates).waitFor();
  await send({ command: 'gatewayUsageData', records: [records[1]], prices: { custom: {}, remote: {} } });
  await usage.getByText(s.usagePlanNeedUsage).waitFor();
  assert.equal(await usage.getByRole('button', { name: s.usagePricingFix }).count(), 0);
  await send({ command: 'gatewayUsageData', records, prices: { custom: {}, remote: {} } });
  await usage.getByText(/Missing token usage: 1.*Missing model rates: 2/).waitFor();
  await usage.getByRole('button', { name: s.usagePricingFix }).click();
  await edit.getByText(s.usagePriceMissing).first().waitFor();
  await edit.getByRole('button', { name: s.usagePricingAdd }).click();
  await edit.getByRole('combobox').fill('  lab/custom:trial  ');
  await inputs.first().fill('0.00375');
  await inputs.nth(1).fill('0');
  await inputs.nth(2).fill('0.001');
  await save();
  await page.waitForFunction(() => window.requests.some(m => m.pricing?.['lab/custom:trial']));
  const rates = await page.evaluate(() => window.requests.filter(m => m.command === 'gatewaySavePricing').at(-1).pricing);
  assert.equal(rates['lab/custom:trial'].inputPerMillion, 0.00375);
  assert.equal(rates['lab/custom:trial'].cacheReadPerMillion, 0.001);
  await send({ command: 'gatewayPricingSaved', custom: rates, remote: {} });
  await edit.waitFor({ state: 'hidden' });
  await open();
  assert.equal(await edit.getByRole('combobox').inputValue(), 'lab/custom:trial');
  assert.equal(Number(await inputs.first().inputValue()), 0.00375);
});
