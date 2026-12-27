import type { ModuleInfo } from './backendResponses.gen';

export interface PrefillParams {
  version?: string;
  env_modules: Record<string, Record<string, unknown>>;
  agents: Record<string, Record<string, unknown>>;
}

export interface PrefillParamsResponse {
  success: boolean;
  data: PrefillParams;
}

export type ClassInfo = ModuleInfo & { has_prefill: boolean };

export interface AvailableClassesResponse {
  success: boolean;
  env_modules: Record<string, ClassInfo>;
  agents: Record<string, ClassInfo>;
  env_module_count: number;
  agent_count: number;
}
