import { MAX_BACKUPS } from '../aiCli/providerAuth';
import { upstreamId } from './gatewayRoutes';
import type { AiCliGatewayUpstream } from './aiCliGatewayUpstream';

export const FAILOVER_FAILURE_THRESHOLD = 3;
export const FAILOVER_COOLDOWN_MS = 60_000;
export const FAILOVER_MAX_ATTEMPTS = 1 + MAX_BACKUPS;

export type CircuitBreakerState = {
  consecutiveFailures: number;
  openUntil: number;
  /** 半开探测(借鉴 cc-switch/CCR):冷却到期后不直接全量恢复,先放行
   * 一个试探请求;失败立即重新熔断,成功才清零。防止冷却期一过就
   * 把全部流量砸向尚未恢复的上游。 */
  halfOpen?: boolean;
};

export function shouldFailoverHttpStatus(status: number): boolean {
  // A refusal, quota or rate limit is final. Never retry it with a different key.
  return status === 0 || status === 408 || (status >= 500 && status < 600);
}

export function isCircuitOpen(state: CircuitBreakerState | undefined, now = Date.now()): boolean {
  if (!state) {
    return false;
  }
  if (state.halfOpen || state.openUntil > now) {
    return true;
  }
  return false;
}

/**
 * 冷却到期后该上游是否处于半开态(应放行试探请求)。
 * 到期且曾有熔断记录 → 半开;从未熔断 → false(正常放行)。
 */
export function isHalfOpen(state: CircuitBreakerState | undefined, now = Date.now()): boolean {
  if (!state || state.consecutiveFailures < FAILOVER_FAILURE_THRESHOLD) {
    return false;
  }
  return state.openUntil <= now;
}

export function recordUpstreamFailure(
  map: Map<string, CircuitBreakerState>,
  id: string,
  now = Date.now(),
  retryMs?: number
): void {
  const key = id;
  const prev = map.get(key) ?? { consecutiveFailures: 0, openUntil: 0 };
  if (prev.halfOpen || retryMs) {
    // 半开试探失败:立即重新熔断(无需再数满阈值)。
    map.set(key, {
      consecutiveFailures: Math.max(prev.consecutiveFailures, FAILOVER_FAILURE_THRESHOLD),
      openUntil: now + (retryMs ?? FAILOVER_COOLDOWN_MS),
      halfOpen: false,
    });
    return;
  }
  const consecutiveFailures = prev.consecutiveFailures + 1;
  const openUntil =
    consecutiveFailures >= FAILOVER_FAILURE_THRESHOLD
      ? now + FAILOVER_COOLDOWN_MS
      : prev.openUntil;
  map.set(key, { consecutiveFailures, openUntil });
}

export function recordUpstreamSuccess(map: Map<string, CircuitBreakerState>, id: string): void {
  map.delete(id);
}

export type CircuitBreakerHealth = 'healthy' | 'degraded' | 'unhealthy';

export function upstreamHealth(state: CircuitBreakerState | undefined): CircuitBreakerHealth {
  if (!state || state.consecutiveFailures === 0) {
    return 'healthy';
  }
  if (state.consecutiveFailures >= FAILOVER_FAILURE_THRESHOLD) {
    return 'unhealthy';
  }
  return 'degraded';
}

export function buildFailoverUpstreamOrder(
  upstreams: AiCliGatewayUpstream[],
  preferredId: string
): AiCliGatewayUpstream[] {
  const unique = new Map<string, AiCliGatewayUpstream>();
  for (const candidate of upstreams) {
    const id = upstreamId(candidate);
    if (!unique.has(id)) { unique.set(id, candidate); }
  }
  const first = unique.get(preferredId);
  unique.delete(preferredId);
  return first ? [first, ...unique.values()] : [...unique.values()];
}
