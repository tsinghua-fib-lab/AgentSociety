/**
 * JSON 文件可视化查看器
 * 
 * 提供格式化的 JSON 数据展示，支持折叠展开
 */

import { structuredDataHtml } from './structuredDataViewer';
import * as vscode from 'vscode';
import * as fs from 'fs';
import { isExtensionZh } from './i18n';

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_PRETTY_RENDER_BYTES = 2 * 1024 * 1024;

export function parseJsonLines(content: string, zh: boolean): unknown[] {
  const records: unknown[] = [];
  for (const [index, line] of content.split(/\r?\n/).entries()) {
    if (!line.trim()) { continue; }
    try {
      records.push(JSON.parse(line));
    } catch {
      throw new Error(zh ? `第 ${index + 1} 行不是有效的 JSON` : `Invalid JSON on line ${index + 1}`);
    }
  }
  return records;
}

export class JsonViewer {
  private static currentPanel: vscode.WebviewPanel | undefined;

  public static async show(filePath: string, title?: string): Promise<void> {
    let data: any = {};
    let error: string | null = null;
    const isZh = isExtensionZh();

    try {
      const stat = fs.statSync(filePath);
      if (stat.size > MAX_FILE_BYTES) {
        error = isZh
          ? `文件过大（>${Math.floor(MAX_FILE_BYTES / 1024 / 1024)}MB），请用编辑器打开`
          : `File too large (>${Math.floor(MAX_FILE_BYTES / 1024 / 1024)}MB); open it in the editor instead`;
      } else {
        const content = fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
        data = /\.jsonl$/i.test(filePath) ? parseJsonLines(content, isZh) : JSON.parse(content);
        const pretty = JSON.stringify(data, null, 2);
        if (Buffer.byteLength(pretty, 'utf8') > MAX_PRETTY_RENDER_BYTES) {
          error = isZh
            ? `格式化后体积过大（>${Math.floor(MAX_PRETTY_RENDER_BYTES / 1024 / 1024)}MB），无法在预览中安全渲染，请用编辑器打开`
            : `Pretty-printed JSON too large (>${Math.floor(MAX_PRETTY_RENDER_BYTES / 1024 / 1024)}MB); open it in the editor`;
          data = {};
        }
      }
    } catch (e: any) {
      error = e.message;
    }

    const fileName = filePath.split(/[/\\]/).pop() || 'JSON';
    const panelTitle = title || fileName;

    if (this.currentPanel) {
      this.currentPanel.title = panelTitle;
      this.currentPanel.reveal(vscode.ViewColumn.One);
      this.updateWebview(this.currentPanel, data, error, filePath);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'jsonViewer',
      panelTitle,
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );

    this.currentPanel = panel;
    panel.onDidDispose(() => { this.currentPanel = undefined; });
    this.updateWebview(panel, data, error, filePath);
  }

  private static updateWebview(
    panel: vscode.WebviewPanel,
    data: any,
    error: string | null,
    filePath: string
  ): void {
    const isChinese = isExtensionZh();
    panel.webview.html = structuredDataHtml(data, error, filePath, isChinese);
  }

}
