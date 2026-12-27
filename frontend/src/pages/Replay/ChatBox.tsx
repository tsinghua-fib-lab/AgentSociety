import { Avatar, Button, Flex, GetProp, message, Modal, Spin, Row, Select, Tabs } from 'antd';
import { AndroidOutlined, ArrowUpOutlined, CommentOutlined, ProfileOutlined, SmileOutlined, UpOutlined, UserOutlined, LineChartOutlined } from '@ant-design/icons';
import { AgentDialog } from './components/type';
import { Bubble, Sender } from '@ant-design/x';
import { parseT } from '../../components/util';
import { useState, Suspense } from 'react';
import { observer } from 'mobx-react-lite';
import { useReplayStore } from './store';
import SurveyPreview from '../../components/SurveyPreview';
import { fetchCustom } from '../../components/fetch';
import { useTranslation } from 'react-i18next';
import Plot from '../../components/MetricPlot';

const roles: GetProp<typeof Bubble.List, 'role'> = {
    self: {
        placement: 'start',
        avatar: <Avatar icon={<UserOutlined />} style={{ background: '#fde3cf' }} />,
        style: {
            maxWidth: 600,
        },
    },
    otherAgent: {
        placement: 'end',
        avatar: <Avatar icon={<UserOutlined />} style={{ background: '#cce3cf' }} />,
        style: {
            maxWidth: 600,
        },
    },
    user: {
        placement: 'end',
        avatar: <Avatar icon={<UserOutlined />} style={{ background: '#87d068' }} />,
    },
};

