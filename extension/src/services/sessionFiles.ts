import * as fs from 'node:fs';
import * as path from 'node:path';

function unavailable(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === 'ENOENT' || code === 'EACCES' || code === 'ENOTDIR';
}

/** Bound open files and keep merge order independent of disk scheduling. */
export async function mapSessionFiles<T>(files: string[], read: (file: string) => Promise<T>): Promise<T[]> {
  const results = new Array<T>(files.length);
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const index = next++;
      results[index] = await read(files[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, files.length) }, worker));
  return results;
}

export async function listJsonlFiles(directory: string): Promise<string[]> {
  let directories = [directory];
  const files: string[] = [];
  while (directories.length) {
    const nested: string[] = [];
    await mapSessionFiles(directories, async dir => {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (unavailable(error)) { return; }
        throw error;
      }
      for (const entry of entries) {
        if (entry.isDirectory()) { nested.push(path.join(dir, entry.name)); }
        else if (entry.isFile() && entry.name.endsWith('.jsonl')) { files.push(path.join(dir, entry.name)); }
      }
    });
    directories = nested;
  }
  return files.sort();
}

// Read a stable byte range. Leave a partial final line for the next refresh.
// Skip oversized attachments without buffering an entire transcript in memory.
export async function readSessionLines(
  file: string, offset: number, visit: (line: string) => void
): Promise<number> {
  // A conversation can move into the archive between enumeration and stat.
  const stat = await fs.promises.stat(file).catch((error: NodeJS.ErrnoException) => {
    if (!unavailable(error)) { throw error; }
  });
  if (!stat) { return offset; }
  const { size } = stat;
  if (!size || offset === size) { return size; }
  const start = offset > size ? 0 : offset;
  let next = start;
  let position = start;
  const parts: Buffer[] = [];
  let length = 0;
  const maxLineBytes = 4 * 1024 * 1024;
  try {
    for await (const chunk of fs.createReadStream(file, { start, end: size - 1 })) {
      let from = 0;
      while (from < chunk.length) {
        const newline = chunk.indexOf(10, from);
        const part = chunk.subarray(from, newline < 0 ? chunk.length : newline);
        length += part.length;
        if (length <= maxLineBytes && part.length) { parts.push(part); }
        if (newline < 0) { break; }
        if (length && length <= maxLineBytes) {
          const line = parts.length === 1 ? parts[0] : Buffer.concat(parts, length);
          visit(line.toString('utf8'));
        }
        parts.length = 0;
        length = 0;
        from = newline + 1;
        next = position + from;
      }
      position += chunk.length;
    }
  } catch (error) {
    // Archiving can also race the open after stat. Retry from the same cursor next scan.
    if (position === start && unavailable(error)) { return offset; }
    throw error;
  }
  return next;
}
