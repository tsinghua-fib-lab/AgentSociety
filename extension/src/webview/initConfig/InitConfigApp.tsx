import * as React from 'react';
import {
  ConfigProvider,
  Card,
  Typography,
  Space,
  Button,
  Table,
  Collapse,
  Tag,
  Input,
  InputNumber,
  Select,
  Spin,
  Empty,
  Popconfirm,
  Pagination,
  Layout,
} from 'antd';
import {
  DeleteOutlined,
  PlusOutlined,
  UserOutlined,
  EnvironmentOutlined,
} from '@ant-design/icons';
import type { VSCodeAPI, InitConfig, EnvModuleConfig, AgentConfig } from './types';
import { useVscodeTheme } from '../theme';
import { useTranslation } from 'react-i18next';
import { JsonEditorHeader, useJsonDraft } from '../JsonEditor';

const { Content } = Layout;
const { Text } = Typography;
const { Panel } = Collapse;

interface InitConfigAppProps {
  vscode: VSCodeAPI;
}

type Participant = [number, string];

function isParticipantList(value: unknown): value is Participant[] {
  return Array.isArray(value) && value.every(row =>
    Array.isArray(row) && row.length === 2 && Number.isSafeInteger(row[0]) && typeof row[1] === 'string'
  );
}

const PARTICIPANTS_PER_PAGE = 10;

function ParticipantEditor({ rows, onChange }: {
  rows: Participant[];
  onChange: (next: Participant[]) => void;
}) {
  const { t } = useTranslation();
  const [page, setPage] = React.useState(1);
  const current = Math.min(page, Math.ceil(rows.length / PARTICIPANTS_PER_PAGE) || 1);
  const start = (current - 1) * PARTICIPANTS_PER_PAGE;
  const edit = (index: number, row: Participant) => {
    const next = [...rows];
    next[index] = row;
    onChange(next);
  };
  const add = () => {
    const ids = new Set(rows.map(([id]) => id));
    let nextId = 1;
    while (ids.has(nextId)) { nextId++; }
    onChange([...rows, [nextId, '']]);
    setPage(Math.floor(rows.length / PARTICIPANTS_PER_PAGE) + 1);
  };

  return (
    <section className="as-participants" aria-label={t('initConfig.participants')}>
      <div className="as-participant-row as-participant-labels" aria-hidden="true">
        <span>ID</span><span>{t('initConfig.participantName')}</span>
      </div>
      {rows.slice(start, start + PARTICIPANTS_PER_PAGE).map(([id, name], offset) => {
        const index = start + offset;
        const row = index + 1;
        const remove = t('initConfig.removeParticipant', { row });
        return (
          <div className="as-participant-row" key={index}>
            <InputNumber aria-label={t('initConfig.participantIdAt', { row })} value={id} precision={0}
              onChange={next => { if (next !== null) { edit(index, [next, name]); } }} />
            <Input aria-label={t('initConfig.participantNameAt', { row })} value={name}
              onChange={event => edit(index, [id, event.target.value])} />
            <Button className="as-param-remove" type="text" aria-label={remove} title={remove}
              icon={<DeleteOutlined />} onClick={() => onChange(rows.filter((_, i) => i !== index))} />
          </div>
        );
      })}
      <div className="as-participant-footer">
        <Button icon={<PlusOutlined />} onClick={add}>{t('initConfig.addParticipant')}</Button>
        <Pagination size="small" current={current} total={rows.length} pageSize={PARTICIPANTS_PER_PAGE}
          hideOnSinglePage showSizeChanger={false} showLessItems onChange={setPage} />
      </div>
    </section>
  );
}

