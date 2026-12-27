/**
 * 文献索引预览器 - 以友好方式显示 literature_index.json
 *
 * 关联文件：
 * - @extension/src/extension.ts - 注册命令
 * - @extension/src/projectStructureProvider.ts - 文献索引节点
 */

import * as vscode from 'vscode';
import { viewerStyles } from './viewerUi';
import * as fs from 'fs';
import * as path from 'path';
import { filePathToAtReference } from './atReference';
import { openWorkspaceFile } from './openWorkspaceFile';
import { isExtensionZh } from './i18n';
import {
  attachLiteraturePdf,
  downloadLiteraturePdfs,
  exportLiteratureBibtex,
  importLiteratureBibtex,
  ingestByIdentifier,
  ingestLocalFile,
  readCatalogueMaterial,
  syncLiteratureLibrary,
  formatLiteratureSyncSummary,
} from './services/literatureIngest';

interface LiteratureEntry {
  title?: string;
  file_path?: string;
  authors?: string[];
  year?: number;
  abstract?: string;
  keywords?: string[];
  doi?: string;
  url?: string;
  journal?: string;
  at_ref?: string;
  extra_fields?: {
    article_id?: string;
    [key: string]: any;
  };
  [key: string]: any;
}

interface LiteratureIndex {
  version?: string;
  created_at?: string;
  updated_at?: string;
  entries: LiteratureEntry[];
}

export class LiteratureIndexViewer {
  private static current?: { panel: vscode.WebviewPanel; filePath: string; entries: LiteratureEntry[] };

  private static safeWorkspacePath(workspaceRoot: string, filePath: string): string | undefined {
    const candidatePath = path.isAbsolute(filePath)
      ? path.normalize(filePath)
      : path.normalize(path.join(workspaceRoot, filePath));
    const relative = path.relative(workspaceRoot, candidatePath);
    const isInside = relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
    return isInside ? candidatePath : undefined;
  }

  private static reloadIndex(indexPath: string): LiteratureIndex {
    const content = fs.readFileSync(indexPath, 'utf-8');
    const data = JSON.parse(content) as LiteratureIndex;
    if (!Array.isArray(data?.entries) || data.entries.some(entry => !entry || typeof entry !== 'object')) {
      throw new Error(isExtensionZh() ? '请检查文献索引中的 entries 列表。' : 'Check the entries list in the literature index.');
    }
    return data;
  }

  private static refreshPanel(panel: vscode.WebviewPanel, indexPath: string): void {
    const data = this.reloadIndex(indexPath);
    this.updateWebview(panel, data, indexPath);
    void vscode.commands.executeCommand('aiSocialScientist.refreshProjectView');
  }

