import { createHmac } from 'node:crypto';

/** Opaque, process-local cache identity; credentials key the MAC, metadata is its message. */
export function gatewayCacheKey(secret: Buffer, credentials: unknown, metadata: unknown): string {
  const key = JSON.stringify([secret.toString('hex'), credentials]);
  return createHmac('sha256', key).update(JSON.stringify(metadata)).digest('hex');
}
