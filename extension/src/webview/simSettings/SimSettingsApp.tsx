import { PagedList } from '../components/PagedList';
import * as React from 'react';
import { Button, Checkbox, ConfigProvider, Input, Modal, Spin, Tag, Typography } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { ModuleInfo } from '../../shared/backendResponses.gen';
import type { VSCodeAPI, SimSettings } from './types';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { JsonEditorHeader, useJsonDraft } from '../JsonEditor';
import { useVscodeTheme } from '../theme';
import '../i18n';

type Catalog = { agentClasses: Record<string, ModuleInfo>; envModules: Record<string, ModuleInfo> };
const groups = ['agentClasses', 'envModules'] as const;
const valid = (value: SimSettings) => groups.every(key =>
  value[key] === undefined || (Array.isArray(value[key]) && value[key].every(id => typeof id === 'string'))
);

export function SimSettingsApp({ vscode }: { vscode: VSCodeAPI }) {
  const { t } = useTranslation();
  const { themeConfig, palette } = useVscodeTheme();
  const [catalog, setCatalog] = React.useState<Catalog>({ agentClasses: {}, envModules: {} });
  const [details, setDetails] = React.useState<{ title: string; content: string }>();
  const [query, setQuery] = React.useState('');
  const [onlySelected, setOnlySelected] = React.useState(false);
  const { loaded, value, update, controls, saving } = useJsonDraft(vscode, valid, setCatalog);

  return (
    <ConfigProvider theme={themeConfig}>
      <main className="as-page-content as-editor" style={{ color: palette.editorForeground, background: palette.editorBackground, minHeight: "100vh" }}>
        {!loaded ? <Spin tip={t('simSettings.loading')} fullscreen /> : <>
          <JsonEditorHeader name="simSettings" controls={controls} />
          <div className="as-catalog-search">
            <Input allowClear prefix={<SearchOutlined />} placeholder={t('simSettings.search')}
              aria-label={t('simSettings.search')} value={query} onChange={e => setQuery(e.target.value)} />
            <Checkbox checked={onlySelected} onChange={e => setOnlySelected(e.target.checked)}>
              {t('simSettings.onlySelected')}
            </Checkbox>
          </div>
          <div className="as-catalog">
            {groups.map(key => {
              const selected = value?.[key] ?? [];
              const items = catalog[key];
              const ids = [...new Set([...Object.keys(items), ...selected])];
              const visible = ids.filter(id => {
                const info = items[id];
                return (!onlySelected || selected.includes(id)) &&
                  [id, info?.class_name, info?.description].some(text => text?.toLowerCase().includes(query.trim().toLowerCase()));
              });
              return (
                <section key={key}>
                  <h2>{t('simSettings.' + key + '.title')} <small>{selected.length} / {ids.length}</small></h2>
                  <PagedList key={JSON.stringify([query, onlySelected])} items={visible} pageSize={8}>
                    {page => page.map(id => {
                      const info = items[id];
                      const checked = selected.includes(id);
                      return (
                        <div key={id} className="as-catalog-row">
                          <Checkbox checked={checked} disabled={saving || !value}
                            onChange={() => update({ ...value, [key]: checked ? selected.filter(item => item !== id) : [...selected, id] })}>
                            <strong>{id}</strong>
                            {info?.is_custom && <Tag color="blue">{t('simSettings.custom')}</Tag>}
                            <Typography.Text type="secondary">
                              {info ? info.class_name !== id && info.class_name : t('simSettings.unknown')}
                            </Typography.Text>
                          </Checkbox>
                          {info?.description && <Button type="link" aria-label={t('simSettings.details', { name: id })}
                            onClick={() => setDetails({ title: id, content: info.description })}>
                            {t('simSettings.descriptionModal.title')}
                          </Button>}
                        </div>
                      );
                    })}
                  </PagedList>
                  {!visible.length && <p>{t(ids.length ? 'simSettings.empty' : 'simSettings.offline')}</p>}
                </section>
              );
            })}
          </div>
        </>}
        <Modal open={!!details} onCancel={() => setDetails(undefined)} title={details?.title} footer={null}>
          {details && <MarkdownRenderer content={details.content} />}
        </Modal>
      </main>
    </ConfigProvider>
  );
}
