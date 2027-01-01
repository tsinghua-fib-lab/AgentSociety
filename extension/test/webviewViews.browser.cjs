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

async function openView(t, name, { language = 'en-US', allConsoleErrors = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 360, height: 760 } });
  const errors = [];
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if ((allConsoleErrors && message.type() === 'error') || /Link error|Compilation error/.test(message.text())) {
      errors.push(message.text());
    }
  });
  await page.route('**/*', route => route.abort());
  await page.setContent(`<!doctype html><html lang="en"><head>
    <style>${name === 'replay' ? replayCss : ''}</style></head>
    <body class="vscode-light"><div id="root"></div></body></html>`);
  await page.evaluate(lang => {
    window.__AS_LANG__ = lang;
    window.requests = [];
    window.acquireVsCodeApi = () => ({
      getState: () => undefined,
      setState: () => {},
      postMessage(message) {
        window.requests.push(message);
        const send = data => window.postMessage(data, '*');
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
  }, language);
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
});

test('marketplace presets are opt-in, target-specific and saved only on request', async t => {
  const page = await openView(t, 'skillMarketplace');
  await page.setViewportSize({ width: 1120, height: 810 });
  const requests = type => page.evaluate(type => window.requests.filter(r => r.type === type).map(r => r.payload), type);
  await page.getByRole('heading', { name: 'survey' }).waitFor();
  assert.deepEqual(await requests('refreshMarketplace'), []);
  const open = page.getByRole('button', { name: 'Sources', exact: true });
  const dialog = page.getByRole('dialog');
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
});

test('module editor validates parameters and protects unsaved drafts', async t => {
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
  await editor.fill('[]');
  assert.equal(await save.isDisabled(), true);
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

test('opening just the assistants leaves the workspace and backend untouched', async t => {
  const page = await openView(t, 'configPage');
  const guide = require('../src/webview/i18n/locales/en-US.json').configPage.setupGuide;
  const send = data => page.evaluate(message => window.postMessage(message, '*'), data);
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: false } });
  await send({ command: 'initialConfig', config: {} });
  await send({ command: 'openSetupWizard' });
  await page.getByRole('button', { name: guide.agentsOnly }).click();
  await page.locator('.as-agent-hub').waitFor();
  const commands = await page.evaluate(() => window.requests.map(m => m.command));
  for (const action of ['saveConfig', 'initializeProject', 'startSavedBackend', 'startBackend', 'markInitialSetupCompleted']) {
    assert.equal(commands.includes(action), false, action);
  }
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
  assert.equal(await button(guide.chooseModel).isDisabled(), true);
  await page.locator('#llmApiKey').fill('dummy-key');
  await button(guide.chooseModel).click();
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
  assert.equal(await last('saveConfig'), undefined);
  await button(guide.review).click();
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

async function assertImportDialogFits(dialog) {
  const issues = await dialog.evaluate(node => {
    const issues = [];
    const rect = node.getBoundingClientRect();
    if (rect.left < 0 || rect.right > window.innerWidth) issues.push('dialog exceeds viewport');
    for (const element of node.querySelectorAll('.ant-modal-content, .ant-modal-body, .ant-modal-footer')) {
      if (element.scrollWidth > element.clientWidth + 1) issues.push(element.className + ' overflows horizontally');
    }
    for (const element of node.querySelectorAll('p, summary, dt, dd, code, .ant-checkbox-label, .ant-btn > span')) {
      if (!element.getClientRects().length) continue;
      const range = document.createRange();
      range.selectNodeContents(element);
      if (Array.from(range.getClientRects()).some(r => r.left < rect.left || r.right > rect.right)) {
        issues.push('clipped text ' + element.textContent);
      }
    }
    return issues;
  });
  assert.deepEqual(issues, []);
}

for (const language of ['en-US', 'zh-CN']) {
  test(`Web import wizard preselects workspace settings and the gateway, leaving CLIs optional in ${language}`, async t => {
    const page = await openView(t, 'configPage', { language, allConsoleErrors: true });
    const { webImport: labels, setupGuide: guide } = require(`../src/webview/i18n/locales/${language}.json`).configPage;
    const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
    await page.setViewportSize({ width: 320, height: 670 });
    await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
    await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true } });
    await send({ command: 'initialConfig', config: {} });
    const start = page.getByRole('button', { name: labels.guidedButton });
    const dialog = page.getByRole('dialog', { name: labels.confirmTitle });
    const preview = {
      command: 'webConfigImported', hasWorkspace: true, substituted: true,
      gatewayProxyTargets: { claude: true, codex: false },
      config: { llmModel: 'deepseek-v3.2', coderLlmModel: 'qwen3-coder-plus',
        embeddingModel: 'text-embedding-3-small', embeddingDims: 1536, literatureSearchMcpUrl: 'https://example.invalid/mcp/' },
      easyPaperConfig: { llmModelName: 'qwen3-235b-a22b', vlmModel: 'qwen3-vl-32b-instruct' },
      gatewayProvider: { name: 'AgentSociety Web', baseUrl: 'https://example.invalid/' + 'x'.repeat(120),
        model: 'claude-sonnet-4-5', sonnetModel: 'sonnet', opusModel: 'opus', fableModel: 'fable', haikuModel: 'haiku',
        codexModel: 'gpt-5.2-codex', codexContextWindow: 400000 },
    };
    await start.click();
    await send(preview);
    const confirm = dialog.getByRole('button', { name: labels.confirmApply });
    await confirm.waitFor();
    const checkbox = name => dialog.getByRole('checkbox', { name });
    const checkDefaults = async () => {
      for (const name of [labels.sectionGateway, labels.sectionSimulation, labels.sectionEasyPaper]) {
        assert.equal(await checkbox(name).isChecked(), true);
      }
      for (const name of [labels.applyClaude, labels.applyCodex]) {
        assert.equal(await checkbox(name).isChecked(), false);
      }
    };
    await checkDefaults();
    assert.equal(await dialog.locator('.as-import-row').count(), 5);
    for (const value of ['AgentSociety Web', preview.gatewayProvider.baseUrl, 'claude-sonnet-4-5', 'sonnet', 'opus',
      'fable', 'haiku', 'gpt-5.2-codex', '400,000', 'deepseek-v3.2', 'qwen3-coder-plus',
      'text-embedding-3-small · 1536', preview.config.literatureSearchMcpUrl, 'qwen3-235b-a22b', 'qwen3-vl-32b-instruct']) {
      assert.equal(await dialog.locator('code').getByText(value, { exact: true }).isVisible(), true, value);
    }
    await dialog.getByText(labels.substituted).waitFor();
    await assertImportDialogFits(dialog);
    await checkbox(labels.sectionEasyPaper).uncheck();
    await checkbox(labels.applyCodex).check();
    assert.equal(await dialog.getByText(labels.proxyHint).count(), 0);
    await checkbox(labels.sectionGateway).uncheck();
    assert.equal(await checkbox(labels.applyCodex).isChecked(), false);
    await checkbox(labels.sectionSimulation).uncheck();
    assert.equal(await confirm.isDisabled(), true);
    await checkbox(labels.applyClaude).check();
    await dialog.getByText(labels.proxyHint).waitFor();
    await assertImportDialogFits(dialog);
    assert.equal(await checkbox(labels.sectionGateway).isChecked(), true);
    await dialog.getByRole('button', { name: labels.confirmCancel }).click();
    await dialog.waitFor({ state: 'hidden' });

    await start.click();
    await send({ ...preview, gatewayExists: true });
    await dialog.getByText(labels.gatewayExists).waitFor();
    assert.equal(await checkbox(labels.sectionGateway).count(), 0);
    await assertImportDialogFits(dialog);
    await confirm.click();
    const reused = await page.evaluate(() => window.requests.findLast(m => m.command === 'applyWebImport'));
    assert.deepEqual(reused.targets, { gateway: false, simulation: true, paper: true, claude: false, codex: false });
    await send({ command: 'webConfigApplyResult', success: false });
    await dialog.getByRole('button', { name: labels.confirmCancel }).click();
    await dialog.waitFor({ state: 'hidden' });

    await start.click();
    await send({ ...preview, gatewayExists: true, gatewayDuplicates: 2 });
    const merge = checkbox(labels.mergeDuplicates.replace('{{count}}', '2'));
    await merge.waitFor();
    assert.equal(await merge.isChecked(), false);
    await checkbox(labels.applyCodex).check();
    assert.equal(await merge.isChecked(), false);
    await checkbox(labels.applyCodex).uncheck();
    await merge.check();
    await confirm.click();
    const merged = await page.evaluate(() => window.requests.findLast(m => m.command === 'applyWebImport'));
    assert.deepEqual(merged.targets, { gateway: true, mergeDuplicates: true, simulation: true, paper: true, claude: false, codex: false });
    await send({ command: 'webConfigApplyResult', success: false });
    await dialog.getByRole('button', { name: labels.confirmCancel }).click();
    await dialog.waitFor({ state: 'hidden' });

    await start.click();
    await send({ ...preview, gatewayRepair: true });
    await checkbox(labels.repairGateway).waitFor();
    assert.equal(await checkbox(labels.repairGateway).isChecked(), false);
    await checkbox(labels.applyClaude).check();
    assert.equal(await checkbox(labels.repairGateway).isChecked(), true);
    await dialog.getByRole('button', { name: labels.confirmCancel }).click();
    await dialog.waitFor({ state: 'hidden' });

    await start.click();
    await send({ ...preview, existingFiles: { simulation: true, paper: true } });
    await checkDefaults();
    await dialog.getByText(/\.env, easypaper_config\.yaml/).waitFor();
    await assertImportDialogFits(dialog);
    await dialog.getByRole('button', { name: labels.confirmUpdate }).click();
    const request = await page.evaluate(() => window.requests.findLast(m => m.command === 'applyWebImport'));
    assert.deepEqual(request.targets, { gateway: true, simulation: true, paper: true, claude: false, codex: false });
    await send({ command: 'webConfigApplyResult', success: true, config: preview.config });
    await page.getByRole('heading', { name: guide.simulationTitle }).waitFor();
  });
}

