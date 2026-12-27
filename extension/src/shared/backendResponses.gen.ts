// 由 make generate-api-types 从 FastAPI 生成，请勿手动修改。

export interface BackendResponses {
  '/api/v1/modules/agent_classes': AgentCatalog;
  '/api/v1/modules/env_module_classes': EnvironmentCatalog;
  '/api/v1/agent-skills/list': ListResponse;
  '/api/v1/agent-skills/scan': ScanResponse;
  '/api/v1/agent-skills/import': ImportResponse;
}
/**
 * 按注册名索引的智能体类及其数量。
 */
export interface AgentCatalog {
  /**
   * 操作是否成功。
   */
  success: boolean;
  /**
   * 智能体类及其初始化说明。
   */
  agents: {
    [k: string]: ModuleInfo;
  };
  /**
   * 本次查询返回的类数量。
   */
  count: number;
}
/**
 * 已注册模块的目录条目。
 */
export interface ModuleInfo {
  /**
   * 模块在注册表中的标识。
   */
  type: string;
  /**
   * Python 类名。
   */
  class_name: string;
  /**
   * 模块的用途。
   */
  description: string;
  /**
   * 初始化参数说明。
   */
  init_description: string;
  /**
   * 是否来自工作区的自定义模块。
   */
  is_custom: boolean;
}
/**
 * 按注册名索引的环境模块及其数量。
 */
export interface EnvironmentCatalog {
  /**
   * 操作是否成功。
   */
  success: boolean;
  /**
   * 按注册名索引的环境模块类及其初始化说明。
   */
  modules: {
    [k: string]: ModuleInfo;
  };
  /**
   * 本次查询返回的类数量。
   */
  count: number;
}
/**
 * 行为技能列表和技能总数。
 */
export interface ListResponse {
  /**
   * 操作是否成功。
   */
  success: boolean;
  /**
   * 已发现的行为技能列表。
   */
  skills: SkillItem[];
  /**
   * 结果总数。
   */
  total: number;
}
/**
 * 已发现的行为技能及其来源、脚本与目录信息。
 */
export interface SkillItem {
  /**
   * 包含命名空间的技能标识，例如 built-in@daily-guidance。
   */
  skill_id: string;
  /**
   * 名称；实验产物使用文件名，创建技能时使用目标目录名。
   */
  name: string;
  /**
   * 技能命名空间，例如 built-in、custom 或 env:<模块名>。
   */
  namespace: string;
  /**
   * 面向使用者或智能体的简短说明。
   */
  description: string;
  /**
   * 技能或数据的来源类别。
   */
  source: string;
  /**
   * 来源的显示名称。
   */
  source_label: string;
  /**
   * 后端文件系统中的路径。
   */
  path: string;
  /**
   * 目录内是否存在 SKILL.md。
   */
  has_skill_md: boolean;
  /**
   * 技能脚本相对路径，例如 scripts/main.py；留空表示不创建脚本。
   */
  script?: string;
}
/**
 * 扫描新增的技能标识和当前技能总数。
 */
export interface ScanResponse {
  /**
   * 操作是否成功。
   */
  success: boolean;
  /**
   * 此次扫描新发现的技能标识。
   */
  new_skills: string[];
  /**
   * 结果总数。
   */
  total: number;
  /**
   * 操作结果说明。
   */
  message: string;
}
/**
 * 技能安装结果及安装后的名称。
 */
export interface ImportResponse {
  /**
   * 操作是否成功。
   */
  success: boolean;
  /**
   * 名称；实验产物使用文件名，创建技能时使用目标目录名。
   */
  name: string;
  /**
   * 操作结果说明。
   */
  message: string;
}
