import * as https from 'https';
import { createOutboundProxyAgent, type OutboundProxyConfig } from './gatewayOutboundProxy';
import { lookupPricing, pricingNamespace, type ModelPrice, type ModelPricingMap } from './gatewayModelPricing';

const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const LITELLM_PRICING_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const FETCH_TIMEOUT_MS = 5_000;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function fetchJson(url: string, proxy?: OutboundProxyConfig | null): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const agent = createOutboundProxyAgent(proxy);
    const req = https.get(
      url,
      {
        agent,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
          accept: 'application/json',
          'user-agent': 'AgentSociety-AI-CLI-Gateway',
        },
      },
      (res) => {
        res.on('error', reject);
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode ?? 'unknown'}`));
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (error) {
            reject(error);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('close', () => agent?.destroy());
  });
}

function perTokenToPerMillion(value: unknown): number | undefined {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
    return undefined;
  }
  return Number((n * 1_000_000).toPrecision(15));
}

function readFirstNumber(entry: JsonObject, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = perTokenToPerMillion(entry[key]);
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

function addPrice(
  map: ModelPricingMap,
  modelId: unknown,
  price: Partial<ModelPrice> | undefined
): void {
  if (typeof modelId !== 'string' || !modelId.trim() || !price) {
    return;
  }
  if (price.inputPerMillion === undefined || price.outputPerMillion === undefined) {
    return;
  }
  map[modelId.trim()] = {
    inputPerMillion: price.inputPerMillion,
    outputPerMillion: price.outputPerMillion,
    cacheReadPerMillion: price.cacheReadPerMillion,
    cacheCreationPerMillion: price.cacheCreationPerMillion,
    cacheCreationLongPerMillion: price.cacheCreationLongPerMillion,
  };
}

export { normalizePricingModelId } from './gatewayModelPricing';

export function parseOpenRouterPricing(json: unknown): ModelPricingMap {
  const map: ModelPricingMap = {};
  if (!isObject(json) || !Array.isArray(json.data)) {
    return map;
  }
  for (const model of json.data) {
    if (!isObject(model) || !isObject(model.pricing)) {
      continue;
    }
    addPrice(map, model.id, {
      inputPerMillion: perTokenToPerMillion(model.pricing.prompt),
      outputPerMillion: perTokenToPerMillion(model.pricing.completion),
      cacheReadPerMillion: perTokenToPerMillion(model.pricing.input_cache_read),
      cacheCreationPerMillion: perTokenToPerMillion(model.pricing.input_cache_write),
      cacheCreationLongPerMillion: perTokenToPerMillion(model.pricing.input_cache_write_1h),
    });
  }
  return map;
}

export function parseLiteLlmPricing(json: unknown): ModelPricingMap {
  const map: ModelPricingMap = {};
  if (!isObject(json)) {
    return map;
  }
  for (const [modelId, entry] of Object.entries(json)) {
    if (!isObject(entry) || modelId === 'sample_spec') {
      continue;
    }
    addPrice(map, modelId, {
      inputPerMillion: readFirstNumber(entry, ['input_cost_per_token']),
      outputPerMillion: readFirstNumber(entry, ['output_cost_per_token']),
      cacheReadPerMillion: readFirstNumber(entry, [
        'cache_read_input_token_cost',
        'input_cache_read_cost_per_token',
        'cache_read_input_cost_per_token',
      ]),
      cacheCreationPerMillion: readFirstNumber(entry, [
        'cache_creation_input_token_cost',
        'input_cache_write_cost_per_token',
        'cache_creation_input_cost_per_token',
      ]),
      cacheCreationLongPerMillion: readFirstNumber(entry, [
        'cache_creation_input_token_cost_above_12hr',
        'cache_creation_input_token_cost_above_1hr',
      ]),
    });
  }
  return map;
}

export async function fetchRemoteGatewayPricing(proxy?: OutboundProxyConfig | null): Promise<{
  pricing: ModelPricingMap;
  sources: string[];
}> {
  const settled = await Promise.allSettled([
    fetchJson(OPENROUTER_MODELS_URL, proxy).then(parseOpenRouterPricing).then((pricing) => ({ source: 'OpenRouter', pricing })),
    fetchJson(LITELLM_PRICING_URL, proxy).then(parseLiteLlmPricing).then((pricing) => ({ source: 'LiteLLM', pricing })),
  ]);
  const pricing: ModelPricingMap = {};
  const sources: string[] = [];
  for (const result of settled) {
    if (result.status !== 'fulfilled') {
      continue;
    }
    const entries = Object.entries(result.value.pricing);
    if (entries.length) {
      sources.push(result.value.source);
    }
    for (const [id, rate] of entries) {
      const prior = pricing[id];
      // Keep cache rates omitted by the second source only when both sources
      // quote the same model ID and the same input/output rates.
      pricing[id] = prior && prior.inputPerMillion === rate.inputPerMillion &&
        prior.outputPerMillion === rate.outputPerMillion ? {
          ...rate,
          cacheReadPerMillion: rate.cacheReadPerMillion ?? prior.cacheReadPerMillion,
          cacheCreationPerMillion: rate.cacheCreationPerMillion ?? prior.cacheCreationPerMillion,
          cacheCreationLongPerMillion: rate.cacheCreationLongPerMillion ?? prior.cacheCreationLongPerMillion,
        } : rate;
    }
  }
  return { pricing, sources };
}

export function selectObservedRemotePricing(
  remotePricing: ModelPricingMap,
  modelIds: string[]
): ModelPricingMap {
  const selected = new Map<string, ModelPrice>();
  for (const modelId of modelIds) {
    const id = modelId.trim().toLowerCase();
    const publisher = id.includes('/') ? undefined : pricingNamespace(id);
    // Preserve exact IDs and explicit provider paths. When several resellers
    // share a bare ID, the publisher's listing is our only reference.
    const price = lookupPricing(id, remotePricing) ??
      (publisher && lookupPricing(`${publisher}/${id}`, remotePricing));
    if (price) {
      selected.set(modelId, price);
    }
  }
  return Object.fromEntries(selected);
}