test('Web import in settings starts empty and applies only the selected targets', async t => {
  const page = await openView(t, 'configPage', { allConsoleErrors: true });
  const labels = require('../src/webview/i18n/locales/en-US.json').configPage.webImport;
  const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
  await page.setViewportSize({ width: 360, height: 720 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: {} });
  const dialog = page.getByRole('dialog', { name: labels.confirmTitle });
  const checkbox = name => dialog.getByRole('checkbox', { name });
  const confirm = dialog.getByRole('button', { name: labels.confirmApply });
  const options = { gateway: labels.sectionGateway, simulation: labels.sectionSimulation,
    paper: labels.sectionEasyPaper, claude: labels.applyClaude, codex: labels.applyCodex };
  for (const choice of ['paper', 'codex', 'simulation', 'claude', 'gateway']) {
    await page.getByRole('button', { name: labels.button }).click();
    await send({ command: 'webConfigImported', hasWorkspace: true, existingFiles: { simulation: true, paper: false }, config: { llmModel: 'sample' },
      gatewayProxyTargets: { claude: true, codex: false },
      gatewayProvider: { name: 'Test', baseUrl: 'https://example.invalid', model: 'test', codexModel: 'test' } });
    await dialog.waitFor();
    await assertImportDialogFits(dialog);
    assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 0);
    assert.equal(await confirm.isDisabled(), true);
    const target = checkbox(options[choice]);
    await target.check();
    if (choice === 'codex' || choice === 'claude') {
      assert.equal(await checkbox(options.gateway).isChecked(), true);
      await target.uncheck();
      assert.equal(await confirm.isDisabled(), true);
      await target.check();
    }
    if (choice === 'simulation') {
      await checkbox(labels.applyClaude).check();
      await dialog.getByText(labels.proxyHint).waitFor();
      await dialog.getByText(labels.confirmDesc).waitFor();
      await assertImportDialogFits(dialog);
      await checkbox(labels.applyClaude).uncheck();
      assert.equal(await confirm.isDisabled(), true);
      await dialog.locator('.as-import-overwrite input').check();
    }
    await confirm.click();
    const message = await page.evaluate(() => window.requests.findLast(m => m.command === 'applyWebImport'));
    assert.deepEqual(message, { command: 'applyWebImport', targets: {
      gateway: ['gateway','claude','codex'].includes(choice), simulation: choice === 'simulation',
      paper: choice === 'paper', claude: choice === 'claude', codex: choice === 'codex',
    } });
    await send({ command: 'webConfigApplyResult', success: true });
    await dialog.waitFor({ state: 'hidden' });
  }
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

test('table export preserves cross-page order, extra fields and source delimiters', async t => {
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
});

test('participant edits preserve ID and name pairs and unrelated fields', async t => {
  const pairs = Array.from({ length: 4 }, (_, i) => [i + 1, 'Participant ' + (i + 1)]);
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
  await page.getByLabel('Participant name, row 4').fill('Renamed participant');
  await page.getByRole('button', { name: 'Remove participant in row 2' }).click();
  await page.getByRole('button', { name: 'Add participant' }).click();
  assert.equal(await page.getByLabel('Participant ID, row 4').inputValue(), '2');
  await page.getByLabel('Participant name, row 4').fill('New member');
  await page.getByLabel('Participant ID, row 4').fill('42');
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.requests.some(m => m.command === 'save'));
  const msg = await page.evaluate(() => window.requests.find(m => m.command === 'save'));
  assert.deepEqual(JSON.parse(msg.content).env_modules[0].kwargs, {
    agent_id_name_pairs: [pairs[0], pairs[2], [4, 'Renamed participant'], [42, 'New member']],
    extra: [5, 'text', false],
  });
});

