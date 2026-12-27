export type {
  TokenUsageRecord, UsageAggregation,
} from '../../services/gatewayUsageTracker';

export type UsageProviderStats = {
  provider: string;
  requests: number;
  successes: number;
  failures: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
};