export const RightPanel = observer(() => {
    const store = useReplayStore();
    const { t } = useTranslation();

    const agent = store.clickedAgent;
    const agentDialogs = store.clickedAgentDialogs;
    const agentSurveys = store.clickedAgentSurveys;

    const [sending, setSending] = useState(false);
    const [content, setContent] = useState<string>('');
    const [previewSurvey, setPreviewSurvey] = useState<Record<string, unknown>>();

    // 生成Select选项
    const selectOptions = Array.from(store.id2surveys.values()).map(item => ({
        value: item.id,
        label: item.name,
    }));

    // 状态管理
    const [selectedSurveyID, setSelectedSurveyID] = useState<string | undefined>(undefined);

    // 处理选择变化
    const handleSelectChange = (value: string) => {
        setSelectedSurveyID(value);
    };

    // 提交操作
    const [sendingSurvey, setSendingSurvey] = useState(false);
    const handleSelectSubmit = async () => {
        const time = store.interactionTime;
        if (!agent || !time || !selectedSurveyID || sendingSurvey) return;
        setSendingSurvey(true);
        try {
            const res = await fetchCustom(`/api/experiments/${store.expID}/agents/${agent.id}/survey`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    survey_id: selectedSurveyID,
                    day: time.day,
                    t: time.t,
                }),
            });
            if (!res.ok) throw new Error(String(res.status));
            void store.refreshHistory(agent.id, 'survey');
            message.success(t('replay.chatbox.survey.surveySent'));
            setSelectedSurveyID(current => current === selectedSurveyID ? undefined : current);
        } catch {
            message.error(t('replay.chatbox.survey.sendFailed'));
        } finally {
            setSendingSurvey(false);
        }
    };

    const getRoleByChatMessage = (m: AgentDialog) => {
        if (m.type === 0) {
            return { role: "self", name: agent?.name };
        }
        if (m.type === 1) {
            if (m.speaker === "" || m.speaker === agent?.id.toString()) {
                return { role: "self", name: agent?.name };
            } else {
                const otherId = parseInt(m.speaker);
                const otherAgent = store.agents.get(otherId);
                if (otherAgent === undefined) {
                    return { role: "otherAgent", name: t('replay.infoPanel.unknown') };
                }
                return { role: "otherAgent", name: otherAgent.name };
            }
        }
        if (m.type === 2) {
            if (m.speaker === "") {
                return { role: "self", name: agent?.name };
            } else {
                return { role: "user", name: t('replay.chatbox.tabs.user') };
            }
        }
    };

    const renderDialogs = (type: number) => (<>
        <Bubble.List
            role={roles}
            className={type === 2 ? 'bubble-input' : 'bubble-no-input'}
            items={agentDialogs.filter(m => m.type === type).map((m, i) => {
                // try to parse content as JSON
                let content = m.content;
                try {
                    const contentJson = JSON.parse(m.content);
                    if (contentJson.content !== undefined) {
                        content = contentJson.content;
                    }
                } catch {
                    // content is plain text, not JSON
                }
                const { role, name } = getRoleByChatMessage(m);

                return {
                    key: `${m.id}-${i}`,
                    loading: false,
                    role: role,
                    content: content,
                    header: <div>
                        {name} ({t('replay.day', { day: m.day })} {parseT(m.t)})
                    </div>
                }
            })}
        />
        {type === 2 && <>
            <Sender
                value={content}
                loading={sending}
                onChange={setContent}
                disabled={!store.interactionTime}
                onSubmit={async (content: string) => {
                    const time = store.interactionTime;
                    if (!agent || !time || sending || !content.trim()) return;
                    setSending(true);
                    try {
                        const res = await fetchCustom(`/api/experiments/${store.expID}/agents/${agent.id}/dialog`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ content, day: time.day, t: time.t }),
                        });
                        if (!res.ok) throw new Error(String(res.status));
                        void store.refreshHistory(agent.id, 'dialog');
                        message.success(t('replay.chatbox.dialog.sendSuccess'));
                        setContent(draft => draft === content ? '' : draft);
                    } catch {
                        message.error(t('replay.chatbox.dialog.sendFailed'));
                    } finally {
                        setSending(false);
                    }
                }}
            /></>
        }
    </>);

    // 将一个Survey中的提问转换为User，回答转换为Agent
    const renderSurveys = () => (<>
        <Bubble.List
            role={roles}
            className='bubble-input'
            items={agentSurveys.map((s, i) => {
                const survey = store.id2surveys.get(s.survey_id);
                if (survey === undefined) {
                    const results = [{
                        key: `${s.id}-${i}`,
                        loading: false,
                        role: "user",
                        content: t('replay.chatbox.survey.deleted', { id: s.survey_id }),
                        header: <div>{t('replay.chatbox.tabs.survey')} · {t('replay.day', { day: s.day })} {parseT(s.t)}</div>
                    }]
                    if (s.result) {
                        results.push({
                            key: `${s.id}-${i}-1`,
                            loading: false,
                            role: "agent",
                            content: JSON.stringify(s.result),
                            header: <div>{agent?.name} · {t('replay.day', { day: s.day })} {parseT(s.t)}</div>
                        })
                    }
                    return results;
                } else {
                    const results = [{
                        key: `${s.id}-${i}`,
                        loading: false,
                        role: "user",
                        content: <div>{t('replay.chatbox.survey.surveyName')}: {survey.name} <Button
                            type='link'
                            onClick={() => setPreviewSurvey(survey.data)}
                        >
                            {t('replay.chatbox.survey.preview')}
                        </Button></div>,
                        header: <div>{t('replay.chatbox.tabs.survey')} · {t('replay.day', { day: s.day })} {parseT(s.t)}</div>
                    }]
                    if (s.result) {
                        results.push({
                            key: `${s.id}-${i}-1`,
                            loading: false,
                            role: "agent",
                            content: <div>{Object.entries(s.result).map(([k, v]) => (
                                <div key={k}>{k}: {JSON.stringify(v)}</div>
                            ))}</div>,
                            header: <div>{agent?.name} · {t('replay.day', { day: s.day })} {parseT(s.t)}</div>
                        })
                    }
                    return results;
                }
            }).flat()}
        />
        <Row align='middle' justify='center'>
            <Select
                style={{ width: 'calc(100% - 64px)' }}
                size="large"
                showSearch
                placement='topLeft'
                suffixIcon={<UpOutlined />}
                aria-label={t('replay.chatbox.survey.surveyName')}
                value={selectedSurveyID}
                onChange={handleSelectChange}
                filterOption={(input, option) =>
                (option?.label?.toLowerCase()?.includes(input.toLowerCase()) ||
                    option?.value?.toLowerCase()?.includes(input.toLowerCase()))
                }
                options={selectOptions}
                optionRender={(o) => <span>{o.label} ({o.value})</span>}
            />
            <Button
                size='large'
                shape='circle'
                type="primary"
                aria-label={t('replay.chatbox.survey.send')}
                loading={sendingSurvey}
                onClick={handleSelectSubmit}
                icon={<ArrowUpOutlined />}
                disabled={selectedSurveyID === undefined || !store.interactionTime}
            />
        </Row>
    </>);

    const renderMetrics = () => {
        const step = t('replay.chatbox.metrics.step');
        const value = t('replay.chatbox.metrics.value');
        if (!store.metrics.size) return <p>{t('replay.chatbox.metrics.noMetrics')}</p>;

        return (
            <div className="metric-list">
                {Array.from(store.metrics.entries()).map(([key, points]) => {
                    const sorted = points.slice().sort((a, b) => a.step - b.step);
                    const latest = sorted[sorted.length - 1];
                    const range = sorted.reduce(([low, high], point) =>
                        [Math.min(low, point.value), Math.max(high, point.value)], [Infinity, -Infinity]);
                    return (
                        <figure key={key}>
                            <figcaption>
                                <strong>{key}</strong>
                                {latest && <span>{step} {latest.step}</span>}
                            </figcaption>
                            {latest && <dl className="metric-summary">
                                <div><dt>{t('replay.chatbox.metrics.latest')}</dt><dd>{latest.value}</dd></div>
                                <div><dt>{t('replay.chatbox.metrics.minimum')}</dt><dd>{range[0]}</dd></div>
                                <div><dt>{t('replay.chatbox.metrics.maximum')}</dt><dd>{range[1]}</dd></div>
                            </dl>}
                            <Suspense fallback={<Spin />}>
                                <Plot
                                    data={[{
                                        x: sorted.map(point => point.step),
                                        y: sorted.map(point => point.value),
                                        type: 'scatter',
                                        mode: 'lines+markers',
                                        name: key,
                                        line: { width: 2.5, color: '#1754ac' },
                                        marker: { size: 7, color: '#1754ac', line: { color: 'white', width: 1.5 } },
                                        hovertemplate: step + ' %{x}<br>' + value + ' %{y}<extra></extra>',
                                    }]}
                                    layout={{
                                        autosize: true,
                                        height: 224,
                                        font: { color: '#526883', size: 12 },
                                        margin: { l: 48, r: 14, t: 14, b: 46 },
                                        xaxis: { title: { text: step, standoff: 8 }, automargin: true, nticks: 6, showgrid: false, zeroline: false },
                                        yaxis: { title: { text: value, standoff: 8 }, automargin: true, gridcolor: '#dfe8f4', zerolinecolor: '#bdccdf' },
                                    }}
                                    config={{ responsive: true, displayModeBar: false }}
                                    style={{ width: '100%' }}
                                    useResizeHandler
                                />
                            </Suspense>
                            <details>
                                <summary>{t('replay.chatbox.metrics.data')}</summary>
                                <table aria-label={key}>
                                    <thead><tr><th>{step}</th><th>{value}</th></tr></thead>
                                    <tbody>{sorted.map((point, i) => (
                                        <tr key={i}><td>{point.step}</td><td>{point.value}</td></tr>
                                    ))}</tbody>
                                </table>
                            </details>
                        </figure>
                    );
                })}
            </div>
        );
    };

    const rootClass = "right-inner";

    return (<>
        <Flex vertical className={rootClass}>
            <Tabs centered defaultActiveKey="0" animated={{ inkBar: true, tabPane: true }} className='tabs w-full'>
                {agent !== undefined && <>
                    <Tabs.TabPane tab={t('replay.chatbox.tabs.reflection')} icon={<SmileOutlined />} key="0">
                        {renderDialogs(0)}
                    </Tabs.TabPane>
                    <Tabs.TabPane tab={t('replay.chatbox.tabs.agent')} icon={<AndroidOutlined />} key="1">
                        {renderDialogs(1)}
                    </Tabs.TabPane>
                    <Tabs.TabPane tab={t('replay.chatbox.tabs.user')} icon={<CommentOutlined />} key="2">
                        {renderDialogs(2)}
                    </Tabs.TabPane>
                    <Tabs.TabPane tab={t('replay.chatbox.tabs.survey')} icon={<ProfileOutlined />} key="3">
                        {renderSurveys()}
                    </Tabs.TabPane>
                </>}
                <Tabs.TabPane tab={t('replay.chatbox.tabs.metrics')} icon={<LineChartOutlined />} key="4">
                    {renderMetrics()}
                </Tabs.TabPane>
            </Tabs>
        </Flex>
        <Modal
            width='50vw'
            title={t('replay.chatbox.survey.preview')}
            open={!!previewSurvey}
            onCancel={() => setPreviewSurvey(undefined)}
            footer={null}
        >
            <div style={{ overflow: 'auto', height: '70vh', width: '100%' }}>
                {previewSurvey && <Suspense fallback={<Spin />}><SurveyPreview value={previewSurvey} /></Suspense>}
            </div>
        </Modal>
    </>);
});