test('price edits survive a refresh and failed save until the host confirms', async t => {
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
  const usage = page.locator('.as-usage-page');
  const edit = page.getByRole('region', { name: s.usagePricingTitle, exact: true });
  const open = () => usage.getByRole('button', { name: s.usagePricingTitle }).first().click();
  await open();
  await edit.getByRole('row').filter({ hasText: 'gamma' }).getByRole('button').click();
  const inputs = edit.getByRole('spinbutton');
  await inputs.nth(0).fill('1.25');
  await inputs.nth(1).fill('0');
  await edit.getByRole('button', { name: s.usagePricingRefresh }).click();
  await send({ command: 'gatewayPricingData', refreshed: true, sources: [], remote, custom: {} });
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
  await open();
  assert.equal(Number(await inputs.first().inputValue()), 1.25);
});

async function openHub(t, providers = []) {
  const page = await openView(t, 'configPage');
  const { configPage, claudeCodeConfig: labels, providerSetup: setup, agentHub: hub } = require('../src/webview/i18n/locales/en-US.json');
  const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
  const messages = name => page.evaluate(command => window.requests.filter(m => m.command === command), name);
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: {} });
  await send({ command: 'aiCliGatewayStatus', status: { running: false } });
  await send({ command: 'gatewayProvidersList', providers });
  await page.getByRole('tab', { name: configPage.pageTabs.cli, exact: true }).click();
  await page.waitForFunction(() => window.requests.some(m => m.command === 'claudeOfficialLogin'));
  await send({ command: 'claudeOfficialLoginStatus', status: 'signedOut', terminalOpen: false });
  const open = () => page.getByRole('button', { name: labels.providerAdd }).click();
  const panel = page.locator('.as-setup-panel');
  return { page, panel, send, messages, labels, setup, hub, open };
}

