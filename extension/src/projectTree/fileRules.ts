/** 项目树各类目录共享的可见性规则、路径处理及目录读取。 */

import * as path from 'path';
import * as fs from 'fs';

export const fileOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const IGNORED_DIR_NAMES = new Set([
  '__pycache__',
  'node_modules',
  'venv',
  'virtualenv',
  'dist',
  'out',
  'build',
  'agentsociety_data',
  'logs',
  'mineru_output',
]);

const CUSTOM_SKILLS_PACKAGE_FILES = new Set([
  '__init__.py',
  'README.md',
  'readme.md',
  'py.typed',
]);

/** Boilerplate / scaffolding files users should not manage in the tree. */
const CUSTOM_CODE_BOILERPLATE_FILES = new Set([
  '__init__.py',
  'py.typed',
  '.gitkeep',
  'conftest.py',
]);

/** Scaffolding / cache dirs under custom/agents|envs. */
const CUSTOM_CODE_HIDDEN_DIRS = new Set([
  'examples',
  'tests',
  'test',
  '_tests',
  'fixtures',
  '.cache',
]);

const CUSTOM_SKILL_CHILD_DIRS = new Set(['scripts', 'references']);

const IGNORED_FILE_EXTS = new Set([
  '.pyc',
  '.pyo',
  '.swp',
  '.swo',
  '.coverage',
  '.tmp',
  '.bak',
  '.lock',
]);

export function shouldHideFsEntry(entryName: string): boolean {
  return !entryName || entryName.startsWith('.') || entryName.startsWith('~$')
    || entryName.endsWith('~') || entryName.endsWith('.egg-info') || entryName === 'Thumbs.db'
    || IGNORED_DIR_NAMES.has(entryName) || IGNORED_FILE_EXTS.has(path.extname(entryName).toLowerCase());
}

function customRelativePosix(workspacePath: string, dirPath: string): string {
  return path.relative(workspacePath, dirPath).replace(/\\/g, '/');
}

function customSkillsPackageRoot(workspacePath: string, dirPath: string): boolean {
  return customRelativePosix(workspacePath, dirPath) === 'custom/skills';
}

export function customSkillRoot(workspacePath: string, dirPath: string): boolean {
  return /^custom\/skills\/[^/]+$/.test(customRelativePosix(workspacePath, dirPath));
}

function underCustomAgentsOrEnvs(workspacePath: string, dirPath: string): boolean {
  return /^custom\/(agents|envs)(\/|$)/.test(customRelativePosix(workspacePath, dirPath));
}

export function isAgentSkillDirectory(dirPath: string): boolean {
  return fs.existsSync(path.join(dirPath, 'SKILL.md'));
}

export function shouldShowDirectoryInTree(parentDir: string, entryName: string, workspacePath: string): boolean {
  if (shouldHideFsEntry(entryName)) {
    return false;
  }
  const fullPath = path.join(parentDir, entryName);
  if (customSkillsPackageRoot(workspacePath, parentDir)) {
    const stat = safeStatSync(fullPath);
    return !!stat?.isDirectory() && isAgentSkillDirectory(fullPath);
  }
  if (customSkillRoot(workspacePath, parentDir)) {
    return CUSTOM_SKILL_CHILD_DIRS.has(entryName.toLowerCase());
  }
  if (underCustomAgentsOrEnvs(workspacePath, parentDir)) {
    if (CUSTOM_CODE_HIDDEN_DIRS.has(entryName.toLowerCase())) {
      return false;
    }
  }
  return true;
}

export function workspaceRelativePosix(workspaceRoot: string, absolutePath: string): string {
  const rel = path.relative(workspaceRoot, absolutePath);
  if (!rel || rel.startsWith('..')) {
    return absolutePath;
  }
  return rel.split(path.sep).join('/');
}

