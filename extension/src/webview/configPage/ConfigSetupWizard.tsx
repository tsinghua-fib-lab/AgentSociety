import * as React from 'react';
import { Alert, Button } from 'antd';
import { ArrowLeftOutlined, ArrowRightOutlined, CheckOutlined, KeyOutlined, LinkOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { AdvancedTopTab } from './AdvancedConfigSection';
import type { ConfigValues, ValidationState } from './types';

const steps = ['import', 'credentials', 'simulation', 'save', 'backend'] as const;
export type WizardStep = typeof steps[number] | 'done';

export type GuideTarget = AdvancedTopTab | 'literature' | 'claude';

type Props = {
  t: TFunction;
  step: WizardStep;
  config: Partial<ConfigValues>;
  envFile: string;
  validation: ValidationState;
  running: boolean;
  needsInit: boolean;
  hasTopic: boolean;
  error: string | null;
  busy: boolean;
  onStepChange: (step: WizardStep) => void;
  onComplete: () => void;
  onSave: (start: boolean) => void;
  onStart: () => void;
  onInitialize: () => void;
  onSkipInit: () => void;
  onValidate: () => void;
  onOpen: (tab: GuideTarget) => void;
  webImport: React.ReactNode;
  children: React.ReactNode;
};

export function ConfigSetupWizard({
  t, step, config, envFile, validation, running, needsInit, hasTopic, error, busy,
  onStepChange, onComplete, onSave, onStart, onInitialize, onSkipInit,
  onValidate, onOpen, webImport, children,
}: Props) {
  const guide = (key: string) => t('configPage.setupGuide.' + key);
  const stage = step === 'backend' && needsInit ? 'topic'
    : step === 'backend' && running ? 'running' : step;
  const title = React.useRef<HTMLHeadingElement>(null);
  React.useEffect(() => { title.current?.focus(); }, [stage]);

  const topics: GuideTarget[] = ['python', 'literature', 'models', 'embedding', 'easypaper', 'claude'];
  const shortcuts = (
    <details className="as-guide-extras" open={step === 'done'}>
      <summary>{guide('optionalSettings')}</summary>
      <div className="as-guide-topics">
        {topics.map(tab => (
          <button key={tab} type="button" disabled={busy} onClick={() => onOpen(tab)}>
            <strong>{guide(tab)} <ArrowRightOutlined aria-hidden /></strong>
          </button>
        ))}
      </div>
    </details>
  );

  const index = step === 'done' ? steps.length : steps.indexOf(step);
  const connectionMissing = !config.llmApiBase?.trim() ? 'baseHint'
    : !config.llmApiKey?.trim() ? 'keyHint'
    : null;
  const missing = connectionMissing ?? (!config.llmModel?.trim() ? 'modelHint' : null);
  const checked = validation.valid === true;
  const offerStart = hasTopic && !running;
  const failed = step === 'simulation' && validation.valid === false;
  const message = failed ? validation.error || t('configPage.validationFailed') : error;
  const hintKey = step === 'credentials' ? connectionMissing ?? 'credentialsReady'
    : step === 'simulation' ? missing ?? (failed ? 'retryHint' : checked ? 'checkedHint' : 'testHint')
    : stage + 'Hint';
  const hint = t('configPage.setupGuide.' + hintKey, { file: envFile });

  return (
    <section className="as-guide" aria-labelledby="guide-title">
      <ol aria-label={guide('wizardTitle')}>
        {steps.map((key, i) => (
          <li key={key} aria-current={i === index ? 'step' : undefined}>
            <button type="button" disabled={busy || i >= index || step === 'done'} onClick={() => onStepChange(key)}>
              <span>{i < index ? <CheckOutlined /> : i + 1}</span>
              <b>{guide(key + 'Label')}</b>
            </button>
          </li>
        ))}
      </ol>
      <div className="as-guide-stage" key={stage}>
        <h2 id="guide-title" tabIndex={-1} ref={title}>{guide(stage + 'Title')}</h2>
        <p role="status">{hint}</p>
        {(step === 'credentials' || step === 'import' || step === 'simulation') && (
          <details className="as-guide-help">
            <summary>{guide(step + 'Question')}</summary>
            {step === 'credentials' ? (
              <ol className="as-guide-instructions">
                {['providerHelp', 'keyHelp'].map(key => <li key={key}>{guide(key)}</li>)}
              </ol>
            ) : <p>{guide(step === 'import' ? 'importHelp' : 'modelHelp')}</p>}
          </details>
        )}
        {step === 'import' && (
          <div className="as-guide-choices">
            {!connectionMissing && (
              <Button type="text" icon={<LinkOutlined />} disabled={busy} onClick={() => onStepChange('simulation')}>
                <span>{guide('useCurrent')}<small title={config.llmModel}>{config.llmModel || guide('chooseModel')}</small></span>
                <ArrowRightOutlined />
              </Button>
            )}
            {webImport}
            <Button type="text" disabled={busy} icon={<KeyOutlined />} onClick={() => onStepChange('credentials')}>
              <span>{guide('actionManual')}<small>{guide('manualHint')}</small></span>
              <ArrowRightOutlined />
            </Button>
          </div>
        )}
        {(step === 'credentials' || step === 'simulation') && children}
        {step === 'save' && (
          <dl>
            <div><dt>{t('configPage.llm.modelName')}</dt><dd><CheckOutlined /> {config.llmModel}</dd></div>
            <div><dt>{t('configPage.llm.apiBase')}</dt><dd>{config.llmApiBase}</dd></div>
          </dl>
        )}
        {stage === 'topic' && <div className="as-guide-example">{guide('topicExample')}</div>}
        {message && <Alert type="error" showIcon message={message} />}
        {step !== 'import' && (
          <div className="as-guide-actions">
            {step !== 'done' && (
              <Button type="text" disabled={busy} icon={<ArrowLeftOutlined />} onClick={() => onStepChange(steps[index - 1])}>
                {guide('actionPrev')}
              </Button>
            )}
            {step === 'credentials' && (
              <Button type="primary" disabled={busy || !!connectionMissing} onClick={() => onStepChange('simulation')}>
                {guide('chooseModel')} <ArrowRightOutlined />
              </Button>
            )}
            {step === 'simulation' && (
              <Button type="primary" loading={busy} disabled={!!missing}
                onClick={() => checked ? onStepChange('save') : onValidate()}>
                {guide(checked ? 'review' : failed ? 'retry' : 'actionValidate')}
              </Button>
            )}
            {step === 'save' && <>
              <Button type={offerStart ? 'default' : 'primary'} disabled={busy || !checked || !!missing} onClick={() => onSave(false)}>
                {guide('actionSave')}
              </Button>
              {offerStart && <Button type="primary" loading={busy} disabled={!checked || !!missing} onClick={() => onSave(true)}>
                {t('configPage.saveAndStart')}
              </Button>}
            </>}
            {stage === 'topic' && <>
              <Button type="text" disabled={busy} onClick={onSkipInit}>{guide('later')}</Button>
              <Button type="primary" loading={busy} onClick={onInitialize}>{guide('initialize')}</Button>
            </>}
            {stage === 'backend' && <>
              {error && <Button type="link" disabled={busy} onClick={() => onOpen('python')}>{guide('python')}</Button>}
              <Button type="text" disabled={busy} onClick={onComplete}>{guide('laterStart')}</Button>
              <Button type="primary" loading={busy} onClick={onStart}>{guide(error ? 'retryStart' : 'start')}</Button>
            </>}
            {stage === 'running' && (
              <Button type="primary" onClick={() => onStepChange('done')}>{guide('finish')}</Button>
            )}
            {step === 'done' && (
              <Button type="primary" onClick={onComplete}>{guide('overview')}</Button>
            )}
          </div>
        )}
        {(step === 'import' || step === 'done') && shortcuts}
      </div>
    </section>
  );
}