async function openProviderSetup(t, providers) {
  const ctx = await openHub(t, providers);
  await ctx.open();
  await ctx.panel.waitFor();
  return ctx;
}

test('provider setup checks explicitly and keeps the draft until a matching save succeeds', async t => {
  const { page, panel, messages, send, setup } = await openProviderSetup(t);
  const search = panel.getByPlaceholder(setup.searchAll);
  await search.fill('api.deepseek.com');
  assert.equal(await panel.locator('.as-setup-catalog button').count(), 1);
  await panel.getByText('DeepSeek', { exact: true }).click();
  assert.match(await panel.innerText(), /api.deepseek.com\/anthropic/);
  await panel.getByText('Codex', { exact: true }).first().click();
  const key = panel.locator('#as-setup-key');
  await key.fill('test-only');
  assert.equal((await messages('fetchClaudeModels')).length, 0);
  await panel.getByText(setup.verify, { exact: true }).click();
  const request = (await messages('fetchClaudeModels')).at(-1);
  assert.equal(request.baseUrl, 'https://api.deepseek.com');
  assert.equal(request.apiKind, 'openai');
  await send({ command: 'claudeModelsResult', success: true, providerId: request.providerId,
    requestId: request.requestId, models: [{ id: 'test-model' }] });
  await panel.locator('.as-fetch-status .ant-typography-success').waitFor();
  await panel.locator('#as-setup-model').fill('test-model');
  await panel.getByText(setup.saveOnly, { exact: true }).click();
  const saved = (await messages('gatewaySaveProvider')).at(-1);
  assert.equal(saved.provider.model, 'test-model');
  assert.equal(saved.provider.activeClaude || saved.provider.activeCodex, false);
  await send({ command: 'gatewayProvidersList', providers: [] });
  await send({ command: 'gatewayProviderSaveFailed', requestId: saved.requestId });
  assert.equal(await key.inputValue(), 'test-only');
  await panel.getByText(setup.saveOnly, { exact: true }).click();
  const next = (await messages('gatewaySaveProvider')).at(-1);
  assert.notEqual(saved.requestId, next.requestId);
  await send({ command: 'gatewayProvidersList', requestId: next.requestId, createdId: 'new',
    providers: [{ ...next.provider, id: 'new' }] });
  await panel.waitFor({ state: 'hidden' });
  await page.locator('.as-provider-list').getByText('DeepSeek', { exact: true }).waitFor();
});

test('provider setup keeps official API billing separate and validates remote gateway addresses', async t => {
  const { panel, setup, messages } = await openProviderSetup(t);
  await panel.getByText('OpenAI API', { exact: true }).click();
  await panel.getByText(setup.apiNotice).waitFor();
  assert.equal((await messages('codexDeviceLogin')).some(m => m.action === 'start'), false);
  const key = panel.locator('#as-setup-key');
  await key.fill('unused');
  await panel.getByRole('button', { name: setup.back }).click();
  await panel.getByText('Magpie', { exact: true }).click();
  assert.equal(await key.inputValue(), '');
  const address = panel.getByPlaceholder('https://gateway.example.com/v1');
  await address.fill('http://example.invalid/v1');
  await key.fill('discard');
  assert.equal(await panel.getByRole('button', { name: setup.verify }).isDisabled(), true);
  assert.equal(await panel.getByRole('button', { name: setup.saveOnly }).isDisabled(), true);
  await address.fill('http://127.0.0.1:3123/team/v1');
  assert.equal(await key.inputValue(), '');
  await key.fill('example');
  await panel.getByText(setup.saveOnly).click();
  const { provider } = (await messages('gatewaySaveProvider')).at(-1);
  assert.equal(provider.authMode, 'api');
  assert.equal(provider.codexWire, 'openai_responses');
  assert.equal(provider.usageQuery.mode, 'magpie');
  assert.equal(provider.activeCodex, false);
});

test('provider setup separates Claude sign-in from activation and reuses an existing subscription', async t => {
  const existing = { id: 'account', name: 'Claude', apiKey: '', authMode: 'subscription',
    apiKind: 'anthropic', baseUrl: 'https://api.anthropic.com', activeClaude: false };
  const { page, panel, messages, send, setup, labels } = await openProviderSetup(t, [existing]);
  await panel.getByText('Claude Code', { exact: true }).click();
  assert.equal(await panel.locator('input[type=password]').count(), 0);
  await panel.getByText(setup.loginClaude).click();
  assert.equal((await messages('claudeOfficialLogin')).at(-1).action, 'start');
  await send({ command: 'claudeOfficialLoginStatus', status: 'signedIn', terminalOpen: false });
  const use = page.locator('.as-official-account').getByText(labels.deviceLoginUseAccount, { exact: true });
  await use.waitFor();
  assert.equal((await messages('gatewayActivateProvider')).length, 0);
  await use.click();
  assert.deepEqual(await messages('gatewayActivateProvider'), [
    { command: 'gatewayActivateProvider', providerId: 'account', role: 'claude' },
  ]);
  assert.equal((await messages('gatewaySaveProvider')).length, 0);
});

