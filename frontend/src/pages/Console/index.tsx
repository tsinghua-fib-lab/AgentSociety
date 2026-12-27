import dayjs from 'dayjs';
import ExperimentStatus from '../../components/ExperimentStatus';
import { listColumns } from '../../components/listColumns';
import LoadError from '../../components/LoadError';
import { useEffect, useState, useRef } from "react";

import { Col, Row, message, Button, Space, Popconfirm, Modal, Dropdown, Select } from 'antd';
import { parseT } from "../../components/util";
import { Experiment } from "../../components/type";
import { type ActionType, type ProColumns, ProDescriptions, ProTable } from "@ant-design/pro-components";
import { EllipsisOutlined, ReloadOutlined, PlusOutlined, PlayCircleOutlined, ExperimentOutlined } from "@ant-design/icons";
import { fetchCustom, postDownloadCustom } from "../../components/fetch";
import { useTranslation } from "react-i18next";

// Legacy API responses can use either storage or SDK field names.
type ExperimentRow = Experiment & Partial<{
    num_day: number, cur_day: number, cur_t: number, input_tokens: number, output_tokens: number,
    created_at: string, updated_at: string,
}>;

function timestamp(value?: string) {
    if (!value || !dayjs(value).isValid()) return '—';
    return <time dateTime={value}>{dayjs(value).format('YYYY-MM-DD')}<small>{dayjs(value).format('HH:mm:ss')}</small></time>;
}

