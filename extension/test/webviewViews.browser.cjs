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
    window.HELP_CONTENT = '# Guide\n\n- [Settings](command:aiSocialScientist.openConfigPage)\n- [Unknown](command:unregistered)';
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
  const input = page.locator('.skills-search input');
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

test('offline help exposes only registered shortcuts to keyboard users', async t => {
  const page = await openView(t, 'helpPage');
  await page.getByRole('button', { name: /Settings/ }).press('Space');
  assert.equal(await page.getByRole('button', { name: /Unknown/ }).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.requests), [
    { command: 'openCommand', commandId: 'aiSocialScientist.openConfigPage' },
  ]);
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
  await button(guide.retry).click();
  const retry = await last('validateConfig');
  assert.notEqual(retry.requestId, first.requestId);
  await send({ ...validation, requestId: retry.requestId, success: true });
  await page.getByText(guide.saveTitle).waitFor();
  assert.equal((await page.locator('body').innerText()).includes('dummy-key'), false);
  await button(guide.actionSave).click();
  const save = await last('saveConfig');
  assert.equal(save.guided, true);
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
  await button(guide.review).click();
  await button(guide.actionPrev).click();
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
  await edit.click();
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
    await page.getByText(guide.keyHint, { exact: true }).waitFor();
    assert.equal(await page.locator('.as-guide .ant-alert:visible').count(), 0);
  };
  await choose(llm.presetDeepseek);
  const fields = page.locator('.as-model-credentials');
  const y = await fields.evaluate(row => row.offsetTop);
  const width = (await provider.boundingBox()).width;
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
  await page.getByRole('button', { name: guide.actionPrev }).click();
  assert.equal(await key.inputValue(), 'example-key');
  assert.equal(await provider.locator('.ant-select-content').getAttribute('title'), llm.presetFiblab);
  assert.equal(await page.getByText(guide.keyHint).count(), 0);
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
    await tour.getByText('1 / 3', { exact: false }).waitFor();
    await page.locator('.as-guide-highlight:visible').first().waitFor();
    if (topic === 'models') await button(strings.coder.customize).click();
    const next = tour.getByRole('button', { name: guide.next, exact: true });
    await next.click();
    await tour.getByText('2 / 3', { exact: false }).waitFor();
    if (topic === 'easypaper' || topic === 'claude') {
      await next.click();
    } else {
      await tour.getByText(guide.actions.validate[topic], { exact: true }).waitFor();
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
        await tour.getByText('2 / 3', { exact: false }).waitFor();
      }
      await send({ ...result, requestId: request.requestId });
    }
    await tour.getByText('3 / 3', { exact: false }).waitFor();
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
  await button(strings.saveAndStart).click();
  assert.equal(await count('startSavedBackend'), 0);
  await send({ command: 'saveResult', success: false, error: 'Cannot write' });
  await page.getByText('Cannot write').waitFor();
  assert.equal(await count('startSavedBackend'), 0);
  await button(strings.saveAndStart).click();
  await send({ command: 'saveResult', success: true, needsInit: true });
  await button(guide.initialize).waitFor();
  assert.equal(await count('startSavedBackend'), 0);
  await button(guide.actionPrev).click();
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
