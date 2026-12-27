import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Button, Flex, Select, Slider, SliderSingleProps, Tooltip } from 'antd';
import { PlayCircleOutlined, PauseCircleOutlined, FastForwardOutlined, FastBackwardOutlined, UpOutlined, ReloadOutlined } from '@ant-design/icons';
import { parseT } from '../../components/util';
import { observer } from 'mobx-react-lite';
import { StoreContext } from './store';
import { useTranslation } from 'react-i18next';

const TimelinePlayer = observer(({ initialInterval }: {
    initialInterval: number,
}) => {
    const store = useContext(StoreContext)
    const { t } = useTranslation();

    const [isLiveMode, setIsLiveMode] = useState<boolean>(false);

    const [sliderChanging, setSliderChanging] = useState(false);

    const [index, setCurrentIndex] = useState<number>(0);
    const [isPlaying, setIsPlaying] = useState<boolean>(false);
    const [playInterval, setPlayInterval] = useState<number>(initialInterval);
    const intervalRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

    const last = Math.max(0, store.timeline.length - 1);
    const currentIndex = Math.min(index, last);
    const currentTimeline = store.timeline[currentIndex] || { day: 0, t: 0 };

    const nextIndex = useCallback(() => {
        if (isLiveMode) {
            store.refresh().then(() => {
                setCurrentIndex(Math.max(0, store.timeline.length - 1));
            });
        } else {
            if (currentIndex < store.timeline.length - 1) {
                setCurrentIndex(currentIndex + 1);
            } else {
                clearInterval(intervalRef.current);
                setIsPlaying(false);
            }
        }
    }, [isLiveMode, store, currentIndex]);

    const prevIndex = () => {
        if (currentIndex > 0) {
            setCurrentIndex(currentIndex - 1);
        }
    };

    useEffect(() => {
        if (isPlaying) {
            intervalRef.current = setInterval(nextIndex, playInterval);
        } else {
            clearInterval(intervalRef.current);
        }
        return () => clearInterval(intervalRef.current);
    }, [isPlaying, playInterval, nextIndex]);

    const handleSliderChange = (value) => {
        setSliderChanging(true);
        setCurrentIndex(value);
        setIsPlaying(false);
    };

    const handleSliderChangeEnd = (value) => {
        setSliderChanging(false);
        setCurrentIndex(value);
    }

    const formatter: NonNullable<SliderSingleProps['tooltip']>['formatter'] = (value) => {
        if (value === undefined || store.timeline[value] === undefined) {
            return '';
        }
        const timeline = store.timeline[value];
        return `${t('replay.day', { day: timeline.day })} ${parseT(timeline.t)}`;
    }

    useEffect(() => {
        if (!sliderChanging && store.timeline.length) {
            store.fetchByTime({ day: currentTimeline.day, t: currentTimeline.t });
        }
    }, [currentTimeline.day, currentTimeline.t, sliderChanging, store]);

    // 当实验是Completed状态时，禁用Live模式
    useEffect(() => {
        if (store.experiment?.status === 2) {
            setIsLiveMode(false);
        }
    }, [store.experiment?.status]);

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
                onClick={() => { setIsPlaying(false); setCurrentIndex(0); store.init(store.expID); }} />
        </Tooltip>
        <Flex align='center' className='player'>
            <Button shape="circle" type="text" aria-label={t('replay.timelinePlayer.previous')} onClick={prevIndex} disabled={currentIndex === 0}>
                <FastBackwardOutlined />
            </Button>
            <Button shape="circle" type="primary" aria-label={t(isPlaying ? 'replay.timelinePlayer.pause' : 'replay.timelinePlayer.play')}
                disabled={!last && !isLiveMode}
                onClick={() => {
                    if (!isPlaying && currentIndex === last && !isLiveMode) setCurrentIndex(0);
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
                onChange={handleSliderChange}
                onChangeComplete={handleSliderChangeEnd}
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