export function shouldShowFileByExt(fileName: string): boolean {
  const ext = path.extname(fileName).toLowerCase();
  // 只展示常见可读/可视化的产物，避免把大二进制/缓存塞满树
  return [
    '.json',
    '.jsonl',
    '.pdf',
    '.yaml',
    '.yml',
    '.md',
    '.markdown',
    '.txt',
    '.py',
    '.csv',
    '.tsv',
    '.html',
    '.htm',
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.webp',
    '.svg',
    '.log',
    '.db',
    '.sqlite',
    '.tex',
    '.bib',
    '.cls',
    '.bst',
    '.cfg',
    '.conf',
    '.toml',
  ].includes(ext);
}

/** Process / cache / generator files — hide from user-facing sidebar trees. */
function isSidebarNoiseFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  const ext = path.extname(lower);
  if (['.py', '.pyc', '.pyo', '.log', '.sh', '.cls', '.bst', '.sty', '.aux', '.out', '.toc', '.fls', '.fdb_latexmk', '.synctex.gz'].includes(ext)) {
    return true;
  }
  if (['gen.log', 'gen.py', 'easypaper.log', 'metadata.json', 'pid.json', 'input-manifest.yaml', 'input-manifest.yml'].includes(lower)) {
    return true;
  }
  if (lower === 'pdf-intake') {
    return true;
  }
  if (/^pid_\d+\.json$/i.test(fileName)) {
    return true;
  }
  if (lower.endsWith('.egg-info') || lower === '__pycache__') {
    return true;
  }
  return false;
}

/** User-facing deliverables under presentation / synthesis / paper (no scripts/logs). */
export function shouldShowUserFacingArtifact(fileName: string): boolean {
  if (shouldHideFsEntry(fileName) || isSidebarNoiseFile(fileName)) {
    return false;
  }
  const ext = path.extname(fileName).toLowerCase();
  return [
    '.json',
    '.jsonl',
    '.pdf',
    '.yaml',
    '.yml',
    '.md',
    '.markdown',
    '.txt',
    '.csv',
    '.tsv',
    '.html',
    '.htm',
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.webp',
    '.svg',
    '.tex',
    '.bib',
  ].includes(ext);
}

const CUSTOM_CODE_SUBDIR = new Set(['agents', 'envs']);

export function shouldShowFileInTreeListing(parentDir: string, fileName: string, workspacePath?: string): boolean {
  if (!shouldShowFileByExt(fileName)) {
    return false;
  }
  const isCustomCodeBoilerplate =
    CUSTOM_CODE_BOILERPLATE_FILES.has(fileName) ||
    (fileName.startsWith('__') && fileName.endsWith('.py'));
  if (
    isCustomCodeBoilerplate &&
    workspacePath &&
    (underCustomAgentsOrEnvs(workspacePath, parentDir) ||
      customSkillsPackageRoot(workspacePath, parentDir) ||
      customSkillRoot(workspacePath, parentDir))
  ) {
    return false;
  }
  if (workspacePath && customSkillsPackageRoot(workspacePath, parentDir)) {
    return false;
  }
  if (workspacePath && customSkillRoot(workspacePath, parentDir)) {
    const lower = fileName.toLowerCase();
    if (CUSTOM_SKILLS_PACKAGE_FILES.has(fileName)) {
      return false;
    }
    return lower === 'skill.md' || lower.endsWith('.md');
  }
  const norm = parentDir.replace(/\\/g, '/');
  const segs = norm.split('/').filter(Boolean);
  const iCustom = segs.lastIndexOf('custom');
  if (iCustom >= 0 && iCustom + 1 < segs.length) {
    const sub = segs[iCustom + 1].toLowerCase();
    if (CUSTOM_CODE_SUBDIR.has(sub)) {
      // Fallback when workspacePath is unavailable: still hide package scaffolding.
      if (isCustomCodeBoilerplate) {
        return false;
      }
      const ext = path.extname(fileName).toLowerCase();
      if (
        [
          '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.bmp',
          '.csv', '.tsv', '.html', '.htm', '.pdf',
        ].includes(ext)
      ) {
        return false;
      }
      if (['.log', '.db', '.sqlite'].includes(ext)) {
        return false;
      }
      return ['.py', '.md', '.json', '.yaml', '.yml', '.toml', '.txt'].includes(ext);
    }
  }
  return true;
}