// 渲染单个参数的编辑器
const ParamEditor: React.FC<{
  value: any;
  onChange: (value: any) => void;
  depth?: number;
  palette: any;
}> = ({ value, onChange, depth = 0, palette }) => {
  const { t } = useTranslation();
  if (value === null || value === undefined) {
    return <Text type="secondary">null</Text>;
  }

  if (typeof value === 'boolean') {
    return (
      <Select
        value={value}
        onChange={onChange}
        size="small"
        style={{ width: 80 }}
        options={[
          { value: true, label: 'true' },
          { value: false, label: 'false' },
        ]}
      />
    );
  }

  if (typeof value === 'number') {
    return (
      <InputNumber
        value={value}
        onChange={(v) => { if (v !== null) { onChange(v); } }}
        size="small"
        className="as-param-number"
      />
    );
  }

  if (typeof value === 'string') {
    // 如果字符串较长，使用文本域
    if (value.length > 50) {
      return (
        <Input.TextArea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          size="small"
          autoSize={{ minRows: 2, maxRows: 6 }}
        />
      );
    }
    return (
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        size="small"
        className="as-param-string"
      />
    );
  }

  if (Array.isArray(value)) {
    return (
      <div className="as-param-list">
        {value.map((item, index) => (
          <div key={index} className="as-param-row">
            <ParamEditor
              value={item}
              onChange={(v) => {
                const newArr = [...value];
                newArr[index] = v;
                onChange(newArr);
              }}
              depth={depth + 1}
              palette={palette}
            />
            <Button
              className="as-param-remove" type="text"
              aria-label={t('initConfig.removeAt', { row: index + 1 })} title={t('documentEditor.remove')}
              icon={<DeleteOutlined />}
              onClick={() => onChange(value.filter((_, i) => i !== index))}
            />
          </div>
        ))}
        <Button
          size="small"
          type="dashed"
          icon={<PlusOutlined />}
          onClick={() => onChange([...value, ''])}
        >
          {t('initConfig.add')}
        </Button>
      </div>
    );
  }

  if (typeof value === 'object') {
    const keys = Object.keys(value);
    return (
      <div
        style={{
          paddingLeft: depth > 0 ? 12 : 0,
          borderLeft: depth > 0 ? `2px solid ${palette.panelBorder}` : 'none',
        }}
      >
        {keys.map(key => {
          const field = value[key];
          const update = (next: unknown) => onChange({ ...value, [key]: next });
          if (key === 'agent_id_name_pairs' && isParticipantList(field)) {
            return <ParticipantEditor key={key} rows={field} onChange={update} />;
          }
          return (
            <div key={key} style={{ marginBottom: 8 }}>
              <Text strong style={{ marginRight: 8 }}>{key}:</Text>
              <ParamEditor value={field} onChange={update} depth={depth + 1} palette={palette} />
            </div>
          );
        })}
      </div>
    );
  }

  return <Text>{String(value)}</Text>;
};

const valid = (config: InitConfig) => [config.agents, config.env_modules].every(items =>
  items === undefined || (Array.isArray(items) && items.every(item => item && typeof item === 'object' && !Array.isArray(item)))
);

