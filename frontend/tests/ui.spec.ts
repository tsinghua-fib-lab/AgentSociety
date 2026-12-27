import { test, expect, type Page } from '@playwright/test';

const originalSurvey = {
    title: 'Preserved title',
    showProgressBar: 'top',
    pages: [
        { name: 'first', title: 'First page', elements: [{ type: 'text', name: 'q1', title: 'Original question', isRequired: true }] },
        { name: 'second', elements: [{ type: 'text', name: 'q2', title: 'Second page question' }] },
    ],
};

async function mockApi(page: Page) {
    await page.addInitScript(() => localStorage.setItem('i18nextLng', 'en'));
    await page.route('**/api/**', async route => {
        const path = new URL(route.request().url()).pathname;
        let data: unknown = [];
        if (path === '/api/surveys') data = [{ id: 'survey-1', name: 'Regression survey', data: originalSurvey }];
        if (path === '/api/account') data = { id: 'account', balance: 100 };
        if (path === '/api/experiments/replay-test') data = {
            id: 'replay-test', name: 'Replay regression', status: 2, curDay: 0, curT: 1,
            numDay: 1, inputTokens: 10, outputTokens: 5, config: '{}',
        };
        if (path.endsWith('/timeline')) data = [{ day: 0, t: 0 }, { day: 0, t: 1 }];
        if (path.endsWith('/metrics')) data = { happiness: [{ key: 'happiness', step: 0, value: 1 }, { key: 'happiness', step: 1, value: 2 }] };
        await route.fulfill({ json: { data, success: true, skills: [], total: 0 } });
    });
    // A local style exercises the actual Mapbox worker without a remote service/token.
    await page.route('https://api.mapbox.com/**', route => route.fulfill({
        json: { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#f0f0f0' } }] },
    }));
    await page.route('https://events.mapbox.com/**', route => route.fulfill({ json: {} }));
}

for (const path of ['/agents', '/profiles', '/agent-templates', '/llms', '/workflows', '/maps', '/bill', '/console', '/skills', '/survey']) {
    test(`production route ${path} renders without runtime errors`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await mockApi(page);
        await page.goto(path);
        await expect(page.locator('.ant-table').first()).toBeVisible();
        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
        await page.setViewportSize({ width: 375, height: 812 });
        await expect(page.getByRole('button', { name: 'Navigation' })).toBeInViewport();
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
        await expect(page.getByText('Unexpected Application Error!')).toHaveCount(0);
        expect(errors).toEqual([]);
    });
}

test('editing a survey preserves metadata and later pages, and switching records refreshes the builder', async ({ page }) => {
    await mockApi(page);
    let saved: { data?: typeof originalSurvey } | undefined;
    await page.route('**/api/surveys/survey-1', async route => {
        saved = route.request().postDataJSON();
        await route.fulfill({ json: { data: saved } });
    });
    await page.goto('/survey');
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByText('Original question', { exact: true })).toBeVisible();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /Add Question/ }).click();
    const questionDialog = page.getByRole('dialog').last();
    await questionDialog.getByLabel('Question Title').fill('Added question');
    await questionDialog.getByLabel('Question Type').click();
    await page.getByText('Text Input', { exact: true }).last().click();
    await questionDialog.getByRole('button', { name: /Add Question/ }).click();
    await expect(page.getByText('Added question', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect.poll(() => saved).toBeTruthy();
    expect(saved?.data?.title).toBe(originalSurvey.title);
    expect(saved?.data?.showProgressBar).toBe('top');
    expect(saved?.data?.pages[0].title).toBe('First page');
    expect(saved?.data?.pages[0].elements[0]).toEqual(originalSurvey.pages[0].elements[0]);
    expect(saved?.data?.pages[0].elements).toHaveLength(2);
    expect(saved?.data?.pages[1]).toEqual(originalSurvey.pages[1]);
    await page.getByRole('button', { name: 'Create Survey', exact: true }).click();
    await expect(page.getByText('Original question', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Added question', { exact: true })).toHaveCount(0);
});

test('replay loads map workers and plots metric lines from the production chunks', async ({ page }) => {
    const errors: string[] = [];
    const missing: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
        if (response.status() >= 400) missing.push(`${response.status()} ${new URL(response.url()).pathname}`);
    });
    await mockApi(page);
    await page.goto('/exp/replay-test');
    await expect(page.locator('.mapboxgl-canvas')).toBeVisible();
    await page.getByRole('tab', { name: /Metrics/i }).click();
    await expect(page.locator('.js-plotly-plot .scatterlayer .js-line')).toBeVisible();
    await expect(page.locator('.js-plotly-plot .scatterlayer .point')).toHaveCount(2);
    expect(errors).toEqual([]);
    expect(missing).toEqual([]);
});

