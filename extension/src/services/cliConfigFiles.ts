import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs';
import * as path from 'node:path';
import writeFileAtomic from 'write-file-atomic';

type FileChange = { before?: Buffer; written?: Buffer };
const changes = new AsyncLocalStorage<Map<string, FileChange>>();
const options = { mode: 0o600 };

/** 只为当前保存操作实际写入的文件留存内存快照，不复制登录缓存。 */
export function writeCliConfig(file: string, content: string | undefined): void {
  const journal = changes.getStore();
  const written = content === undefined ? undefined : Buffer.from(content);
  const previous = journal?.get(file);
  const before = journal && fs.existsSync(file) ? fs.readFileSync(file) : undefined;
  if (written) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic.sync(file, written, options);
  } else {
    fs.rmSync(file, { force: true });
  }
  const own = previous && (previous.written ? before?.equals(previous.written) : !before);
  journal?.set(file, { before: own ? previous.before : before, written });
}

/** 多个客户端更新中途失败时撤回本次写入，保留用户随后在外部做的修改。 */
export async function withCliFileRollback<T>(save: () => Promise<T>): Promise<T> {
  const journal = new Map<string, FileChange>();
  try {
    return await changes.run(journal, save);
  } catch (cause) {
    const errors: unknown[] = [cause];
    for (const [file, { before, written }] of [...journal].reverse()) {
      try {
        if (written ? !fs.existsSync(file) || !fs.readFileSync(file).equals(written) : fs.existsSync(file)) { continue; }
        if (before === undefined) { fs.rmSync(file, { force: true }); }
        else { writeFileAtomic.sync(file, before, options); }
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 1) { throw new AggregateError(errors, 'Could not restore all CLI settings'); }
    throw cause;
  } finally {
    journal.clear();
  }
}
