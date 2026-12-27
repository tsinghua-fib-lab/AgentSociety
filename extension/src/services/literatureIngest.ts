/**
 * Call agentsociety2 literature library helpers (ingest / sync / BibTeX / PDF).
 */

import { execFile } from 'child_process';
import { promisify } from 'util';
import * as vscode from 'vscode';
import { DEFAULT_ENV_CONFIG, EnvManager, type EnvConfig } from '../envManager';
import { isExtensionZh } from '../i18n';
import {
  resolveAgentsocietyPython,
  type ResolveAgentsocietyPythonOptions,
} from './agentsocietyPythonResolver';

const execFileAsync = promisify(execFile);

export type LiteratureJsonPayload = {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
};

export type LiteratureIngestPayload = LiteratureJsonPayload & {
  added?: boolean;
  duplicate?: boolean;
  title?: string;
  file_path?: string;
  doi?: string | null;
  message?: string;
};

export type LiteratureSyncPayload = LiteratureJsonPayload & {
  metadata_updated?: number;
  metadata_skipped?: number;
  metadata_failed?: number;
  pdf_downloaded?: number;
  pdf_skipped?: number;
  pdf_failed?: number;
  pdf_no_candidate?: number;
};

export function formatLiteratureSyncSummary(payload: LiteratureSyncPayload, isZh: boolean): string {
  const meta = payload.metadata_updated ?? 0;
  const pdf = payload.pdf_downloaded ?? 0;
  const saved = payload.pdf_skipped ?? 0;
  const noCand = payload.pdf_no_candidate ?? 0;
  const failed = (payload.metadata_failed ?? 0) + (payload.pdf_failed ?? 0);
  if (isZh) {
    return (
      `同步完成：补全元数据 ${meta}，下载原文 ${pdf}` +
      (saved ? `，已有 PDF ${saved}` : '') +
      (noCand ? `，未取得馆藏附件 ${noCand}` : '') +
      (failed ? `，失败 ${failed}` : '') +
      '（LiteLLM 文献服务）'
    );
  }
  return (
    `Sync done: metadata ${meta}, PDFs ${pdf}` +
    (saved ? `, already saved ${saved}` : '') +
    (noCand ? `, without a catalogue attachment ${noCand}` : '') +
    (failed ? `, failed ${failed}` : '') +
    ' (LiteLLM literature service)'
  );
}

export type LiteratureBibExportPayload = LiteratureJsonPayload & {
  bibtex?: string;
  count?: number;
  path?: string | null;
};

function literatureEnvironment(config: EnvConfig) {
  const url = config.literatureSearchMcpUrl?.trim() || process.env.LITERATURE_SEARCH_MCP_URL?.trim();
  // Never send a process credential to a different workspace endpoint.
  const inherited = process.env.LITERATURE_SEARCH_MCP_URL?.trim() || DEFAULT_ENV_CONFIG.literatureSearchMcpUrl;
  const key = config.literatureSearchApiKey ?? (url === inherited ? process.env.LITERATURE_SEARCH_API_KEY : '');
  return { LITERATURE_SEARCH_MCP_URL: url, LITERATURE_SEARCH_API_KEY: key?.trim() };
}

/** Only catalogue operations require a connection. Local import and export work offline. */
export async function requireLiteratureService(root: string): Promise<boolean> {
  const env = literatureEnvironment(new EnvManager().readEnv(root));
  if (env.LITERATURE_SEARCH_API_KEY && env.LITERATURE_SEARCH_MCP_URL) { return true; }
  const zh = isExtensionZh();
  const setup = zh ? '配置文献服务' : 'Set up literature search';
  const action = await vscode.window.showInformationMessage(
    zh ? '访问馆藏需要先保存文献服务地址和密钥。本地阅读和导入不受影响。'
      : 'Save a literature endpoint and key to access the catalogue. Local reading and imports still work.',
    setup
  );
  if (action === setup) {
    await vscode.commands.executeCommand('aiSocialScientist.openConfigPage', 'literature');
  }
  return false;
}

function resolvePython(workspacePath: string): string {
  const env = new EnvManager().readEnv(workspacePath);
  const options: ResolveAgentsocietyPythonOptions = {
    configuredPath: env.pythonPath,
    workspacePath,
    extensionPath: vscode.extensions.getExtension('tsinghua-fib-lab.ai-social-scientist')?.extensionPath,
  };
  const resolved = resolveAgentsocietyPython(options);
  if (!resolved) {
    throw new Error(
      isExtensionZh()
        ? '未找到已安装 agentsociety2 的 Python。请在配置页设置 PYTHON_PATH。'
        : 'No Python with agentsociety2 found. Set PYTHON_PATH in the config page.'
    );
  }
  return resolved;
}

