import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Select, Slider } from 'antd';
import { CaretRightOutlined, PauseOutlined, StepForwardOutlined, StepBackwardOutlined, ReloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useReplay } from '../store';

const speeds = [0.5, 1, 2, 4, 10].map(rate => ({ value: 1000 / rate, label: `${rate}×` }));

export const TimelinePlayer: React.FC<{ onRefresh: () => void }> = ({ onRefresh }) => {
  const { t } = useTranslation();
  const { state, actions } = useReplay();
  const { timeline, currentStep, playback, experimentInfo } = state;
  const point = timeline[currentStep];
  const last = timeline.length - 1;
  const playing = playback.isPlaying;
  const playLabel = t(playing ? 'replay.timeline.pause' : 'replay.timeline.play');
  const togglePlay = () => {
    if (playing) {
      actions.pause();
    } else {
      if (currentStep === last) { actions.setCurrentStep(0); }
      actions.play();
    }
  };
  const formatStep = (index = currentStep) => t('replay.timeline.stepTooltip', {
    step: timeline[index]?.step,
    time: dayjs(timeline[index]?.t).format('HH:mm:ss'),
  });

  return (
    <div className="replay-timeline">
      <div className="replay-transport">
        <Button type="text" aria-label={t('replay.timeline.previous')} title={t('replay.timeline.previous')}
          onClick={actions.prevStep} disabled={!currentStep || playing} icon={<StepBackwardOutlined />} />
        <Button type="primary" shape="circle" aria-label={playLabel} title={playLabel}
          onClick={togglePlay} disabled={last < 1} icon={playing ? <PauseOutlined /> : <CaretRightOutlined />} />
        <Button type="text" aria-label={t('replay.timeline.next')} title={t('replay.timeline.next')}
          onClick={actions.nextStep} disabled={currentStep === last || playing} icon={<StepForwardOutlined />} />
      </div>
      <Slider className="replay-slider" ariaLabelForHandle={t('replay.timeline.seek')} ariaValueTextFormatterForHandle={formatStep}
        min={0} max={last} value={currentStep} onChange={actions.setCurrentStep}
        disabled={playing || last < 1} tooltip={{ formatter: formatStep }} />
      <div className="replay-time">
        <strong>{t('replay.timeline.step', { current: point?.step, total: experimentInfo?.total_steps ?? timeline.length })}</strong>
        <time>{dayjs(point?.t).format('HH:mm:ss')}</time>
      </div>
      <div className="replay-options">
        <Select aria-label={t('replay.timeline.speed')} value={playback.speed}
          onChange={actions.setPlaybackSpeed} placement="topLeft" options={speeds} style={{ width: 82 }} />
        <Button type="text" aria-label={t('replay.timeline.refresh')} title={t('replay.timeline.refresh')}
          icon={<ReloadOutlined />} onClick={onRefresh} />
      </div>
    </div>
  );
};
