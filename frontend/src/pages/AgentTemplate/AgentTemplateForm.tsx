import React, { useState, useEffect, useContext, useCallback } from 'react';
import { Form, Input, Card, Row, Col, Button, Switch, InputNumber, Select, Space, message, Tooltip, Table, Tabs, Empty, Spin } from 'antd';
import { useNavigate, useParams } from 'react-router';
import { fetchCustom } from '../../components/fetch';
import { QuestionCircleOutlined } from '@ant-design/icons';
import MonacoPromptEditor from '../../components/MonacoPromptEditor';
import { useTranslation } from 'react-i18next';
import { observer } from 'mobx-react-lite';
import LoadError from '../../components/LoadError';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { AgentTemplateStore, AgentTemplateStoreContext } from './agentTemplateStore';
import {
  ApiParam,
  ApiNameTypeDescription,
  BlockContextInfo,
  ApiAgentTemplate,
} from '../../types/agentTemplate';
import { profiles } from './profile';

// ==================== 工具函数 ====================
type MonacoSuggestion = {
  label: string;
  detail?: string;
  children?: MonacoSuggestion[];
};

interface AgentTemplateFormValues {
  name?: string;
  description?: string;
  agent_type?: string;
  agent_class?: string;
  agent_params?: Record<string, unknown>;
  blocks?: Record<string, { params?: Record<string, unknown> }>;
}

const renderDynamicFormItem = (
  paramName: string,
  paramInfo: ApiParam,
  formItemProps: {
    name: (string | number)[],
    suggestions?: MonacoSuggestion[],
  }
) => {
  const baseProps = {
    name: formItemProps.name,
    label: (
      <Space>
        {paramName}
        <Tooltip title={paramInfo.description || ''}>
          <QuestionCircleOutlined />
        </Tooltip>
      </Space>
    ),
    initialValue: paramInfo.default,
    rules: [{ required: paramInfo.required }]
  };

  switch (paramInfo.type.toLowerCase()) {
    case 'bool':
      return (
        <Form.Item {...baseProps} valuePropName="checked">
          <Switch />
        </Form.Item>
      );
    case 'int':
    case 'float':
      return (
        <Form.Item {...baseProps}>
          <InputNumber
            style={{ width: '100%' }}
            step={paramInfo.type === 'int' ? 1 : 0.1}
          />
        </Form.Item>
      );
    case 'str':
      return (
        <Form.Item {...baseProps}>
          <MonacoPromptEditor
            height="200px"
            suggestions={formItemProps.suggestions}
            editorId={paramName}
            key={`${paramName}-${formItemProps.suggestions?.length}`}
          />
        </Form.Item>
      );
    case 'select':
      return (
        <Form.Item {...baseProps}>
          <Select options={paramInfo.options} />
        </Form.Item>
      );
    case 'select_multiple':
      return (
        <Form.Item {...baseProps}>
          <Select mode="multiple" options={paramInfo.options} />
        </Form.Item>
      );
    default:
      return (
        <Form.Item {...baseProps}>
          <Input />
        </Form.Item>
      );
  }
};

// ==================== 组件 ====================
const AgentConfiguration: React.FC = observer(() => {
  const { t } = useTranslation();
  const agentTemplateStore = useContext(AgentTemplateStoreContext);

  if (!agentTemplateStore.agentParam) {
    return (
      <Card title={t('template.agentConfig')} variant="borderless" style={{ marginBottom: '12px' }}>
        <Empty
          description={t('template.selectAgentTypeAndClass')}
          image={Empty.PRESENTED_IMAGE_SIMPLE}
        />
      </Card>
    );
  }

  const { agentParam, suggestions } = agentTemplateStore;

  return (
    <Card title={t('template.agentConfig')} variant="borderless" style={{ marginBottom: '12px' }}>
      <Row gutter={[12, 12]}>
        {!agentParam.params_type.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('template.noConfigurableParameters')} />}
        {agentParam.params_type.map((paramInfo) => (
          <Col
            key={paramInfo.name}
            xs={24} md={paramInfo.name.toLowerCase().includes('prompt') ? 24 : 12}
          >
            {renderDynamicFormItem(
              paramInfo.name,
              paramInfo,
              {
                name: ['agent_params', paramInfo.name],
                suggestions
              }
            )}
          </Col>
        ))}
      </Row>
    </Card>
  );
});

