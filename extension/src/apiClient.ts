/**
 * API客户端 - 用于与FastAPI后端通信
 *
 * 关联文件：
 * - @extension/src/extension.ts - 主入口，创建ApiClient实例并传递给各组件
 * - @extension/src/prefillParamsViewProvider.ts - 使用ApiClient获取预填充参数
 * - @extension/src/projectStructureProvider.ts - 使用ApiClient进行项目初始化、模块扫描
 * - @extension/src/services/backendService.ts - AS2 请求与鉴权
 *
 * 后端API路由：
 * - @packages/agentsociety2/agentsociety2/backend/routers/prefill_params.py - /api/v1/prefill-params
 * - @packages/agentsociety2/agentsociety2/backend/routers/experiments.py - /api/v1/experiments
 * - @packages/agentsociety2/agentsociety2/backend/routers/replay.py - /api/v1/replay
 * - @packages/agentsociety2/agentsociety2/backend/routers/custom.py - /api/v1/custom
 * - @packages/agentsociety2/agentsociety2/backend/routers/modules.py - /api/v1/modules
 */

import type { BackendRequestOptions, BackendService } from './services/backendService';

import type { AvailableClassesResponse, PrefillParamsResponse } from './shared/moduleSettings';
import type { BackendResponses } from './shared/backendResponses.gen';

// ========== Custom Module API Interfaces ==========

export interface CustomModulesScanRequest {
  workspace_path?: string;
}

export interface CustomModulesTestRequest {
  workspace_path?: string;
  module_kind?: 'agent' | 'env_module';
  module_class_name?: string;
}

export interface CustomModulesScanResponse {
  success: boolean;
  agents_found: number;
  envs_found: number;
  agents_generated: number;
  envs_generated: number;
  errors: string[];
  message?: string;
}

export interface ModuleTestResult {
  name: string;
  success: boolean;
  output: string;
  error?: string;
}

export interface CustomModulesTestResponse {
  success: boolean;
  test_output: string;
  error?: string;
  returncode?: number;
  // 结构化测试结果
  results?: ModuleTestResult[];
  total_tests?: number;
  passed_tests?: number;
  failed_tests?: number;
}

export interface CustomModulesListResponse {
  success: boolean;
  agents: Array<{
    type: string;
    class_name: string;
    description: string;
    is_custom: boolean;
    module_path: string;
    file_path: string;
  }>;
  envs: Array<{
    type: string;
    class_name: string;
    description: string;
    is_custom: boolean;
    module_path: string;
    file_path: string;
  }>;
  total_agents: number;
  total_envs: number;
}

export interface CustomModulesStatusResponse {
  custom_dir_exists: boolean;
  agents_dir_exists: boolean;
  envs_dir_exists: boolean;
  agent_files_count: number;
  env_files_count: number;
  registered_agents: number;
  registered_envs: number;
}

// ── Agent Skills 接口 ──

export interface AgentSkillInfoResponse {
  success: boolean;
  skill_id: string;
  name: string;
  description: string;
  source: string;
  path: string;
  script: string;
  skill_md: string;
}

export class ApiClient {
  constructor(private readonly backend: BackendService) {}

  private request<Path extends keyof BackendResponses>(path: Path, options?: BackendRequestOptions) {
    return this.backend.requestJson<BackendResponses[Path]>(path, options);
  }

  getAgentClasses() {
    return this.request('/api/v1/modules/agent_classes');
  }

  getEnvModules() {
    return this.request('/api/v1/modules/env_module_classes');
  }

  getPrefillParams(workspace_path: string): Promise<PrefillParamsResponse> {
    const query = new URLSearchParams({ workspace_path });
    return this.backend.requestJson(`/api/v1/prefill-params?${query}`);
  }

  getAvailableClasses(workspace_path: string): Promise<AvailableClassesResponse> {
    const query = new URLSearchParams({ workspace_path });
    return this.backend.requestJson(`/api/v1/custom/classes?${query}`);
  }

  scanCustomModules(request: CustomModulesScanRequest): Promise<CustomModulesScanResponse> {
    return this.backend.requestJson('/api/v1/custom/scan', { body: request });
  }

  testCustomModules(request: CustomModulesTestRequest): Promise<CustomModulesTestResponse> {
    return this.backend.requestJson('/api/v1/custom/test', { body: request });
  }

  listCustomModules(): Promise<CustomModulesListResponse> {
    return this.backend.requestJson('/api/v1/custom/list');
  }

  getCustomModulesStatus(): Promise<CustomModulesStatusResponse> {
    return this.backend.requestJson('/api/v1/custom/status');
  }

  listAgentSkills() {
    return this.request('/api/v1/agent-skills/list');
  }

  scanAgentSkills(workspace_path?: string) {
    return this.request('/api/v1/agent-skills/scan', { body: { workspace_path } });
  }

  importAgentSkill(source_path: string, workspace_path?: string) {
    return this.request('/api/v1/agent-skills/import', { body: { source_path, workspace_path } });
  }

  getAgentSkillInfo(skillId: string): Promise<AgentSkillInfoResponse> {
    return this.backend.requestJson(`/api/v1/agent-skills/${encodeURIComponent(skillId)}/info`);
  }
}
