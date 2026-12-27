import * as fs from 'fs';
import * as path from 'path';
import writeFileAtomic from 'write-file-atomic';

export interface LiteratureEntry {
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

export interface LiteratureIndex {
  version?: string;
  created_at?: string;
  updated_at?: string;
  entries: LiteratureEntry[];
}

export class InvalidLiteratureIndex extends Error {}

export function readLiteratureIndex(file: string): LiteratureIndex {
  const index = JSON.parse(fs.readFileSync(file, 'utf8')) as LiteratureIndex;
  if (!Array.isArray(index?.entries) || index.entries.some(e => !e || typeof e !== 'object' || Array.isArray(e))) {
    throw new InvalidLiteratureIndex('Invalid literature_index.json: entries');
  }
  return index;
}

export function writeLiteratureIndex(file: string, index: LiteratureIndex): void {
  index.updated_at = new Date().toISOString();
  writeFileAtomic.sync(file, JSON.stringify(index, null, 2), { encoding: 'utf8' });
}

/** 同步文件操作，保留条目中的其他字段。无匹配条目时不改写索引。 */
export function updateLiteraturePath(root: string, previous: string, next?: string): string | undefined {
  const file = path.join(root, 'papers', 'literature_index.json');
  if (!fs.existsSync(file)) { return; }
  const relative = (name: string) => path.relative(root, name).split(path.sep).join('/');
  const oldPath = relative(previous);
  const index = readLiteratureIndex(file);
  const newPath = next && relative(next);
  let changed = false;
  index.entries = index.entries.filter(entry => {
    const attachment = entry.extra_fields?.full_text;
    if (attachment?.file_path === oldPath) {
      if (newPath) {attachment.file_path = newPath;}
      else {
        delete attachment.file_path;
        delete attachment.status;
      }
      attachment.updated_at = new Date().toISOString();
      changed = true;
    }
    if (entry.file_path !== oldPath) { return true; }
    changed = true;
    if (!newPath) { return false; }
    entry.file_path = newPath;
    entry.title = path.basename(newPath).replace(/\.(md|json)$/, '');
    return true;
  });
  if (!changed) { return; }
  writeLiteratureIndex(file, index);
  return file;
}
