import * as React from 'react';
import { Button, Dropdown, Tag, Typography } from 'antd';
import type { MenuProps } from 'antd';
import {
  ApiOutlined,
  BookOutlined,
  FolderOpenOutlined,
  MoreOutlined,
  RobotOutlined,
  ThunderboltOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { VscodeThemePalette } from '../../theme';
import type { AgentSkill, AgentSkillDetailPayload } from '../types';
import type { AgentSkillSourceKind } from '../../../agentSkillSource';
import { skillPresentation } from './skillPresentation';
import { SkillEntryCard } from './SkillEntryCard';
import { SkillMarkdownPreview } from './SkillMarkdownPreview';

const { Text } = Typography;

type Props = {
  skill: AgentSkill;
  sourceKind: AgentSkillSourceKind;
  palette: VscodeThemePalette;
  isDark: boolean;
  detail?: AgentSkillDetailPayload;
  detailLoading: boolean;
  t: TFunction;
  onOpenDoc: (skill: AgentSkill) => void;
  onOpenFolder: (path: string) => void;
  onExpandDetail: (skill: AgentSkill) => void;
};

export function AgentSkillCard({
  skill,
  sourceKind,
  palette,
  isDark,
  detail,
  detailLoading,
  t,
  onOpenDoc,
  onOpenFolder,
  onExpandDetail,
}: Props) {
  const scriptText = (detail?.script ?? skill.script ?? '').trim();
  const mdBody = (detail?.skill_md ?? '').trim();

  const menuItems: MenuProps['items'] = [
    {
      key: 'doc',
      label: t('skillManagement.viewDocumentation'),
      icon: <BookOutlined />,
      disabled: !skill.has_skill_md && !mdBody,
      onClick: () => onOpenDoc(skill),
    },
    {
      key: 'folder',
      label: t('skillManagement.openFolder'),
      icon: <FolderOpenOutlined />,
      onClick: () => onOpenFolder(skill.path),
    },
  ];

  const icon =
    sourceKind === 'built-in' ? (
      <ThunderboltOutlined style={{ fontSize: 18 }} />
    ) : sourceKind === 'env' ? (
      <ApiOutlined style={{ fontSize: 18 }} />
    ) : (
      <RobotOutlined style={{ fontSize: 18 }} />
    );

  return (
    <SkillEntryCard
      accent={sourceKind === 'built-in' ? 'var(--as-accent)' : sourceKind === 'env' ? 'var(--as-chart-blue)' : 'var(--as-plum)'}
      label={t(sourceKind === 'built-in' ? 'skillManagement.builtinAgentSkillTag' : sourceKind === 'env' ? 'skillManagement.tagAgentEnv' : 'skillManagement.workspace')}
      loading={detailLoading && !detail}
      onOpenDetail={() => onExpandDetail(skill)}
      icon={icon}
      title={skill.name}
      presentation={sourceKind === 'custom' ? undefined : skillPresentation(skill.name, 'simulation', t)}
      tags={(scriptText || skill.has_skill_md) && (
        <>
          {skill.has_skill_md ? (
            <Tag icon={<BookOutlined />} style={{ margin: 0 }}>
              SKILL.md
            </Tag>
          ) : null}
          {scriptText ? (
            <Tag icon={<ToolOutlined />} style={{ margin: 0 }}>
              {scriptText}
            </Tag>
          ) : null}
        </>
      )}
      description={skill.description || t('skillManagement.noDescription')}
      actions={
        <Dropdown autoFocus trigger={['click']} menu={{ items: menuItems }}>
          <Button type="text" icon={<MoreOutlined />} aria-label={`${t('skillManagement.moreActions')} · ${skill.name}`} />
        </Dropdown>
      }
    >
      <SkillMarkdownPreview
        content={mdBody}
        palette={palette}
        isDark={isDark}
        extraFacts={[
          {
            label: t('skillManagement.detailPath'),
            value: (
              <Text style={{ fontSize: 14, wordBreak: 'break-all' }}>
                {detail?.path ?? skill.path}
              </Text>
            ),
          },
        ]}
      />
    </SkillEntryCard>
  );
}
