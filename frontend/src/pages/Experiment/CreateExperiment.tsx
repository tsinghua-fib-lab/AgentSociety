import LoadError from '../../components/LoadError';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { loadList } from '../../hooks/useResourceList';
import React, { useState, useEffect } from 'react';
import { Alert, Card, Button, Select, Space, Typography, Divider, message, Row, Col, Spin, Form, Input } from 'antd';
import { useNavigate } from 'react-router';
import { ApiOutlined, TeamOutlined, GlobalOutlined, NodeIndexOutlined } from '@ant-design/icons';
import { fetchCustom } from '../../components/fetch';
import { useTranslation } from 'react-i18next';
import { ConfigWrapper, LLMConfig, MapConfig, AgentsConfig, ExpConfig } from '../../types/config';

const { Text } = Typography;
const { Option } = Select;

async function loadConfigurations() {
    return Promise.all([
        loadList<ConfigWrapper<LLMConfig[]>>('/api/llm-configs'),
        loadList<ConfigWrapper<AgentsConfig>>('/api/agent-configs'),
        loadList<ConfigWrapper<ExpConfig>>('/api/workflow-configs'),
        loadList<ConfigWrapper<MapConfig>>('/api/map-configs'),
    ]);
}

const CreateExperiment: React.FC = () => {
    const { t } = useTranslation();
    const { data, loading: fetching, failed, reload } = useAsyncResource(
        loadConfigurations, console.error, [[], [], [], []],
    );
    const [llms, agents, workflows, maps] = data;
    const [loading, setLoading] = useState(false);
    const missing = [
        !llms.length && t('experiment.llmTitle'),
        !agents.length && t('experiment.agentTitle'),
        !workflows.length && t('experiment.workflowTitle'),
        !maps.length && t('experiment.mapTitle'),
    ].filter(Boolean);

    const [experimentRunning, setExperimentRunning] = useState(false);
    const [, setExperimentId] = useState<string | null>(null);
    const [statusCheckInterval, setStatusCheckInterval] = useState<NodeJS.Timeout | null>(null);
    const [experimentStatus, setExperimentStatus] = useState<string | null>(null);
    const navigate = useNavigate();
    const [form] = Form.useForm();

    // Clean up interval timer
    useEffect(() => {
        return () => {
            if (statusCheckInterval) {
                clearInterval(statusCheckInterval);
            }
        };
    }, [statusCheckInterval]);

    // Render option content with name and description
    const renderOptionContent = (item: ConfigWrapper<unknown>) => (
        <div>
            <div>{item.name}</div>
            {item.description && <Text type="secondary">{item.description}</Text>}
        </div>
    );

    // Handle form submission to start experiment
    const handleSubmit = async (values: {
        experimentName: string, llm: string, agent: string, map: string, workflow: string,
    }) => {
        setLoading(true);
        try {
            // Build configuration from selected components
            const llm = llms.find(llm => llm.id === values.llm);
            if (!llm) {
                throw new Error('LLM not found');
            }
            const map = maps.find(map => map.id === values.map);
            if (!map) {
                throw new Error('Map not found');
            }
            const agent = agents.find(agent => agent.id === values.agent);
            if (!agent) {
                throw new Error('Agent not found');
            }
            const workflow = workflows.find(workflow => workflow.id === values.workflow);
            if (!workflow) {
                throw new Error('Workflow not found');
            }
            const config = {
                exp_name: values.experimentName,
                llm: {
                    tenant_id: llm.tenant_id,
                    id: llm.id,
                },
                map: {
                    tenant_id: map.tenant_id,
                    id: map.id,
                },
                agents: {
                    tenant_id: agent.tenant_id,
                    id: agent.id,
                },
                workflow: {
                    tenant_id: workflow.tenant_id,
                    id: workflow.id,
                },
            };

            // Send request to start experiment
            const response = await fetchCustom('/api/run-experiments', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(config),
            });

            if (!response.ok) {
                throw new Error(await response.text());
            }

            const data = await response.json();
            const newExperimentId = data.data.id;

            setExperimentId(newExperimentId);
            setExperimentRunning(true);
            message.success(t('experiment.messages.startSuccess', { id: newExperimentId }));

            // Start polling for pod status
            const interval = setInterval(async () => {
                try {
                    const statusResponse = await fetchCustom(`/api/run-experiments/${newExperimentId}/status`);
                    if (!statusResponse.ok) {
                        throw new Error('Failed to fetch experiment status');
                    }
                    const statusData = await statusResponse.json();
                    const status = statusData.data;
                    if (status !== 'Running') {
                        setExperimentStatus(status);
                    }

                    if (status === 'Running') {
                        try {
                            // Pod is running, now check experiment initialization
                            const experimentResponse = await fetchCustom(`/api/experiments/${newExperimentId}`);
                            
                            if (experimentResponse.status === 404) {
                                // 404 is expected during initialization, continue waiting
                                setExperimentStatus('Initializing');
                                return;
                            }
                            
                            if (!experimentResponse.ok) {
                                throw new Error('Failed to fetch experiment details');
                            }

                            const experimentData = await experimentResponse.json();
                            const experiment = experimentData.data;

                            // Check if experiment is fully initialized
                            if (experiment.status !== 0) {
                                clearInterval(interval);
                                message.success(t('experiment.messages.initSuccess'));
                                navigate('/console');
                            } else {
                                setExperimentStatus('Initializing');
                            }
                        } catch (error) {
                            if (error.response?.status === 404) {
                                // 404 error is expected during initialization, continue waiting
                                setExperimentStatus('Initializing');
                                return;
                            }
                            throw error;
                        }
                    } else if (status === 'Failed' || status === 'Error') {
                        clearInterval(interval);
                        message.error(t('experiment.messages.startFailed', { error: status }));
                        setExperimentRunning(false);
                    }
                } catch (error) {
                    // Only handle non-404 errors as failures
                    if (error.response?.status !== 404) {
                        console.error('Error checking experiment status:', error);
                        message.error(t('experiment.messages.statusCheckFailed'));
                        clearInterval(interval);
                        setExperimentRunning(false);
                    }
                }
            }, 2000);

            setStatusCheckInterval(interval);
        } catch (error) {
            message.error(t('experiment.messages.startFailed', { error: error.message }), 3);
            console.error(error);
            setExperimentRunning(false);
        } finally {
            setLoading(false);
        }
    };

    return (
        <Form
            className="page-row"
            form={form}
            layout="vertical"
            onFinish={handleSubmit}
            initialValues={{
                experimentName: '',
            }}
        >
            <Card title={<h1>{t('experiment.createTitle')}</h1>} extra={
                <Button
                    type="primary"
                    htmlType="submit"
                    loading={loading}
                    disabled={experimentRunning || fetching || failed || !!missing.length}
                >
                    {t('experiment.startButton')}
                </Button>
            }>
                {failed && <LoadError retry={reload} loading={fetching} />}
                {!failed && !fetching && missing.length > 0 &&
                    <Alert type="info" showIcon message={t('experiment.missing', { items: missing.join(', ') })} />}
                <Form.Item
                    name="experimentName"
                    label={t('experiment.nameLabel')}
                    rules={[{ required: true, message: t('experiment.nameRequired') }]}
                >
                    <Input
                        placeholder={t('experiment.namePlaceholder')}
                        disabled={experimentRunning}
                    />
                </Form.Item>

                <Divider titlePlacement="left">{t('experiment.componentsTitle')}</Divider>

                {fetching ? <Spin /> : <Row gutter={[16, 16]}>
                    <Col xs={24} md={12}>
                        <Card
                            title={<Space><ApiOutlined /> {t('experiment.llmTitle')}</Space>}
                            extra={<Button type="link" href="/llms">{t('experiment.createNew')}</Button>}
                        >
                            <Space direction="vertical" style={{ width: '100%' }}>
                                <Form.Item
                                    label={t('experiment.selectLLM')}
                                    name="llm"
                                    rules={[{ required: true, message: t('experiment.llmRequired') }]}
                                    initialValue={llms[0]?.id}
                                >
                                    <Select
                                        placeholder={t('experiment.selectLLMPlaceholder')}
                                        style={{ width: '100%' }}
                                        loading={loading}
                                        optionLabelProp="label"
                                        disabled={experimentRunning}
                                    >
                                        {llms.map(llm => (
                                            <Option key={llm.id} value={llm.id} label={llm.name}>
                                                {renderOptionContent(llm)}
                                            </Option>
                                        ))}
                                    </Select>
                                </Form.Item>
                            </Space>
                        </Card>
                    </Col>

                    <Col xs={24} md={12}>
                        <Card
                            title={<Space><GlobalOutlined /> {t('experiment.mapTitle')}</Space>}
                            extra={<Button type="link" href="/maps">{t('experiment.createNew')}</Button>}
                        >
                            <Space direction="vertical" style={{ width: '100%' }}>
                                <Form.Item
                                    label={t('experiment.selectMap')}
                                    name="map"
                                    rules={[{ required: true, message: t('experiment.mapRequired') }]}
                                    initialValue={maps[0]?.id}
                                >
                                    <Select
                                        placeholder={t('experiment.selectMapPlaceholder')}
                                        style={{ width: '100%' }}
                                        loading={loading}
                                        optionLabelProp="label"
                                        disabled={experimentRunning}
                                    >
                                        {maps.map(map => (
                                            <Option key={map.id} value={map.id} label={map.name}>
                                                {renderOptionContent(map)}
                                            </Option>
                                        ))}
                                    </Select>
                                </Form.Item>
                            </Space>
                        </Card>
                    </Col>

                    <Col xs={24} md={12}>
                        <Card
                            title={<Space><TeamOutlined /> {t('experiment.agentTitle')}</Space>}
                            extra={<Button type="link" href="/agents">{t('experiment.createNew')}</Button>}
                        >
                            <Space direction="vertical" style={{ width: '100%' }}>
                                <Form.Item
                                    label={t('experiment.selectAgent')}
                                    name="agent"
                                    rules={[{ required: true, message: t('experiment.agentRequired') }]}
                                    initialValue={agents[0]?.id}
                                >
                                    <Select
                                        placeholder={t('experiment.selectAgentPlaceholder')}
                                        style={{ width: '100%' }}
                                        loading={loading}
                                        optionLabelProp="label"
                                        disabled={experimentRunning}
                                    >
                                        {agents.map(agent => (
                                            <Option key={agent.id} value={agent.id} label={agent.name}>
                                                {renderOptionContent(agent)}
                                            </Option>
                                        ))}
                                    </Select>
                                </Form.Item>
                            </Space>
                        </Card>
                    </Col>

                    <Col xs={24} md={12}>
                        <Card
                            title={<Space><NodeIndexOutlined /> {t('experiment.workflowTitle')}</Space>}
                            extra={<Button type="link" href="/workflows">{t('experiment.createNew')}</Button>}
                        >
                            <Space direction="vertical" style={{ width: '100%' }}>
                                <Form.Item
                                    label={t('experiment.selectWorkflow')}
                                    name="workflow"
                                    rules={[{ required: true, message: t('experiment.workflowRequired') }]}
                                    initialValue={workflows[0]?.id}
                                >
                                    <Select
                                        placeholder={t('experiment.selectWorkflowPlaceholder')}
                                        style={{ width: '100%' }}
                                        loading={loading}
                                        optionLabelProp="label"
                                        disabled={experimentRunning}
                                    >
                                        {workflows.map(workflow => (
                                            <Option key={workflow.id} value={workflow.id} label={workflow.name}>
                                                {renderOptionContent(workflow)}
                                            </Option>
                                        ))}
                                    </Select>
                                </Form.Item>
                            </Space>
                        </Card>
                    </Col>
                </Row>}

                <Divider />

                {experimentRunning && (
                    <div style={{ textAlign: 'center', marginTop: 16 }}>
                        <Spin size="large" />
                        <div style={{ marginTop: 16 }}>
                            <Text>
                                {t('experiment.statusLabel')}: {' '}
                                <Text strong type={
                                    experimentStatus === 'Running' ? 'warning' :
                                    experimentStatus?.includes('Initializing') ? 'warning' :
                                    experimentStatus === 'Failed' || experimentStatus === 'Error' ? 'danger' :
                                    'warning'
                                }>
                                    {experimentStatus === 'Running' ? t('experiment.statusStarting') :
                                     experimentStatus === 'Failed' ? t('experiment.statusFailed') :
                                     experimentStatus === 'Error' ? t('experiment.statusError') :
                                     experimentStatus || t('experiment.statusPreparing')}
                                </Text>
                            </Text>
                        </div>
                        <div style={{ marginTop: 8 }}>
                            <Text type="secondary">
                                {experimentStatus === 'Running' ? t('experiment.statusStartingDesc') :
                                 experimentStatus?.includes('Initializing') ? t('experiment.statusInitializingDesc') :
                                 experimentStatus === 'Failed' || experimentStatus === 'Error' ? t('experiment.statusFailedDesc') :
                                 t('experiment.statusPreparingDesc')}
                            </Text>
                        </div>
                    </div>
                )}
            </Card>
        </Form>
    );
};

export default CreateExperiment;
