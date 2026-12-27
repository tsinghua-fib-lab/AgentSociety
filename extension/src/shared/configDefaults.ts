import { OFFICIAL_OPENAI_BASE_URL } from '../aiCli/officialEndpoints';

/**
 * 宿主、配置页和新建 .env 的共同默认值。
 */
export const DEFAULT_ENV_CONFIG = {
  llmApiBase: OFFICIAL_OPENAI_BASE_URL,
  llmModel: 'gpt-5.5',
  backendHost: '127.0.0.1',
  backendPort: 8001,
  backendLogLevel: 'info',
  embeddingModel: 'text-embedding-3-large',
  embeddingDims: 1024,
  literatureSearchMcpUrl: 'https://llmapi.fiblab.net/mcp/',
} as const;