const BlockConfiguration: React.FC<{
  onBlockContextChange?: (contexts: BlockContextInfo[]) => void;
  onReadyChange: (ready: boolean) => void;
  selectedBlocks: string[];
  onSelectedBlocksChange: (blocks: string[]) => void;
}> = observer(({ onBlockContextChange, onReadyChange, selectedBlocks, onSelectedBlocksChange }) => {
  const { t } = useTranslation();
  const agentTemplateStore = useContext(AgentTemplateStoreContext);
  const loadBlocks = useCallback(async () => {
    const response = await fetchCustom('/api/agent-blocks');
    if (!response.ok) throw new Error(String(response.status));
    const { data } = await response.json();
    if (!Array.isArray(data)) throw new Error('Invalid block list');
    return data as string[];
  }, []);
  const { data: blocks, loading, failed, reload } = useAsyncResource(loadBlocks, console.error, []);
  const loadParams = useCallback(async () => {
    const entries = await Promise.all(selectedBlocks.map(async name => {
      const response = await fetchCustom(`/api/block-param/${encodeURIComponent(name)}`);
      if (!response.ok) throw new Error(String(response.status));
      const { data } = await response.json();
      if (!data) throw new Error('Missing block parameters');
      return [name, data] as const;
    }));
    return Object.fromEntries(entries) as Record<string, { params_type: ApiParam[], context: ApiNameTypeDescription[] }>;
  }, [selectedBlocks]);
  const params = useAsyncResource(loadParams, console.error, {});

  useEffect(() => {
    onReadyChange(selectedBlocks.every(name => !!params.data[name]));
    onBlockContextChange?.(selectedBlocks.map(blockName => ({
      blockName,
      context: params.data[blockName]?.context || [],
    })));
  }, [onBlockContextChange, onReadyChange, selectedBlocks, params.data]);

  const generateBlockSuggestions = (blockName: string, blockContext: ApiNameTypeDescription[]) => {
    const blockContextSuggestions = blockContext.map((value) => ({
      label: value.name,
      detail: `[${blockName}] ${value.description || `Type: ${value.type}`}`
    }));

    return agentTemplateStore.suggestions.map(group => {
      if (group.label === 'context') {
        return {
          ...group,
          children: [...(group.children || []), ...blockContextSuggestions]
        };
      }
      return group;
    });
  };

  return (
    <Card title={t('template.blockConfig')} bordered={false}>
      <Space direction="vertical" style={{ width: '100%' }} size="small">
        {failed && <LoadError retry={reload} loading={loading} />}
        {params.failed && <LoadError retry={params.reload} loading={params.loading} />}
        <Form.Item
          label={t('template.selectBlocks')}
          style={{ marginBottom: '8px' }}
        >
          <Select
            mode="multiple"
            placeholder={t('template.selectBlocksPlaceholder')}
            style={{ width: '100%' }}
            aria-label={t('template.selectBlocks')}
            loading={loading}
            value={selectedBlocks}
            onChange={onSelectedBlocksChange}
            options={blocks.map(name => ({ label: name, value: name }))}
          />
        </Form.Item>

        {selectedBlocks.map(blockName => {
          const blockInfo = params.data[blockName];
          if (!blockInfo) return params.failed ? null : <Spin key={blockName} />;
          const suggestions = generateBlockSuggestions(blockName, blockInfo.context || []);
          return (
            <Card
              key={blockName}
              title={blockName}
              size="small"
              style={{ marginBottom: '8px' }}
            >
              {blockInfo.params_type?.length > 0 ? (
                blockInfo.params_type.map((paramInfo) => (
                  <div key={paramInfo.name}>
                    {renderDynamicFormItem(
                      paramInfo.name,
                      paramInfo,
                      {
                        name: ['blocks', blockName, 'params', paramInfo.name],
                        suggestions
                      }
                    )}
                  </div>
                ))
              ) : (
                <div style={{ padding: '8px', color: '#999', textAlign: 'center' }}>
                  {t('template.noConfigurableParameters')}
                </div>
              )}
            </Card>
          );
        })}
      </Space>
    </Card>
  );
});

