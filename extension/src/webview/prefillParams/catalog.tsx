import * as React from 'react';
import { AppstoreOutlined, BankOutlined, CalendarOutlined, CloudOutlined, CommentOutlined, CompassOutlined, ExperimentOutlined, GiftOutlined, GlobalOutlined, GoldOutlined, MessageOutlined, RiseOutlined, SafetyOutlined, StarOutlined, TeamOutlined, UserOutlined, WalletOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { ClassItem } from './types';

const symbols = new Map<string, [React.ReactNode, string]>([
  ['CommonsTragedyEnv', [<GoldOutlined />, 'ochre']],
  ['CommonsTragedyAgent', [<UserOutlined />, 'ochre']],
  ['EconomySpace', [<WalletOutlined />, 'ochre']],
  ['EndowmentEffectEnv', [<GiftOutlined />, 'plum']],
  ['EventSpace', [<CalendarOutlined />, 'chart-blue']],
  ['GlobalInformationEnv', [<GlobalOutlined />, 'teal']],
  ['ImplicitAssociationTestEnv', [<ExperimentOutlined />, 'plum']],
  ['MobilitySpace', [<CompassOutlined />, 'teal']],
  ['PrisonersDilemmaEnv', [<TeamOutlined />, 'chart-blue']],
  ['PrisonersDilemmaAgent', [<UserOutlined />, 'chart-blue']],
  ['PublicGoodsEnv', [<BankOutlined />, 'teal']],
  ['PublicGoodsAgent', [<UserOutlined />, 'teal']],
  ['ReputationGameEnv', [<StarOutlined />, 'ochre']],
  ['SelfEnhancementEnv', [<RiseOutlined />, 'plum']],
  ['SelfReferenceEffectEnv', [<ExperimentOutlined />, 'plum']],
  ['SimpleSocialSpace', [<MessageOutlined />, 'chart-blue']],
  ['SocialMediaSpace', [<CommentOutlined />, 'chart-blue']],
  ['TrustGameEnv', [<SafetyOutlined />, 'teal']],
  ['TrustGameAgent', [<UserOutlined />, 'teal']],
  ['VolunteerDilemmaEnv', [<TeamOutlined />, 'coral']],
  ['VolunteerDilemmaAgent', [<UserOutlined />, 'coral']],
  ['WeatherEnvironment', [<CloudOutlined />, 'chart-blue']],
  ['LLMDonorAgent', [<UserOutlined />, 'ochre']],
  ['SpecialistAgent', [<UserOutlined />, 'plum']],
  ['PersonAgent', [<UserOutlined />, 'teal']],
]);

export function describe(item: ClassItem, t: TFunction) {
  const symbol = !item.info.is_custom && symbols.get(item.type);
  const key = 'prefillParams.catalog.' + item.type;
  const original = item.info.description || item.info.class_name;
  return {
    name: symbol ? t(key + '.name') : item.type,
    summary: symbol ? t(key + '.summary', { defaultValue: original }) : original,
    icon: symbol ? symbol[0] : item.kind === 'agent' ? <UserOutlined /> : <AppstoreOutlined />,
    tone: symbol ? symbol[1] : 'plum',
  };
}

/** Some module docs start with JSON schemas. Only offer an explicitly labeled config. */
export function configExample(doc?: string): string | undefined {
  const block = doc?.match(/^(?:\*\*)?(?:Example initialization config|初始化配置示例|Minimal config example)[:：](?:\*\*)?\s*```json\s*([\s\S]*?)```/im);
  if (!block) { return; }
  try {
    const params = JSON.parse(block[1]);
    if (params && typeof params === 'object' && !Array.isArray(params) && Object.keys(params).length) {
      return JSON.stringify(params, null, 2);
    }
  } catch {
    // Documentation can contain placeholders instead of literal JSON.
  }
}