function asText(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (Buffer.isBuffer(value)) {
    return value.toString('utf8');
  }
  return String(value);
}

function parseJsonPayload(stdout: string, stderr: string): LiteratureJsonPayload {
  const text = (stdout || stderr || '').trim();
  const line = text.split('\n').filter(Boolean).pop() || '';
  return JSON.parse(line) as LiteratureJsonPayload;
}

async function runPythonModule(
  workspacePath: string,
  moduleName: string,
  args: string[],
  timeoutMs: number
): Promise<LiteratureJsonPayload> {
  const python = resolvePython(workspacePath);
  const config = new EnvManager().readEnv(workspacePath);
  try {
    const { stdout, stderr } = await execFileAsync(
      python,
      ['-m', moduleName, '--workspace', workspacePath, '--json', ...args],
      {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        cwd: workspacePath,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          ...literatureEnvironment(config),
        },
      }
    );
    return parseJsonPayload(asText(stdout), asText(stderr));
  } catch (error: any) {
    const stdout = asText(error?.stdout);
    const stderr = asText(error?.stderr);
    if (stdout.trim() || stderr.trim()) {
      try {
        return parseJsonPayload(stdout, stderr);
      } catch {
        // fall through
      }
    }
    throw new Error(stderr.trim() || stdout.trim() || error.message || String(error));
  }
}

async function runIngest(
  workspacePath: string,
  args: string[],
  timeoutMs: number
): Promise<LiteratureIngestPayload> {
  return runPythonModule(
    workspacePath,
    'agentsociety2.skills.literature.ingest',
    args,
    timeoutMs
  ) as Promise<LiteratureIngestPayload>;
}

async function runLibraryOps(
  workspacePath: string,
  args: string[],
  timeoutMs: number
): Promise<LiteratureJsonPayload> {
  return runPythonModule(
    workspacePath,
    'agentsociety2.skills.literature.library_ops',
    args,
    timeoutMs
  );
}

export async function ingestByIdentifier(
  workspacePath: string,
  identifier: string
): Promise<LiteratureIngestPayload> {
  return runIngest(workspacePath, ['add-id', identifier], 60_000);
}

export async function ingestLocalFile(
  workspacePath: string,
  filePath: string,
  title?: string
): Promise<LiteratureIngestPayload> {
  const args = ['add-file', filePath];
  if (title) {
    args.push('--title', title);
  }
  return runIngest(workspacePath, args, 30_000);
}

export async function syncLiteratureLibrary(
  workspacePath: string,
  entryIds?: number[]
): Promise<LiteratureSyncPayload> {
  const args = ['sync'];
  if (entryIds && entryIds.length > 0) {
    args.push('--entries', entryIds.join(','));
  }
  return runLibraryOps(workspacePath, args, 300_000) as Promise<LiteratureSyncPayload>;
}

export async function downloadLiteraturePdfs(
  workspacePath: string,
  entryIds: number[],
  force = false
): Promise<LiteratureSyncPayload> {
  const args = ['download-pdf', '--entries', entryIds.join(',')];
  if (force) {
    args.push('--force');
  }
  return runLibraryOps(workspacePath, args, 300_000) as Promise<LiteratureSyncPayload>;
}

export function attachLiteraturePdf(workspace: string, note: string, pdf: string) {
  return runLibraryOps(workspace, ['attach-pdf', '--', note, pdf], 60_000);
}

export function readCatalogueMaterial(
  workspacePath: string, paperId: string, source?: 'section' | 'page', number = 1
) {
  const args = ['read-material', paperId];
  if (source) { args.push('--source', source, '--number', String(number)); }
  return runLibraryOps(workspacePath, args, 120_000) as Promise<LiteratureJsonPayload & {
    paper_id?: string; title?: string; contents?: {number: number; title: string}[];
    pdf_pages?: number; text?: string;
  }>;
}

export async function exportLiteratureBibtex(
  workspacePath: string,
  entryIds?: number[],
  stdoutOnly = false
): Promise<LiteratureBibExportPayload> {
  const args = ['export-bib'];
  if (entryIds && entryIds.length > 0) {
    args.push('--entries', entryIds.join(','));
  }
  if (stdoutOnly) {
    args.push('--stdout-only');
  }
  return runLibraryOps(workspacePath, args, 30_000) as Promise<LiteratureBibExportPayload>;
}

export async function importLiteratureBibtex(
  workspacePath: string,
  bibPath: string
): Promise<LiteratureJsonPayload & { added?: number; duplicates?: number; parsed?: number }> {
  return runLibraryOps(workspacePath, ['import-bib', bibPath], 60_000) as Promise<
    LiteratureJsonPayload & { added?: number; duplicates?: number; parsed?: number }
  >;
}
