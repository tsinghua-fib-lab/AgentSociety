/**
 * Steps YAML 预览器 - 以时间线方式显示 steps.yaml，支持编辑
 */

import * as vscode from 'vscode';
import { viewerStyles } from './viewerUi';
import * as fs from 'fs';
import * as yaml from 'js-yaml';
import { isExtensionZh } from './i18n';

interface RunStep {
  type: 'run';
  num_steps?: number;
  tick?: number;
}

interface AskStep {
  type: 'ask';
  question?: string;
}

interface InterveneStep {
  type: 'intervene';
  instruction?: string;
  target?: string;
  action?: string;
  params?: Record<string, any>;
}

interface QuestionItem {
  id: string;
  prompt: string;
  response_type?: 'text' | 'integer' | 'float' | 'choice' | 'json';
  choices?: string[];
}

interface QuestionnaireStep {
  type: 'questionnaire';
  questionnaire_id: string;
  title?: string;
  description?: string;
  target_agent_ids?: number[];
  questions?: QuestionItem[];
}

type Step = RunStep | AskStep | InterveneStep | QuestionnaireStep;

interface StepsConfig {
  start_t?: string;
  steps: Step[];
}

export class StepsViewer {
  private static readonly panels = new Map<string, vscode.WebviewPanel>();

  private static parse(source: string): StepsConfig {
    const data = yaml.load(source) as StepsConfig;
    if (!Array.isArray(data?.steps) || data.steps.some(step => !step || typeof step.type !== 'string'
        || (step.type === 'questionnaire' && (!Array.isArray(step.questions) || step.questions.some(q => !q))))) {
      throw new Error(isExtensionZh() ? '请检查 steps 列表、步骤类型和问卷题目。' : 'Check the steps list, step types and questionnaire items.');
    }
    return data;
  }