test('a late list response cannot overwrite data loaded after a language change', async ({ page }) => {
    await mockApi(page);
    let calls = 0;
    let releaseFirst!: () => void;
    const firstPending = new Promise<void>(resolve => { releaseFirst = resolve; });
    await page.route('**/api/agent-profiles', async route => {
        const call = ++calls;
        if (call === 1) await firstPending;
        await route.fulfill({ json: { data: [{ id: String(call), name: call === 1 ? 'Stale profile' : 'Current profile' }] } });
    });
    await page.goto('/profiles');
    await expect.poll(() => calls).toBe(1);
    await page.getByRole('button', { name: '中文', exact: true }).click();
    await expect(page.getByText('Current profile', { exact: true })).toBeVisible();
    const lateResponse = page.waitForResponse('**/api/agent-profiles');
    releaseFirst();
    await lateResponse;
    // Let React process both the response and its queued render.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.getByText('Current profile', { exact: true })).toBeVisible();
    await expect(page.getByText('Stale profile', { exact: true })).toHaveCount(0);
    expect(calls).toBe(2);
});

test('replay requests only frame data when moving between recorded steps', async ({ page }) => {
    await mockApi(page);
    const paths: string[] = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname.startsWith('/api/')) paths.push(url.pathname + url.search);
    });
    const firstFrame = page.waitForResponse('**/agents/-/status?*');
    await page.goto('/exp/replay-test');
    await firstFrame;
    const next = page.getByRole('button', { name: 'Next step' });
    const previous = page.getByRole('button', { name: 'Previous step' });
    await expect(next).toBeEnabled();
    await expect(page.locator('.metric-summary dd').first()).toBeVisible();
    for (const button of [next, previous, next, previous]) {
        const response = page.waitForResponse('**/agents/-/status?*');
        await button.click();
        await response;
    }
    const steps = paths.filter(path => path.includes('/agents/-/status'))
        .map(path => new URLSearchParams(path.split('?')[1]).get('t'));
    expect(paths.filter(path => path.endsWith('/metrics'))).toHaveLength(1);
    expect(paths.some(path => path.includes('/prompt'))).toBe(false);
    expect(steps).toEqual(['0', '1', '0', '1', '0']);
});