export function safeStatSync(fsPath: string): fs.Stats | null {
  try {
    return fs.statSync(fsPath, { throwIfNoEntry: false }) ?? null;
  } catch {
    return null;
  }
}

export function listDirEntriesSafe(dirPath: string, compare = fileOrder.compare): string[] {
  try {
    return fs.readdirSync(dirPath).sort(compare);
  } catch {
    return [];
  }
}

export const REPORT_IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg)$/i;

function listReportImageFilenames(dirPath: string): Set<string> {
  if (!fs.existsSync(dirPath)) {
    return new Set();
  }
  const dirStat = safeStatSync(dirPath);
  if (!dirStat?.isDirectory()) {
    return new Set();
  }
  const names = new Set<string>();
  for (const entry of listDirEntriesSafe(dirPath)) {
    const full = path.join(dirPath, entry);
    const entStat = safeStatSync(full);
    if (entStat?.isFile() && REPORT_IMAGE_EXT.test(entry)) {
      names.add(entry.toLowerCase());
    }
  }
  return names;
}

function chartsDirHasNonImageEntries(chartsDir: string): boolean {
  if (!fs.existsSync(chartsDir)) {
    return false;
  }
  for (const entry of listDirEntriesSafe(chartsDir)) {
    if (shouldHideFsEntry(entry) || isSidebarNoiseFile(entry)) {
      continue;
    }
    const full = path.join(chartsDir, entry);
    const entStat = safeStatSync(full);
    if (!entStat) {
      continue;
    }
    if (entStat.isDirectory()) {
      return true;
    }
    if (entStat.isFile() && !REPORT_IMAGE_EXT.test(entry)) {
      return true;
    }
  }
  return false;
}

/** Hide charts/ when empty, or when assets/ already mirrors the same report images. */
export function shouldShowChartsOutputDir(baseDir: string): boolean {
  const chartsDir = path.join(baseDir, 'charts');
  if (!fs.existsSync(chartsDir)) {
    return false;
  }
  const entries = listDirEntriesSafe(chartsDir).filter((e) => !shouldHideFsEntry(e));
  if (entries.length === 0) {
    return false;
  }
  if (chartsDirHasNonImageEntries(chartsDir)) {
    return true;
  }
  const chartImages = listReportImageFilenames(chartsDir);
  if (chartImages.size === 0) {
    return false;
  }
  const assetImages = listReportImageFilenames(path.join(baseDir, 'assets'));
  if (assetImages.size === 0) {
    return true;
  }
  for (const name of chartImages) {
    if (!assetImages.has(name)) {
      return true;
    }
  }
  return false;
}

export function isUnderUserArtifactTree(dirPath: string): boolean {
  const normalized = dirPath.replace(/\\/g, '/');
  return (
    /\/presentation(\/|$)/i.test(normalized) ||
    /\/synthesis(\/|$)/i.test(normalized) ||
    /\/paper(\/|$)/i.test(normalized) ||
    /\/analysis(\/|$)/i.test(normalized)
  );
}

export function isAnalysisChartsDirectory(dirPath: string): boolean {
  const normalized = path.normalize(dirPath);
  if (path.basename(normalized) !== 'charts') {
    return false;
  }
  const parentName = path.basename(path.dirname(normalized));
  if (parentName === 'synthesis') {
    return true;
  }
  if (/^hypothesis_\d+$/i.test(parentName)) {
    return path.basename(path.dirname(path.dirname(normalized))) === 'presentation';
  }
  if (!/^experiment_\d+$/i.test(parentName)) {
    return false;
  }
  const hypothesisDir = path.basename(path.dirname(path.dirname(normalized)));
  if (!/^hypothesis_\d+$/i.test(hypothesisDir)) {
    return false;
  }
  const presentationDir = path.basename(path.dirname(path.dirname(path.dirname(normalized))));
  return presentationDir === 'presentation';
}

export function registeredDatasets(dir: string): string[] {
  return listDirEntriesSafe(dir).filter(name =>
    !shouldHideFsEntry(name) && safeStatSync(path.join(dir, name, 'metadata.json'))?.isFile()
  );
}
