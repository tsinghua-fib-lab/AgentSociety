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
  requireLiteratureService,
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

  public static refreshIfOpen(indexPath: string): void {
    if (this.current?.filePath === indexPath) {
      this.updateWebview(this.current.panel, this.reloadIndex(indexPath), indexPath);
    }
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
      // Returning from settings should preserve checkboxes, scroll and open details.
      if (JSON.stringify(this.current.entries) !== JSON.stringify(data.entries)) {
        this.updateWebview(this.current.panel, data, filePath);
      }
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
        if (['addByIdentifier', 'readCatalogue', 'syncLibrary', 'downloadPdfs'].includes(message.command)) {
          const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
          if (!root || !await requireLiteratureService(root)) { return; }
        }
        if (message.command === 'literatureSettings') {
          await vscode.commands.executeCommand('aiSocialScientist.openConfigPage', 'literature');
        } else if (message.command === 'openFile') {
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
  <title>${isChinese ? '文献库' : 'Literature library'}</title>
  <style>
    ${viewerStyles}
    body { max-width: 1280px; padding-block: 24px; }
    body.is-empty .hidden-when-empty, [hidden] { display: none !important; }
    button, input, select { font: inherit; min-width: 0; max-width: 100%; }
    button, summary, select, label, input[type=checkbox] { cursor: pointer; }
    button:disabled { opacity: .5; cursor: default; }
    input[type=checkbox] { accent-color: var(--viewer-action, Highlight); margin: 0; width: 15px; height: 15px; flex: none; }
    .library-head, .head-actions, .toolbar, .filter-group, .ingest-bar, .results, .batch-actions, .pagination,
    .results label, .library-title {
      display: flex; align-items: center; flex-wrap: wrap; gap: 8px;
    }
    .library-head, .results { justify-content: space-between; }
    .library-head { gap: 14px; margin-bottom: 20px; }
    .library-title { gap: 14px; }
    .library-title h1 { font-size: 19px; }
    .stats, .result-line { color: var(--viewer-muted, GrayText); }
    .ingest-bar, .batch-actions {
      padding: 12px; margin-bottom: 14px;
      border: 1px solid var(--viewer-line, #8885); border-radius: 12px;
      background: var(--viewer-surface, Canvas);
    }
    .ingest-bar input { flex: 1 1 260px; }
    .toolbar { align-items: stretch; gap: 12px; }
    .search-box { flex: 1 1 235px; }
    .search-box input { width: 100%; }
    .filter-group { flex: 1 1 445px; min-width: 0; }
    .filter-group .sort-select { width: 0; flex: 1 1 0; text-overflow: ellipsis; }
    .results { margin: 12px 0; gap: 10px 14px; }
    .results label { margin-left: 17px; }
    .result-line { flex: auto; }
    .pagination { gap: 8px; }
    .pagination .batch-btn { width: 32px; padding: 0; font-size: 18px; }
    #syncBtn { width: 115px; }
    .export { position: relative; }
    .export summary, .action-btn {
      list-style: none; color: var(--viewer-action, LinkText);
      border-radius: 7px; border: 1px solid transparent;
      padding: 4px 8px; background: transparent; white-space: nowrap;
    }
    summary::-webkit-details-marker { display: none; }
    .export summary { min-width: 8em; text-align: center; border-color: var(--viewer-line, #8885); background: var(--viewer-surface, Canvas); }
    summary::after { content: '⌄'; display: inline-block; margin-left: 7px; }
    details[open] > summary::after { transform: rotate(180deg); }
    html:lang(en) .export summary { min-width: 10em; }
    .export-items {
      position: absolute; right: 0; z-index: 2; display: grid; min-width: 164px;
      gap: 3px; top: calc(100% + 6px); padding: 6px; border-radius: 10px;
      background: var(--viewer-surface, Canvas); border: 1px solid var(--viewer-line, #8885);
      box-shadow: 0 8px 24px rgb(0 0 0 / 12%);
    }
    .export-items button { text-align: left; }
    .batch-actions { background: color-mix(in srgb, var(--viewer-action, Highlight) 8%, var(--viewer-surface, Canvas)); }
    .library-layout { display: grid; grid-template-columns: minmax(330px, 41fr) minmax(0, 59fr); gap: 18px; align-items: start; }
    #entries, .reader, .paper-menu {
      background: var(--viewer-surface, Canvas);
      border: 1px solid var(--viewer-line, #8885);
      border-radius: 12px;
    }
    .library-layout:has(.reader[hidden]) #entries { grid-column: 1 / -1; }
    .paper {
      display: grid; grid-template-columns: 15px minmax(0, 1fr) 26px; gap: 11px;
      padding: 13px 12px 13px 16px; align-items: start; cursor: pointer;
    }
    .paper + .paper { border-top: 1px solid var(--viewer-line, #8885); }
    .paper:first-child { border-top-left-radius: 11px; border-top-right-radius: 11px; }
    .paper:last-child { border-bottom-left-radius: 11px; border-bottom-right-radius: 11px; }
    .paper:hover, .paper-menu button:is(:hover,:focus), .keyword:hover, .more:hover {
      background: color-mix(in srgb, var(--viewer-action, Highlight) 7%, transparent);
    }
    .paper.active {
      background: color-mix(in srgb, var(--viewer-action, Highlight) 10%, transparent);
      box-shadow: inset 3px 0 var(--viewer-action, Highlight);
    }
    .paper input { margin-top: 5px; }
    .paper-main { min-width: 0; }
    .entry-title, .more, .file-link, .keyword {
      display: block; padding: 0; border: 0; background: transparent; text-align: left;
    }
    .entry-title {
      width: 100%; font-size: 15px; line-height: 1.5; font-weight: 600;
      display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
    }
    .more { width: 26px; height: 26px; border-radius: 6px; font-size: 18px; text-align: center; line-height: 1; }
    .citation { color: var(--viewer-muted, GrayText); margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .paper-links, .paper-facts, .paper-actions, .keyword-list { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; }
    .paper-links:not(:empty) { margin-top: 6px; }
    .file-link, .keyword { color: var(--viewer-action, LinkText); font-weight: 550; }
    .file-link:hover { text-decoration: underline; }
    .reader {
      padding: clamp(18px, 2.3vw, 30px); position: sticky; top: 14px;
      max-height: calc(100vh - 28px); overflow: auto; scrollbar-gutter: stable;
    }
    .paper-facts { color: var(--viewer-action, LinkText); font-weight: 600; font-size: 14px; }
    .reader h2 { font-size: 21px; line-height: 1.45; font-weight: 600; margin: 8px 0; text-wrap: pretty; }
    .reader h3 { font-size: 15px; margin: 23px 0 8px; }
    .reader p { margin: 0; }
    .reader .authors, .reader .identifier, .reader .file-path { color: var(--viewer-muted, GrayText); }
    .reader .authors { font-size: 14px; }
    .reader .identifier { margin-top: 6px; font-variant-numeric: tabular-nums; user-select: all; }
    .paper-actions { margin: 19px 0; gap: 8px; }
    .abstract { font-size: 15px; line-height: 1.8; white-space: pre-line; user-select: text; }
    .keyword-list { margin-top: 16px; gap: 7px; }
    .keyword {
      background: color-mix(in srgb, var(--viewer-action, Highlight) 9%, transparent);
      padding: 3px 9px; border-radius: 7px; text-overflow: ellipsis; overflow: hidden; white-space: nowrap;
    }
    .reader details { margin-top: 22px; padding-top: 13px; border-top: 1px solid var(--viewer-line, #8885); }
    .reader summary { list-style: none; font-size: 14px; font-weight: 600; }
    .reader .file-path { margin-top: 9px; }
    .reader details .paper-actions { margin: 12px 0 0; }
    .paper-menu {
      padding: 5px; position: fixed; z-index: 9; max-height: calc(100vh - 16px); overflow: auto;
      min-width: 185px; max-width: calc(100vw - 16px); box-shadow: 0 6px 24px #0002;
    }
    .paper-menu button { display: block; width: 100%; text-align: left; background: transparent; border: 0; border-radius: 6px; padding: 6px 12px; }
    .paper-menu .danger { color: var(--vscode-errorForeground, #b83232); }
    .paper-menu hr { border: none; border-top: 1px solid var(--viewer-line, #8885); margin: 4px; }
    @media (max-width: 820px) {
      .library-layout { display: block; }
      .reader { position: static; max-height: none; border: 0; padding: 12px 18px 22px; }
      .reader h2 { font-size: 18px; }
      .reader + .paper { border-top: 1px solid var(--viewer-line, #8885); }
    }
    .empty-state { padding: 46px 12px; text-align: center; }
    .empty-state h2 { font-size: 18px; }
    @media (max-width: 700px) {
      .results label { margin-left: 0; }
      .library-head { margin-bottom: 14px; }
      .head-actions, .results { gap: 6px; }
      .filter-group { flex-wrap: wrap; }
      .result-line { flex-basis: 50%; }
    }
    @media (max-width: 490px) {
      .filter-group .sort-select { flex-basis: 42%; }
      .export-items { right: 0; min-width: 148px; }
      .results .export { margin-left: auto; }
    }
  </style>
</head>
<body class="${total === 0 ? 'is-empty' : ''}">
  <header class="library-head">
    <div class="library-title">
      <h1>${isChinese ? '文献库' : 'Literature library'}</h1>
      <span class="stats">${isChinese ? '共 ' + total + ' 篇' : total + ' articles'}</span>
      ${data.updated_at ? '<span class="stats">' + (isChinese ? '更新于 ' : 'Updated ') + new Date(data.updated_at).toLocaleDateString() + '</span>' : ''}
    </div>
    <div class="head-actions">
      <button class="batch-btn" id="settingsBtn">${isChinese ? '文献服务设置' : 'Service settings'}</button>
      <button class="batch-btn" id="refreshBtn">${isChinese ? '刷新' : 'Refresh'}</button>
      <button class="batch-btn primary hidden-when-empty" id="showAdd" aria-controls="ingest" aria-expanded="false">${isChinese ? '＋ 添加文献' : '+ Add paper'}</button>
    </div>
  </header>

  <div class="ingest-bar" id="ingest" ${total ? 'hidden' : ''}>
    <input type="text" id="doiInput" aria-label="DOI / arXiv" placeholder="${isChinese ? 'DOI 或 arXiv 编号' : 'DOI or arXiv ID'}" />
    <button class="batch-btn primary" id="addDoiBtn">${isChinese ? '按编号添加' : 'Add by ID'}</button>
    <button class="batch-btn" id="uploadBtn">${isChinese ? '导入 PDF / MD' : 'Import PDF / MD'}</button>
    <button class="batch-btn" id="importBibBtn">${isChinese ? '导入 BibTeX' : 'Import BibTeX'}</button>
  </div>

  <div class="toolbar hidden-when-empty">
    <div class="search-box">
      <input type="text" id="searchInput" aria-label="${isChinese ? '搜索文献' : 'Search library'}" placeholder="${isChinese ? '搜索标题、作者、DOI 或关键词' : 'Search title, author, DOI or keyword'}" />
    </div>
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
  <div class="results hidden-when-empty">
    <label><input type="checkbox" id="selectAll" />${isChinese ? '全选本页' : 'Select page'}</label>
    <span id="resultLine" class="result-line" aria-live="polite"></span>
    <nav id="pagination" class="pagination" aria-label="${isChinese ? '文献分页' : 'Library pages'}" hidden>
      <button id="prevPage" class="batch-btn" aria-label="${isChinese ? '上一页' : 'Previous'}">‹</button>
      <span id="pageInfo"></span>
      <button id="nextPage" class="batch-btn" aria-label="${isChinese ? '下一页' : 'Next'}">›</button>
    </nav>
    <button class="batch-btn" id="syncBtn" title="${isChinese ? '补全题录并获取可用的馆藏 PDF' : 'Fill missing metadata and download available PDFs'}"></button>
    <details class="export">
      <summary>${isChinese ? '导出' : 'Export'}</summary>
      <div class="export-items">
        <button class="action-btn" id="copyBibBtn">${isChinese ? '复制 BibTeX' : 'Copy BibTeX'}</button>
        <button class="action-btn" id="writeBibBtn">${isChinese ? '写入 library.bib' : 'Write library.bib'}</button>
        <button class="action-btn" id="exportBtn"></button>
      </div>
    </details>
  </div>
  <div id="batch" class="batch-actions" hidden>
    <button class="batch-btn primary" id="copySelectedBtn">${isChinese ? '复制选中 @引用' : 'Copy selected @refs'}</button>
    <button class="batch-btn" id="downloadSelectedBtn">${isChinese ? '保存选中馆藏 PDF' : 'Download selected PDFs'}</button>
    <button class="batch-btn" id="clearSelectionBtn">${isChinese ? '清除选择' : 'Clear selection'}</button>
  </div>
  <main class="library-layout">
    <div id="entries"></div>
    <section id="reader" class="reader" aria-label="${isChinese ? '文献详情' : 'Paper details'}" hidden></section>
  </main>
  <div id="paperMenu" class="paper-menu" role="menu" aria-label="${isChinese ? '文献操作' : 'Paper actions'}" hidden></div>

  <script>
    const entries = ${jsonForScript(entries)};
    const isChinese = ${isChinese ? 'true' : 'false'};
    const vscodeApi = acquireVsCodeApi();
    const libraryPath = ${jsonForScript(_filePath)};
    const saved = vscodeApi.getState() || {};
    const viewState = saved.libraryPath === libraryPath ? saved : {};
    const PAGE_SIZE = 10;
    let page = Math.max(1, Number(viewState.page) || 1);
    let currentEntries = entries;
    const selectedIds = new Set();
    const entriesById = new Map(entries.map(entry => [String(entry._entry_id), entry]));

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
      vscodeApi.setState({ libraryPath, page, activePaper, search: document.getElementById('searchInput').value,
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
      document.getElementById('batch').hidden = !selectedIds.size;
      document.querySelector('.export summary').textContent = selectedIds.size
        ? (isChinese ? '导出选中' : 'Export selected') : (isChinese ? '导出' : 'Export');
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
      const range = isChinese ? start + '–' + end + ' / ' + count + ' 篇' : start + '–' + end + ' of ' + count;
      const selected = isChinese ? '已选 ' + selectedIds.size + ' 篇' : selectedIds.size + ' selected';
      document.getElementById('resultLine').textContent = range + (selectedIds.size ? ' · ' + selected : '');
    }

    function renderEntries(filteredEntries) {
      const container = document.getElementById('entries');
      closeMenu();
      reader.hidden = true;
      layout.append(reader);
      container.replaceChildren();
      const pageCount = Math.max(1, Math.ceil(filteredEntries.length / PAGE_SIZE));
      page = Math.min(page, pageCount);
      document.getElementById('pagination').hidden = pageCount <= 1;
      document.getElementById('prevPage').disabled = page <= 1;
      document.getElementById('nextPage').disabled = page >= pageCount;
      document.getElementById('pageInfo').textContent = page + ' / ' + pageCount;
      if (!filteredEntries.length) persistView();

      if (filteredEntries.length === 0) {
        if (entries.length === 0) {
          container.innerHTML = '<div class="empty-state"><h2>' +
            (isChinese ? '添加第一篇文献' : 'Add your first paper') + '</h2><p>' +
            (isChinese ? '在上方粘贴 DOI 或 arXiv 编号，或从本地导入 PDF、Markdown 或 BibTeX 文件。'
              : 'Paste a DOI or arXiv ID above, or import a PDF, Markdown or BibTeX file.') + '</p></div>';
        } else {
          container.innerHTML = '<div class="empty-state"><p>' + (isChinese ? '没有找到匹配的文献' : 'No matching articles found') + '</p><button class="batch-btn" id="clearFiltersBtn">' + (isChinese ? '清除筛选' : 'Clear filters') + '</button></div>';
          document.getElementById('clearFiltersBtn').addEventListener('click', clearFilters);
        }
        updateSelectAllState();
        return;
      }

      const visible = filteredEntries.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
      visible.forEach(renderPaper);
      if (narrow.matches) persistView();
      else selectPaper(visible.find(entry => identity(entry) === activePaper) || visible[0]);
      updateSelectAllState();
    }

    const layout = document.querySelector('.library-layout');
    const reader = document.getElementById('reader');
    const actions = document.getElementById('paperMenu');
    const narrow = matchMedia('(max-width: 820px)');
    let activePaper = viewState.activePaper;
    let opener;
    let menuScrollY;

    function identity(entry) {
      return entry.file_path || entry.doi || getExtraFields(entry).paper_id || entry.title;
    }

    function element(tag, className, text) {
      const node = document.createElement(tag);
      node.className = className;
      if (text) node.textContent = text;
      return node;
    }

    function button(label, style, run) {
      const node = element('button', style, label);
      node.type = 'button';
      node.addEventListener('click', run);
      return node;
    }

    function paperInfo(entry) {
      const extra = getExtraFields(entry);
      const full = extra.full_text || {};
      const pdf = pdfPath(entry);
      const note = entry.file_path !== pdf ? entry.file_path : '';
      const id = entry._entry_id;
      const article = String(extra.article_id || '');
      const doi = entry.doi || extra.doi || (article.startsWith('10.') ? article : '');
      const url = [full.source_url, getEntryUrl(entry), getDoiUrl(doi)].find(link => /^https?:/i.test(link));
      const paperId = extra.paper_id || doi || (entry.source === 'local' ? article : '');
      const title = entry.title || entry.file_path || (isChinese ? '未命名文献' : 'Untitled');
      const year = getEntryYear(entry);
      const journal = entry.journal || extra.journal || extra.venue;
      const authors = getEntryAuthors(entry).join(', ');
      const commands = {};
      function register(key, label, message) {
        commands[key] = { label, run: () => vscodeApi.postMessage(message) };
      }
      if (pdf) register('pdf', isChinese ? '打开 PDF' : 'Open PDF', { command: 'openFile', filePath: pdf });
      if (note) register('note', isChinese ? '查看笔记' : 'Open note', { command: 'openFile', filePath: note });
      if (paperId) register('read', isChinese ? '阅读馆藏正文' : 'Read catalogue text', { command: 'readCatalogue', paperId: String(paperId) });
      if (url) register('source', isChinese ? '打开来源' : 'Open source', { command: 'openUrl', url });
      if (entry.at_ref) register('ref', isChinese ? '复制 @引用' : 'Copy @ref', { command: 'copyAtReference', atReference: entry.at_ref });
      register('bib', isChinese ? '复制 BibTeX' : 'Copy BibTeX', { command: 'exportBib', entryIds: [id], mode: 'copy' });
      if (doi) register('doi', isChinese ? '复制 DOI' : 'Copy DOI', { command: 'copyText', text: String(doi) });
      if (url) register('link', isChinese ? '复制链接' : 'Copy link', { command: 'copyText', text: url });
      if (!pdf && note) register('attach', isChinese ? '关联本地 PDF' : 'Attach local PDF', { command: 'attachPdf', note });
      if (!pdf && (extra.paper_id || entry.doi) && extra.has_pdf !== false) register('download', isChinese ? '保存馆藏 PDF' : 'Save catalogue PDF', { command: 'downloadPdfs', entryIds: [id] });
      register('delete', isChinese ? '删除文献…' : 'Delete paper…', { command: 'deleteEntry', entryId: id });
      return { title, year, journal, authors, url, doi, note, pdf, full, commands };
    }

    function renderPaper(entry) {
      const info = paperInfo(entry);
      const id = entry._entry_id;
      const row = element('article', 'paper');
      row.dataset.id = id;
      const check = element('input', 'entry-checkbox');
      check.type = 'checkbox';
      check.checked = selectedIds.has(id);
      check.dataset.entryId = id;
      check.setAttribute('aria-label', (isChinese ? '选择 ' : 'Select ') + info.title);
      const main = element('div', 'paper-main');
      const title = button(info.title, 'entry-title', () => selectPaper(entry));
      title.title = info.title;
      title.setAttribute('aria-controls', 'reader');
      const byline = [info.year, info.authors, info.journal].filter(Boolean).join(' · ');
      const citation = element('div', 'citation', byline);
      citation.title = byline;
      const links = element('div', 'paper-links');
      for (const key of ['pdf', 'note']) {
        const action = info.commands[key];
        if (action) links.append(button(action.label, 'file-link', action.run));
      }
      main.append(title, citation, links);
      const more = button('⋯', 'more', () => {
        if (opener === more) closeMenu(true);
        else openMenu(info.commands, more);
      });
      more.title = isChinese ? '更多操作' : 'More actions';
      more.setAttribute('aria-label', more.title + ' · ' + info.title);
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      row.append(check, main, more);
      row.addEventListener('click', e => {
        if (!e.target.closest('button, input')) selectPaper(entry);
      });
      row.addEventListener('contextmenu', e => {
        e.preventDefault();
        openMenu(info.commands, more, e.clientX, e.clientY);
      });
      row.addEventListener('keydown', e => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault();
          openMenu(info.commands, more);
        } else if (e.target === title && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
          e.preventDefault();
          const titles = [...document.querySelectorAll('.entry-title')];
          const next = titles[titles.indexOf(title) + (e.key === 'ArrowDown' ? 1 : -1)];
          if (next) { next.click(); next.focus(); }
        }
      });
      document.getElementById('entries').append(row);
    }

    function positionReader() {
      const row = document.querySelector('.paper.active');
      if (row && narrow.matches) row.after(reader);
      else if (reader.parentElement !== layout) layout.append(reader);
    }
    narrow.addEventListener('change', () => {
      if (!narrow.matches && reader.hidden) renderEntries(currentEntries);
      else positionReader();
    });

    function selectPaper(entry) {
      if (narrow.matches && !reader.hidden && reader.dataset.id === entry._entry_id) {
        reader.hidden = true;
        const current = document.querySelector('.paper.active');
        current?.classList.remove('active');
        current?.querySelector('.entry-title').setAttribute('aria-current', 'false');
        return;
      }
      activePaper = identity(entry);
      for (const row of document.querySelectorAll('.paper')) {
        const current = row.dataset.id === entry._entry_id;
        row.classList.toggle('active', current);
        row.querySelector('.entry-title').setAttribute('aria-current', String(current));
      }
      const info = paperInfo(entry);
      const { commands, full } = info;
      reader.dataset.id = entry._entry_id;
      reader.hidden = false;
      positionReader();
      reader.replaceChildren();
      const facts = [info.journal, info.year].filter(Boolean).join(' · ');
      if (facts) reader.append(element('div', 'paper-facts', facts));
      reader.append(element('h2', '', info.title));
      if (info.authors) reader.append(element('p', 'authors', info.authors));
      if (info.doi) reader.append(element('p', 'identifier', 'DOI  ' + info.doi));
      const primary = element('div', 'paper-actions');
      for (const key of ['pdf', 'note', 'read', 'source', 'ref', 'bib']) {
        const action = commands[key];
        if (!action || (key === 'source' && info.pdf)) continue;
        primary.append(button(action.label, primary.childElementCount ? 'batch-btn' : 'batch-btn primary', action.run));
      }
      reader.append(primary);
      const abstract = entry.abstract || getExtraFields(entry).abstract;
      if (abstract) {
        reader.append(element('h3', '', isChinese ? '摘要' : 'Abstract'), element('p', 'abstract', abstract));
      }
      const tags = element('div', 'keyword-list');
      for (const keyword of getEntryKeywords(entry)) {
        const chip = button(keyword, 'keyword', () => { keywordSelect.value = keyword; applyFilters(); });
        chip.title = (isChinese ? '筛选关键词 · ' : 'Filter by keyword · ') + keyword;
        tags.append(chip);
      }
      if (tags.childElementCount) reader.append(tags);
      const files = element('details', '');
      files.open = !abstract || full.status === 'failed';
      files.append(element('summary', '', isChinese ? '文件与来源' : 'Files and source'));
      const line = (label, text) => {
        if (text) files.append(element('p', 'file-path', label + ' · ' + text));
      };
      line('PDF', info.pdf);
      line(isChinese ? '笔记' : 'Note', info.note);
      line(isChinese ? '来源' : 'Source', info.url);
      if (!info.pdf) {
        const status = full.enriched ? (isChinese ? '笔记已人工补充' : 'Note manually supplemented')
          : full.status === 'failed' ? (isChinese ? '下载失败' : 'Download failed')
          : full.status === 'no_candidate' ? (isChinese ? '暂无馆藏附件' : 'No catalogue attachment')
          : (isChinese ? '未关联本地文件' : 'No local copy');
        line('PDF', [status, full.reason].filter(Boolean).join(' · '));
      }
      const secondary = element('div', 'paper-actions');
      for (const key of ['attach', 'download', 'doi', 'link', 'source']) {
        const action = commands[key];
        if (action && (key !== 'source' || info.pdf)) secondary.append(button(action.label, 'batch-btn', action.run));
      }
      files.append(secondary);
      reader.append(files);
      reader.scrollTop = 0;
      persistView();
    }

    function closeMenu(restoreFocus = false) {
      actions.hidden = true;
      opener?.setAttribute('aria-expanded', 'false');
      if (restoreFocus) opener?.focus({ preventScroll: true });
      opener = undefined;
    }

    function openMenu(commands, anchor, x, y) {
      closeMenu();
      menu.open = false;
      opener = anchor;
      menuScrollY = window.scrollY;
      anchor.setAttribute('aria-expanded', 'true');
      actions.replaceChildren();
      for (const [key, action] of Object.entries(commands)) {
        if (key === 'delete') actions.append(document.createElement('hr'));
        const item = button(action.label, key === 'delete' ? 'danger' : '', () => {
          closeMenu(true);
          action.run();
        });
        item.setAttribute('role', 'menuitem');
        actions.append(item);
      }
      actions.hidden = false;
      const rect = anchor.getBoundingClientRect();
      actions.style.left = Math.max(8, Math.min(x ?? rect.left, innerWidth - actions.offsetWidth - 8)) + 'px';
      actions.style.top = Math.max(8, Math.min(y ?? rect.bottom, innerHeight - actions.offsetHeight - 8)) + 'px';
      actions.querySelector('button').focus({ preventScroll: true });
    }

    actions.addEventListener('keydown', e => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.stopPropagation();
        closeMenu(true);
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        const items = [...actions.querySelectorAll('button')];
        const index = items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1);
        items[e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (index + items.length) % items.length].focus();
      }
    });
    document.addEventListener('pointerdown', e => {
      if (!actions.contains(e.target) && !opener?.contains(e.target)) closeMenu();
    });
    window.addEventListener('resize', () => closeMenu());
    window.addEventListener('scroll', () => {
      if (opener && window.scrollY !== menuScrollY) closeMenu();
    });

    function getCheckedEntryIds() { return Array.from(selectedIds, Number); }

    const searchIndex = entries.map(entry => {
      const extra = getExtraFields(entry);
      const fields = [entry.title, entry.file_path, getEntryYear(entry), ...getEntryAuthors(entry),
        ...getEntryKeywords(entry), entry.abstract || extra.abstract, entry.journal || extra.venue, entry.doi || extra.doi];
      return { entry, text: fields.join(' ').toLowerCase() };
    });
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
    document.getElementById('searchInput').addEventListener('input', () => applyFilters());
    document.getElementById('sortSelect').addEventListener('change', () => { page = 1; applyFilters(false); });
    document.getElementById('attachmentFilter').addEventListener('change', () => applyFilters());
    keywordSelect.addEventListener('change', () => applyFilters());
    function changePage(delta) {
      page += delta;
      renderEntries(currentEntries);
      document.querySelector('.toolbar').scrollIntoView({ block: 'nearest' });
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

    const ingest = document.getElementById('ingest');
    const add = document.getElementById('showAdd');
    const menu = document.querySelector('.export');
    add.addEventListener('click', () => {
      ingest.hidden = !ingest.hidden;
      add.setAttribute('aria-expanded', String(!ingest.hidden));
      if (!ingest.hidden) document.getElementById('doiInput').focus();
    });
    document.addEventListener('click', e => {
      if (!menu.contains(e.target) || e.target.closest('button')) menu.open = false;
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.isComposing) return;
      if (menu.open) {
        menu.open = false;
        menu.querySelector('summary').focus();
      } else if (e.target.id === 'searchInput') {
        clearFilters();
      } else if (entries.length && !ingest.hidden) {
        add.click();
        add.focus();
      }
    });
    document.getElementById('settingsBtn').addEventListener('click', () => {
      vscodeApi.postMessage({ command: 'literatureSettings' });
    });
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
    });

  </script>
</body>
</html>`;
  }
}