export const InitConfigApp: React.FC<InitConfigAppProps> = ({ vscode }) => {
  const { t } = useTranslation();
  const { palette, themeConfig } = useVscodeTheme();
  const { loaded, value, update: setConfig, controls } = useJsonDraft(vscode, valid);
  const config = value ?? {};

  // 更新环境模块参数
  const updateEnvModule = (index: number, updates: Partial<EnvModuleConfig>) => {
    const newModules = [...(config.env_modules || [])];
    newModules[index] = { ...newModules[index], ...updates };
    setConfig({ ...config, env_modules: newModules });
  };

  // 更新 Agent 参数
  const updateAgent = (index: number, updates: Partial<AgentConfig>) => {
    const newAgents = [...(config.agents || [])];
    newAgents[index] = { ...newAgents[index], ...updates };
    setConfig({ ...config, agents: newAgents });
  };

  // 删除环境模块
  const deleteEnvModule = (index: number) => {
    const newModules = (config.env_modules || []).filter((_, i) => i !== index);
    setConfig({ ...config, env_modules: newModules });
  };

  // 删除 Agent
  const deleteAgent = (index: number) => {
    const newAgents = (config.agents || []).filter((_, i) => i !== index);
    setConfig({ ...config, agents: newAgents });
  };

  if (!loaded) {
    return (
      <ConfigProvider theme={themeConfig}>
        <Layout style={{ minHeight: '100vh', background: 'transparent' }}>
          <Content className="as-page-content" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', height: '100vh', gap: 16 }}>
            <Spin size="large" />
            <Text>{t('initConfig.loading')}</Text>
          </Content>
        </Layout>
      </ConfigProvider>
    );
  }

  const envModules = config.env_modules || [];
  const agents = config.agents || [];

  return (
    <ConfigProvider theme={themeConfig}>
      <Layout style={{ minHeight: '100vh', background: 'transparent' }}>
        <Content className="as-page-content as-editor">
          <div>
            <JsonEditorHeader name="initConfig" controls={controls} />
            <Card className="as-editor-panel">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                <EnvironmentOutlined style={{ color: palette.linkForeground }} />
                <Text strong style={{ fontSize: 14 }}>{t('initConfig.moduleConfig')}</Text>
                <Tag color="blue" style={{ marginLeft: 'auto' }}>{envModules.length}</Tag>
              </div>
              {envModules.length === 0 ? (
                <Empty description={t('initConfig.noModules')} style={{ padding: 20 }} />
              ) : (
                <Collapse
                  accordion
                  style={{ background: 'transparent' }}
                  styles={{ header: { paddingInlineEnd: 16, alignItems: 'center' } }}
                >
                  {envModules.map((module, index) => (
                    <Panel
                      header={
                        <Space>
                          <Tag color="green" style={{ margin: 0 }}>{module.module_type}</Tag>
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {t('initConfig.parameterCount', { count: Object.keys(module.kwargs || {}).length })}
                          </Text>
                        </Space>
                      }
                      key={index}
                      extra={
                        <Popconfirm
                          title={t('initConfig.removeModule')}
                          onConfirm={() => deleteEnvModule(index)}
                          okText={t('initConfig.confirm')}
                          cancelText={t('initConfig.cancel')}
                        >
                          <Button
                            className="as-param-remove" type="text"
                            aria-label={t('initConfig.removeModule')} icon={<DeleteOutlined />}
                            onClick={(e) => e.stopPropagation()}
                          />
                        </Popconfirm>
                      }
                    >
                      <ParamEditor
                        value={module.kwargs}
                        onChange={newKwargs => updateEnvModule(index, { kwargs: newKwargs })}
                        palette={palette}
                      />
                    </Panel>
                  ))}
                </Collapse>
              )}
            </Card>

            {/* Agent 区域 */}
            <Card className="as-editor-panel">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                <UserOutlined style={{ color: palette.successForeground }} />
                <Text strong style={{ fontSize: 14 }}>{t('initConfig.agentConfig')}</Text>
                <Tag color="green" style={{ marginLeft: 'auto' }}>{agents.length}</Tag>
              </div>
              {agents.length === 0 ? (
                <Empty description={t('initConfig.noAgents')} style={{ padding: 20 }} />
              ) : (
                <Table
                  dataSource={agents.map((agent, index) => ({ ...agent, _index: index }))}
                  rowKey="agent_id"
                  scroll={{ x: 580 }}
                  pagination={agents.length > 10 ? {
                    pageSize: 10, size: 'small', showSizeChanger: false, showLessItems: true,
                  } : false}
                  size="small"
                  expandable={{
                    expandedRowRender: (record) => (
                      <ParamEditor
                        value={record.kwargs}
                        onChange={newKwargs => updateAgent(record._index, { kwargs: newKwargs })}
                        palette={palette}
                      />
                    ),
                  }}
                  columns={[
                    {
                      title: 'ID',
                      dataIndex: 'agent_id',
                      width: 60,
                    },
                    {
                      title: t('initConfig.type'),
                      dataIndex: 'agent_type',
                      width: 180,
                      render: (text) => <Tag color="blue" style={{ margin: 0 }}>{text}</Tag>,
                    },
                    {
                      title: t('initConfig.name'),
                      dataIndex: ['kwargs', 'name'],
                      render: (text, record) => text || record.kwargs?.profile?.name || '—',
                      ellipsis: true,
                    },
                    {
                      title: t('initConfig.role'),
                      dataIndex: ['kwargs', 'role'],
                      width: 100,
                      render: (text) => text && <Tag style={{ margin: 0 }}>{text}</Tag>,
                    },
                    {
                      title: t('initConfig.actions'),
                      // Center on the action column above (17px panel inset + 16px button radius).
                      width: 66,
                      align: 'center',
                      render: (_, record) => (
                        <Popconfirm
                          title={t('initConfig.removeAgent')}
                          onConfirm={() => deleteAgent(record._index)}
                          okText={t('initConfig.confirm')}
                          cancelText={t('initConfig.cancel')}
                        >
                          <Button className="as-param-remove" type="text" aria-label={t('initConfig.removeAgent')} icon={<DeleteOutlined />} />
                        </Popconfirm>
                      ),
                    },
                  ]}
                />
              )}
            </Card>
          </div>
        </Content>
      </Layout>
    </ConfigProvider>
  );
};