const AgentInfoSidebar: React.FC<{ blockContexts?: BlockContextInfo[] }> = observer(({ blockContexts = [] }) => {
  const { t } = useTranslation();
  const agentTemplateStore = useContext(AgentTemplateStoreContext);

  if (!agentTemplateStore.agentParam) {
    return (
      <Tabs defaultActiveKey="context" size="small">
        <Tabs.TabPane tab={t('template.sidebar.profile')} key="profile">
          <Empty
            description={t('template.selectAgentTypeAndClass')}
            image={Empty.PRESENTED_IMAGE_SIMPLE}
          />
        </Tabs.TabPane>
        <Tabs.TabPane tab={t('template.sidebar.context')} key="context">
          <Empty
            description={t('template.selectAgentTypeAndClass')}
            image={Empty.PRESENTED_IMAGE_SIMPLE}
          />
        </Tabs.TabPane>
        <Tabs.TabPane tab={t('template.sidebar.status')} key="status">
          <Empty
            description={t('template.selectAgentTypeAndClass')}
            image={Empty.PRESENTED_IMAGE_SIMPLE}
          />
        </Tabs.TabPane>
      </Tabs>
    );
  }

  const { agentParam: agentInfo } = agentTemplateStore;

  const commonColumns = [
    { title: t('template.sidebar.name'), dataIndex: 'name', width: '25%' },
    { title: t('template.sidebar.type'), dataIndex: 'type', width: '25%' },
    { title: t('template.sidebar.description'), dataIndex: 'description', width: '50%', render: (text: string) => text || '-' }
  ];

  return (
    <Tabs defaultActiveKey="context" size="small">
      <Tabs.TabPane tab={t('template.sidebar.profile')} key="profile">
        <Table
          size="small"
          pagination={false}
          rowKey="name"
          dataSource={profiles}
          columns={[
            { title: t('template.sidebar.name'), dataIndex: 'name', width: '20%' },
            { title: t('template.sidebar.type'), dataIndex: 'type', width: '20%' },
            { title: t('template.sidebar.description'), dataIndex: 'description', width: '40%', render: (text) => text || '-' },
          ]}
        />
      </Tabs.TabPane>
      <Tabs.TabPane tab={t('template.sidebar.context')} key="context">
        <Space direction="vertical" style={{ width: '100%' }} size="small">
          <Card size="small" title={t('template.sidebar.agentContext')} style={{ marginBottom: '8px' }}>
            <Table
              size="small"
              pagination={false}
              dataSource={agentInfo.context.map((value) => ({
                key: value.name,
                name: value.name,
                type: value.type,
                description: value.description,
                default: JSON.stringify(value.default)
              }))}
              columns={commonColumns}
              style={{ overflow: 'auto' }}
            />
          </Card>

          {blockContexts.map(({ blockName, context }) => (
            <Card size="small" title={`${blockName} ${t('template.sidebar.context')}`} key={blockName} style={{ marginBottom: '8px' }}>
              <Table
                size="small"
                pagination={false}
                dataSource={context.map((value) => ({
                  key: value.name,
                  name: value.name,
                  type: value.type,
                  description: value.description,
                  default: JSON.stringify(value.default)
                }))}
                columns={commonColumns}
              />
            </Card>
          ))}
        </Space>
      </Tabs.TabPane>
      <Tabs.TabPane tab={t('template.sidebar.status')} key="status">
        <Table
          size="small"
          pagination={false}
          dataSource={agentInfo.status_attributes.map(attr => ({
            key: attr.name,
            ...attr,
            default: JSON.stringify(attr.default)
          }))}
          columns={[
            { title: t('template.sidebar.name'), dataIndex: 'name', width: '20%' },
            { title: t('template.sidebar.type'), dataIndex: 'type', width: '20%' },
            { title: t('template.sidebar.description'), dataIndex: 'description', width: '40%', render: (text) => text || '-' },
          ]}
        />
      </Tabs.TabPane>
    </Tabs>
  );
});