test('provider setup offers device login for ChatGPT, waits for an explicit switch and creates no API key', async t => {
  const { page, panel, messages, send, labels } = await openProviderSetup(t);
  await panel.getByText('Codex · ChatGPT').click();
  await panel.getByRole('button', { name: labels.deviceLoginStart }).click();
  assert.equal((await messages('codexDeviceLogin')).at(-1).action, 'start');
  await send({ command: 'codexDeviceLoginState', state: { status: 'success' } });
  const use = page.locator('.as-device-login').getByText(labels.deviceLoginUseAccount, { exact: true });
  await use.waitFor();
  assert.equal((await messages('gatewaySaveProvider')).length, 0);
  await use.click();
  const { provider } = (await messages('gatewaySaveProvider')).at(-1);
  assert.equal(provider.authMode, 'subscription');
  assert.equal(provider.activeCodex, true);
  assert.equal(provider.activeClaude, false);
  assert.equal(provider.apiKey, '');
});

const hubDeepSeek = { id:'ds', name:'DeepSeek', apiKey:'sample-key', apiKind:'openai',authMode:'api',
  baseUrl:'https://api.deepseek.com',model:'deepseek-flash' };

test('agent hub keeps the provider list, balance checks and setup scoped to enabled clients', async t => {
  const claude = { id: 'anth', apiKind: 'anthropic', baseUrl: 'https://api.anthropic.com',
    name: 'Claude plan', authMode: 'subscription', apiKey: '' };
  const codex = { id: 'open', apiKind: 'openai', baseUrl: 'https://api.openai.com/v1',
    name: 'ChatGPT', authMode: 'subscription', activeCodex: true, apiKey: '' };
  const deep = { ...hubDeepSeek, activeClaude: true, activeCodex: false, codexModel: 'codex-only-model' };
  const { page, hub, panel, messages, send, open } = await openHub(t, [claude, codex, deep]);
  const main = page.locator('.as-provider-workspace');
  const client = main.locator('.as-client-bar');
  const list = main.locator('.as-provider-list');
  await send({ command: 'gatewayProvidersList', providers: [claude, codex, deep,
    { ...hubDeepSeek, id: 'web', name: 'Fiblab', baseUrl: 'https://llmapi.fiblab.net/v1' }] });
  const fiblab = list.locator('[data-group="remote"]').getByRole('article', { name: 'Fiblab' });
  await fiblab.getByRole('button', { name: 'Query quota' }).click();
  const query = (await messages('gatewayQueryProviderUsage')).find(q => q.providerId === 'web');
  assert.equal(query.force, true);
  await send({ ...query, command: 'gatewayProviderUsageResult', result: {
    ok: true, scope: 'key', plans: [{ name: 'LiteLLM', remaining: '—', used: '12.5', unit: 'CNY' }],
  } });
  await fiblab.getByText('Used 12.5 CNY').waitFor();
  await page.getByRole('button', { name: hub.accounts }).click();
  await page.locator('.as-account-list').getByText('Used 12.5 CNY').waitFor();
  await page.getByRole('button', { name: hub.providers, exact: true }).click();
  assert.equal(await list.getByText('ChatGPT').count(), 0);
  await client.getByText('Codex', { exact: true }).click();
  assert.deepEqual((await messages('gatewaySelectClient')).at(-1), { command: 'gatewaySelectClient', role: 'codex' });
  await list.getByText('codex-only-model').waitFor();
  assert.equal(await list.getByText('Claude plan').count(), 0);
  const deepRow = list.getByRole('article', { name: 'DeepSeek' });
  await deepRow.getByRole('button', { name: 'Switch to DeepSeek' }).click();
  assert.deepEqual(await messages('gatewayActivateProvider'), [
    { command: 'gatewayActivateProvider', providerId: 'ds', role: 'codex' },
  ]);
  await send({command: 'gatewayProvidersList', providers: [claude, codex, deep]});
  await page.getByRole('button', { name: hub.agents }).click();
  const toggle = page.getByRole('switch', { name: 'Enable Claude Code' });
  await toggle.click();
  assert.deepEqual(await messages('gatewaySetAgentEnabled'), [
    { command: 'gatewaySetAgentEnabled', tool: 'claude', enabled: false },
  ]);
  const mark = (await messages('gatewayQueryProviderUsage')).length;
  await send({ command: 'gatewayAgentPreferences', enabled: ['codex'], client: 'claude' });
  await page.getByRole('switch', { name: 'Enable Claude Code', checked: false }).waitFor();
  await page.getByRole('button', { name: hub.providers, exact: true }).click();
  assert.equal(await client.locator('.as-single-client').innerText(), 'Codex');
  assert.equal(await main.getByText('Claude Code', { exact: true }).count(), 0);
  await page.getByRole('button', { name: hub.accounts }).click();
  assert.equal(await page.locator('.as-account-list').getByText('Claude plan').count(), 0);
  await page.keyboard.press('Escape');
  await open();
  await panel.getByText('Codex · ChatGPT').waitFor();
  assert.equal(await panel.getByText('Claude Code').count(), 0);
  await panel.getByText('DeepSeek', { exact: true }).click();
  await panel.getByRole('checkbox', { name: 'Codex' }).waitFor();
  assert.equal(await panel.getByRole('checkbox', { name: 'Claude Code' }).count(), 0);
  assert.equal((await messages('gatewayQueryProviderUsage')).slice(mark).some(q => q.providerId === 'ds'), false);
  assert.deepEqual(await messages('gatewaySetRoute'), []);
  assert.equal(await page.getByRole('dialog').count(), 0);
});

