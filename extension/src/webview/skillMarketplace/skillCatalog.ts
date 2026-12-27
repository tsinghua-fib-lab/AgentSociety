import type { BuiltinSkill, BundledPlugin, ClaudeCodeSkill } from './types';

export type CatalogEntry =
  | { kind: 'bundled'; skill: BuiltinSkill; workspaceSkill?: ClaudeCodeSkill }
  | { kind: 'other'; skill: ClaudeCodeSkill }
  | { kind: 'plugin'; skill: BundledPlugin };

/** Merge only the project copy. A same-named user skill still has its own switch and files. */
export function buildClaudeCatalog(
  templates: BuiltinSkill[], local: ClaudeCodeSkill[], plugins: BundledPlugin[],
): CatalogEntry[] {
  const project = new Map(local.filter(s => s.origin === 'workspace').map(s => [s.name, s]));
  const names = new Set(templates.map(s => s.name));
  return [
    ...templates.map(skill => ({ kind: 'bundled' as const, skill, workspaceSkill: project.get(skill.name) })),
    ...local.filter(s => s.origin !== 'workspace' || !names.has(s.name)).map(skill => ({ kind: 'other' as const, skill })),
    ...plugins.map(skill => ({ kind: 'plugin' as const, skill })),
  ];
}

export function matchesClaudeEntry(row: CatalogEntry, scope: string, query: string, displayText = ''): boolean {
  const local = row.kind === 'bundled' ? row.workspaceSkill : row.kind === 'other' ? row.skill : undefined;
  if (scope !== 'all' && scope !== row.kind && scope !== local?.origin &&
      !(scope === 'disabled' && local?.active === false)) {
    return false;
  }
  if (!query) {
    return true;
  }
  const fields = [row.skill.name, row.skill.description, local?.description, displayText];
  if (row.kind === 'plugin') {
    fields.push(row.skill.author, ...row.skill.skills.map(s => s.name), ...row.skill.commands.map(c => '/' + c.name));
  }
  return fields.join(' ').toLowerCase().includes(query);
}
