import * as React from 'react';
import type { TFunction } from 'i18next';
import type { GatewayRoute } from '../../services/gatewayRoutes';
import type { UsageAppFilter } from './gatewayUsageView';

function succeeded({ attempts }: GatewayRoute) {
  const status = attempts[attempts.length - 1]?.status;
  return status >= 200 && status < 300;
}

export function GatewayRoutes({
  routes,
  t,
  apps,
  appFilter,
}: {
  routes: readonly GatewayRoute[];
  t: TFunction;
  apps: readonly UsageAppFilter[];
  appFilter: UsageAppFilter;
}) {
  const visible = routes.filter(
    ({ app }) => (!apps.length || apps.includes(app)) && (appFilter === 'all' || appFilter === app)
  );
  const failed = visible.filter((route) => !succeeded(route)).length;
  const recovered = visible.filter((route) => route.attempts.length > 1 && succeeded(route)).length;
  return (
    <details className="as-gateway-routes">
      <summary>
        <strong>{t('claudeCodeConfig.recentRoutes')}</strong>
        <span>{t('claudeCodeConfig.routeCounts', { count: visible.length, recovered, failed })}</span>
      </summary>
      <p>{t('claudeCodeConfig.routeHint')}</p>
      <ol>
        {visible.map((route, i) => (
          <li key={route.time + '-' + i}>
            <span>
              {new Date(route.time).toLocaleTimeString()} · {route.app === 'claude' ? 'Claude' : 'Codex'}
              {' · '}
              {route.elapsedMs} ms
            </span>
            <div>
              {route.attempts.length === 0 && t('claudeCodeConfig.routeSkipped')}
              {route.attempts.map((attempt, j) => (
                <React.Fragment key={j}>
                  {j > 0 && <span>→</span>}
                  <span className="as-route-step">
                    <b>{attempt.provider}</b> · {attempt.wire} ·{' '}
                    <strong data-failed={attempt.status >= 400}>{attempt.status}</strong> · {attempt.ms} ms
                    {attempt.retryAfterMs &&
                      ' · ' +
                        t('claudeCodeConfig.routeRetry', { seconds: Math.ceil(attempt.retryAfterMs / 1000) })}
                  </span>
                </React.Fragment>
              ))}
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}