// ==================== 主组件 ====================
const TemplateEditor: React.FC = observer(() => {
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const navigate = useNavigate();
  const { id } = useParams();
  const agentTemplateStore = useContext(AgentTemplateStoreContext);
  const [selection, setSelectedBlocks] = useState<string[]>();
  const [blocksReady, setBlocksReady] = useState(false);

  const agentTypeOptions = [
    { value: 'citizen', label: t('template.agentTypes.citizen') },
    { value: 'supervisor', label: t('template.agentTypes.supervisor') },
  ];

  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    if (!id) return null;
    return agentTemplateStore.fetchTemplateById(id);
  }, [id, agentTemplateStore]);
  const { data: template, loading, failed, reload } = useAsyncResource(load, console.error, null);

  const originalBlocks = React.useMemo(() => Object.keys(template?.blocks || {}), [template]);
  const selectedBlocks = selection ?? originalBlocks;

  const handleSubmit = async (values: AgentTemplateFormValues) => {
    if (saving || !agentTemplateStore.agentParam || !blocksReady) return;
    const sameClass = template?.agent_class === values.agent_class && template?.agent_type === values.agent_type;
    // Keep parameters absent from the current server schema and distributions without form fields.
    const blocks = Object.fromEntries(selectedBlocks.map(name => [
      name, { ...template?.blocks?.[name], ...values.blocks?.[name]?.params },
    ]));
    const templateData: Partial<ApiAgentTemplate> = {
      name: values.name,
      description: values.description || '',
      agent_type: values.agent_type,
      agent_class: values.agent_class,
      memory_distributions: template?.agent_type === values.agent_type ? template?.memory_distributions || {} : {},
      agent_params: { ...(sameClass ? template?.agent_params : {}), ...values.agent_params },
      blocks,
    };
    setSaving(true);
    try {
      await agentTemplateStore.saveTemplate(templateData, id);
      message.success(t(id ? 'template.messages.updateSuccess' : 'template.messages.createSuccess'));
      navigate('/agent-templates');
    } catch (error) {
      console.error('Failed to save template', error);
      message.error(t(id ? 'template.messages.updateFailed' : 'template.messages.createFailed'));
    } finally {
      setSaving(false);
    }
  };

  if (failed) return <LoadError retry={reload} loading={loading} />;
  if (loading) return <Spin />;
  return (
    <div style={{ padding: '16px' }}>
      <Card
        title={<h1>{id ? t('template.editTitle') : t('template.createTitle')}</h1>}
        extra={
          <Space>
            <Button onClick={() => navigate('/agent-templates')}>{t('common.cancel')}</Button>
            <Button type="primary" loading={saving || agentTemplateStore.loadingParams}
              disabled={agentTemplateStore.loadFailed || !blocksReady} onClick={() => form.submit()}>
              {t('common.submit')}
            </Button>
          </Space>
        }
        styles={{
          body: {
            padding: '16px 0'
          }
        }}
      >
        {agentTemplateStore.loadFailed && <LoadError retry={() => agentTemplateStore.agentClass
          ? agentTemplateStore.setAgentClass(agentTemplateStore.agentClass)
          : agentTemplateStore.setAgentType(agentTemplateStore.agentType)} />}
        <Form form={form} layout="vertical" onFinish={handleSubmit} initialValues={{
          name: template?.name,
          description: template?.description,
          agent_type: template?.agent_type,
          agent_class: template?.agent_class,
          agent_params: template?.agent_params,
          blocks: Object.fromEntries(Object.entries(template?.blocks || {}).map(([name, params]) => [name, { params }])),
        }}>
          <Row gutter={0}>
            <Col span={24} style={{ padding: '0 16px', marginBottom: '16px' }}>
              <Card
                title={t('template.basicInfo')}
                variant="borderless"
                styles={{
                  body: {
                    padding: '8px 16px'
                  },
                  header: {
                    padding: '0 16px 4px'
                  }
                }}
              >
                <Row gutter={[12, 12]} align="middle">
                  <Col xs={24} lg={6}>
                    <Form.Item
                      name="name"
                      label={t('common.name')}
                      rules={[{ required: true }]}
                      style={{ marginBottom: 0 }}
                    >
                      <Input />
                    </Form.Item>
                  </Col>
                  <Col xs={24} lg={6}>
                    <Form.Item
                      name="agent_type"
                      label={t('template.agentType')}
                      rules={[{ required: true, message: t('template.pleaseSelectAgentType') }]}
                      style={{ marginBottom: 0 }}
                    >
                      <Select
                        value={agentTemplateStore.agentType}
                        placeholder={t('template.selectAgentType')}
                        style={{ width: '100%' }}
                        allowClear
                        onChange={async (value) => {
                          form.setFieldsValue({ agent_class: undefined, agent_params: undefined });
                          await agentTemplateStore.setAgentType(value);
                        }}
                        options={agentTypeOptions}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} lg={6}>
                    <Form.Item
                      name="agent_class"
                      label={t('template.agentClass')}
                      rules={[{ required: true, message: t('template.pleaseSelectAgentClass') }]}
                      style={{ marginBottom: 0 }}
                    >
                      <Select
                        value={agentTemplateStore.agentClass}
                        placeholder={agentTemplateStore.agentType ? t('template.selectAgentClass') : t('template.selectAgentTypeFirst')}
                        style={{ width: '100%' }}
                        allowClear
                        disabled={!agentTemplateStore.agentType || agentTemplateStore.loadingAgentClasses}
                        loading={agentTemplateStore.loadingAgentClasses}
                        onChange={async (value) => {
                          form.setFieldValue('agent_params', undefined);
                          await agentTemplateStore.setAgentClass(value);
                        }}
                        options={agentTemplateStore.agentClasses}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} lg={6}>
                    <Form.Item
                      name="description"
                      label={t('common.description')}
                      style={{ marginBottom: 0 }}
                    >
                      <Input placeholder={t('template.descriptionPlaceholder')} />
                    </Form.Item>
                  </Col>
                </Row>
              </Card>
            </Col>

            <Col xs={24} lg={18} style={{ borderRight: '1px solid #f0f0f0' }}>
              <div className="template-column">
                <AgentConfiguration />
                <BlockConfiguration 
                  onReadyChange={setBlocksReady}
                  onBlockContextChange={agentTemplateStore.setBlockContexts}
                  selectedBlocks={selectedBlocks}
                  onSelectedBlocksChange={setSelectedBlocks}
                />
              </div>
            </Col>

            <Col xs={24} lg={6}>
              <div className="template-column">
                <AgentInfoSidebar blockContexts={agentTemplateStore.blockContexts} />
              </div>
            </Col>
          </Row>
        </Form>
      </Card>
    </div>
  );
});

const TemplatePage = () => {
  const [store] = useState(() => new AgentTemplateStore());
  return <AgentTemplateStoreContext.Provider value={store}><TemplateEditor /></AgentTemplateStoreContext.Provider>;
};

export default function AgentTemplateForm() {
  const { id } = useParams();
  return <TemplatePage key={id} />;
}
