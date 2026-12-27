import * as React from 'react';
import type { CatalogEntry } from '../skillCatalog';
import type { TFunction } from 'i18next';
import {
  ApartmentOutlined, BarChartOutlined, BookOutlined, CodeSandboxOutlined,
  DatabaseOutlined, ExperimentOutlined, FileExcelOutlined, FilePdfOutlined,
  FilePptOutlined, FileSearchOutlined, FileWordOutlined, NodeIndexOutlined,
  PlayCircleOutlined, RobotOutlined, SearchOutlined, SlidersOutlined,
} from '@ant-design/icons';

type SymbolSpec = [tone: string, icon: React.ReactNode];

function mark(children: React.ReactNode) {
  return (
    <svg width="30" height="30" viewBox="0 0 32 32" fill="none" stroke="currentColor"
      strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

const simulation = new Map<string, SymbolSpec>([
  ['daily-guidance', ['ochre', mark(<>
    <path d="M7 20a9 9 0 1 1 18 0" fill="currentColor" fillOpacity=".22" />
    <path d="M3 20h26M8 25h16M13 29h6M16 3v3M5 8l2 2M27 8l-2 2" />
  </>)]],
  ['mobility', ['teal', mark(<>
    <path d="M4 9l8-4 8 4 8-4v18l-8 4-8-4-8 4Z" />
    <path d="M12 5l8 4v18l-8-4Z" fill="currentColor" fillOpacity=".2" />
    <path d="M7 20c5-11 9 5 17-8" strokeDasharray="2 3" />
  </>)]],
  ['economic-reasoning', ['chart-blue', mark(<>
    <ellipse cx="12" cy="9" rx="9" ry="4" fill="currentColor" fillOpacity=".17" />
    <path d="M3 9v12c0 2 4 4 9 4m-9-10c0 2 4 4 8 4m10-10v2" />
    <circle cx="21" cy="21" r="8" fill="currentColor" fillOpacity=".15" />
    <path d="M21 18v6" />
  </>)]],
  ['event', ['coral', mark(<>
    <rect x="4" y="6" width="24" height="22" rx="5" />
    <path d="M4 13h24V9l-3-3H7L4 9Z" fill="currentColor" fillOpacity=".22" stroke="none" />
    <path d="M4 13h24M10 3v6m12-6v6M11 20l3 3 6-6" />
  </>)]],
  ['social-media', ['plum', mark(<>
    <path d="M24 13c0 5-5 9-11 9l-8 3 2-6a8 8 0 0 1-4-6c0-5 5-9 10-9s11 4 11 9Z" fill="currentColor" fillOpacity=".18" />
    <path d="M27 15c4 5 0 8-1 9l1 5-7-3-3-1M9 13h.1m4.4 0h.1m4.4 0h.1" />
  </>)]],
]);

const templates = new Map<string, SymbolSpec>([
  ['agentsociety-analysis', ['chart-blue', <BarChartOutlined />]],
  ['agentsociety-create-agent', ['plum', <RobotOutlined />]],
  ['agentsociety-create-dataset', ['teal', <DatabaseOutlined />]],
  ['agentsociety-create-env-module', ['ochre', <CodeSandboxOutlined />]],
  ['agentsociety-experiment-config', ['chart-blue', <SlidersOutlined />]],
  ['agentsociety-hypothesis', ['coral', <ExperimentOutlined />]],
  ['agentsociety-literature-search', ['teal', <BookOutlined />]],
  ['agentsociety-paper-review', ['plum', <FileSearchOutlined />]],
  ['agentsociety-research-pipeline', ['chart-blue', <NodeIndexOutlined />]],
  ['agentsociety-run-experiment', ['teal', <PlayCircleOutlined />]],
  ['agentsociety-scan-modules', ['ochre', <ApartmentOutlined />]],
  ['agentsociety-use-dataset', ['plum', <SearchOutlined />]],
  ['docx', ['chart-blue', <FileWordOutlined />]],
  ['pdf', ['coral', <FilePdfOutlined />]],
  ['pptx', ['ochre', <FilePptOutlined />]],
  ['xlsx', ['teal', <FileExcelOutlined />]],
]);

/** Never relabel a user or marketplace skill just because its name matches a template. */
export function skillPresentation(name: string, kind: 'simulation' | 'template', t: TFunction) {
  const symbol = (kind === 'simulation' ? simulation : templates).get(name);
  if (!symbol) {
    return undefined;
  }
  return {
    accent: `var(--as-${symbol[0]})`,
    icon: symbol[1],
    title: t(`skillManagement.catalog.${name}.title`),
    summary: t(`skillManagement.catalog.${name}.summary`),
  };
}

export function templatePresentation(row: Extract<CatalogEntry, { kind: 'bundled' }>, t: TFunction) {
  const localDescription = row.workspaceSkill?.description?.trim();
  if (localDescription && localDescription !== row.skill.description?.trim()) {
    return undefined;
  }
  return skillPresentation(row.skill.name, 'template', t);
}