  private static async handleAddByIdentifier(
    panel: vscode.WebviewPanel,
    indexPath: string,
    identifier: string
  ): Promise<void> {
    const isZh = isExtensionZh();
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    const raw = identifier.trim();
    if (!workspaceFolder || !raw) {
      vscode.window.showWarningMessage(isZh ? '请输入 DOI 或 arXiv 编号。' : 'Enter a DOI or arXiv id.');
      return;
    }

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: isZh ? '正在查询文献元数据…' : 'Looking up bibliographic metadata…',
      },
      async () => {
        try {
          const payload = await ingestByIdentifier(workspaceFolder.uri.fsPath, raw);
          if (!payload.ok) {
            throw new Error(payload.error || 'Lookup failed');
          }
          this.refreshPanel(panel, indexPath);
          if (payload.duplicate) {
            vscode.window.showWarningMessage(
              isZh
                ? `已在库中：${payload.title || raw}`
                : `Already in library: ${payload.title || raw}`
            );
          } else {
            vscode.window.showInformationMessage(
              isZh ? `已添加：${payload.title || raw}` : `Added: ${payload.title || raw}`
            );
          }
        } catch (error: any) {
          vscode.window.showErrorMessage(
            isZh
              ? `添加失败: ${error.message || error}`
              : `Add failed: ${error.message || error}`
          );
        }
      }
    );
  }

  private static async handleUploadFiles(
    panel: vscode.WebviewPanel,
    indexPath: string
  ): Promise<void> {
    const isZh = isExtensionZh();
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      vscode.window.showWarningMessage(isZh ? '请先打开工作区。' : 'Open a workspace first.');
      return;
    }

    const uris = await vscode.window.showOpenDialog({
      canSelectMany: true,
      openLabel: isZh ? '添加到文献库' : 'Add to library',
      filters: {
        Literature: ['pdf', 'md', 'markdown', 'txt'],
      },
    });
    if (!uris || uris.length === 0) {
      return;
    }

    let added = 0;
    let duplicates = 0;
    const errors: string[] = [];
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: isZh ? '正在导入文献文件…' : 'Importing literature files…',
      },
      async () => {
        for (const uri of uris) {
          try {
            const payload = await ingestLocalFile(workspaceFolder.uri.fsPath, uri.fsPath);
            if (!payload.ok) {
              errors.push(payload.error || uri.fsPath);
              continue;
            }
            if (payload.duplicate) {
              duplicates += 1;
            } else if (payload.added) {
              added += 1;
            }
          } catch (error: any) {
            errors.push(`${path.basename(uri.fsPath)}: ${error.message || error}`);
          }
        }
      }
    );

    this.refreshPanel(panel, indexPath);
    if (errors.length > 0) {
      vscode.window.showErrorMessage(
        isZh
          ? `部分文件导入失败（${errors.length}）：${errors[0]}`
          : `Some imports failed (${errors.length}): ${errors[0]}`
      );
    } else if (added > 0) {
      vscode.window.showInformationMessage(
        isZh
          ? `已添加 ${added} 篇${duplicates ? `，跳过重复 ${duplicates} 篇` : ''}`
          : `Added ${added} item(s)${duplicates ? `, skipped ${duplicates} duplicate(s)` : ''}`
      );
    } else if (duplicates > 0) {
      vscode.window.showWarningMessage(
        isZh ? `已存在 ${duplicates} 条。如要为已有题录补全文件，请点「关联本地 PDF」。` : `Already in library (${duplicates}). Use Attach local PDF on the existing entry.`
      );
    }
  }

  private static async readCatalogue(paperId: string): Promise<void> {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root || !paperId) { return; }
    const zh = isExtensionZh();
    try {
      const load = (id: string, source?: 'section' | 'page', number?: number) =>
        vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification,
          title: zh ? '正在读取馆藏正文…' : 'Reading catalogue text…',
        }, () => readCatalogueMaterial(root, id, source, number));
      const detail = await load(paperId);
      if (!detail.ok || !detail.paper_id) { throw new Error(detail.error || paperId); }
      const items = (detail.contents ?? []).map(part => ({
        label: (zh ? '章节 ' : 'Section ') + part.number + ' · ' + part.title,
        source: 'section' as 'section' | 'page', number: part.number,
      }));
      for (let page = 1; page <= (detail.pdf_pages ?? 0); page++) {
        items.push({ label: (zh ? 'PDF 页 ' : 'PDF page ') + page, source: 'page', number: page });
      }
      if (!items.length) {
        await vscode.window.showInformationMessage(zh ? '本篇尚无可读章节或 PDF 页。' : 'No indexed sections or PDF pages are available.');
        return;
      }
      const choice = await vscode.window.showQuickPick(items, { placeHolder: detail.title || paperId });
      if (!choice) { return; }
      const passage = await load(detail.paper_id, choice.source, choice.number);
      if (!passage.ok) { throw new Error(passage.error || paperId); }
      const content = [detail.title, detail.paper_id, choice.label, '', passage.text].join('\n');
      const doc = await vscode.workspace.openTextDocument({ language: 'plaintext', content });
      await vscode.window.showTextDocument(doc);
    } catch (error) {
      void vscode.window.showErrorMessage((zh ? '读取馆藏正文失败：' : 'Could not read catalogue text: ') + String(error));
    }
  }

  private static parseEntryIds(raw: unknown): number[] | undefined {
    if (!Array.isArray(raw) || raw.length === 0) {
      return undefined;
    }
    const ids = raw
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value >= 0);
    return ids.length > 0 ? ids : undefined;
  }

  private static async handleSyncLibrary(
    panel: vscode.WebviewPanel,
    indexPath: string,
    entryIds?: number[]
  ): Promise<void> {
    const isZh = isExtensionZh();
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      vscode.window.showWarningMessage(isZh ? '请先打开工作区。' : 'Open a workspace first.');
      return;
    }

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: isZh
          ? '正在同步完善（馆藏题录与 PDF）…'
          : 'Syncing library (catalogue metadata and PDFs)…',
      },
      async () => {
        try {
          const payload = await syncLiteratureLibrary(workspaceFolder.uri.fsPath, entryIds);
          if (!payload.ok) {
            throw new Error(payload.error || 'Sync failed');
          }
          this.refreshPanel(panel, indexPath);
          vscode.window.showInformationMessage(formatLiteratureSyncSummary(payload, isZh));
        } catch (error: any) {
          vscode.window.showErrorMessage(
            isZh
              ? `同步失败: ${error.message || error}`
              : `Sync failed: ${error.message || error}`
          );
        }
      }
    );
  }

  private static async handleDownloadPdfs(
    panel: vscode.WebviewPanel,
    indexPath: string,
    entryIds: number[]
  ): Promise<void> {
    const isZh = isExtensionZh();
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder || entryIds.length === 0) {
      vscode.window.showWarningMessage(
        isZh ? '请先选择要下载原文的文献。' : 'Select articles to download first.'
      );
      return;
    }

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: isZh ? '正在获取馆藏 PDF…' : 'Fetching catalogue PDF…',
      },
      async () => {
        try {
          const payload = await downloadLiteraturePdfs(
            workspaceFolder.uri.fsPath,
            entryIds,
            true
          );
          if (!payload.ok) {
            throw new Error(payload.error || 'Download failed');
          }
          this.refreshPanel(panel, indexPath);
          vscode.window.showInformationMessage(formatLiteratureSyncSummary(payload, isZh));
        } catch (error: any) {
          vscode.window.showErrorMessage(
            isZh
              ? `下载失败: ${error.message || error}`
              : `Download failed: ${error.message || error}`
          );
        }
      }
    );
  }

  private static async handleExportBib(
    entryIds?: number[],
    mode: 'copy' | 'file' = 'copy'
  ): Promise<void> {
    const isZh = isExtensionZh();
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      vscode.window.showWarningMessage(isZh ? '请先打开工作区。' : 'Open a workspace first.');
      return;
    }

    try {
      const payload = await exportLiteratureBibtex(
        workspaceFolder.uri.fsPath,
        entryIds,
        mode === 'copy'
      );
      if (!payload.ok) {
        throw new Error(payload.error || 'Export failed');
      }
      const bibtex = typeof payload.bibtex === 'string' ? payload.bibtex : '';
      if (!bibtex.trim()) {
        vscode.window.showWarningMessage(isZh ? '没有可导出的条目。' : 'Nothing to export.');
        return;
      }
      if (mode === 'copy') {
        await vscode.env.clipboard.writeText(bibtex);
        vscode.window.showInformationMessage(
          isZh
            ? `已复制 ${payload.count ?? 0} 条 BibTeX`
            : `Copied ${payload.count ?? 0} BibTeX entr(y/ies)`
        );
      } else {
        vscode.window.showInformationMessage(
          isZh
            ? `已写入 ${payload.path || 'papers/library.bib'}（${payload.count ?? 0} 条）`
            : `Wrote ${payload.path || 'papers/library.bib'} (${payload.count ?? 0})`
        );
        void vscode.commands.executeCommand('aiSocialScientist.refreshProjectView');
      }
    } catch (error: any) {
      vscode.window.showErrorMessage(
        isZh
          ? `导出 BibTeX 失败: ${error.message || error}`
          : `BibTeX export failed: ${error.message || error}`
      );
    }
  }

  private static async handleImportBib(
    panel: vscode.WebviewPanel,
    indexPath: string
  ): Promise<void> {
    const isZh = isExtensionZh();
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      vscode.window.showWarningMessage(isZh ? '请先打开工作区。' : 'Open a workspace first.');
      return;
    }

    const uris = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: isZh ? '导入 BibTeX' : 'Import BibTeX',
      filters: { BibTeX: ['bib'] },
    });
    if (!uris || uris.length === 0) {
      return;
    }

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: isZh ? '正在导入 BibTeX…' : 'Importing BibTeX…',
      },
      async () => {
        try {
          const payload = await importLiteratureBibtex(
            workspaceFolder.uri.fsPath,
            uris[0].fsPath
          );
          if (!payload.ok) {
            throw new Error(payload.error || 'Import failed');
          }
          this.refreshPanel(panel, indexPath);
          vscode.window.showInformationMessage(
            isZh
              ? `导入完成：新增 ${payload.added ?? 0}，重复 ${payload.duplicates ?? 0}`
              : `Import done: added ${payload.added ?? 0}, duplicates ${payload.duplicates ?? 0}`
          );
        } catch (error: any) {
          vscode.window.showErrorMessage(
            isZh
              ? `导入失败: ${error.message || error}`
              : `Import failed: ${error.message || error}`
          );
        }
      }
    );
  }

  public static async show(context: vscode.ExtensionContext, filePath: string): Promise<void> {
    // 读取 JSON 文件
    let data: LiteratureIndex;
    try {
      data = this.reloadIndex(filePath);
    } catch (error: any) {
      const isZh = isExtensionZh();
      vscode.window.showErrorMessage(isZh ? `无法读取文献索引: ${error.message}` : `Could not read literature index: ${error.message}`);
      return;
    }

    // 消息处理函数绑定到索引路径，切换文件时不能复用旧面板。
    if (this.current?.filePath === filePath) {
      this.current.panel.reveal(vscode.ViewColumn.One);
      this.updateWebview(this.current.panel, data, filePath);
      return;
    }
    this.current?.panel.dispose();

    // 创建新的 webview 面板
    const panel = vscode.window.createWebviewPanel(
      'literatureIndexViewer',
      isExtensionZh() ? '文献库' : 'Literature Library',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      }
    );

    this.current = { panel, filePath, entries: data.entries };

    // 处理面板关闭
    panel.onDidDispose(() => {
      if (this.current?.panel === panel) { this.current = undefined; }
    });

    // 处理来自 webview 的消息
    panel.webview.onDidReceiveMessage(
      async (message) => {
        if (message.command === 'openFile') {
          try {
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
            if (workspaceFolder && message.filePath) {
              const workspaceRoot = workspaceFolder.uri.fsPath;
              // 仅允许打开工作区内文件：防止通过 ../ 进行路径穿越
              const requested = String(message.filePath);
              const candidatePath = this.safeWorkspacePath(workspaceRoot, requested);
              if (!candidatePath) {
                throw new Error('Refused to open a path outside the workspace');
              }

              await openWorkspaceFile(candidatePath);
            }
          } catch (error: any) {
            const isZh = isExtensionZh();
            vscode.window.showErrorMessage(isZh ? `无法打开文件: ${error.message}` : `Could not open file: ${error.message}`);
          }
        } else if (message.command === 'openUrl') {
          // 打开外部链接（DOI、URL 等）
          if (message.url) {
            const url = String(message.url);
            if (!/^https?:\/\//i.test(url)) {
              vscode.window.showWarningMessage('Blocked non-http(s) URL');
              return;
            }
            vscode.env.openExternal(vscode.Uri.parse(url));
          }
        } else if (message.command === 'copyAtReference') {
          const wf = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
          const atReference =
            typeof message.atReference === 'string' && message.atReference
              ? message.atReference
              : message.filePath
                ? filePathToAtReference(wf, message.filePath)
                : '';
          if (atReference) {
            vscode.env.clipboard.writeText(atReference);
            const isZh = isExtensionZh();
            vscode.window.showInformationMessage(isZh ? `已复制: ${atReference}` : `Copied: ${atReference}`);
          }
        } else if (message.command === 'copyText') {
          const text = typeof message.text === 'string' ? message.text : '';
          if (text) {
            await vscode.env.clipboard.writeText(text);
            const isZh = isExtensionZh();
            const count = typeof message.count === 'number' ? message.count : undefined;
            vscode.window.showInformationMessage(
              count
                ? (isZh ? `已复制 ${count} 条` : `Copied ${count} item(s)`)
                : (isZh ? '已复制到剪贴板' : 'Copied to clipboard')
            );
          } else {
            const isZh = isExtensionZh();
            vscode.window.showWarningMessage(
              typeof message.emptyMessage === 'string' && message.emptyMessage
                ? message.emptyMessage
                : (isZh ? '没有可复制的内容' : 'Nothing to copy')
            );
          }
        } else if (message.command === 'addByIdentifier') {
          const identifier = typeof message.identifier === 'string' ? message.identifier : '';
          await this.handleAddByIdentifier(panel, filePath, identifier);
        } else if (message.command === 'uploadFiles') {
          await this.handleUploadFiles(panel, filePath);
        } else if (message.command === 'syncLibrary') {
          await this.handleSyncLibrary(panel, filePath, this.parseEntryIds(message.entryIds));
        } else if (message.command === 'attachPdf' && typeof message.note === 'string') {
          const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
          const zh = isExtensionZh();
          if (!root) { return; }
          const selected = await vscode.window.showOpenDialog({
            canSelectMany: false, filters: { PDF: ['pdf'] },
            openLabel: zh ? '关联到这篇文献' : 'Attach to this entry',
          });
          if (!selected?.length) { return; }
          try {
            const result = await attachLiteraturePdf(root, message.note, selected[0].fsPath);
            if (!result.ok) { throw new Error(result.error); }
            this.refreshPanel(panel, filePath);
            void vscode.window.showInformationMessage(zh ? '已关联到工作区文献。' : 'PDF attached to the workspace entry.');
          } catch (error) {
            void vscode.window.showErrorMessage(String(error));
          }
        } else if (message.command === 'readCatalogue' && typeof message.paperId === 'string') {
          await this.readCatalogue(message.paperId);
        } else if (message.command === 'downloadPdfs') {
          const ids = this.parseEntryIds(message.entryIds) || [];
          await this.handleDownloadPdfs(panel, filePath, ids);
        } else if (message.command === 'exportBib') {
          const mode = message.mode === 'file' ? 'file' : 'copy';
          await this.handleExportBib(this.parseEntryIds(message.entryIds), mode);
        } else if (message.command === 'importBib') {
          await this.handleImportBib(panel, filePath);
        } else if (message.command === 'refresh') {
          try {
            this.refreshPanel(panel, filePath);
          } catch (error: any) {
            const isZh = isExtensionZh();
            vscode.window.showErrorMessage(
              isZh ? `刷新失败: ${error.message}` : `Refresh failed: ${error.message}`
            );
          }
        } else if (message.command === 'deleteEntry') {
          const isZh = isExtensionZh();
          const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
          const entryId = typeof message.entryId === 'string' ? message.entryId : '';
          const entryIndex = Number(entryId);
          const selected = this.current?.panel === panel ? this.current.entries[entryIndex] : undefined;
          if (!workspaceFolder || !entryId || !selected) {
            vscode.window.showWarningMessage(isZh ? '无法定位要删除的文献记录。' : 'Could not locate the literature entry to delete.');
            return;
          }

          const title = selected.title || selected.file_path || entryId;
          const confirm = await vscode.window.showWarningMessage(
            isZh
              ? `删除「${title}」？将同时移除索引记录，并尝试删除本地 Markdown/PDF 文件。`
              : `Delete "${title}"? This removes the index entry and tries to delete local Markdown/PDF files.`,
            { modal: true },
            isZh ? '删除' : 'Delete'
          );
          if (confirm !== (isZh ? '删除' : 'Delete')) {
            return;
          }

          try {
            const workspaceRoot = workspaceFolder.uri.fsPath;
            const indexPath = filePath;
            const currentData = this.reloadIndex(indexPath);
            const currentEntries = currentData.entries;
            if (JSON.stringify(selected) !== JSON.stringify(currentEntries[entryIndex])) {
              this.updateWebview(panel, currentData, indexPath);
              void vscode.window.showWarningMessage(isZh
                ? '文献索引有变动，已刷新。请重新选择要删除的文献。'
                : 'The library changed. Select the entry again after refresh.');
              return;
            }

            const [removed] = currentEntries.splice(entryIndex, 1);
            const filesToDelete = [
              removed?.file_path,
              removed?.filePath,
              removed?.path,
              removed?.extra_fields?.full_text?.file_path,
            ].filter((value): value is string => typeof value === 'string' && !!value);

            for (const relPath of filesToDelete) {
              const target = this.safeWorkspacePath(workspaceRoot, relPath);
              if (target && fs.existsSync(target) && fs.statSync(target).isFile()) {
                fs.unlinkSync(target);
              }
            }

            currentData.entries = currentEntries;
            currentData.updated_at = new Date().toISOString();
            fs.writeFileSync(indexPath, JSON.stringify(currentData, null, 2), 'utf-8');
            this.updateWebview(panel, currentData, indexPath);
            void vscode.commands.executeCommand('aiSocialScientist.refreshProjectView');
            vscode.window.showInformationMessage(isZh ? `已删除「${title}」` : `Deleted "${title}"`);
          } catch (error: any) {
            vscode.window.showErrorMessage(isZh ? `删除失败: ${error.message}` : `Delete failed: ${error.message}`);
          }
        }
      },
      undefined,
      context.subscriptions
    );

    // 更新内容
    this.updateWebview(panel, data, filePath);
  }

  private static updateWebview(
    panel: vscode.WebviewPanel,
    data: LiteratureIndex,
    _filePath: string
  ): void {
    const rawEntries = data.entries;
    if (this.current?.panel === panel) { this.current.entries = rawEntries; }
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    const workspaceRoot = workspaceFolder?.uri.fsPath;
    const entries: LiteratureEntry[] = rawEntries.map((e, index) => {
      const filePath =
        typeof e.file_path === 'string' && e.file_path
          ? e.file_path
          : typeof e.filePath === 'string' && e.filePath
            ? e.filePath
            : typeof e.path === 'string' && e.path
              ? e.path
              : '';
      return {
        ...e,
        file_path: filePath,
        at_ref: typeof e.at_ref === 'string' && e.at_ref
          ? e.at_ref
          : filePath
            ? filePathToAtReference(workspaceRoot, filePath)
            : '',
        _entry_id: String(index),
      };
    });
    const total = entries.length;

    // 获取当前语言
    const isChinese = isExtensionZh();
    const jsonForScript = (value: unknown) =>
      JSON.stringify(value).replace(/</g, '\\u003c');

    panel.webview.html = `
<!DOCTYPE html>
<html lang="${isChinese ? 'zh-CN' : 'en'}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${isChinese ? '文献索引预览' : 'Literature Index Viewer'}</title>
  <style>
    :root {
      --lit-entry-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
      --lit-entry-bg: var(--vscode-editor-background);
    }

    body.vscode-dark,
    body.vscode-high-contrast {
      --lit-entry-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);
      --lit-entry-bg: var(--vscode-editorWidget-background, var(--vscode-editor-background));
    }


    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 20px;
      padding-bottom: 15px;
      border-bottom: 1px solid var(--viewer-line, var(--vscode-panel-border));
    }

    .subtitle {
      margin-top: 6px;
      color: var(--vscode-descriptionForeground);
      font-size: 13px;
    }

    .header h1 {
      margin: 0;
      font-size: 17px;
    }

    .stats {
      color: var(--vscode-descriptionForeground);
      font-size: 14px;
    }

    .toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: stretch;
      gap: 12px;
      margin-bottom: 14px;
    }

    .search-box {
      flex: 1 1 220px;
      min-width: 0;
    }

    .toolbar-tools {
      flex: 0 1 auto;
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }

    .search-box input {
      width: 100%;
      padding: 10px 15px;
      font-size: 14px;
      border: 1px solid var(--vscode-input-border);
      background-color: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border-radius: 4px;
      outline: none;
    }

    .search-box input:focus {
      border-color: var(--vscode-focusBorder);
    }

    .result-line {
      color: var(--vscode-descriptionForeground);
      font-size: 13px;
      margin-bottom: 12px;
    }

    .entry {
      background-color: var(--lit-entry-bg);
      border: 1px solid var(--viewer-line, var(--vscode-panel-border));
      border-radius: 8px;
      padding: 15px;
      margin-bottom: 15px;
      transition: box-shadow 0.2s;
    }

    .entry:hover {
      box-shadow: var(--lit-entry-shadow);
    }

    .entry-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      margin-bottom: 10px;
    }

    .entry-title {
      font-size: 16px;
      font-weight: 600;
      color: var(--vscode-textLink-foreground);
      cursor: pointer;
      flex: 1;
    }

    .entry-title:hover {
      text-decoration: underline;
    }

    .entry-year {
      background-color: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      padding: 2px 8px;
      border-radius: 12px;
      font-size: 13px;
      margin-left: 10px;
      white-space: nowrap;
    }

    .entry-authors {
      color: var(--vscode-descriptionForeground);
      font-size: 13px;
      margin-bottom: 8px;
    }

    .entry-abstract {
      font-size: 13px;
      line-height: 1.5;
      color: var(--vscode-editor-foreground);
      margin-bottom: 10px;
    }

    .entry-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 13px;
    }

    .keyword {
      background-color: var(--vscode-input-background);
      color: var(--vscode-descriptionForeground);
      padding: 2px 8px;
      border-radius: 4px;
      border: 1px solid var(--vscode-input-border);
    }

    .file-path {
      color: var(--vscode-textLink-foreground);
      font-size: 13px;
      margin-top: 8px;
      font-family: var(--vscode-editor-font-family);
      overflow-wrap: anywhere;
    }

    .empty-state {
      text-align: center;
      padding: 48px 24px;
      color: var(--vscode-descriptionForeground);
      border: 1px dashed var(--viewer-line, var(--vscode-panel-border));
      border-radius: 8px;
      background-color: var(--vscode-input-background);
    }

    .empty-state h2 {
      margin: 0 0 8px;
      font-size: 18px;
      color: var(--vscode-editor-foreground);
    }

    .empty-state p {
      margin: 0 0 20px;
      font-size: 13px;
      line-height: 1.5;
    }

    .empty-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      justify-content: center;
      margin-bottom: 16px;
    }

    .ingest-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      margin-bottom: 14px;
      padding: 12px;
      border: 1px solid var(--viewer-line, var(--vscode-panel-border));
      border-radius: 8px;
      background-color: var(--vscode-input-background);
    }

    .ingest-bar input[type="text"] {
      flex: 1 1 240px;
      min-width: 0;
      padding: 8px 12px;
      font-size: 13px;
      border: 1px solid var(--vscode-input-border);
      background-color: var(--vscode-editor-background);
      color: var(--vscode-input-foreground);
      border-radius: 4px;
      outline: none;
    }

    .ingest-bar input[type="text"]:focus {
      border-color: var(--vscode-focusBorder);
    }

    body.is-empty .hidden-when-empty {
      display: none;
    }

    .filter-group {
      display: flex;
      gap: 10px;
      margin-bottom: 0;
      align-items: center;
      flex-shrink: 0;
    }

    .filter-btn {
      padding: 6px 12px;
      border: 1px solid var(--vscode-button-border);
      background-color: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      border-radius: 4px;
      cursor: pointer;
      font-size: 13px;
    }

    .filter-btn:hover {
      background-color: var(--vscode-button-secondaryHoverBackground);
    }

    .filter-btn.active {
      background-color: var(--viewer-action, var(--vscode-button-background));
      color: var(--viewer-on-action, var(--vscode-button-foreground));
    }

    .sort-select {
      padding: 6px 12px;
      border: 1px solid var(--vscode-input-border);
      background-color: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border-radius: 4px;
      font-size: 13px;
      min-width: 148px;
      max-width: min(100%, 280px);
      flex: 0 0 auto;
    }

    .entry-actions {
      display: flex;
      gap: 8px;
      margin-top: 10px;
      flex-wrap: wrap;
    }

    .action-btn {
      padding: 4px 10px;
      border: 1px solid var(--vscode-button-border);
      background-color: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      border-radius: 4px;
      cursor: pointer;
      font-size: 13px;
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }

    .action-btn:hover {
      background-color: var(--vscode-button-secondaryHoverBackground);
    }

    .action-btn.primary {
      background-color: var(--viewer-action, var(--vscode-button-background));
      color: var(--viewer-on-action, var(--vscode-button-foreground));
    }

    .action-btn.primary:hover {
      background-color: var(--viewer-hover, var(--vscode-button-hoverBackground));
    }

    .action-btn.danger {
      margin-inline-start: auto;
      border-color: var(--vscode-errorForeground);
      color: var(--vscode-errorForeground);
    }

    .action-btn.danger:hover {
      background-color: var(--vscode-inputValidation-errorBackground);
    }

    .entry-journal {
      color: var(--vscode-textPreformat-foreground);
      font-size: 13px;
      font-style: italic;
      margin-bottom: 6px;
    }

    .abstract-toggle {
      color: var(--vscode-textLink-foreground);
      cursor: pointer;
      font-size: 13px;
      margin-top: 4px;
      display: inline-block;
    }

    .abstract-toggle:hover {
      text-decoration: underline;
    }

    .abstract-full {
      display: none;
    }

    .abstract-full.show {
      display: block;
    }

    .abstract-preview {
      display: block;
    }

    .abstract-preview.hide {
      display: none;
    }

    .doi-link {
      color: var(--vscode-textLink-foreground);
      font-size: 13px;
      font-family: var(--vscode-editor-font-family);
    }

    .doi-link:hover {
      text-decoration: underline;
    }
    .batch-actions {
      display: flex;
      gap: 8px;
      margin-bottom: 16px;
      padding: 10px 12px;
      background-color: var(--vscode-input-background);
      border-radius: 6px;
      align-items: center;
      flex-wrap: wrap;
    }
    .batch-btn {
      padding: 6px 12px;
      background-color: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      border: 1px solid var(--vscode-button-border);
      border-radius: 4px;
      cursor: pointer;
      font-size: 13px;
    }
    .batch-btn:hover {
      background-color: var(--vscode-button-secondaryHoverBackground);
    }
    .batch-btn.primary {
      background-color: var(--viewer-action, var(--vscode-button-background));
      color: var(--viewer-on-action, var(--vscode-button-foreground));
      border: none;
    }
    .batch-btn.primary:hover {
      background-color: var(--viewer-hover, var(--vscode-button-hoverBackground));
    }
    .select-all-checkbox {
      margin-right: 8px;
    }

    * { box-sizing: border-box; }
    button, input, select { max-width: 100%; font: inherit; }
    button, input[type="text"], select { border-radius: 8px; }
    button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 3px; }
    button:disabled { opacity: .5; cursor: default; }
    .header { flex-wrap: wrap; gap: 16px; }
    .entry { border-radius: 12px; overflow-wrap: anywhere; }
    .entry-title { border: 0; background: transparent; color: var(--vscode-textLink-foreground); text-align: left; padding: 0; overflow-wrap: anywhere; }
    .abstract-toggle { border: 0; background: transparent; padding: 0; cursor: pointer; }
    .keyword {
      max-width: min(26ch, 100%);
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      border-color: var(--viewer-line, #8885);
      cursor: pointer;
    }
    .abstract-toggle { width: 140px; text-align: start; }
    input::placeholder { color: var(--vscode-input-placeholderForeground, var(--vscode-descriptionForeground)); }
    .filter-group { flex-wrap: wrap; flex-shrink: 1; min-width: 0; max-width: 100%; }
    .toolbar-tools { max-width: 100%; }
    .pagination { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 16px; padding: 16px 0; }
    .pagination[hidden] { display: none; }
    body.vscode-high-contrast .entry, body.vscode-high-contrast-light .entry { border-color: var(--vscode-contrastBorder); box-shadow: none; }
    @media (max-width: 720px) {
      body {
        padding: 12px;
      }
      .header,
      .entry-header,
      .toolbar {
        display: block;
      }
      .toolbar-tools { margin-top: 8px; }
      .sort-select { flex: 1; }
      .stats,
      .entry-year {
        margin-top: 8px;
        margin-left: 0;
      }
    }
    #syncBtn { width: 124px; }
    #exportBtn { width: 158px; }
    .toolbar-tools .sort-select { width: 166px; text-overflow: ellipsis; }
    ${viewerStyles}
  </style>
</head>
<body class="${total === 0 ? 'is-empty' : ''}">
  <div class="header">
    <div>
      <h1>${isChinese ? '文献库' : 'Literature Library'}</h1>
      <div class="subtitle">${isChinese ? '导入本地文献，或从共享馆藏获取题录和原文。' : 'Import local files or retrieve references and full text from the shared catalogue.'}</div>
    </div>
    <div class="stats">
      ${isChinese ? `共 ${total} 篇文献` : `${total} articles`}
      ${data.updated_at ? `<br>${isChinese ? '更新于' : 'Updated'}: ${new Date(data.updated_at).toLocaleString()}` : ''}
    </div>
  </div>

  <div class="ingest-bar">
    <input type="text" id="doiInput" aria-label="DOI / arXiv" placeholder="${isChinese ? 'DOI 或 arXiv 编号' : 'DOI or arXiv ID'}" />
    <button class="batch-btn primary" id="addDoiBtn">${isChinese ? '添加文献' : 'Add article'}</button>
    <button class="batch-btn" id="uploadBtn">${isChinese ? '导入 PDF / MD' : 'Import PDF / MD'}</button>
    <button class="batch-btn" id="importBibBtn">${isChinese ? '导入 BibTeX' : 'Import BibTeX'}</button>
    <button class="batch-btn" id="syncBtn" title="${isChinese ? '补全题录并获取可用的馆藏 PDF' : 'Fill missing metadata and save available catalogue PDFs'}">${isChinese ? '同步完善' : 'Sync & Fill'}</button>
    <button class="batch-btn" id="refreshBtn">${isChinese ? '刷新' : 'Refresh'}</button>
  </div>

  <div class="toolbar hidden-when-empty">
    <div class="search-box">
      <input type="text" id="searchInput" aria-label="${isChinese ? '搜索文献' : 'Search library'}" placeholder="${isChinese ? '搜索标题、作者、摘要或关键词...' : 'Search title, authors, abstract, or keywords...'}" />
    </div>
    <div class="toolbar-tools">
      <div class="filter-group">
        <select id="attachmentFilter" class="sort-select" aria-label="${isChinese ? '原文与笔记' : 'Files and notes'}">
          <option value="all">${isChinese ? '全部文献' : 'All articles'}</option>
          <option value="pdf">${isChinese ? '已有原文文件' : 'With full text'}</option>
          <option value="missing-pdf">${isChinese ? '待获取原文' : 'Without full text'}</option>
          <option value="notes">${isChinese ? '有本地笔记' : 'With local notes'}</option>
        </select>
        <select id="keywordFilter" class="sort-select" aria-label="${isChinese ? '关键词筛选' : 'Filter by keyword'}"><option value="">${isChinese ? '全部关键词' : 'All keywords'}</option></select>
        <select id="sortSelect" class="sort-select" aria-label="${isChinese ? '排序' : 'Sort'}">
          <option value="default">${isChinese ? '默认排序' : 'Default Order'}</option>
          <option value="year-desc">${isChinese ? '年份 (新→旧)' : 'Year (New→Old)'}</option>
          <option value="year-asc">${isChinese ? '年份 (旧→新)' : 'Year (Old→New)'}</option>
          <option value="title">${isChinese ? '标题 A-Z' : 'Title A-Z'}</option>
        </select>
      </div>
    </div>
  </div>
  <div id="resultLine" class="result-line hidden-when-empty" aria-live="polite"></div>

  <div class="batch-actions hidden-when-empty">
    <input type="checkbox" id="selectAll" class="select-all-checkbox" />
    <label for="selectAll" style="font-size: 13px; margin-right: 12px;">${isChinese ? '全选当前页' : 'Select this page'}</label>
    <button class="batch-btn" id="clearSelectionBtn">${isChinese ? '清除选择' : 'Clear selection'}</button>
    <button class="batch-btn primary" id="copySelectedBtn">${isChinese ? '复制选中 @引用' : 'Copy Selected @Refs'}</button>
    <button class="batch-btn" id="downloadSelectedBtn">${isChinese ? '保存选中馆藏 PDF' : 'Download Selected PDFs'}</button>
    <button class="batch-btn" id="copyBibBtn">${isChinese ? '复制 BibTeX' : 'Copy BibTeX'}</button>
    <button class="batch-btn" id="writeBibBtn">${isChinese ? '写入 library.bib' : 'Write library.bib'}</button>
    <button class="batch-btn" id="exportBtn">${isChinese ? '复制列表 CSV' : 'Copy List CSV'}</button>
  </div>

  <div id="entries"></div>
  <nav id="pagination" class="pagination" aria-label="${isChinese ? '文献分页' : 'Library pages'}" hidden>
    <button id="prevPage" class="batch-btn">${isChinese ? '上一页' : 'Previous'}</button>
    <span id="pageInfo" aria-live="polite"></span>
    <button id="nextPage" class="batch-btn">${isChinese ? '下一页' : 'Next'}</button>
  </nav>

  <script>
    const entries = ${jsonForScript(entries)};
    const workspacePath = ${jsonForScript(workspaceFolder?.uri.fsPath ?? null)};
    const isChinese = ${isChinese ? 'true' : 'false'};
    const vscodeApi = acquireVsCodeApi();
    const libraryPath = ${jsonForScript(_filePath)};
    const saved = vscodeApi.getState() || {};
    const viewState = saved.libraryPath === libraryPath ? saved : {};
    const PAGE_SIZE = 50;
    let page = Math.max(1, Number(viewState.page) || 1);
    let currentEntries = entries;
    const selectedIds = new Set();
    const entriesById = new Map(entries.map(entry => [String(entry._entry_id), entry]));

    function escapeHtml(value) {
      return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/\`/g, '&#96;')
        .replace(/\\u0024\\u007b/g, '&#36;{');
    }

    function normalizeList(value) {
      if (Array.isArray(value)) {
        return value.map(item => String(item ?? '')).filter(Boolean);
      }
      if (value === undefined || value === null || value === '') {
        return [];
      }
      return [String(value)];
    }

    function getExtraFields(entry) {
      return entry && typeof entry.extra_fields === 'object' && entry.extra_fields ? entry.extra_fields : {};
    }

    function getEntryYear(entry) {
      const extra = getExtraFields(entry);
      const value = entry.year ?? extra.year ?? '';
      const numeric = Number(value);
      return Number.isFinite(numeric) && value !== '' ? numeric : value;
    }

    function getEntryAuthors(entry) {
      const extra = getExtraFields(entry);
      return normalizeList(entry.authors ?? extra.authors);
    }

    function getEntryKeywords(entry) {
      const extra = getExtraFields(entry);
      return normalizeList(entry.keywords ?? extra.keywords);
    }

    function getEntryUrl(entry) {
      const extra = getExtraFields(entry);
      return entry.url || extra.url || '';
    }

    function getDoiUrl(value) {
      if (!value) {
        return '';
      }
      const doi = String(value).trim();
      if (/^https?:\\/\\//i.test(doi)) {
        return doi;
      }
      return 'https://doi.org/' + doi;
    }

    function getSelectedEntries() {
      return selectedIds.size ? Array.from(selectedIds, id => entriesById.get(id)).filter(Boolean) : currentEntries;
    }

    function persistView() {
      vscodeApi.setState({ libraryPath, page, search: document.getElementById('searchInput').value,
        sort: document.getElementById('sortSelect').value, attachment: document.getElementById('attachmentFilter').value,
        keyword: document.getElementById('keywordFilter').value });
    }

    function updateSelectAllState() {
      const selectAll = document.getElementById('selectAll');
      const checkboxes = Array.from(document.querySelectorAll('.entry-checkbox'));
      const checked = checkboxes.filter(cb => cb.checked).length;
      selectAll.checked = checkboxes.length > 0 && checked === checkboxes.length;
      selectAll.indeterminate = checked > 0 && checked < checkboxes.length;
      selectAll.disabled = checkboxes.length === 0;
      const sync = document.getElementById('syncBtn');
      sync.disabled = currentEntries.length === 0;
      sync.textContent = selectedIds.size
        ? (isChinese ? '同步选中' : 'Sync selected')
        : currentEntries.length === entries.length
          ? (isChinese ? '同步全库' : 'Sync library')
          : (isChinese ? '同步结果' : 'Sync results');
      document.getElementById('clearSelectionBtn').disabled = selectedIds.size === 0;
      document.getElementById('copySelectedBtn').disabled = selectedIds.size === 0;
      document.getElementById('downloadSelectedBtn').disabled = selectedIds.size === 0;
      for (const id of ['copyBibBtn', 'writeBibBtn', 'exportBtn']) { document.getElementById(id).disabled = currentEntries.length === 0; }
      document.getElementById('exportBtn').textContent = selectedIds.size
        ? (isChinese ? '复制选中 CSV' : 'Copy selected CSV') : (isChinese ? '复制结果 CSV' : 'Copy results CSV');
      updateResultLine(currentEntries.length);
    }

    function applySelectAllToVisible() {
      const selectAll = document.getElementById('selectAll');
      const shouldCheck = selectAll.checked && !selectAll.indeterminate;
      document.querySelectorAll('.entry-checkbox').forEach(function(cb) {
        cb.checked = shouldCheck;
        if (shouldCheck) { selectedIds.add(cb.getAttribute('data-entry-id')); } else { selectedIds.delete(cb.getAttribute('data-entry-id')); }
      });
      updateSelectAllState();
    }

    function updateResultLine(count) {
      const start = count ? (page - 1) * PAGE_SIZE + 1 : 0;
      const end = Math.min(page * PAGE_SIZE, count);
      document.getElementById('resultLine').textContent = isChinese
        ? '显示 ' + start + '–' + end + ' / ' + count + ' 篇（库中共 ' + entries.length + ' 篇），已选 ' + selectedIds.size + ' 篇'
        : 'Showing ' + start + '–' + end + ' of ' + count + ' (' + entries.length + ' in library), ' + selectedIds.size + ' selected';
    }

    function renderEntries(filteredEntries) {
      const container = document.getElementById('entries');
      container.innerHTML = '';
      const pageCount = Math.max(1, Math.ceil(filteredEntries.length / PAGE_SIZE));
      page = Math.min(page, pageCount);
      document.getElementById('pagination').hidden = pageCount <= 1;
      document.getElementById('prevPage').disabled = page <= 1;
      document.getElementById('nextPage').disabled = page >= pageCount;
      document.getElementById('pageInfo').textContent = page + ' / ' + pageCount;
      updateResultLine(filteredEntries.length);
      persistView();

      if (filteredEntries.length === 0) {
        if (entries.length === 0) {
          container.innerHTML =
            '<div class="empty-state">' +
            '<h2>' + (isChinese ? '还没有文献' : 'No papers yet') + '</h2>' +
            '<p>' + (isChinese
              ? '可从本地导入 PDF 或 Markdown，也可按 DOI、arXiv 编号添加文献。'
              : 'Import PDF or Markdown files, or paste a DOI or arXiv ID.') +
            '</p>' +
            '<div class="empty-actions">' +
            '<button class="batch-btn primary" id="emptyUploadBtn">' + (isChinese ? '导入 PDF / MD' : 'Import PDF / MD') + '</button>' +
            '<button class="batch-btn" id="emptyFocusDoiBtn">' + (isChinese ? '填写 DOI' : 'Focus DOI field') + '</button>' +
            '</div></div>';
          const emptyUpload = document.getElementById('emptyUploadBtn');
          const emptyFocus = document.getElementById('emptyFocusDoiBtn');
          if (emptyUpload) {
            emptyUpload.addEventListener('click', function() {
              vscodeApi.postMessage({ command: 'uploadFiles' });
            });
          }
          if (emptyFocus) {
            emptyFocus.addEventListener('click', function() {
              const input = document.getElementById('doiInput');
              if (input) { input.focus(); }
            });
          }
        } else {
          container.innerHTML = '<div class="empty-state"><p>' + (isChinese ? '没有找到匹配的文献' : 'No matching articles found') + '</p><button class="batch-btn" id="clearFiltersBtn">' + (isChinese ? '清除筛选' : 'Clear filters') + '</button></div>';
          document.getElementById('clearFiltersBtn').addEventListener('click', clearFilters);
        }
        updateSelectAllState();
        return;
      }

      filteredEntries.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).forEach((entry, index) => {
        const div = document.createElement('div');
        div.className = 'entry';
        div.dataset.index = index;
        div.setAttribute('data-entry-id', String(entry._entry_id || index));
        div.setAttribute('data-filepath', entry.file_path || '');
        div.setAttribute('data-at-ref', entry.at_ref || '');

        const title = entry.title || (isChinese ? '未命名文献' : 'Untitled');
        const extraFields = getExtraFields(entry);
        const year = getEntryYear(entry);
        const authors = getEntryAuthors(entry);
        const abstract = String(entry.abstract || '');
        const keywords = getEntryKeywords(entry);
        const filePath = entry.file_path || '';
        const journal = entry.journal || '';
        const doi = entry.doi || '';
        const articleId = String(extraFields.article_id || '');
        const doiTarget = doi || (articleId && articleId.includes('/') ? articleId : '');
        const doiUrl = getDoiUrl(doiTarget);
        const url = getEntryUrl(entry);
        const fullText = extraFields.full_text || {};
        const fullTextPath = pdfPath(entry);
        const notePath = filePath !== fullTextPath ? filePath : '';
        const sourceUrl = typeof fullText.source_url === 'string' && /^https?:/i.test(fullText.source_url)
          ? fullText.source_url
          : (url || doiUrl);
        const originalTarget = fullTextPath || sourceUrl;
        const readerId = extraFields.paper_id || doi || (entry.source === 'local' ? articleId : '');
        const fullTextEnriched = fullText.enriched === true;
        const fullTextStatus = typeof fullText.status === 'string' ? fullText.status : '';
        const fullTextLabel = fullTextPath
          ? (isChinese ? '本地原文 PDF' : 'Local full-text PDF')
          : fullTextEnriched
            ? (isChinese ? '原文不可下载，笔记已人工补充' : 'PDF unavailable; note manually supplemented')
            : fullTextStatus === 'no_candidate'
              ? (isChinese ? '未取得馆藏 PDF 附件' : 'Catalogue PDF attachment unavailable')
              : fullTextStatus === 'failed'
                ? (isChinese ? '原文 PDF 下载失败' : 'Full-text PDF download failed')
                : sourceUrl
                  ? (isChinese ? '未下载原文 PDF，可查看来源链接' : 'PDF not downloaded; source link available')
                  : (isChinese ? '未记录原文链接' : 'No source link recorded');
        const fullTextReason = typeof fullText.reason === 'string' && fullText.reason ? fullText.reason : '';

        // 构建摘要显示
        let abstractHtml = '';
        if (abstract) {
          const needsTruncate = abstract.length > 300;
          abstractHtml = \`
            <div class="entry-abstract">
              <div class="abstract-preview" id="abstract-preview-\${index}">\${escapeHtml(abstract.substring(0, 300))}\${needsTruncate ? '...' : ''}</div>
              <div class="abstract-full" id="abstract-full-\${index}">\${escapeHtml(abstract)}</div>
              \${needsTruncate ? \`<button type="button" class="abstract-toggle" aria-expanded="false" onclick="toggleAbstract(\${index})">\${isChinese ? '展开摘要' : 'Show full abstract'}</button>\` : ''}
            </div>
          \`;
        }

        div.innerHTML = \`
          <div class="entry-header">
            <input type="checkbox" class="entry-checkbox" aria-label="\${escapeHtml(title)}" \${selectedIds.has(String(entry._entry_id)) ? 'checked' : ''} data-entry-id="\${escapeHtml(String(entry._entry_id || index))}" data-filepath="\${escapeHtml(filePath)}" data-at-ref="\${escapeHtml(entry.at_ref || '')}" data-title="\${escapeHtml(title)}" style="margin-right: 10px;" />
            <button type="button" class="entry-title" data-original-target="\${escapeHtml(originalTarget)}" data-is-local-file="\${fullTextPath ? 'true' : 'false'}" onclick="handleTitleClick(this)">\${escapeHtml(title)}</button>
            \${year ? \`<span class="entry-year">\${escapeHtml(year)}</span>\` : ''}
          </div>
          \${journal ? \`<div class="entry-journal">\${escapeHtml(journal)}</div>\` : ''}
          \${authors.length > 0 ? \`<div class="entry-authors">\${escapeHtml(authors.join(', '))}</div>\` : ''}
          \${abstractHtml}
          <div class="entry-meta">
            \${keywords.slice(0, 5).map(k => \`<button type="button" class="keyword" title="\${escapeHtml(k)}" data-keyword="\${escapeHtml(k)}" onclick="filterKeyword(this)">\${escapeHtml(k)}</button>\`).join('')}
          </div>
          \${notePath ? \`<div class="file-path">\${isChinese ? '笔记' : 'Note'}: \${escapeHtml(notePath)}</div>\` : ''}
          \${sourceUrl ? \`<div class="file-path">🔗 \${isChinese ? '原文链接' : 'Source'}: \${escapeHtml(sourceUrl)}</div>\` : ''}
          <div class="file-path">\${fullTextPath ? '📎' : 'ⓘ'} \${escapeHtml(fullTextLabel)}\${fullTextPath ? \`: \${escapeHtml(fullTextPath)}\` : ''}\${fullTextReason ? \` · \${escapeHtml(fullTextReason)}\` : ''}</div>
          <div class="entry-actions">
            \${originalTarget ? \`<button class="action-btn primary" data-original-target="\${escapeHtml(originalTarget)}" data-is-local-file="\${fullTextPath ? 'true' : 'false'}" onclick="handleOpenOriginal(this)">\${isChinese ? (fullTextPath ? '打开本地 PDF' : '打开来源页面') : (fullTextPath ? 'Open local PDF' : 'Open source page')}</button>\` : ''}
            \${readerId ? \`<button class="action-btn" data-paper-id="\${escapeHtml(String(readerId))}" onclick="vscodeApi.postMessage({command: 'readCatalogue', paperId: this.dataset.paperId})">\${isChinese ? '阅读馆藏正文' : 'Read catalogue text'}</button>\` : ''}
            \${notePath && !fullTextPath ? \`<button class="action-btn" data-note="\${escapeHtml(filePath)}" onclick="vscodeApi.postMessage({command:'attachPdf',note:this.dataset.note})">\${isChinese ? '关联本地 PDF' : 'Attach local PDF'}</button>\` : ''}
            \${!fullTextPath ? \`<button class="action-btn" data-entry-id="\${escapeHtml(String(entry._entry_id || index))}" onclick="handleDownloadEntry(this)">\${isChinese ? '保存馆藏 PDF' : 'Save catalogue PDF'}</button>\` : ''}
            \${notePath ? \`<button class="action-btn" data-original-target="\${escapeHtml(filePath)}" data-is-local-file="true" onclick="handleOpenOriginal(this)">\${isChinese ? '查看笔记' : 'View Note'}</button>\` : ''}
            \${entry.at_ref ? \`<button class="action-btn" onclick="copyAtReferenceForEntry(this)">\${isChinese ? '复制 @引用' : 'Copy @Ref'}</button>\` : ''}
            <button class="action-btn" data-entry-id="\${escapeHtml(String(entry._entry_id || index))}" onclick="handleCopyEntryBib(this)">\${isChinese ? '复制 BibTeX' : 'Copy BibTeX'}</button>
            \${sourceUrl ? \`<button class="action-btn" data-source-url="\${escapeHtml(sourceUrl)}" onclick="handleCopySourceUrl(this)">\${isChinese ? '复制链接' : 'Copy Link'}</button>\` : ''}
            <button class="action-btn danger" data-entry-id="\${escapeHtml(String(entry._entry_id || index))}" data-title="\${escapeHtml(title)}" onclick="handleDeleteEntry(this)">\${isChinese ? '删除' : 'Delete'}</button>
          </div>
        \`;

        container.appendChild(div);
      });
      updateSelectAllState();
    }

    function toggleAbstract(index) {
      const preview = document.getElementById('abstract-preview-' + index);
      const full = document.getElementById('abstract-full-' + index);
      const toggle = preview.parentElement.querySelector('.abstract-toggle');

      toggle.setAttribute('aria-expanded', String(!full.classList.contains('show')));
      if (full.classList.contains('show')) {
        full.classList.remove('show');
        preview.classList.remove('hide');
        toggle.textContent = isChinese ? '展开摘要' : 'Show full abstract';
      } else {
        full.classList.add('show');
        preview.classList.add('hide');
        toggle.textContent = isChinese ? '收起' : 'Show less';
      }
    }

    function openUrl(url) {
      if (url) {
        vscodeApi.postMessage({
          command: 'openUrl',
          url: url
        });
      }
    }

    function openFile(filePath) {
      if (filePath && workspacePath) {
        vscodeApi.postMessage({
          command: 'openFile',
          filePath: filePath
        });
      } else if (!filePath) {
        vscodeApi.postMessage({
          command: 'copyText',
          text: '',
          emptyMessage: isChinese ? '该文献没有本地笔记路径，无法打开。' : 'This article has no local note path to open.'
        });
      }
    }

    function openOriginal(target, isLocalFile) {
      const shouldOpenLocalFile = isLocalFile === true || isLocalFile === 'true';
      if (shouldOpenLocalFile && target) {
        openFile(target);
      } else if (target) {
        openUrl(target);
      } else {
        vscodeApi.postMessage({
          command: 'copyText',
          text: '',
          emptyMessage: isChinese ? '这条文献没有可打开的原文或来源链接。' : 'This article has no original file or source link to open.'
        });
      }
    }

    function handleTitleClick(el) {
      const target = el.getAttribute('data-original-target');
      const isLocal = el.getAttribute('data-is-local-file');
      if (target) {
        openOriginal(target, isLocal);
      } else {
        const row = el.closest('.entry');
        const fp = row && row.getAttribute('data-filepath');
        openFile(fp || '');
      }
    }

    function handleOpenOriginal(btn) {
      const target = btn.getAttribute('data-original-target');
      const isLocal = btn.getAttribute('data-is-local-file');
      openOriginal(target, isLocal);
    }

    function handleCopySourceUrl(btn) {
      const url = btn.getAttribute('data-source-url');
      vscodeApi.postMessage({
        command: 'copyText',
        text: url || '',
        emptyMessage: isChinese ? '这条文献没有可复制的原文链接。' : 'This article has no source link to copy.'
      });
    }

    function handleDeleteEntry(btn) {
      const entryId = btn.getAttribute('data-entry-id') || '';
      const title = btn.getAttribute('data-title') || '';
      vscodeApi.postMessage({
        command: 'deleteEntry',
        entryId: entryId,
        title: title
      });
    }

    function handleDownloadEntry(btn) {
      const entryId = btn.getAttribute('data-entry-id') || '';
      vscodeApi.postMessage({
        command: 'downloadPdfs',
        entryIds: [entryId]
      });
    }

    function handleCopyEntryBib(btn) {
      const entryId = btn.getAttribute('data-entry-id') || '';
      vscodeApi.postMessage({
        command: 'exportBib',
        entryIds: [entryId],
        mode: 'copy'
      });
    }

    function getCheckedEntryIds() { return Array.from(selectedIds, Number); }

    function copyAtReferenceForEntry(btn) {
      const row = btn.closest('.entry');
      const atRef = row && row.getAttribute('data-at-ref');
      if (!atRef) {
        vscodeApi.postMessage({
          command: 'copyText',
          text: '',
          emptyMessage: isChinese ? '这条文献记录没有对应的本地文件，暂时无法复制 @引用。' : 'This article record has no matching local file, so no @ reference can be copied yet.'
        });
        return;
      }
      vscodeApi.postMessage({
        command: 'copyAtReference',
        atReference: atRef
      });
    }

    const searchIndex = entries.map(entry => ({ entry, text: [entry.title, getEntryYear(entry), getEntryAuthors(entry).join(' '), getEntryKeywords(entry).join(' '), entry.abstract, entry.journal, entry.doi].join(' ').toLowerCase() }));
    const keywords = Array.from(new Set(entries.flatMap(getEntryKeywords))).sort((a, b) => a.localeCompare(b));
    const keywordSelect = document.getElementById('keywordFilter');
    for (const keyword of keywords) {
      const option = document.createElement('option'); option.value = keyword; option.textContent = keyword; keywordSelect.appendChild(option);
    }
    document.getElementById('searchInput').value = typeof viewState.search === 'string' ? viewState.search : '';
    document.getElementById('sortSelect').value = viewState.sort || 'default';
    document.getElementById('attachmentFilter').value = viewState.attachment || 'all';
    keywordSelect.value = viewState.keyword || '';

    function pdfPath(entry) {
      if (/\\.pdf$/i.test(entry.file_path)) { return entry.file_path; }
      const path = getExtraFields(entry).full_text?.file_path;
      return typeof path === 'string' ? path : '';
    }
    function applyFilters(reset = true) {
      if (reset) { page = 1; selectedIds.clear(); }
      const terms = document.getElementById('searchInput').value.trim().toLowerCase().split(/\\s+/).filter(Boolean);
      const attachment = document.getElementById('attachmentFilter').value;
      const keyword = keywordSelect.value;
      currentEntries = searchIndex.filter(({ entry, text }) => terms.every(term => text.includes(term)) &&
        (!keyword || getEntryKeywords(entry).includes(keyword)) &&
        (attachment === 'all' || !attachment || (attachment === 'pdf' && pdfPath(entry)) ||
          (attachment === 'missing-pdf' && !pdfPath(entry)) || (attachment === 'notes' && /\\.(md|markdown|txt)$/i.test(entry.file_path || '')))).map(row => row.entry);
      const sort = document.getElementById('sortSelect').value;
      if (sort === 'year-desc' || sort === 'year-asc') {
        const direction = sort === 'year-desc' ? -1 : 1;
        currentEntries.sort((a, b) => {
          const first = Number(getEntryYear(a)), second = Number(getEntryYear(b));
          if (!first || !second) { return first ? -1 : second ? 1 : 0; }
          return direction * (first - second);
        });
      } else if (sort === 'title') { currentEntries.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''))); }
      renderEntries(currentEntries);
    }
    function clearFilters() {
      document.getElementById('searchInput').value = ''; document.getElementById('attachmentFilter').value = 'all'; keywordSelect.value = ''; applyFilters();
    }
    function filterKeyword(button) { keywordSelect.value = button.getAttribute('data-keyword'); applyFilters(); }
    document.getElementById('searchInput').addEventListener('input', () => applyFilters());
    document.getElementById('sortSelect').addEventListener('change', () => { page = 1; applyFilters(false); });
    document.getElementById('attachmentFilter').addEventListener('change', () => applyFilters());
    keywordSelect.addEventListener('change', () => applyFilters());
    function changePage(delta) {
      page += delta;
      renderEntries(currentEntries);
      document.getElementById('resultLine').scrollIntoView();
      document.querySelector('.entry-checkbox')?.focus({ preventScroll: true });
    }
    document.getElementById('prevPage').addEventListener('click', () => changePage(-1));
    document.getElementById('nextPage').addEventListener('click', () => changePage(1));
    document.getElementById('clearSelectionBtn').addEventListener('click', () => { selectedIds.clear(); renderEntries(currentEntries); });

    function submitDoi() {
      const input = document.getElementById('doiInput');
      const identifier = input.value.trim();
      if (!identifier) {
        input.focus();
        input.setCustomValidity(isChinese ? '请输入 DOI 或 arXiv 编号。' : 'Enter a DOI or arXiv ID.');
        input.reportValidity();
        return;
      }
      vscodeApi.postMessage({ command: 'addByIdentifier', identifier: identifier });
    }

    document.getElementById('addDoiBtn').addEventListener('click', submitDoi);
    document.getElementById('doiInput').addEventListener('input', e => e.target.setCustomValidity(''));
    document.getElementById('doiInput').addEventListener('keydown', function(e) {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        submitDoi();
      }
    });
    document.getElementById('uploadBtn').addEventListener('click', function() {
      vscodeApi.postMessage({ command: 'uploadFiles' });
    });
    document.getElementById('importBibBtn').addEventListener('click', function() {
      vscodeApi.postMessage({ command: 'importBib' });
    });
    document.getElementById('syncBtn').addEventListener('click', function() {
      const wholeLibrary = !selectedIds.size && currentEntries.length === entries.length;
      vscodeApi.postMessage({
        command: 'syncLibrary',
        entryIds: wholeLibrary ? undefined : getSelectedEntries().map(entry => Number(entry._entry_id))
      });
    });
    document.getElementById('refreshBtn').addEventListener('click', function() {
      vscodeApi.postMessage({ command: 'refresh' });
    });
    document.getElementById('downloadSelectedBtn').addEventListener('click', function() {
      var ids = getCheckedEntryIds();
      if (ids.length === 0) {
        vscodeApi.postMessage({
          command: 'copyText',
          text: '',
          emptyMessage: isChinese ? '请先勾选要下载原文的文献。' : 'Select articles before downloading PDFs.'
        });
        return;
      }
      vscodeApi.postMessage({ command: 'downloadPdfs', entryIds: ids });
    });
    document.getElementById('copyBibBtn').addEventListener('click', function() {
      var ids = getCheckedEntryIds();
      vscodeApi.postMessage({
        command: 'exportBib',
        entryIds: ids.length > 0 ? ids : currentEntries.map(entry => Number(entry._entry_id)),
        mode: 'copy'
      });
    });
    document.getElementById('writeBibBtn').addEventListener('click', function() {
      var ids = getCheckedEntryIds();
      vscodeApi.postMessage({
        command: 'exportBib',
        entryIds: ids.length > 0 ? ids : currentEntries.map(entry => Number(entry._entry_id)),
        mode: 'file'
      });
    });

    // 初始渲染（应用当前排序设置）
    applyFilters(false);

    // 全选功能
    document.getElementById('selectAll').addEventListener('change', function() {
      this.indeterminate = false;
      applySelectAllToVisible();
    });

    document.getElementById('entries').addEventListener('change', function(e) {
      if (e.target && e.target.classList && e.target.classList.contains('entry-checkbox')) {
        const id = e.target.getAttribute('data-entry-id');
        if (e.target.checked) { selectedIds.add(id); } else { selectedIds.delete(id); }
        updateSelectAllState();
      }
    });

    // 复制选中引用
    document.getElementById('copySelectedBtn').addEventListener('click', function() {
      if (selectedIds.size === 0) {
        vscodeApi.postMessage({
          command: 'copyText',
          text: '',
          emptyMessage: isChinese ? '请先勾选要复制的文献。' : 'Select articles before copying @references.'
        });
        return;
      }
      var references = [];
      selectedIds.forEach(function(id) {
        var ar = entriesById.get(id)?.at_ref;
        if (ar) {
          references.push(ar);
        }
      });
      if (references.length === 0) {
        vscodeApi.postMessage({
          command: 'copyText',
          text: '',
          emptyMessage: isChinese ? '选中的文献记录没有对应的本地文件，暂时无法复制 @引用。' : 'The selected article records have no matching local files, so no @ references can be copied yet.'
        });
        return;
      }
      vscodeApi.postMessage({
        command: 'copyText',
        text: references.join('\\n'),
        count: references.length
      });
    });

    // 复制 CSV 列表
    document.getElementById('exportBtn').addEventListener('click', function() {
      var selectedEntries = getSelectedEntries();
      if (selectedEntries.length === 0) {
        vscodeApi.postMessage({
          command: 'copyText',
          text: '',
          emptyMessage: isChinese ? '当前没有可复制的文献条目。' : 'There are no article entries to copy.'
        });
        return;
      }
      
      function csvCell(value) {
        let text = String(value ?? '');
        if (/^\\s*[=+@-]/.test(text)) { text = "'" + text; }
        return '"' + text.replace(/"/g, '""') + '"';
      }
      var csvContent = ['Title', 'Authors', 'Year', 'Journal', 'DOI', 'File Path'].map(csvCell).join(',') + '\\n';
      selectedEntries.forEach(function(entry) {
        csvContent += [entry.title, getEntryAuthors(entry).join('; '), getEntryYear(entry), entry.journal, entry.doi, entry.file_path].map(csvCell).join(',') + '\\n';
      });

      vscodeApi.postMessage({
        command: 'copyText',
        text: csvContent,
        count: selectedEntries.length
      });
    });

    // 键盘快捷键支持
    document.addEventListener('keydown', function(e) {
      // Ctrl/Cmd + F: 聚焦搜索框
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        document.getElementById(entries.length ? 'searchInput' : 'doiInput').focus();
      }
      // Ctrl/Cmd + A: 全选
      if ((e.ctrlKey || e.metaKey) && e.key === 'a' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
        e.preventDefault();
        document.getElementById('selectAll').checked = true;
        document.getElementById('selectAll').indeterminate = false;
        applySelectAllToVisible();
      }
      // Escape: 清除搜索
      if (e.key === 'Escape' && e.target.id === 'searchInput' && !e.isComposing) {
        clearFilters();
      }
    });

  </script>
</body>
</html>`;
  }
}
