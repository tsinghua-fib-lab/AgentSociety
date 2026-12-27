import { useEffect, useEffectEvent, useState } from 'react';
import { message } from 'antd';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { fetchCustom } from '../../components/fetch';

const POLL_DELAY_MS = 2_000;
const STARTUP_WAIT_MS = 5 * 60_000;

async function readStartup(id: string, signal: AbortSignal) {
    const response = await fetchCustom(`/api/run-experiments/${id}/status`, { signal });
    if (!response.ok) return 'unavailable';
    const { data: phase } = await response.json();
    if (phase === 'Failed' || phase === 'Error') return 'failed';
    const ended = phase === 'Terminated' || phase === 'Succeeded';
    if (!ended && phase !== 'Running') return 'preparing';

    // The process can start before its experiment record is visible.
    const details = await fetchCustom(`/api/experiments/${id}`, { signal });
    if (details.status === 404) return ended ? 'unavailable' : 'initializing';
    if (!details.ok) return 'unavailable';
    const { data } = await details.json();
    switch (data?.status) {
        case 0: return ended ? 'unavailable' : 'initializing';
        case 1: return ended ? 'unavailable' : 'ready';
        case 2: return 'ready';
        case 3: return 'failed';
        case 4: return 'stopped';
        default: return 'unavailable';
    }
}

/** 仅等待启动结果，离开页面或超时都会停止查询，不会停止实验。 */
export function useExperimentStartup() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [id, setId] = useState<string | null>(null);
    const [initializing, setInitializing] = useState(false);

    const finish = useEffectEvent((result: 'ready' | 'failed' | 'stopped' | 'timeout' | 'unavailable') => {
        setId(null);
        setInitializing(false);
        if (result === 'ready') {
            message.success(t('experiment.messages.initSuccess'));
            navigate('/console');
        } else if (result === 'timeout') {
            message.warning(t('experiment.messages.startupTimeout'));
        } else if (result === 'stopped') {
            message.info(t('experiment.messages.stopped'));
        } else {
            message.error(t(result === 'failed' ? 'experiment.statusFailedDesc' : 'experiment.messages.statusCheckFailed'));
        }
    });

    useEffect(() => {
        if (!id) return;
        const controller = new AbortController();
        const { signal } = controller;
        const deadline = window.setTimeout(() => {
            controller.abort();
            window.clearTimeout(timer);
            finish('timeout');
        }, STARTUP_WAIT_MS);
        async function poll() {
            const result = await readStartup(id, signal).catch(() => 'unavailable' as const);
            if (signal.aborted) return;
            if (result === 'preparing' || result === 'initializing') {
                setInitializing(result === 'initializing');
                timer = window.setTimeout(poll, POLL_DELAY_MS);
            } else {
                window.clearTimeout(deadline);
                finish(result);
            }
        }
        let timer = window.setTimeout(poll, POLL_DELAY_MS);
        return () => {
            controller.abort();
            window.clearTimeout(timer);
            window.clearTimeout(deadline);
        };
    }, [id]);

    return { watchStartup: setId, waiting: id !== null, initializing };
}
