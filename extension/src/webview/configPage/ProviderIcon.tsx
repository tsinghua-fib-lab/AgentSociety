import {
  ApiOutlined,
  CloudServerOutlined,
  CodeOutlined,
  KeyOutlined,
  ThunderboltFilled,
  UserOutlined,
} from '@ant-design/icons';
import './providerLogos.css';
import type { ProviderGroup } from '../../aiCli/providerSetup';

export const providerGroups = {
  subscription: { icon: UserOutlined, title: 'providerSetup.accounts' },
  plan: { icon: CodeOutlined, title: 'agentHub.plan' },
  api: { icon: KeyOutlined, title: 'agentHub.api' },
  remote: { icon: CloudServerOutlined, title: 'claudeCodeConfig.remoteGroup' },
  custom: { icon: ApiOutlined, title: 'providerSetup.custom' },
} as const satisfies Record<ProviderGroup, unknown>;

// Only known presets get product marks. Never pass configured endpoints to a favicon service.
const fallbackIcons: Record<string, typeof ApiOutlined> = {
  magpie: CloudServerOutlined,
  litellm: ThunderboltFilled,
  custom: ApiOutlined,
};

export function ProviderIcon({ brand }: { brand: string }) {
  const Glyph = Object.prototype.hasOwnProperty.call(fallbackIcons, brand) ? fallbackIcons[brand] : undefined;
  return (
    <span className="as-brand" aria-hidden="true" data-brand={brand}>
      {Glyph && <Glyph />}
    </span>
  );
}
