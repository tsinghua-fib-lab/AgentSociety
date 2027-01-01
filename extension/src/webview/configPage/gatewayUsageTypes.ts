export type {
  TokenUsageRecord, UsageAggregation,
} from '../../services/gatewayUsageTracker';

export type UsageProviderStats = {
  provider: string;
  knownUsd: number;
  knownCny?: number;
  cnyCount?: number;
  missing: number;
  p95Ms?: number;
  requests: number;
  successes: number;
  failures: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
};
