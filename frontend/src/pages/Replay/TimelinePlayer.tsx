import React, { useCallback, useEffect, useState } from 'react';
import { Button, Flex, Select, Slider, SliderSingleProps, Tooltip } from 'antd';
import { PlayCircleOutlined, PauseCircleOutlined, FastForwardOutlined, FastBackwardOutlined, UpOutlined, ReloadOutlined } from '@ant-design/icons';
import { parseT } from '../../components/util';
import { observer } from 'mobx-react-lite';
import { useReplayStore } from './store';
import { useTranslation } from 'react-i18next';

const TimelinePlayer = observer(({ initialInterval }: {
    initialInterval: number,
}) => {
    const store = useReplayStore()
    const { t } = useTranslation();

    const [isLiveMode, setIsLiveMode] = useState<boolean>(false);

    const [dragIndex, setDragIndex] = useState<number>();
    const [isPlaying, setIsPlaying] = useState(false);
    const [playInterval, setPlayInterval] = useState(initialInterval);

    const last = Math.max(0, store.timeline.length - 1);
    const currentIndex = Math.min(dragIndex ?? store.index, last);
    const currentTimeline = store.timeline[currentIndex] || { day: 0, t: 0 };

    const nextIndex = useCallback(() => {
        if (isLiveMode) return store.refresh();
        if (currentIndex < last) return store.seek(currentIndex + 1);
        setIsPlaying(false);
    }, [isLiveMode, store, currentIndex, last]);

    useEffect(() => {
        if (!isPlaying) return;
        const timer = setInterval(() => {
            if (!store.busy) void nextIndex();
        }, playInterval);
        return () => clearInterval(timer);
    }, [isPlaying, playInterval, nextIndex, store]);

    const formatter: NonNullable<SliderSingleProps['tooltip']>['formatter'] = (value) => {
        if (value === undefined || store.timeline[value] === undefined) {
            return '';
        }
        const timeline = store.timeline[value];
        return `${t('replay.day', { day: timeline.day })} ${parseT(timeline.t)}`;
    }

    useEffect(() => {
        if (isLiveMode && store.experiment?.status !== 1) {
            setIsPlaying(false);
            setIsLiveMode(false);
        }
    }, [isLiveMode, store.experiment?.status]);

    const modeOptions = [
        { value: 'Replay', label: t('replay.timelinePlayer.replay') },
    ];
    if (store.experiment?.status === 1) {
        modeOptions.push({ value: 'Live', label: t('replay.timelinePlayer.live') });
    }

    return (<Flex className="timeline" align='center' justify='center' gap="small">
        <Tooltip title={t('replay.timelinePlayer.reload')}>
            <Button shape="circle" type="text" aria-label={t('replay.timelinePlayer.reload')}
                icon={<ReloadOutlined />}
                onClick={() => { setIsPlaying(false); setDragIndex(undefined); void store.init(); }} />
        </Tooltip>
        <Flex align='center' className='player'>
            <Button shape="circle" type="text" aria-label={t('replay.timelinePlayer.previous')} onClick={() => store.seek(currentIndex - 1)} disabled={currentIndex === 0}>
                <FastBackwardOutlined />
            </Button>
            <Button shape="circle" type="primary" aria-label={t(isPlaying ? 'replay.timelinePlayer.pause' : 'replay.timelinePlayer.play')}
                disabled={!last && !isLiveMode}
                onClick={() => {
                    if (!isPlaying && currentIndex === last && !isLiveMode) void store.seek(0);
                    setIsPlaying(!isPlaying);
                }}>
                {isPlaying ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
            </Button>
            <Button shape="circle" type="text" aria-label={t('replay.timelinePlayer.next')} onClick={nextIndex} disabled={currentIndex >= last && !isLiveMode}>
                <FastForwardOutlined />
            </Button>
        </Flex>
        <Flex className="scrubber">
            <Slider
                ariaLabelForHandle={t('replay.timelinePlayer.position')}
                disabled={!last}
                min={0}
                max={last || 1}
                value={currentIndex}
                onChange={value => { setIsPlaying(false); setDragIndex(value); }}
                onChangeComplete={value => { setDragIndex(undefined); void store.seek(value); }}
                style={{ width: '100%' }}
                tooltip={{ formatter }}
            />
        </Flex>
        <Flex>
            <Flex vertical className="timeline-time">
                <strong>{t('replay.day', { day: currentTimeline.day })}</strong>
                {parseT(currentTimeline.t)}
            </Flex>
        </Flex>
        <Flex className="circle-wrap">
            <Select
                aria-label={t('replay.timelinePlayer.speed')}
                value={playInterval}
                onChange={value => setPlayInterval(value)}
                placement="topLeft"
                suffixIcon={<UpOutlined />}
                style={{ width: '106px' }}
                options={[
                    { value: 10000, label: t('replay.timelinePlayer.stepSpeed.10s') },
                    { value: 5000, label: t('replay.timelinePlayer.stepSpeed.5s') },
                    { value: 2000, label: t('replay.timelinePlayer.stepSpeed.2s') },
                    { value: 1000, label: t('replay.timelinePlayer.stepSpeed.1s') },
                    { value: 500, label: t('replay.timelinePlayer.stepSpeed.0.5s') },
                    { value: 250, label: t('replay.timelinePlayer.stepSpeed.0.25s') },
                    { value: 100, label: t('replay.timelinePlayer.stepSpeed.0.1s') },
                ]}
            />
        </Flex>
        <Flex className="circle-wrap">
            <Select
                aria-label={t('replay.timelinePlayer.mode')}
                value={isLiveMode ? "Live" : "Replay"}
                onChange={value => setIsLiveMode(value === "Live")}
                placement="topLeft"
                suffixIcon={<UpOutlined />}
                style={{ width: '96px' }}
                options={modeOptions}
            />
        </Flex>
    </Flex >);
});

export default TimelinePlayer;