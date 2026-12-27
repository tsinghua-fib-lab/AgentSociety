import * as fs from 'fs';
import * as path from 'path';

/** Prepare the new copy before replacing a working skill. Keep backups on the same volume. */
export function installSkillDirectory(source: string, target: string): void {
  if (!fs.lstatSync(source).isDirectory() || !fs.lstatSync(path.join(source, 'SKILL.md')).isFile()) {
    throw new Error('Expected a skill directory with a regular SKILL.md file.');
  }
  const stage = fs.mkdtempSync(path.join(path.dirname(target), '.skill-install-'));
  const next = path.join(stage, 'next');
  const previous = path.join(stage, 'previous');
  let keepBackup = false;
  try {
    fs.cpSync(source, next, {
      recursive: true,
      filter(file) {
        if (path.basename(file) === '.git') { return false; }
        if (fs.lstatSync(file).isSymbolicLink()) {
          throw new Error('Skill directories cannot contain symbolic links.');
        }
        return true;
      },
    });
    if (fs.existsSync(target)) {
      fs.renameSync(target, previous);
      keepBackup = true;
    }
    try {
      fs.renameSync(next, target);
    } catch (error) {
      if (keepBackup) { fs.renameSync(previous, target); }
      keepBackup = false;
      throw error;
    }
    keepBackup = false;
  } finally {
    // If rollback itself fails, leave the original copy available for recovery.
    if (!keepBackup) { fs.rmSync(stage, { recursive: true, force: true }); }
  }
}