async function selectCenterAgent(page: Page, name: string) {
    const canvas = page.locator('#deckgl-overlay');
    await expect(canvas).toBeVisible();
    await expect(async () => {
        const bounds = await canvas.boundingBox();
        expect(bounds).not.toBeNull();
        await page.mouse.click(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
        await expect(page.getByText(name, { exact: true })).toBeVisible();
    }).toPass({ timeout: 10_000 });
}

test('selecting a map agent opens the lazily loaded survey preview', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await mockApi(page);
    await page.route('**/api/experiments/replay-test/agents/**', async route => {
        const path = new URL(route.request().url()).pathname;
        let data: unknown = [];
        if (path.endsWith('/profile')) data = [{ id: 1, name: 'Preview agent', profile: {} }];
        if (path.endsWith('/status')) data = [{ id: 1, day: 0, t: 1, lng: 116.39124329043085, lat: 39.906120097057055, parent_id: 0, action: 'Idle', status: {} }];
        if (path.endsWith('/survey')) data = [{ id: 1, day: 0, t: 1, survey_id: 'survey-1', result: {} }];
        await route.fulfill({ json: { data } });
    });
    await page.goto('/exp/replay-test');
    await page.getByRole('button', { name: 'Next step' }).click();
    await selectCenterAgent(page, 'Preview agent');
    await page.getByRole('tab', { name: /Survey/i }).click();
    const surveyCss = () => page.evaluate(() => getComputedStyle(document.documentElement)
        .getPropertyValue('--sjs-transition-duration').trim());
    expect(await surveyCss()).toBe('');
    await page.getByRole('button', { name: /Preview/i }).click();
    await expect(page.getByRole('dialog').getByText('Original question', { exact: true })).toBeVisible();
    expect(await surveyCss()).not.toBe('');
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Previous step' }).click();
    await expect(page.getByRole('button', { name: 'Preview' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Next step' }).click();
    await expect(page.getByRole('button', { name: 'Preview' })).toBeVisible();
    expect(errors).toEqual([]);
});

test('skills use namespaced IDs and expose only operations supported by the backend', async ({ page }) => {
    await mockApi(page);
    const requests: string[] = [];
    const script = 'scripts/' + 'long-skill-path-'.repeat(12) + 'main.py';
    const skills = [
        { skill_id: 'built-in@shared', name: 'shared', source: 'built-in', description: 'Built-in fixture', script },
        { skill_id: 'custom@shared', name: 'shared', source: 'custom', description: 'Custom fixture', script: '' },
    ];
    await page.route('**/api/v1/agent-skills/**', async route => {
        const request = route.request();
        const path = decodeURIComponent(new URL(request.url()).pathname);
        requests.push(`${request.method()} ${path}`);
        if (path.endsWith('/list')) return route.fulfill({ json: { success: true, skills, total: skills.length } });
        if (path.endsWith('/custom@shared/info')) return route.fulfill({ json: { success: true, name: 'shared', skill_id: 'custom@shared', skill_md: '# Custom skill details' } });
        if (path.endsWith('/scan')) return route.fulfill({ json: { success: true, new_skills: [], total: 2, message: 'Scan complete' } });
        return route.fulfill({ status: 404, json: { detail: 'Unsupported endpoint' } });
    });
    await page.goto('/skills');
    await expect(page.getByRole('cell', { name: 'shared', exact: true })).toHaveCount(2);
    await expect(page.getByRole('switch')).toHaveCount(0);
    await expect(page.getByRole('row').filter({ hasText: 'Custom fixture' }).getByRole('button', { name: /Reload/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Remove/ })).toHaveCount(0);
    const customRow = page.getByRole('row').filter({ hasText: 'Custom fixture' });
    await customRow.getByRole('button', { name: /View/ }).click();
    await expect(page.getByRole('dialog')).toContainText('# Custom skill details');
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: /Scan/ }).click();
    await expect.poll(() => requests.filter(r => r === 'GET /api/v1/agent-skills/list').length).toBe(2);
    expect(requests).toContain('GET /api/v1/agent-skills/custom@shared/info');
    expect(requests).toContain('POST /api/v1/agent-skills/scan');
    expect(requests.some(r => /\/(enable|disable|reload|remove)$/.test(r))).toBe(false);
});

test('skill creation keeps drafts on server errors and explains validation without a failure toast', async ({ page }) => {
    await mockApi(page);
    let calls = 0;
    let releaseFirst!: () => void;
    const firstPending = new Promise<void>(resolve => { releaseFirst = resolve; });
    await page.route('**/api/v1/agent-skills/create', async route => {
        calls++;
        expect(route.request().postDataJSON().name).toBe('my-skill');
        if (calls === 1) {
            await firstPending;
            return route.fulfill({ status: 409, json: { detail: 'A skill with this name already exists' } });
        }
        await route.fulfill({ json: { success: true, name: 'my-skill' } });
    });
    await page.goto('/skills');
    await page.getByRole('button', { name: /Create Skill$/ }).click();
    const dialog = page.getByRole('dialog');
    const submit = dialog.getByRole('button', { name: /(?:^|\s)(OK|确定)$/ });
    await submit.click();
    await expect(dialog.getByText('Please enter a skill name')).toBeVisible();
    await expect(page.getByText('Operation failed', { exact: true })).toHaveCount(0);
    expect(calls).toBe(0);
    await dialog.getByLabel('Skill Name').fill('  my-skill  ');
    await dialog.getByLabel('SKILL.md Body').fill('Keep my draft instructions');
    await submit.click();
    await expect.poll(() => calls).toBe(1);
    await expect(submit).toHaveClass(/ant-btn-loading/);
    await expect(dialog.getByRole('button', { name: /^(Cancel|取消)$/ })).toBeDisabled();
    releaseFirst();
    await expect(page.getByText('A skill with this name already exists')).toBeVisible();
    await expect(dialog.getByLabel('SKILL.md Body')).toHaveValue('Keep my draft instructions');
    await expect(submit).not.toHaveClass(/ant-btn-loading/);
    await submit.click();
    await expect(dialog).toHaveCount(0);
    expect(calls).toBe(2);
    await page.getByRole('button', { name: /Create Skill$/ }).click();
    await expect(page.getByRole('dialog').getByLabel('Skill Name')).toBeEmpty();
    await expect(page.getByRole('dialog').getByLabel('SKILL.md Body')).toBeEmpty();
});

test('console filters experiments by name and displays their status', async ({ page }) => {
    await mockApi(page);
    await page.route('**/api/experiments', route => route.fulfill({ json: {
        data: [
            { id: 'e0', name: 'Queued walk', status: 0, cur_t: 0 },
            { id: 'e1', name: 'Morning walk', status: 1, cur_t: 60 },
            { id: 'e2', name: 'Evening walk', status: 2, cur_t: 120 },
        ],
    } }));
    await page.goto('/console');
    const rows = page.getByRole('row');
    await expect(rows.filter({ hasText: 'Queued walk' })).toContainText('Not Started');
    await expect(rows.filter({ hasText: 'Morning walk' })).toContainText('Running');
    await expect(rows.filter({ hasText: 'Evening walk' })).toContainText('Completed');
    await page.getByLabel('Name', { exact: true }).fill('Evening');
    // Ant Design can keep the fading spinner in the accessible name after loading.
    const submit = page.getByRole('button').filter({ hasText: /^Query$/ });
    await expect(submit).not.toHaveClass(/ant-btn-loading/);
    await submit.click();
    await expect(rows.filter({ hasText: 'Morning walk' })).toHaveCount(0);
    await expect(rows.filter({ hasText: 'Evening walk' })).toBeVisible();
});

test('mobile navigation opens with the keyboard and keeps native link actions', async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(page.getByRole('link', { name: /Open experiments/ })).toHaveAttribute('href', '/console');
    const menu = page.getByRole('button', { name: 'Navigation' });
    await menu.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await menu.click();
    const link = drawer.getByRole('link', { name: 'Agent Templates' });
    await link.click({ button: 'right' });
    await expect(page).toHaveURL(/\/$/);
    await link.click();
    await expect(page).toHaveTitle(/Agent Templates/);
    await expect(drawer).toBeHidden();
    await page.getByRole('button', { name: '中文', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh');
    await expect(page.getByRole('button', { name: '导航' })).toBeInViewport();
});

test('list retry recovers without losing the active search', async ({ page }) => {
    await mockApi(page);
    let attempts = 0;
    await page.route('**/api/agent-profiles', route => ++attempts === 1
        ? route.fulfill({ status: 503, json: { detail: 'offline' } })
        : route.fulfill({ json: { data: [{ id: 'p1', name: 'Local profile' }] } }));
    await page.goto('/profiles');
    const search = page.getByLabel('Search profiles');
    await search.fill('missing');
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByText(/No matches/)).toBeVisible();
    await expect(search).toHaveValue('missing');
    await search.clear();
    await expect(page.getByText('Local profile')).toBeVisible();
    expect(attempts).toBe(2);
});

test('editing a template uses PUT and preserves distributions, nested blocks and custom parameters', async ({ page }) => {
    await mockApi(page);
    const template = {
        id: 'a1', tenant_id: 'test', name: 'Residents', description: 'Morning commute',
        agent_class: 'CitizenAgent', agent_type: 'citizen',
        memory_distributions: { age: { type: 'uniform_int', min_value: 18, max_value: 60 } },
        agent_params: { hours: 0, custom: false },
        blocks: { MobilityBlock: { limit: 8, extra: 'preserve' } },
    };
    const saved: { method: string, body: unknown }[] = [];
    await page.route('**/api/agent-templates*', route => route.fulfill({ json: { data: [template] } }));
    await page.route('**/api/agent-templates/a1', route => {
        if (route.request().method() !== 'GET') {
            saved.push({ method: route.request().method(), body: route.request().postDataJSON() });
        }
        return route.fulfill({ json: { data: template } });
    });
    await page.route('**/api/agent-classes?*', route => route.fulfill({ json: { data: [{ value: 'CitizenAgent', label: 'CitizenAgent' }] } }));
    await page.route('**/api/agent-param?*', route => route.fulfill({ json: { data: {
        params_type: [{ name: 'hours', type: 'int', default: 6 }], context: [], status_attributes: [],
    } } }));
    await page.route('**/api/agent-blocks', route => route.fulfill({ json: { data: ['MobilityBlock'] } }));
    await page.route('**/api/block-param/MobilityBlock', route => route.fulfill({ json: { data: {
        params_type: [{ name: 'limit', type: 'int', default: 2 }], context: [],
    } } }));
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/agent-templates');
    const edit = page.getByRole('link', { name: 'Edit', exact: true });
    await expect(edit).toBeInViewport();
    await edit.click();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Residents');
    await expect(page.locator('#agent_params_hours')).toHaveValue('0');
    const limit = page.locator('#blocks_MobilityBlock_params_limit');
    await expect(limit).toHaveValue('8');
    await limit.fill('11');
    await page.getByLabel('Name', { exact: true }).fill('New residents');
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(page).toHaveURL(/\/agent-templates$/);
    expect(saved).toEqual([{ method: 'PUT', body: {
        name: 'New residents', description: template.description,
        agent_class: template.agent_class, agent_type: template.agent_type,
        agent_params: template.agent_params, memory_distributions: template.memory_distributions,
        blocks: { MobilityBlock: { limit: 11, extra: 'preserve' } },
    } }]);
    await page.getByRole('link', { name: /Create/ }).click();
    await expect(page.getByRole('heading', { name: 'Create Template' })).toBeVisible();
    await expect(page.getByLabel('Name', { exact: true })).toBeEmpty();
    await expect(page.locator('#agent_params_hours')).toHaveCount(0);
});

test('unavailable templates cannot be submitted as new templates', async ({ page }) => {
    await mockApi(page);
    await page.route('**/api/agent-templates/missing', route => route.fulfill({ status: 404, json: {} }));
    await page.goto('/agent-templates/edit/missing');
    await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit' })).toHaveCount(0);
});

test('experiment creation loads independent options together and submits the selected defaults', async ({ page }) => {
    await mockApi(page);
    const requests = new Set<string>();
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/*-configs', async route => {
        const name = new URL(route.request().url()).pathname.split('/').pop()!.split('-')[0];
        requests.add(name);
        await barrier;
        await route.fulfill({ json: { data: [{ id: name, tenant_id: 'test', name: name + ' choice' }] } });
    });
    let saved: unknown;
    await page.route('**/api/run-experiments', async route => {
        saved = route.request().postDataJSON();
        await route.fulfill({ json: { data: { id: 'mock-experiment' } } });
    });
    let checks = 0;
    await page.route('**/api/run-experiments/mock-experiment/status', async route => {
        checks++;
        await route.fulfill({ json: { data: 'Running' } });
    });
    await page.route('**/api/experiments/mock-experiment', async route => {
        if (checks === 1) return route.fulfill({ status: 404, json: {} });
        await route.fulfill({ json: { data: { status: checks === 2 ? 3 : 1 } } });
    });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/create-experiment');
    const start = page.getByRole('button', { name: 'Start Experiment' });
    try {
        await expect.poll(() => requests.size).toBe(4);
        await expect(start).toBeDisabled();
    } finally {
        release();
    }
    await expect(start).toBeEnabled();
    await page.getByLabel('Experiment Name').fill('Test run');
    await start.click();
    await expect.poll(() => saved).toEqual({
        exp_name: 'Test run', llm: { id: 'llm', tenant_id: 'test' },
        map: { id: 'map', tenant_id: 'test' }, agents: { id: 'agent', tenant_id: 'test' },
        workflow: { id: 'workflow', tenant_id: 'test' },
    });
    await expect(page.getByText(/Experiment is initializing/)).toBeVisible();
    await expect(start).toBeDisabled();
    await expect(page.getByText(/Failed to start experiment, please check/)).toBeVisible();
    await expect(start).toBeEnabled();
    await start.click();
    await expect(page).toHaveURL(/\/console$/);
    expect(checks).toBe(3);
});