const Page = () => {
    const { t } = useTranslation();
    const [failed, setFailed] = useState(false);
    const [detail, setDetail] = useState<Experiment | null>(null);
    const [logVisible, setLogVisible] = useState(false);
    const [logContent, setLogContent] = useState('');
    const [logLoading, setLogLoading] = useState(false);
    const actionRef = useRef<ActionType | undefined>(undefined);
    const [currentExpId, setCurrentExpId] = useState<string>('');
    const [refreshInterval, setRefreshInterval] = useState<number>(0);
    const refreshTimerRef = useRef<NodeJS.Timeout | null>(null);

    // 清理定时器
    const clearRefreshTimer = () => {
        if (refreshTimerRef.current) {
            clearInterval(refreshTimerRef.current);
            refreshTimerRef.current = null;
        }
    };

    // 设置新的定时器
    const setupRefreshTimer = (interval: number, expId: string) => {
        clearRefreshTimer();
        if (interval > 0) {
            refreshTimerRef.current = setInterval(() => {
                fetchLog(expId);
            }, interval * 1000);
        }
    };

    // 组件卸载时清理定时器
    useEffect(() => {
        return () => clearRefreshTimer();
    }, []);

    const fetchLog = async (experimentId: string) => {
        // 不清空现有内容，只显示loading状态
        setLogLoading(true);
        const oldContent = logContent;  // 保存现有内容
        try {
            const res = await fetchCustom(`/api/run-experiments/${experimentId}/log`);
            if (res.ok) {
                const log = await res.text();
                // 控制台只保留尾部，避免超大日志拖垮渲染（传输仍可能是全量）
                const maxLines = 2000;
                const normalized = log.replace(/\\n/g, '\n');
                const lines = normalized.split('\n');
                setLogContent(
                    lines.length > maxLines
                        ? lines.slice(-maxLines).join('\n')
                        : normalized
                );
            } else {
                throw new Error(await res.text());
            }
        } catch (err) {
            message.error('Failed to fetch log: ' + err);
            clearRefreshTimer(); // 发生错误时停止刷新
            setLogContent(oldContent);  // 发生错误时恢复原有内容
        } finally {
            setLogLoading(false);
        }
    };

    const columns: ProColumns<ExperimentRow>[] = [
        {
            title: t('console.table.name'), dataIndex: 'name', width: 236,
            render: (_, row) => <div className="experiment-name">
                <strong>{row.name}</strong><small title={row.id}>{row.id}</small>
            </div>,
        },
        { title: t('console.table.id'), dataIndex: 'id', hideInTable: true },
        {
            title: t('console.table.status'),
            dataIndex: 'status',
            width: 132,
            valueType: 'select',
            valueEnum: Object.fromEntries([0, 1, 2, 3, 4].map(code => [code, t(`console.statusEnum.${code}`)])),
            render: (_, row) => <ExperimentStatus status={row.status} />,
        },
        {
            title: t('console.table.simulationTime'), dataIndex: 'cur_t', width: 144, search: false,
            render: (_, row) => <span>
                {t('replay.day', { day: row.cur_day ?? row.curDay ?? '—' })} / {row.num_day ?? row.numDay ?? '—'}
                <small>{(row.cur_t ?? row.curT) != null ? parseT(row.cur_t ?? row.curT) : '—'}</small>
            </span>,
        },
        {
            title: t('console.table.inputTokens'), dataIndex: 'input_tokens', width: 120, search: false, align: 'right',
            render: (_, row) => (row.input_tokens ?? row.inputTokens)?.toLocaleString() ?? '—',
        },
        {
            title: t('console.table.outputTokens'), dataIndex: 'output_tokens', width: 128, search: false, align: 'right',
            render: (_, row) => (row.output_tokens ?? row.outputTokens)?.toLocaleString() ?? '—',
        },
        {
            title: t('console.table.createdAt'), dataIndex: 'created_at', width: 124, search: false,
            render: (_, row) => timestamp(row.created_at ?? row.createdAt),
        },
        {
            title: t('console.table.updatedAt'), dataIndex: 'updated_at', width: 124, search: false,
            render: (_, row) => timestamp(row.updated_at ?? row.updatedAt),
        },
        {
            title: t('console.table.action'),
            fixed: 'right',
            width: 238,
            search: false,
            render: (_, record) => {

                return <Space wrap>
                    <Button
                        className="replay-link"
                        icon={<PlayCircleOutlined />}
                        aria-label={t('console.buttons.goto')}
                        href={`/exp/${encodeURIComponent(record.id)}`}
                        disabled={record.status === 0}
                    >{t('console.buttons.goto')}</Button>
                    {record.status === 1 && (
                        <Popconfirm
                            title={t('console.confirmations.stopExperiment')}
                            onConfirm={async () => {
                                try {
                                    const res = await fetchCustom(`/api/run-experiments/${record.id}`, {
                                        method: 'DELETE',
                                    });
                                    if (res.ok) {
                                        message.success(t('console.messages.stopSuccess'));
                                        actionRef.current?.reload();
                                    } else {
                                        const errMessage = await res.text();
                                        throw new Error(errMessage);
                                    }
                                } catch (err) {
                                    message.error(t('console.messages.stopFailed') + err);
                                }
                            }}
                        >
                            <Button type="text" danger>{t('console.buttons.stop')}</Button>
                        </Popconfirm>
                    )}
                    <Dropdown trigger={['click', 'contextMenu']}
                        menu={{
                            items: [
                                {
                                    key: 'detail',
                                    label: t('console.buttons.detail'),
                                    onClick: () => setDetail(record)
                                },
                                {
                                    key: 'log',
                                    label: t('console.buttons.viewLog'),
                                    onClick: () => {
                                        setLogVisible(true);
                                        setCurrentExpId(record.id);
                                        fetchLog(record.id);
                                    }
                                },
                                {
                                    key: 'exportArtifacts',
                                    label: t('console.buttons.exportArtifacts'),
                                    onClick: () => {
                                        postDownloadCustom(`/api/experiments/${record.id}/artifacts`)
                                    }
                                },
                                {
                                    key: 'export',
                                    label: t('console.buttons.export'),
                                    onClick: () => {
                                        postDownloadCustom(`/api/experiments/${record.id}/export`)
                                    }
                                },
                                {
                                    key: 'delete',
                                    label: (
                                        <Popconfirm
                                            title={t('console.confirmations.deleteExperiment')}
                                            onConfirm={async () => {
                                                try {
                                                    const res = await fetchCustom(`/api/experiments/${record.id}`, {
                                                        method: 'DELETE',
                                                    })
                                                    if (res.ok) {
                                                        message.success(t('console.messages.deleteSuccess'));
                                                        actionRef.current?.reload();
                                                    } else {
                                                        const errMessage = await res.text();
                                                        throw new Error(errMessage);
                                                    }
                                                } catch (err) {
                                                    message.error(t('console.messages.deleteFailed') + err);
                                                }
                                            }}
                                        >
                                            <span style={{ color: '#ff4d4f' }}>{t('console.buttons.delete')}</span>
                                        </Popconfirm>
                                    )
                                }
                            ]
                        }}
                    >
                        <Button type="text" aria-label={t('common.actions') + ' · ' + record.name} icon={<EllipsisOutlined />} />
                    </Dropdown>
                </Space>
            },
        },
    ];

    return (
        <>
            <Row className="page-row experiments-page">
                <Col span={24}>
                    <div className="experiment-heading">
                        <h1><ExperimentOutlined /> {t('menu.experiments')}</h1>
                        <Button type="primary" icon={<PlusOutlined />} href="/create-experiment">
                            {t('console.buttons.createExperiment')}
                        </Button>
                    </div>
                    {failed && <LoadError retry={() => actionRef.current?.reload()} />}
                    <ProTable<ExperimentRow, { name?: string; id?: string; status?: string }>
                        actionRef={actionRef}
                        className="resource-table"
                        columns={listColumns(columns)}
                        scroll={{ x: 1246 }}
                        headerTitle={t('console.table.records')}
                        request={async (params) => {
                            try {
                                const res = await fetchCustom('/api/experiments')
                                if (!res.ok) throw new Error(String(res.status));
                                let { data } = await res.json();
                                if (!Array.isArray(data)) throw new Error('Invalid experiment list');
                                setFailed(false);
                                if (params.name !== undefined && params.name !== '') {
                                    data = data.filter((d: Experiment) => d.name.includes(params.name))
                                }
                                if (params.id !== undefined && params.id !== '') {
                                    data = data.filter((d: Experiment) => d.id === params.id)
                                }
                                if (params.status !== undefined && params.status !== '') {
                                    data = data.filter((d: Experiment) => d.status === Number(params.status))
                                }
                                return { data, success: true };
                            } catch (err) {
                                setFailed(true);
                                console.error('Failed to fetch experiments:', err)
                                return { data: [], success: false }
                            }
                        }}
                        rowKey="id"
                        columnEmptyText="-"
                        search={{ labelWidth: 'auto' }}
                    />
                </Col>
            </Row>
            <Modal
                title={t('console.modals.experimentDetail')}
                width="60vw"
                open={detail !== null}
                onCancel={() => setDetail(null)}
                footer={null}
            >
                <ProDescriptions<Experiment>
                    column={2}
                    title={detail?.name}
                    request={async () => {
                        return {
                            success: true,
                            data: detail,
                        };
                    }}
                    columns={[
                        { title: t('console.table.id'), dataIndex: 'id' },
                        { title: t('console.table.name'), dataIndex: 'name' },
                        { title: t('console.table.createdAt'), dataIndex: 'created_at', valueType: 'dateTime' },
                        { title: t('console.table.updatedAt'), dataIndex: 'updated_at', valueType: 'dateTime' },
                        { title: t('console.table.numDay'), dataIndex: 'num_day' },
                        { title: t('console.table.status'), dataIndex: 'status', render: (status: number) => t(`console.statusEnum.${status}`) },
                        { title: t('console.table.currentDay'), dataIndex: 'cur_day' },
                        { title: t('console.table.currentTime'), dataIndex: 'cur_t', render: (t: number) => parseT(t) },
                        { title: t('console.table.config'), dataIndex: 'config', span: 2, valueType: 'jsonCode' },
                        { title: t('console.table.error'), dataIndex: 'error', span: 2, valueType: 'code' },
                    ]}
                />
            </Modal>
            <Modal
                title={t('console.modals.experimentLog')}
                width="80vw"
                open={logVisible}
                onCancel={() => {
                    setLogVisible(false);
                    setLogContent('');
                    setRefreshInterval(0);
                    clearRefreshTimer();
                }}
                footer={null}
            >
                <div style={{ marginBottom: '16px', display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <Button
                        icon={<ReloadOutlined />}
                        onClick={() => fetchLog(currentExpId)}
                        loading={logLoading}
                    >
                        {t('console.modals.refresh')}
                    </Button>
                    <Select
                        value={refreshInterval}
                        onChange={(value) => {
                            setRefreshInterval(value);
                            setupRefreshTimer(value, currentExpId);
                        }}
                        style={{ width: 200 }}
                        options={[
                            { value: 0, label: t('console.modals.manualRefresh') },
                            { value: 1, label: t('console.modals.refreshIntervals.oneSecond') },
                            { value: 5, label: t('console.modals.refreshIntervals.fiveSeconds') },
                            { value: 10, label: t('console.modals.refreshIntervals.tenSeconds') },
                            { value: 30, label: t('console.modals.refreshIntervals.thirtySeconds') },
                        ]}
                    />
                    {logLoading && <span style={{ color: '#1890ff' }}>{t('console.modals.refreshing')}</span>}
                </div>
                <pre style={{
                    maxHeight: '70vh',
                    overflow: 'auto',
                    padding: '12px',
                    backgroundColor: '#f5f5f5',
                    borderRadius: '4px'
                }}>
                    {logContent}
                </pre>
            </Modal>
        </>
    );
}

export default Page;
