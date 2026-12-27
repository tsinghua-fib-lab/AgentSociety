import type { ClassInfo } from '../../shared/moduleSettings';
export type { AvailableClassesResponse as AvailableClasses, PrefillParams } from '../../shared/moduleSettings';

/**
 * Types for the Environment & Agents webview.
 */

export interface VSCodeAPI {
  postMessage(message: Record<string, unknown>): void;
  getState(): unknown;
  setState(state: unknown): void;
}


export type ClassKind = 'env_module' | 'agent';
export type ListFilter = 'all' | 'prefill' | 'custom';
export type TestStatus = 'idle' | 'testing' | 'success' | 'error';

export interface ClassItem {
  type: string;
  kind: ClassKind;
  info: ClassInfo;
  params: Record<string, unknown>;
}
