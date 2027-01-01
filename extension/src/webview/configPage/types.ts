/**
 * 配置页 Webview 的类型定义
 */

export interface VSCodeAPI {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

export interface ConfigValues {
  // 必填
  llmApiKey: string;
  // 后端服务
  backendHost: string;
  backendPort: number;
  pythonPath: string;
  // LLM 默认配置
  llmApiBase: string;
  llmModel: string;
  llmApiType?: 'openai' | 'anthropic' | '';
  llmTemperature?: string;
  llmThinkingFormat?: string;
  /** 推理（thinking）开关：'' = 跟随网关默认（不发送该参数）/ 'on' / 'off' */
  llmThinking: string;
  // 可选
  backendLogLevel: string;
  coderLlmApiKey: string;
  coderLlmApiBase: string;
  coderLlmModel: string;
  coderLlmApiType?: 'openai' | 'anthropic' | '';
  coderLlmTemperature?: string;
  coderLlmThinkingFormat?: string;
  /** coder 角色的 thinking 开关：'' = 沿用默认 LLM 的取值 / 'on' / 'off' */
  coderLlmThinking: string;
  // Embedding
  embeddingApiKey: string;
  embeddingApiBase: string;
  embeddingModel: string;
  embeddingDims: number;
  // Literature Search
  literatureSearchMcpUrl: string;
  literatureSearchApiKey: string;
}

export interface ValidationState {
  readerStatus?: { statusTool: string; toolCount: number; records: number };
  validating: boolean;
  valid: boolean | null;
  error: string | null;
}

export interface WorkspaceInfo {
  hasWorkspace: boolean;
  hasTopic?: boolean;
  workspacePath?: string;
  /** Relative path to the loaded .env file, e.g. agentsociety/.env */
  envFilePath?: string;
  /** True after first successful LLM save (or wizard finish). Suppress the first-connection prompt. */
  hasCompletedInitialSetup?: boolean;
}

export interface BackendStatus {
  isRunning: boolean;
  port?: number;
  url?: string;
  error?: string;
}

export type WebImportTargets = {
  mergeDuplicates?: boolean;
  simulation: boolean;
  paper: boolean;
  gateway: boolean;
  claude: boolean;
  codex: boolean;
};

export interface ImportedModelOptions {
  openaiCompatible: string[];
  claudeCode: string[];
  embedding: string[];
  vision: string[];
}

export interface ImportedModelDefaults {
  simulation: string;
  coder: string;
  codex?: string;
  embedding: string;
  claudeCode: string;
  claudeCodeSonnet: string;
  claudeCodeOpus: string;
  claudeCodeFable?: string;
  claudeCodeHaiku: string;
  embeddingDims?: number;
  codexContextWindow?: number | null;
  easyPaperLlm?: string;
  easyPaperVlm: string;
}

export interface EasyPaperConfigValues {
  llmModelName: string;
  llmApiKey: string;
  llmBaseUrl: string;
  vlmEnabled: boolean;
  vlmProvider: string;
  vlmModel: string;
  vlmApiKey: string;
  vlmBaseUrl: string;
}