test('agent hub batch reports partial failures, keeps old totals on failed refresh and clears changed credentials',async t=>{
  const providers=[hubDeepSeek,{...hubDeepSeek,id:'or',name:'Router',baseUrl:'https://openrouter.ai/api/v1'}];
  const {page,send,messages,hub,labels}=await openHub(t,providers);
  await page.getByRole('button',{name:hub.accounts}).click();
  const panel=page.locator('.as-agent-panel');
  const requests=()=>messages('gatewayQueryProviderUsage');
  const refresh=panel.getByText(hub.refreshAll.replace('{{count}}','2'));
  await refresh.click();
  const initial=await requests();
  assert.deepEqual(initial.map(m=>m.providerId),['ds','or']);
  const respond=(request,result)=>send({...request,command:'gatewayProviderUsageResult',result});
  const ok={ok:true,scope:'balance',fetchedAt:'2026-12-30T10:00:00Z',plans:[{name:'USD',unit:'USD',remaining:'12.50'}]};
  const fail={ok:false,error:'timeout'};
  await respond(initial[1],{ok:true,scope:'key',plans:[{remaining:'—',used:'$4.25',unit:'USD'}]});
  await panel.getByText(/\$4\.25/).waitFor();
  assert.doesNotMatch(await panel.innerText(),/— USD|— left/);
  await respond(initial[0],ok);
  await panel.getByText(/12\.50 USD/).waitFor();
  await refresh.click();
  const current=(await requests()).slice(-2);
  await respond(initial[0],{...ok,plans:[{remaining:'9999'}]});
  await respond(current[0],fail);
  await respond(current[1],fail);
  await panel.getByText(labels.providerUsageErrors.timeout).first().waitFor();
  await refresh.waitFor();
  assert.match(await panel.innerText(),/12\.50 USD/);
  assert.doesNotMatch(await panel.innerText(),/9999/);
  await send({command:'gatewayProvidersList',providers:[{...providers[0],apiKey:'changed'},providers[1]]});
  await panel.getByText(/12\.50 USD/).waitFor({state:'hidden'});
  assert.equal((await messages('gatewayActivateProvider')).length,0);
});

test('tool updates require confirmation and ignore stale version checks', async t => {
  const { page, send, messages, hub } = await openHub(t, [hubDeepSeek]);
  await page.getByRole('button', { name: hub.agents }).click();
  const panel = page.locator('.as-agent-panel');
  const status = async (tool, values, requestId) => send({
    command: 'gatewayAgentStatus', host: 'test-host', tool, trusted: true, status: values, requestId,
  });
  await send({ command: 'gatewayAgentStatus', trusted: false });
  await panel.getByText(hub.untrusted).waitFor();
  assert.equal(await panel.locator('.as-agent-row').count(), 0);
  const old = { version: '0.166.0', path: '/bin/codex', latest: '0.180.0', action: 'update' };
  const agy = { latest: '1.6.6', action: 'install' };
  const cli = { version: '2.1.358', latest: '2.1.358', path: '/bin/claude' };
  const all = async () => {
    await status('claude', cli);
    await status('codex', old);
    await status('antigravity', agy);
  };
  await all();
  const button = name => panel.getByRole('button', { name, exact: true });
  const install = button(hub.install + ' Antigravity CLI');
  const update = button(hub.update + ' Codex');
  await install.waitFor();
  assert.deepEqual(await messages('gatewayChangeAgent'), []);
  await button(hub.detect).click();
  assert.equal(await update.isDisabled(), true);
  const checks = await messages('gatewayAgentStatus');
  assert.equal(checks.length, 2);
  assert.equal(checks.at(-1).force, true);
  await all();
  await status('codex', cli, checks[0].requestId);
  await update.click();
  assert.equal(await install.isDisabled(), true);
  assert.deepEqual(await messages('gatewayChangeAgent'), [
    { command: 'gatewayChangeAgent', tool: 'codex', action: 'update', expected: '0.180.0' },
  ]);
  const changed = (tool, status, problem) => send({ command: 'gatewayAgentChanged', tool, status, problem });
  await changed('codex', { path: '/tools/codex', version: '0.180.0', latest: '0.180.0' });
  const codex = panel.locator('.as-agent-row').filter({ hasText: 'Codex' });
  await codex.getByText(hub.current).waitFor();
  await status('codex', old, checks.at(-1).requestId);
  assert.equal(await codex.locator('.as-agent-state').innerText(), '0.180.0');
  assert.deepEqual(await messages('gatewayLaunchAgent'), []);
});

