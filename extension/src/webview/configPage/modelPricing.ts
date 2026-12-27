import type { ModelPricingMap } from '../../shared/gatewayModelPricing';

export type GatewayPrices = { custom: ModelPricingMap; remote: ModelPricingMap; sources?: readonly string[] };

export * from '../../shared/gatewayModelPricing';