  public static async show(_context: vscode.ExtensionContext, filePath: string): Promise<void> {
    const existing = this.panels.get(filePath);
    if (existing) {
      existing.reveal(vscode.ViewColumn.One);
      return;
    }

    const zh = isExtensionZh();
    let source: string;
    let data: StepsConfig;
    try {
      source = fs.readFileSync(filePath, 'utf-8');
      data = this.parse(source);
    } catch (error) {
      void vscode.window.showErrorMessage((zh ? '无法读取步骤配置：' : 'Cannot read steps.yaml: ') + String(error));
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'stepsViewer',
      (zh ? '实验步骤 · ' : 'Steps · ') + vscode.workspace.asRelativePath(filePath),
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.panels.set(filePath, panel);
    panel.onDidDispose(() => this.panels.delete(filePath));

    panel.webview.onDidReceiveMessage(async message => {
      if (typeof message.content !== 'string') { return; }
      if (message.command === 'copy') {
        try {
          await vscode.env.clipboard.writeText(message.content);
          void vscode.window.showInformationMessage(zh ? '已复制步骤配置' : 'Steps copied.');
        } catch (error) {
          void vscode.window.showErrorMessage((zh ? '复制失败：' : 'Copy failed: ') + String(error));
        }
      } else if (message.command === 'save') {
        try {
          const next = this.parse(message.content);
          if (fs.readFileSync(filePath, 'utf-8') !== source ||
              vscode.workspace.textDocuments.some(doc => doc.uri.fsPath === filePath && doc.isDirty)) {
            void vscode.window.showWarningMessage(zh
              ? '文件已在其他位置修改。请复制草稿，重新打开步骤后再合并。'
              : 'The file changed elsewhere. Copy your draft and reopen the steps to merge your changes.');
            return;
          }
          fs.writeFileSync(filePath, message.content, 'utf-8');
          source = message.content;
          this.updateWebview(panel, next, source);
          void vscode.window.showInformationMessage(zh ? '步骤配置已保存' : 'Steps saved.');
        } catch (error) {
          void vscode.window.showErrorMessage((zh ? '保存失败：' : 'Save failed: ') + String(error));
        }
      }
    });

    this.updateWebview(panel, data, source);
  }

  private static updateWebview(panel: vscode.WebviewPanel, data: StepsConfig, source: string): void {
    const steps = data.steps;
    const isChinese = isExtensionZh();

    const runCount = steps.filter(s => s.type === 'run').length;
    const askCount = steps.filter(s => s.type === 'ask').length;
    const interveneCount = steps.filter(s => s.type === 'intervene').length;
    const questionnaireCount = steps.filter(s => s.type === 'questionnaire').length;

    const stepSnippets: Record<string, string> = {
      run: '\n  - type: run\n    num_steps: 10\n    tick: 60\n',
      ask: isChinese
        ? '\n  - type: ask\n    question: "在此填写问题"\n'
        : '\n  - type: ask\n    question: "Your question here"\n',
      intervene: isChinese
        ? '\n  - type: intervene\n    instruction: "在此填写干预指令"\n'
        : '\n  - type: intervene\n    instruction: "Enter an intervention"\n',
      questionnaire: isChinese
        ? '\n  - type: questionnaire\n    questionnaire_id: q1\n    title: 问卷标题\n    questions:\n      - id: q1_1\n        prompt: 题目内容\n        response_type: text\n'
        : '\n  - type: questionnaire\n    questionnaire_id: q1\n    title: Questionnaire title\n    questions:\n      - id: q1_1\n        prompt: Question text\n        response_type: text\n',
    };

    panel.webview.html = `
<!DOCTYPE html>
<html lang="${isChinese ? 'zh-CN' : 'en'}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${isChinese ? '实验步骤预览' : 'Steps Preview'}</title>
  <style>
    body {
      --steps-run-color: #478678;
      --steps-ask-color: #5b7c97;
      --steps-intervene-color: #b08143;
      --steps-questionnaire-color: #867593;
      --steps-run-bg: color-mix(in srgb, var(--steps-run-color) 13%, transparent);
      --steps-ask-bg: color-mix(in srgb, var(--steps-ask-color) 13%, transparent);
      --steps-intervene-bg: color-mix(in srgb, var(--steps-intervene-color) 13%, transparent);
      --steps-questionnaire-bg: color-mix(in srgb, var(--steps-questionnaire-color) 13%, transparent);
      --steps-shadow: 0 2px 7px rgb(30 50 45 / 6%);
      --steps-question-bg: var(--steps-ask-bg);
      --steps-question-border: var(--steps-ask-color);
      --steps-card-bg: var(--viewer-surface, var(--vscode-input-background));
      --steps-card-border: var(--viewer-line, var(--vscode-panel-border));
    }

    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 24px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--viewer-line, var(--vscode-panel-border));
    }

    .header h1 {
      margin: 0;
      font-size: 17px;
    }

    .stats {
      display: flex;
      gap: 16px;
    }

    .stat-badge {
      color: var(--vscode-editor-foreground);
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 12px;
      border-radius: 16px;
      font-size: 13px;
    }

    .stat-badge.run {
      background-color: var(--steps-run-bg);
    }

    .stat-badge.ask {
      background-color: var(--steps-ask-bg);
    }

    .stat-badge.intervene {
      background-color: var(--steps-intervene-bg);
    }

    .stat-badge.questionnaire {
      background-color: var(--steps-questionnaire-bg);
    }

    .start-time {
      background-color: var(--vscode-input-background);
      padding: 12px 16px;
      border-radius: 8px;
      margin-bottom: 24px;
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .start-time-label {
      color: var(--vscode-descriptionForeground);
      font-size: 13px;
    }

    .start-time-value {
      font-weight: 600;
      font-size: 15px;
    }

    .timeline {
      position: relative;
      padding-left: 32px;
    }

    .timeline::before {
      content: '';
      position: absolute;
      left: 12px;
      top: 0;
      bottom: 0;
      width: 2px;
      background-color: var(--viewer-line, var(--vscode-panel-border));
    }

    .step {
      position: relative;
      margin-bottom: 20px;
      padding: 16px;
      background-color: var(--vscode-editor-background);
      border: 1px solid var(--viewer-line, var(--vscode-panel-border));
      border-radius: 8px;
      transition: box-shadow 0.2s;
    }

    .step:hover {
      box-shadow: var(--steps-shadow);
    }

    .step::before {
      content: '';
      position: absolute;
      left: -26px;
      top: 20px;
      width: 12px;
      height: 12px;
      border-radius: 50%;
      border: 2px solid var(--viewer-line, var(--vscode-panel-border));
      background-color: var(--vscode-editor-background);
    }

    .step.run::before {
      background-color: var(--steps-run-color);
      border-color: var(--steps-run-color);
    }

    .step.ask::before {
      background-color: var(--steps-ask-color);
      border-color: var(--steps-ask-color);
    }

    .step.intervene::before {
      background-color: var(--steps-intervene-color);
      border-color: var(--steps-intervene-color);
    }

    .step.questionnaire::before {
      background-color: var(--steps-questionnaire-color);
      border-color: var(--steps-questionnaire-color);
    }

    .step-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 12px;
    }

    .step-type {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .step-icon {
      font-size: 18px;
    }

    .step-label {
      font-weight: 600;
      font-size: 14px;
    }

    .step-number {
      background-color: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      padding: 2px 8px;
      border-radius: 12px;
      font-size: 13px;
    }

    .step-content {
      font-size: 13px;
      line-height: 1.6;
    }

    .step-params {
      margin-top: 12px;
      padding: 12px;
      background-color: var(--vscode-input-background);
      border-radius: 6px;
      font-family: var(--vscode-editor-font-family);
      font-size: 13px;
    }

    .param-row {
      display: flex;
      gap: 8px;
      margin-bottom: 4px;
    }

    .param-row:last-child {
      margin-bottom: 0;
    }

    .param-key {
      color: var(--vscode-textPreformat-foreground);
      min-width: 80px;
    }

    .param-value {
      color: var(--vscode-editor-foreground);
    }

    .question-box {
      margin-top: 12px;
      padding: 12px 16px;
      background-color: var(--steps-ask-bg);
      border-left: 3px solid var(--steps-question-border);
      border-radius: 0 6px 6px 0;
      font-size: 13px;
      line-height: 1.6;
    }

    .questionnaire-block {
      margin-top: 12px;
      display: grid;
      gap: 12px;
    }

    .questionnaire-meta {
      padding: 12px 16px;
      background-color: var(--steps-questionnaire-bg);
      border-left: 3px solid var(--steps-questionnaire-color);
      border-radius: 0 6px 6px 0;
      font-size: 13px;
      line-height: 1.7;
    }

    .questionnaire-title {
      font-size: 15px;
      font-weight: 600;
      margin-bottom: 6px;
    }

    .questionnaire-description {
      color: var(--vscode-descriptionForeground);
    }

    .questionnaire-targets {
      margin-top: 10px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }

    .target-pill,
    .response-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 10px;
      border-radius: 999px;
      background-color: var(--steps-card-bg);
      border: 1px solid var(--steps-card-border);
      font-size: 13px;
    }

    .question-list {
      display: grid;
      gap: 12px;
    }

    .question-card {
      padding: 14px 16px;
      border: 1px solid var(--steps-card-border);
      border-radius: 8px;
      background-color: var(--steps-card-bg);
    }

    .question-card-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 10px;
    }

    .question-id {
      font-size: 13px;
      color: var(--vscode-descriptionForeground);
      font-family: var(--vscode-editor-font-family);
    }

    .question-prompt {
      font-size: 13px;
      line-height: 1.6;
      white-space: pre-wrap;
    }

    .choices-wrap {
      margin-top: 10px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    .choice-pill {
      display: inline-flex;
      align-items: center;
      padding: 3px 10px;
      border-radius: 999px;
      background-color: var(--steps-question-bg);
      border: 1px solid var(--steps-question-border);
      font-size: 13px;
    }

    .empty-state {
      text-align: center;
      padding: 48px;
      color: var(--vscode-descriptionForeground);
    }

    .snippet-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
      margin-bottom: 12px;
      padding: 10px 12px;
      border-radius: 6px;
      border: 1px solid var(--viewer-line, var(--vscode-panel-border));
      background-color: var(--vscode-sideBar-background);
    }

    .snippet-bar-label {
      font-size: 13px;
      color: var(--vscode-descriptionForeground);
      flex: 0 0 100%;
    }

    @media (min-width: 560px) {
      .snippet-bar-label {
        flex: 0 0 auto;
        margin-right: 6px;
      }
    }

    .snippet-btn {
      font-size: 13px;
      padding: 4px 10px;
      border-radius: 4px;
      border: 1px solid var(--vscode-button-border);
      background-color: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      cursor: pointer;
    }

    .snippet-btn:hover {
      background-color: var(--vscode-button-secondaryHoverBackground);
    }

    .copy-btn {
      padding: 6px 12px;
      background-color: var(--viewer-action, var(--vscode-button-background));
      color: var(--viewer-on-action, var(--vscode-button-foreground));
      border: none;
      border-radius: 4px;
      cursor: pointer;
      font-size: 13px;
    }
    .copy-btn:hover {
      background-color: var(--viewer-hover, var(--vscode-button-hoverBackground));
    }
    * { box-sizing: border-box; }
    body { overflow-wrap: anywhere; }
    .header, .actions, .stats, .start-time, .param-row, .question-card-header { flex-wrap: wrap; gap: 8px; }
    .actions { display: flex; }
    body.editing .stats, body.editing .start-time { display: none; }
    .stats { flex-basis: 100%; margin-top: 6px; }
    .secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
    .secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    button:focus-visible, textarea:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 2px; }
    @media (max-width: 560px) {
      body { padding: 12px; }
      .step, .step-params, .question-card { padding: 10px; }
      .timeline { padding-left: 22px; }
      .timeline::before { left: 4px; }
      .step::before { left: -24px; }
    }
    ${viewerStyles}
    .step-icon { color: var(--viewer-action, currentColor); font-weight: 600; }
    .snippet-btn { width: 130px; }
    .copy-btn { width: 108px; }
  </style>
</head>
<body>
  <div class="header">
    <h1>${isChinese ? '实验步骤' : 'Experiment Steps'}</h1>
    <div class="actions">
      <button class="copy-btn secondary" id="editBtn">${isChinese ? '编辑' : 'Edit'}</button>
      <button class="copy-btn" id="copyBtn">${isChinese ? '复制 YAML' : 'Copy YAML'}</button>
    </div>
    <div class="stats">
      <span class="stat-badge run">${isChinese ? '运行' : 'Run'} × ${runCount}</span>
      <span class="stat-badge ask">${isChinese ? '提问' : 'Ask'} × ${askCount}</span>
      <span class="stat-badge intervene">${isChinese ? '干预' : 'Intervene'} × ${interveneCount}</span>
      <span class="stat-badge questionnaire">${isChinese ? '问卷' : 'Questionnaire'} × ${questionnaireCount}</span>
    </div>
  </div>

  ${data.start_t ? `
    <div class="start-time">
      <span class="start-time-label">${isChinese ? '开始时间' : 'Start time'}</span>
      <span class="start-time-value" id="startTime"></span>
    </div>
  ` : ''}

  <div class="timeline" id="timeline"></div>
  
  <div id="editor" style="display: none; margin-top: 24px;">
    <div id="snippetBar" class="snippet-bar">
      <span class="snippet-bar-label">${isChinese ? '在光标处插入：' : 'Insert at cursor:'}</span>
      <button type="button" class="snippet-btn" data-snippet="run">${isChinese ? '运行' : 'Run'}</button>
      <button type="button" class="snippet-btn" data-snippet="ask">${isChinese ? '提问' : 'Ask'}</button>
      <button type="button" class="snippet-btn" data-snippet="intervene">${isChinese ? '干预' : 'Intervene'}</button>
      <button type="button" class="snippet-btn" data-snippet="questionnaire">${isChinese ? '问卷' : 'Questionnaire'}</button>
    </div>
    <textarea id="yamlEditor" aria-label="steps.yaml" spellcheck="false" style="width: 100%; min-height: 300px; padding: 12px; background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border); border-radius: 6px; color: var(--vscode-input-foreground); font-family: var(--vscode-editor-font-family); font-size: 13px; resize: vertical;"></textarea>
    <div style="margin-top: 12px; display: flex; gap: 8px;">
      <button class="copy-btn" id="saveBtn">${isChinese ? '保存' : 'Save'}</button>
      <button class="copy-btn secondary" id="cancelBtn">${isChinese ? '取消' : 'Cancel'}</button>
    </div>
  </div>

  <script>
    const steps = ${JSON.stringify(steps).replace(/</g, '\\u003c')};
    const startT = ${JSON.stringify(data.start_t || '').replace(/</g, '\\u003c')};
    const serializedYaml = ${JSON.stringify(source).replace(/</g, '\\u003c')};
    const stepSnippets = ${JSON.stringify(stepSnippets).replace(/</g, '\\u003c')};
    const isChinese = ${isChinese ? 'true' : 'false'};
    const vscode = acquireVsCodeApi();
    
    if (startT) { document.getElementById('startTime').textContent = startT; }
    const yamlEditor = document.getElementById('yamlEditor');
    let isEditing = false;

    function escapeHtml(value) {
      return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }
    
    function toggleEditor() {
      const editor = document.getElementById('editor');
      const timeline = document.getElementById('timeline');
      isEditing = !isEditing;
      document.body.classList.toggle('editing', isEditing);
      editor.style.display = isEditing ? 'block' : 'none';
      timeline.hidden = isEditing;
      document.getElementById('editBtn').hidden = isEditing;
      if (isEditing) {
        yamlEditor.value = serializedYaml;
        yamlEditor.focus();
        yamlEditor.setSelectionRange(yamlEditor.value.length, yamlEditor.value.length);
      } else {
        document.getElementById('editBtn').focus();
      }
    }

    function insertSnippetAtCursor(text) {
      const empty = /^steps:[ \\t]*\\[\\s*\\][ \\t]*(?:#.*)?$/m.exec(yamlEditor.value);
      if (empty) {
        const header = empty[0].replace(/\\[\\s*\\]/, '').trimEnd();
        yamlEditor.setRangeText(header + text, empty.index, empty.index + empty[0].length, 'end');
      } else {
        yamlEditor.setRangeText(text, yamlEditor.selectionStart, yamlEditor.selectionEnd, 'end');
      }
      yamlEditor.focus();
    }

    function bindSnippetBar() {
      document.querySelectorAll('.snippet-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = btn.getAttribute('data-snippet');
          const text = stepSnippets[key] || '';
          if (text) {
            insertSnippetAtCursor(text);
          }
        });
      });
    }
    bindSnippetBar();
    
    document.getElementById('editBtn').addEventListener('click', toggleEditor);
    
    document.getElementById('saveBtn').addEventListener('click', function() {
      vscode.postMessage({ command: 'save', content: yamlEditor.value });
    });
    
    document.getElementById('cancelBtn').addEventListener('click', toggleEditor);

    function renderSteps() {
      const container = document.getElementById('timeline');

      if (steps.length === 0) {
        container.innerHTML = '<div class="empty-state">' + (isChinese ? '暂无步骤配置' : 'No steps configured') + '</div>';
        return;
      }

      const icons = {
        run: '▶',
        ask: '?',
        intervene: '↳',
        questionnaire: '☷'
      };

      const labels = {
        run: isChinese ? '运行模拟' : 'Run Simulation',
        ask: isChinese ? '提问观察' : 'Ask Question',
        intervene: isChinese ? '干预操作' : 'Intervene',
        questionnaire: isChinese ? '问卷收集' : 'Questionnaire'
      };

      steps.forEach((step, index) => {
        const div = document.createElement('div');
        div.className = 'step ' + step.type;

        let content = '';

        if (step.type === 'run') {
          content = \`
            <div class="step-params">
              <div class="param-row">
                <span class="param-key">num_steps:</span>
                <span class="param-value">\${escapeHtml(step.num_steps ?? '—')}</span>
              </div>
              <div class="param-row">
                <span class="param-key">tick:</span>
                <span class="param-value">\${escapeHtml(step.tick ?? 1)}s</span>
              </div>
            </div>
          \`;
        } else if (step.type === 'ask') {
          content = \`
            <div class="question-box">\${escapeHtml(step.question || (isChinese ? '(无问题)' : '(No question)'))}</div>
          \`;
        } else if (step.type === 'intervene' && step.instruction) {
          content = \`<div class="question-box">\${escapeHtml(step.instruction)}</div>\`;
        } else if (step.type === 'intervene') {
          const params = Object.entries(step.params || {}).map(([k, v]) => \`<div class="param-row"><span class="param-key">\${escapeHtml(k)}:</span><span class="param-value">\${escapeHtml(JSON.stringify(v))}</span></div>\`).join('');
          content = \`
            <div class="step-params">
              <div class="param-row">
                <span class="param-key">target:</span>
                <span class="param-value">\${escapeHtml(step.target || '-')}</span>
              </div>
              <div class="param-row">
                <span class="param-key">action:</span>
                <span class="param-value">\${escapeHtml(step.action || '-')}</span>
              </div>
              \${params}
            </div>
          \`;
        } else if (step.type === 'questionnaire') {
          const questionItems = (step.questions || []).map((question, questionIndex) => {
            const choiceHtml = Array.isArray(question.choices) && question.choices.length > 0
              ? \`<div class="choices-wrap">\${question.choices.map((choice) => \`<span class="choice-pill">\${escapeHtml(choice)}</span>\`).join('')}</div>\`
              : '';

            return \`
              <div class="question-card">
                <div class="question-card-header">
                  <span class="question-id">\${escapeHtml(question.id || 'q_' + (questionIndex + 1))}</span>
                  <span class="response-pill">\${escapeHtml(question.response_type || 'text')}</span>
                </div>
                <div class="question-prompt">\${escapeHtml(question.prompt || (isChinese ? '(无题目内容)' : '(No prompt)'))}</div>
                \${choiceHtml}
              </div>
            \`;
          }).join('');

          const targetAgents = Array.isArray(step.target_agent_ids) && step.target_agent_ids.length > 0
            ? step.target_agent_ids.map((agentId) => \`<span class="target-pill">Agent \${escapeHtml(agentId)}</span>\`).join('')
            : \`<span class="target-pill">\${isChinese ? '全部 Agent' : 'All Agents'}</span>\`;

          content = \`
            <div class="questionnaire-block">
              <div class="questionnaire-meta">
                <div class="questionnaire-title">\${escapeHtml(step.title || step.questionnaire_id || (isChinese ? '未命名问卷' : 'Untitled Questionnaire'))}</div>
                <div><strong>questionnaire_id:</strong> \${escapeHtml(step.questionnaire_id || '-')}</div>
                \${step.description ? \`<div class="questionnaire-description">\${escapeHtml(step.description)}</div>\` : ''}
                <div class="questionnaire-targets">
                  <strong>\${isChinese ? '目标对象' : 'Targets'}:</strong>
                  \${targetAgents}
                </div>
              </div>
              <div>
                <div style="margin-bottom: 8px; font-weight: 600;">\${isChinese ? '题目列表' : 'Questions'} (\${(step.questions || []).length})</div>
                <div class="question-list">
                  \${questionItems || \`<div class="empty-state" style="padding: 20px;">\${isChinese ? '暂无题目' : 'No questions configured'}</div>\`}
                </div>
              </div>
            </div>
          \`;
        }

        div.innerHTML = \`
          <div class="step-header">
            <div class="step-type">
              <span class="step-icon">\${escapeHtml(icons[step.type] || '•')}</span>
              <span class="step-label \${escapeHtml(step.type)}">\${escapeHtml(labels[step.type] || step.type)}</span>
            </div>
            <span class="step-number">#\${index + 1}</span>
          </div>
          <div class="step-content">
            \${content}
          </div>
        \`;

        container.appendChild(div);
      });
    }

    // 复制步骤配置
    document.getElementById('copyBtn').addEventListener('click', function() {
      vscode.postMessage({ command: 'copy', content: isEditing ? yamlEditor.value : serializedYaml });
    });

    renderSteps();
  </script>
</body>
</html>`;
  }
}