test('failover and proxy changes apply only to the selected CLI', async t => {
  const providers = [
    { ...hubDeepSeek, activeClaude: false, activeCodex: true, codexWire: 'openai_responses' },
    { ...hubDeepSeek, id: 'backup', name: 'Backup' },
  ];
  const { page, labels, messages, send } = await openHub(t, providers);
  const hub = page.locator('.as-agent-hub');
  await hub.locator('.as-client-bar').getByText('Codex', {exact:true}).click();
  const refresh = (failover = { claude: true, codex: false }) => send({
    command: 'aiCliGatewayStatus', status: { running: true, routeCodex: true, codexProxyAvailable: true, failover },
  });
  await refresh();
  const route = hub.getByRole('switch', { name: labels.gatewayCodexProxyEnable });
  await route.waitFor();
  assert.equal(await route.isChecked(), true);
  await hub.locator('.as-backup-toggle').click();
  await hub.locator('.as-backup-list button').press('Enter');
  const command = 'gatewaySetFailover';
  assert.deepEqual(await messages(command), [{ command, role: 'codex', order: ['backup'] }]);
  await send({ command: 'gatewayProvidersList', providers: [
    providers[0], { ...providers[1], failoverCodex: 1 },
    { ...hubDeepSeek, id: 'second', name: 'Second', failoverCodex: 2 },
  ] });
  await refresh();
  const toggle = hub.getByRole('switch', { name: labels.failoverEnable });
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(), false);
  await hub.getByRole('button', { name: labels.backupUp.replace('{{name}}', 'Second') }).click();
  assert.deepEqual((await messages(command)).at(-1), { command, role: 'codex', order: ['second', 'backup'] });
  await refresh();
  await toggle.click();
  assert.deepEqual((await messages(command)).at(-1), { command, role: 'codex', enabled: true });
  await refresh({ claude: false, codex: true });
  await page.waitForSelector('.as-failover [aria-checked=true]');
  await hub.locator('.as-client-bar').getByText('Claude Code', { exact: true }).click();
  assert.equal(await hub.locator('.as-failover').count(), 0);
  await hub.locator('.as-client-bar').getByText('Codex', { exact: true }).click();
  await route.click();
  assert.deepEqual(await messages('gatewaySetRoute'), [
    { command: 'gatewaySetRoute', routeTarget: 'codex', enabled: false },
  ]);
  assert.equal((await messages('gatewayActivateProvider')).length, 0);
});

test('agent hub keeps protocol guidance scoped to the selected client and its API, away from subscriptions', async t => {
  const account = { id: 'claude', name: 'Claude', baseUrl: 'https://api.anthropic.com',
    apiKind: 'anthropic', authMode: 'subscription', apiKey: '', activeClaude: true };
  const chat = { ...hubDeepSeek, codexWire: 'openai_chat', activeCodex: true };
  const { page, labels, send, messages } = await openHub(t, [chat, account]);
  await send({ command: 'claudeOfficialLoginStatus', status: 'signedIn', terminalOpen: false });
  await send({ command: 'aiCliGatewayStatus', status: {
    running: false, claudeProxyAvailable: true, codexProxyAvailable: true,
  } });
  const hub = page.locator('.as-agent-hub');
  const mode = hub.locator('.as-route-mode');
  const hint = hub.locator('.as-bridge-needed');
  await hub.getByText(labels.deviceLoginInUse, { exact: true }).waitFor();
  assert.equal(await mode.innerText(), labels.gatewayRouteDirect);
  assert.equal(await hint.count(), 0);
  assert.equal(await hub.getByRole('switch', { name: labels.gatewayClaudeProxyEnable }).count(), 0);
  await hub.locator('.as-client-bar').getByText('Codex', { exact: true }).click();
  assert.match(await hint.innerText(), /DeepSeek.*Chat Completions/);
  assert.equal(await mode.innerText(), labels.gatewayRouteRequired);
  await send({ command: 'gatewayProvidersList', providers: [
    { ...chat, activeClaude: true, activeCodex: false },
    { ...account, activeClaude: false },
    { id: 'sub', name: 'ChatGPT', baseUrl: 'https://api.openai.com/v1', apiKey: '',
      apiKind: 'openai', authMode: 'subscription', activeCodex: true },
  ] });
  await hint.waitFor({ state: 'detached' });
  assert.equal(await mode.innerText(), labels.gatewayRouteDirect);
  await hub.locator('.as-client-bar').getByText('Claude Code', { exact: true }).click();
  assert.match(await hint.innerText(), /DeepSeek.*OpenAI/);
  assert.equal(await mode.innerText(), labels.gatewayRouteRequired);
  await send({ command: 'gatewayProvidersList', providers: [
    { ...chat, baseUrl: 'https://api.deepseek.com/anthropic', apiKind: 'anthropic', activeClaude: true },
  ] });
  await hint.waitFor({ state: 'detached' });
  assert.equal(await mode.innerText(), labels.gatewayRouteApi);
  assert.deepEqual(await messages('gatewaySetRoute'), []);
});