test('missing experiment inputs link to the configuration pages and prevent an invalid run', async ({ page }) => {
    await mockApi(page);
    await page.goto('/create-experiment');
    await expect(page.getByText(/Create these configurations/)).toContainText('Map Configuration');
    await expect(page.getByRole('button', { name: 'Start Experiment' })).toBeDisabled();
    await expect(page.locator('main a[href="/maps"]')).toBeVisible();
});

test('the callback shows a safe recovery link on sign-in failure', async ({ page }) => {
    await mockApi(page);
    await page.route('**/api/signin*', route => route.fulfill({ status: 401, json: { detail: 'private response' } }));
    await page.goto('/callback');
    await expect(page.getByText(/Sign-in failed/)).toBeVisible();
    await expect(page.getByText('private response')).toHaveCount(0);
    await page.getByRole('link', { name: 'Back to home' }).click();
    await expect(page).toHaveURL(/\/$/);
});

test('compact replay keeps step controls visible and displays chart data in step order', async ({ page }) => {
    await mockApi(page);
    await page.route('**/api/experiments/replay-test/metrics', route => route.fulfill({ json: { data: {
        happiness: [{ key: 'happiness', step: 1, value: 2 }, { key: 'happiness', step: 0, value: 9 }],
    } } }));
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/exp/replay-test');
    const next = page.getByRole('button', { name: 'Next step' });
    const previous = page.getByRole('button', { name: 'Previous step' });
    await expect(next).toBeEnabled();
    await expect(previous).toBeDisabled();
    await expect(page.getByRole('slider', { name: 'Replay position' })).toBeInViewport();
    await next.click();
    await expect(next).toBeDisabled();
    await expect(previous).toBeEnabled();
    await previous.click();
    await expect(previous).toBeDisabled();
    await expect(page.locator('.metric-summary dd')).toHaveText(['2', '2', '9']);
    await page.getByText('View data').click();
    const rows = page.getByRole('table', { name: 'happiness' }).getByRole('row');
    await expect(rows.nth(1).getByRole('cell')).toHaveText(['0', '9']);
    await expect(rows.nth(2).getByRole('cell')).toHaveText(['1', '2']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

test('experiment actions support click and context menu without triggering a mutation', async ({ page }) => {
    await mockApi(page);
    const writes: string[] = [];
    await page.route('**/api/experiments**', route => {
        if (route.request().method() !== 'GET') writes.push(route.request().method());
        return route.fulfill({ json: { data: [{ id: 'e1', name: 'Morning', status: 2, cur_t: 0 }] } });
    });
    await page.goto('/console');
    const actions = page.getByRole('button', { name: /Actions · Morning/ });
    for (const button of ['right', 'left'] as const) {
        await actions.click({ button });
        await expect(page.getByRole('menuitem', { name: 'Detail' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menuitem', { name: 'Detail' })).toBeHidden();
    }
    await expect(page.getByRole('link', { name: 'Replay' })).toHaveAttribute('href', '/exp/e1');
    expect(writes).toEqual([]);
});

for (const [path, action, heading] of [
    ['/agents', /Create$/, 'Create Agent'],
    ['/llms', /Create$/, 'Create LLM Config'],
    ['/maps', /Create$/, 'Create Map'],
    ['/workflows', /Create$/, 'Create Workflow'],
    ['/profiles', /Upload Profile/, 'Upload Profile'],
    ['/survey', /Create Survey/, 'Create Survey'],
] as const) {
    test(`compact ${path} form opens, fits and cancels without saving`, async ({ page }) => {
        await mockApi(page);
        const writes: string[] = [];
        page.on('request', request => {
            if (request.url().includes('/api/') && request.method() !== 'GET') writes.push(request.url());
        });
        await page.setViewportSize({ width: 375, height: 812 });
        await page.goto(path);
        const open = page.getByRole('button', { name: action });
        await open.click({ button: 'right' });
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await open.click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText(heading);
        await expect.poll(() => dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
        if (path === '/llms') {
            const add = dialog.getByRole('button', { name: /Add LLM Provider/ });
            await add.click();
            await add.click();
            const remove = dialog.getByRole('button', { name: 'Delete 2', exact: true });
            await remove.focus();
            await page.keyboard.press('Enter');
            await expect(remove).toHaveCount(0);
        }
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        expect(writes).toEqual([]);
    });
}

test('seeking again cancels an unfinished replay frame', async ({ page }) => {
    await mockApi(page);
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const slow = '**/agents/-/status?day=0&t=1';
    await page.route(slow, async route => {
        await pending;
        await route.fulfill({ json: { data: [] } });
    });
    await page.goto('/exp/replay-test');
    const started = page.waitForRequest(slow);
    const cancelled = page.waitForEvent('requestfailed', request => request.url().endsWith('status?day=0&t=1'));
    await page.getByRole('button', { name: 'Next step' }).click();
    await started;
    const current = page.waitForResponse('**/agents/-/status?day=0&t=0');
    await page.getByRole('button', { name: 'Previous step' }).click();
    await current;
    release();
    await cancelled;
    await expect(page.getByRole('slider', { name: 'Replay position' })).toHaveAttribute('aria-valuenow', '0');
    await expect(page.getByText('Could not load the data.')).toHaveCount(0);
});

test('live replay follows the latest frame without reloading static profiles', async ({ page }) => {
    await mockApi(page);
    const base = '**/api/experiments/replay-test';
    let profiles = 0;
    let timelines = 0;
    await page.route(base, route => route.fulfill({ json: { data: { name: 'Live replay', status: 1 } } }));
    await page.route(base + '/agents/-/profile', route => {
        profiles++;
        return route.fulfill({ json: { data: [] } });
    });
    await page.route(base + '/timeline', route => {
        timelines++;
        const data = Array.from({ length: timelines + 1 }, (_, t) => ({ day: 0, t }));
        return route.fulfill({ json: { data } });
    });
    const initial = page.waitForResponse('**/agents/-/status?day=0&t=0');
    await page.goto('/exp/replay-test');
    await initial;
    await page.getByRole('combobox', { name: 'Playback mode' }).click();
    await page.locator('.ant-select-item-option').getByText('Live', { exact: true }).click();
    const latest = page.waitForResponse('**/agents/-/status?day=0&t=2');
    await page.getByRole('button', { name: 'Next step' }).click();
    await latest;
    await expect(page.getByRole('slider', { name: 'Replay position' })).toHaveAttribute('aria-valuenow', '2');
    expect(profiles).toBe(1);
});

test('slow seeks block sending and each successful send refreshes its own history', async ({ page }) => {
    await mockApi(page);
    const base = '**/api/experiments/replay-test';
    await page.route(base, route => route.fulfill({ json: { data: { status: 1 } } }));
    const sent: Record<string, unknown> = {};
    const reads: Record<string, number> = {};
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    await page.route(base + '/agents/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const kind = url.pathname.split('/').pop()!;
        if (request.method() === 'POST') {
            sent[kind] = request.postDataJSON();
            return route.fulfill({ json: {} });
        }
        reads[kind] = (reads[kind] || 0) + 1;
        if (url.searchParams.get('t') === '1') await slow;
        const row = { id: 1, day: 0, t: 1 };
        let data: unknown = [];
        if (kind === 'profile') data = [{ id: 1, name: 'Test agent', profile: {} }];
        if (kind === 'status') data = [{ ...row, lng: 116.39124329043085, lat: 39.906120097057055, status: {} }];
        if (kind === 'dialog' && sent.dialog) data = [{ ...row, type: 2, speaker: '', content: 'Confirmed reply' }];
        if (kind === 'survey' && sent.survey) data = [{ ...row, survey_id: 'survey-1', result: {} }];
        await route.fulfill({ json: { data } });
    });
    await page.goto('/exp/replay-test');
    await selectCenterAgent(page, 'Test agent');
    const survey = page.getByRole('tab', { name: /Survey/i });
    await survey.click();
    await page.getByRole('combobox', { name: 'Survey Name' }).click();
    await page.locator('.ant-select-item-option').filter({ hasText: 'Regression survey' }).click();
    const submit = page.getByRole('button', { name: 'Send survey' });
    await expect(submit).toBeEnabled();
    await page.getByRole('button', { name: 'Next step' }).click();
    await expect(submit).toBeDisabled();
    await page.getByRole('tab', { name: /User/i }).click();
    const input = page.locator('textarea:visible');
    await expect(input).toBeDisabled();
    release();
    await input.fill('Hello');
    await input.press('Enter');
    await expect(page.getByText('Confirmed reply')).toBeVisible();
    expect(reads.survey).toBe(1);
    await survey.click();
    await submit.click();
    await expect(page.getByRole('button', { name: /Preview/i })).toBeVisible();
    expect(reads.dialog).toBe(2);
    expect(sent).toEqual({ dialog: { content: 'Hello', day: 0, t: 1 }, survey: { survey_id: 'survey-1', day: 0, t: 1 } });
});

for (const status of [2, 3, 4]) {
    test(`live playback stops on status ${status}`, async ({ page }) => {
        await mockApi(page);
        let running = true;
        await page.route('**/api/experiments/replay-test', route =>
            route.fulfill({ json: { data: { status: running ? 1 : status } } }));
        await page.goto('/exp/replay-test');
        await page.getByRole('combobox', { name: 'Playback mode' }).click();
        await page.locator('.ant-select-item-option').getByText('Live', { exact: true }).click();
        running = false;
        const terminal = page.waitForResponse('**/api/experiments/replay-test');
        await page.getByRole('button', { name: 'Play', exact: true }).click();
        await terminal;
        await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
        await expect(page.locator('.ant-select').filter({ has: page.getByRole('combobox', { name: 'Playback mode' }) })).toContainText('Replay');
    });
}
