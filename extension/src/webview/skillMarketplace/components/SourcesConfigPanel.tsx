import * as React from 'react';
import { Button, Collapse, Input, Switch, message } from 'antd';
import { DeleteOutlined, GithubOutlined, PlusOutlined, UndoOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { SkillSourceConfig } from '../types';
import { formatSkillSourceRepo, parseSkillSourceInput, skillSourceKey } from '../../../skillMarketplace/parseSkillSourceInput';

type Props = {
  target: 'agent' | 'claudeCode';
  sources: SkillSourceConfig[];
  defaultSources: SkillSourceConfig[];
  loading: boolean;
  githubToken: string;
  onGithubTokenChange: (token: string) => void;
  onSaveGithubToken: () => void;
  onSaveSources: (sources: SkillSourceConfig[]) => void;
};

function preset(id: string, owner: string, repo: string, skillsPath: string) {
  const source: SkillSourceConfig = { owner, repo, branch: 'main', platform: 'github', skillsPath };
  return { id, source };
}

// Catalogs are opt-in. A CLI skill is not automatically a simulation skill.
const suggestions = {
  agent: [
    preset('example', 'tsinghua-fib-lab', 'AgentSociety', 'packages/agentsociety2/agentsociety2/custom/skills/examples'),
  ],
  claudeCode: [
    preset('data', 'anthropics', 'knowledge-work-plugins', 'data/skills'),
    preset('huggingface', 'huggingface', 'skills', 'skills'),
    preset('openai', 'openai', 'skills', 'skills/.curated'),
    preset('vercel', 'vercel-labs', 'agent-skills', 'skills'),
  ],
};

export function SourcesConfigPanel({
  target, sources, defaultSources, loading, githubToken, onGithubTokenChange, onSaveGithubToken, onSaveSources,
}: Props) {
  const { t } = useTranslation();
  const [repo, setRepo] = React.useState('');
  const [path, setPath] = React.useState('');
  const active = new Set(sources.map(skillSourceKey));
  const options = [
    ...defaultSources.map(source => ({ id: 'default', source })),
    ...suggestions[target],
  ];
  const known = new Set(options.map(item => skillSourceKey(item.source)));
  const custom = sources.filter(source => !known.has(skillSourceKey(source)));
  const missing = defaultSources.filter(source => !active.has(skillSourceKey(source)));
  const remove = (key: string) => onSaveSources(sources.filter(source => skillSourceKey(source) !== key));

  function add() {
    if (loading) { return; }
    const parsed = parseSkillSourceInput(repo, path);
    if (!parsed.ok) { return message.error(t('skillManagement.sourceParseInvalid')); }
    if (active.has(skillSourceKey(parsed.source))) { return message.warning(t('skillManagement.sourceDuplicate')); }
    onSaveSources([...sources, parsed.source]);
    setRepo('');
    setPath('');
  }

  return (
    <div className="market-sources">
      <p>{t(target === 'agent' ? 'skillManagement.sourcePicker.agent' : 'skillManagement.sourcePicker.claude')}</p>
      <div className="market-source-title">
        <strong>{t('skillManagement.sourcePicker.presets')}</strong>
        {missing.length > 0 && (
          <Button type="link" size="small" disabled={loading} icon={<UndoOutlined />}
            onClick={() => onSaveSources([...sources, ...missing])}>{t('skillManagement.sourcePicker.restore')}</Button>
        )}
      </div>
      <div className="market-source-list">
        {options.map(({ source, id }) => {
          const key = skillSourceKey(source);
          const name = source.owner + '/' + source.repo;
          const detail = id === 'default' ? t('skillManagement.isDefaultSource') : t('skillManagement.sourcePicker.' + id);
          return (
            <label key={key} className="market-source">
              <GithubOutlined />
              <span>
                <strong title={formatSkillSourceRepo(source)}>{name}</strong>
                <span title={source.skillsPath}>{detail} · {source.skillsPath || '/'}</span>
              </span>
              <Switch aria-label={name} disabled={loading} checked={active.has(key)}
                onChange={checked => checked ? onSaveSources([...sources, source]) : remove(key)} />
            </label>
          );
        })}
      </div>
      {custom.map(source => {
        const name = formatSkillSourceRepo(source);
        return (
          <div className="market-source" key={skillSourceKey(source)}>
            <span>
              <strong title={name}>{name}</strong>
              <span>{source.branch || 'main'} · {source.skillsPath || '/'}</span>
            </span>
            <Button type="text" danger disabled={loading} icon={<DeleteOutlined />}
              onClick={() => remove(skillSourceKey(source))} aria-label={t('skillManagement.delete') + ' ' + name} />
          </div>
        );
      })}
      <Collapse ghost size="small" items={[
        {
          key: 'custom', label: t('skillManagement.sourcePicker.custom'),
          children: (
            <div className="market-source-fields">
              <Input aria-label={t('skillManagement.sourceUrlLabel')} value={repo} onChange={e => setRepo(e.target.value)}
                onPressEnter={add} placeholder={t('skillManagement.sourceUrlPlaceholder')} allowClear />
              <Input aria-label={t('skillManagement.sourcePathHint')} value={path} onChange={e => setPath(e.target.value)}
                onPressEnter={add} placeholder={t('skillManagement.sourcePathPlaceholder')} />
              <Button type="primary" icon={<PlusOutlined />} onClick={add} disabled={loading || !repo.trim()}>
                {t('skillManagement.addSource')}
              </Button>
            </div>
          ),
        },
        {
          key: 'token', label: t('skillManagement.githubTokenCollapse'),
          children: (
            <div className="market-source-fields">
              <span>{t('skillManagement.githubTokenDesc')}</span>
              <Input.Password aria-label="GitHub Token" value={githubToken} onChange={e => onGithubTokenChange(e.target.value)} />
              <Button onClick={onSaveGithubToken}>{t('skillManagement.saveToken')}</Button>
            </div>
          ),
        },
      ]} />
    </div>
  );
}
