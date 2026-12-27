/**
 * YAML 文件可视化查看器
 * 支持语法高亮、折叠、搜索、导出 JSON
 */

import { structuredDataHtml } from './structuredDataViewer';
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as yaml from 'js-yaml';
import { isExtensionZh } from './i18n';

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_DUMP_RENDER_BYTES = 2 * 1024 * 1024;

export class YamlViewer {
  private static currentPanel: vscode.WebviewPanel | undefined;

  public static async show(filePath: string, title?: string): Promise<void> {
    let data: any = {};
    let error: string | null = null;
    let yamlDumped = '';
    const isZh = isExtensionZh();

    try {
      const stat = fs.statSync(filePath);
      if (stat.size > MAX_FILE_BYTES) {
        error = isZh
          ? `文件过大（>${Math.floor(MAX_FILE_BYTES / 1024 / 1024)}MB），请用编辑器打开`
          : `File too large (>${Math.floor(MAX_FILE_BYTES / 1024 / 1024)}MB); open it in the editor instead`;
      } else {
        const content = fs.readFileSync(filePath, 'utf-8');
        data = yaml.load(content) ?? {};
        // Count expanded aliases as well as source bytes when building the JSON tree.
        let remaining = MAX_DUMP_RENDER_BYTES;
        const json = JSON.stringify(data, (key, item) => {
          remaining -= key.length + 1 + (typeof item === 'string' ? item.length : 0);
          if (remaining < 0) {
            throw new Error(isZh ? '展开后的 YAML 过大，请在编辑器中查看' : 'Expanded YAML is too large. Open it in the editor.');
          }
          return item;
        });
        yamlDumped = yaml.dump(data, { indent: 2, lineWidth: -1 });
        if (Buffer.byteLength(json) > MAX_DUMP_RENDER_BYTES || Buffer.byteLength(yamlDumped, 'utf8') > MAX_DUMP_RENDER_BYTES) {
          error = isZh
            ? `格式化后体积过大（>${Math.floor(MAX_DUMP_RENDER_BYTES / 1024 / 1024)}MB），无法在预览中安全渲染，请用编辑器打开`
            : `Formatted YAML too large (>${Math.floor(MAX_DUMP_RENDER_BYTES / 1024 / 1024)}MB); open it in the editor`;
          data = {};
          yamlDumped = '';
        }
      }
    } catch (e: any) {
      error = e.message;
    }

    const fileName = filePath.split(/[/\\]/).pop() || 'YAML';
    const panelTitle = title || fileName;

    if (this.currentPanel) {
      this.currentPanel.title = panelTitle;
      this.currentPanel.reveal(vscode.ViewColumn.One);
      this.updateWebview(this.currentPanel, data, error, filePath, yamlDumped);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'yamlViewer',
      panelTitle,
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );

    this.currentPanel = panel;
    panel.onDidDispose(() => { this.currentPanel = undefined; });
    this.updateWebview(panel, data, error, filePath, yamlDumped);
  }

  private static updateWebview(
    panel: vscode.WebviewPanel,
    data: any,
    error: string | null,
    filePath: string,
    yamlDumped: string
  ): void {
    const isChinese = isExtensionZh();
    panel.webview.html = structuredDataHtml(data, error, filePath, isChinese, yamlDumped);
  }

}