test('Antigravity keeps subscription and Gemini API sessions separate', async t => {
  const { antigravity: agy } = require('../src/webview/i18n/locales/en-US.json');
  const baseUrl = 'https://generativelanguage.googleapis.com/v1beta/openai';
  const { page, send, messages, setup } = await openHub(t, [hubDeepSeek, { ...hubDeepSeek, id: 'g', name: 'Work', baseUrl }]);
  assert.deepEqual(await messages('gatewayAntigravity'), []);
  await page.locator('.as-client-bar').getByText('Antigravity').click();
  const panel = page.locator('.as-agy');
  await page.waitForFunction(() => window.requests.some(m => m.command === 'gatewayAntigravity' && m.action === 'status'));
  assert.equal((await messages('gatewaySelectClient')).at(-1).role, 'antigravity');
  const reply = data => send({ command: 'gatewayAntigravityAccount', ...data });
  await reply({ status: 'signedOut' });
  await panel.getByText(agy.login).click();
  assert.equal((await messages('gatewayAntigravity')).at(-1).action, 'login');
  await reply({ status: 'signedIn', usage: { ok: true, scope: 'quota',
    plans: [{ name: 'Gemini Models', windowMins: 300, remaining: '74', remainingPercent: 74, unit: '%' }] } });
  await panel.getByText(/74%/).waitFor();
  await panel.getByText(agy.chat, { exact: true }).click();
  assert.equal((await messages('gatewayLaunchAgent')).at(-1).tool, 'antigravity');
  await panel.getByText(agy.openKey).click();
  assert.deepEqual((await messages('gatewayAntigravity')).at(-1),
    { command: 'gatewayAntigravity', action: 'gemini', providerId: 'g' });
  await panel.getByText(agy.addKey).click();
  await panel.getByLabel('Gemini API Key').fill('test-only');
  await panel.getByText(setup.saveOnly).click();
  const saved = (await messages('gatewaySaveProvider')).at(-1).provider;
  assert.equal(saved.baseUrl, baseUrl);
  assert.equal(saved.activeClaude || saved.activeCodex, false);
  assert.deepEqual(await messages('gatewayActivateProvider'), []);
  assert.deepEqual(await messages('gatewaySetRoute'), []);
});

test('gateway usage keeps identical models in separate currencies across price refreshes', async t => {
  const page = await openView(t, 'configPage');
  const { claudeCodeConfig: s } = require('../src/webview/i18n/locales/en-US.json');
  const send = data => page.evaluate(msg => window.postMessage(msg, '*'), data);
  await page.setViewportSize({ width: 960, height: 760 });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'requestConfig'));
  await send({ command: 'workspaceInfo', workspaceInfo: { hasWorkspace: true, hasCompletedInitialSetup: true } });
  await send({ command: 'initialConfig', config: {} });
  await send({ command: 'showGatewayUsage' });
  await page.waitForFunction(() => window.requests.some(m => m.command === 'gatewayGetUsage'));
  const row = { app: 'codex', source: 'proxy', ts: new Date().toISOString(), model: 'relay',
    inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
  const records = [{ ...row, requestId: 'usd', upstream: 'https://example.com', provider: 'Other' },
    { ...row, requestId: 'cny', upstream: 'https://llmapi.fiblab.net/v1', provider: 'Fiblab' }];
  const prices = { custom: {}, remote: { relay: { inputPerMillion: 2, outputPerMillion: 5 } } };
  await send({ command: 'gatewayUsageData', records, scannedAt: Date.now(), prices });
  const panel = page.locator('.as-usage-page');
  await panel.locator('.as-cost-split').waitFor();
  await send({ command: 'gatewayPricingData', ...prices, fiblab: { relay: { inputPerMillion: 3, outputPerMillion: 9 } } });
  await panel.getByText('$2.00 · ¥3.00', { exact: true }).first().waitFor();
  await panel.getByText(s.usageViewRequests, { exact: true }).click();
  const table = panel.locator('tbody');
  await table.getByText('relay', { exact: true }).first().waitFor();
  const fiblab = table.locator('tr').filter({ hasText: 'Fiblab' });
  const other = table.locator('tr').filter({ hasText: 'Other' });
  assert.match(await fiblab.innerText(), /¥3\.00/);
  assert.match(await other.innerText(), /\$2\.00/);
});

test('subscription users can borrow a configured API without first switching the direct provider', async t => {
  const account = { id: 'subscription', name: 'Claude', baseUrl: 'https://api.anthropic.com',
    apiKind: 'anthropic', authMode: 'subscription', activeClaude: true, apiKey: '' };
  const providers = [account, hubDeepSeek, { ...hubDeepSeek, id: 'empty', name: 'No key', apiKey: '' }];
  const { page, messages, send, hub, labels } = await openHub(t, providers);
  const temp = page.getByRole('button', { name: hub.temporary });
  await temp.waitFor();
  await temp.click();
  const items = page.getByRole('menuitem');
  await items.filter({ hasText: 'DeepSeek' }).click();
  assert.deepEqual(await messages('gatewayActivateProvider'), []);
  assert.deepEqual(await messages('gatewaySetRoute'), [
    { command: 'gatewaySetRoute', routeTarget: 'claude', enabled: true, providerId: 'ds' },
  ]);
  await send({ command: 'gatewayProvidersList', providers: [
    { ...account, activeClaude: false }, { ...hubDeepSeek, activeClaude: true },
  ] });
  await send({ command: 'aiCliGatewayStatus', status: { running: true, routeClaude: true, claudeProxyAvailable: true } });
  const toggle = page.getByRole('switch', { name: labels.gatewayClaudeProxyEnable });
  await toggle.click();
  assert.deepEqual((await messages('gatewaySetRoute')).at(-1),
    { command: 'gatewaySetRoute', routeTarget: 'claude', enabled: false });
  await send({ command: 'gatewayProvidersList', providers });
  await send({ command: 'aiCliGatewayStatus', status: { running: false, routeClaude: false } });
  await temp.waitFor();
  assert.equal(await toggle.count(), 0);
});
