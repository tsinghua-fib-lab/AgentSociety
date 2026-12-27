/**
 * PID状态可视化查看器
 * 
 * 用于显示实验进程状态信息的Webview面板
 */

import * as vscode from 'vscode';
import { viewerStyles } from './viewerUi';
import * as fs from 'fs';
import {localize, isExtensionZh} from './i18n';

export class PidStatusViewer {
  public static currentPanel: PidStatusViewer | undefined;
  private readonly panel: vscode.WebviewPanel;
  private timer?: ReturnType<typeof setTimeout>;
  private filePath = '';

  private constructor(panel: vscode.WebviewPanel) {
    this.panel = panel;
    panel.onDidDispose(() => {
      clearTimeout(this.timer);
      PidStatusViewer.currentPanel = undefined;
    });
    panel.onDidChangeViewState(() => {
      if (panel.visible) { this.update(this.filePath); }
      else { clearTimeout(this.timer); }
    });
  }

  public static async createOrShow(filePath: string): Promise<void> {
    const column = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : undefined;

    if (PidStatusViewer.currentPanel) {
      PidStatusViewer.currentPanel.panel.reveal(column);
      PidStatusViewer.currentPanel.update(filePath);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'pidStatusViewer',
      localize('projectStructure.runDetails'),
      column || vscode.ViewColumn.One,
      {
        enableScripts: false,
        retainContextWhenHidden: true,
      }
    );

    PidStatusViewer.currentPanel = new PidStatusViewer(panel);
    PidStatusViewer.currentPanel.update(filePath);
  }

  private update(filePath: string, retries = 2): void {
    clearTimeout(this.timer);
    this.filePath = filePath;
    let data: any;
    let unreadable = false;
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      data = JSON.parse(content);
    } catch {
      unreadable = true;
      data = { status: isExtensionZh() ? '暂时无法读取状态' : 'Status unavailable' };
    }

    const isChinese = isExtensionZh();

    const html = this.getWebviewContent(data, isChinese);
    if (html !== this.panel.webview.html) { this.panel.webview.html = html; }
    const active = ['running', 'pending', 'created', 'queued', 'starting', 'initializing'].includes(data.status);
    if (this.panel.visible && (active || (unreadable && retries > 0))) {
      this.timer = setTimeout(() => this.update(filePath, unreadable ? retries - 1 : undefined), 5000);
    }
  }

  private getWebviewContent(data: any, isChinese: boolean): string {
    const esc = (value: unknown): string => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const status = String(data.status || 'unknown');
    const chineseStatus = new Map([
      ['completed', '已完成'], ['completed_with_errors', '已完成（有错误）'], ['running', '运行中'], ['failed', '失败'],
      ['pending', '待运行'], ['created', '待运行'], ['queued', '待运行'], ['unknown', '未知'],
    ]);

    const statusColor = status === 'completed' ? '#28a745' : status === 'running' ? '#007bff' : status === 'failed' ? '#dc3545' : '#6c757d';

    const labels = {
      title: isChinese ? '运行详情' : 'Run Details',
      pid: isChinese ? '进程ID' : 'Process ID',
      status: isChinese ? '状态' : 'Status',
      experimentId: isChinese ? '实验ID' : 'Experiment ID',
      startTime: isChinese ? '开始时间' : 'Start Time',
      endTime: isChinese ? '结束时间' : 'End Time',
      simulationTime: isChinese ? '模拟时间' : 'Simulation Time',
      stepCount: isChinese ? '步数' : 'Step Count',
      duration: isChinese ? '运行时长' : 'Duration',
      notAvailable: isChinese ? '不可用' : 'N/A',
    };

    // 计算运行时长
    let duration = labels.notAvailable;
    if (data.start_time) {
      const start = new Date(data.start_time);
      const end = data.end_time ? new Date(data.end_time) : new Date();
      const diffMs = end.getTime() - start.getTime();
      const hours = Math.floor(diffMs / 3600000);
      const minutes = Math.floor((diffMs % 3600000) / 60000);
      const seconds = Math.floor((diffMs % 60000) / 1000);
      if (diffMs >= 0) { duration = `${hours}h ${minutes}m ${seconds}s`; }
    }

    return `<!DOCTYPE html>
<html lang="${isChinese ? 'zh-CN' : 'en'}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${labels.title}</title>
  <style>
    * {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }
    .container {
      width: 100%;
      margin: 0 auto;
    }
    .header, .info-item { display: flex; align-items: baseline; gap: 12px; justify-content: space-between;
      flex-wrap: wrap; border-bottom: 1px solid var(--vscode-panel-border, #8884); padding: 14px 0; }
    .header h1 { font-size: 17px; margin: 0; }
    .status-badge::before { content: ''; display: inline-block; background: ${statusColor}; width: 10px;
      height: 10px; border-radius: 50%; margin-right: 8px; }
    .info-label { color: var(--vscode-descriptionForeground); }
    .info-value { font-family: var(--vscode-editor-font-family, monospace); overflow-wrap: anywhere; }
    .info-grid { display: grid; gap: 0 32px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 390px), 1fr)); }
    .info-item { border-bottom-color: var(--viewer-line, #8885); }
    ${viewerStyles}
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>${labels.title}</h1>
      <span class="status-badge">${esc(isChinese ? chineseStatus.get(status) ?? status : status.replace(/_/g, ' '))}</span>
    </div>
    <div class="info-grid">
      ${data.pid ? `
      <div class="info-item">
        <span class="info-label">${labels.pid}</span>
        <span class="info-value">${esc(data.pid)}</span>
      </div>
      ` : ''}
      
      <div class="info-item">
        <span class="info-label">${labels.experimentId}</span>
        <span class="info-value">${esc(data.experiment_id || labels.notAvailable)}</span>
      </div>
      
      <div class="info-item">
        <span class="info-label">${labels.startTime}</span>
        <span class="info-value">${esc(data.start_time || labels.notAvailable)}</span>
      </div>
      
      ${data.end_time ? `
      <div class="info-item">
        <span class="info-label">${labels.endTime}</span>
        <span class="info-value">${esc(data.end_time)}</span>
      </div>
      ` : ''}
      
      <div class="info-item">
        <span class="info-label">${labels.duration}</span>
        <span class="info-value">${duration}</span>
      </div>
      
      ${data.simulation_time ? `
      <div class="info-item">
        <span class="info-label">${labels.simulationTime}</span>
        <span class="info-value">${esc(data.simulation_time)}</span>
      </div>
      ` : ''}
      
      ${data.step_count !== undefined ? `
      <div class="info-item">
        <span class="info-label">${labels.stepCount}</span>
        <span class="info-value">${esc(data.step_count)}</span>
      </div>
      ` : ''}
    </div>
  </div>
</body>
</html>`;
  }
}
