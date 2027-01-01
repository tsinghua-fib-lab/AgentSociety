import type { ModelPricingMap } from '../../shared/gatewayModelPricing';

export type PricingEditorState = 'closed' | 'editing' | 'saving' | 'failed';

export type GatewayPrices = { custom: ModelPricingMap; remote: ModelPricingMap; fiblab?: ModelPricingMap; configured?: string[]; sources?: readonly string[] };

export * from '../../shared/gatewayModelPricing';
