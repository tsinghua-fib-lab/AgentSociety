import * as React from 'react';
import { Alert, Button } from 'antd';
import { ArrowLeftOutlined, ArrowRightOutlined, CheckOutlined, CodeOutlined, KeyOutlined, LinkOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { modelProtocols } from './ThinkingSelect';
import type { AdvancedTopTab } from './AdvancedConfigSection';
import type { ConfigValues, ValidationState } from './types';

const steps = ['import', 'credentials', 'simulation', 'save', 'topic', 'backend', 'done'] as const;
export type WizardStep = typeof steps[number];

export type GuideTarget = AdvancedTopTab | 'literature' | 'claude';

type Props = {
  t: TFunction;
  step: WizardStep;
  config: Partial<ConfigValues>;
  envFile: string;
  validation: ValidationState;
  running: boolean;
  autoStartControl: React.ReactNode;
  hasTopic: boolean;
  error: string | null;
  busy: boolean;
  onStepChange: (step: WizardStep) => void;
  onComplete: () => void;
  onAgents: () => void;
  onSave: (start: boolean) => void;
  onStart: () => void;
  onInitialize: () => void;
  onValidate: () => void;
  onOpen: (tab: GuideTarget) => void;
  webImport: React.ReactNode;
  children: React.ReactNode;
};

function reviewEndpoint(base: string): string {
  try {
    const url = new URL(base);
    return url.origin + url.pathname;
  } catch { return ''; }
}

export function ConfigSetupWizard({
  t, step, config, envFile, validation, running, autoStartControl, hasTopic, error, busy,
  onStepChange, onComplete, onAgents, onSave, onStart, onInitialize,
  onValidate, onOpen, webImport, children,
}: Props) {
  const guide = (key: string) => t('configPage.setupGuide.' + key);
  const stage = step === 'topic' && hasTopic ? 'existingTopic'
    : step === 'backend' && running ? 'running' : step;
  const title = React.useRef<HTMLHeadingElement>(null);
  React.useEffect(() => { title.current?.focus(); }, [stage]);

  const topics: GuideTarget[] = ['python', 'literature', 'models', 'embedding', 'easypaper', 'claude'];
  const shortcuts = (
    <div className="as-guide-topics">
      {topics.map(tab => (
        <button key={tab} type="button" disabled={busy} onClick={() => onOpen(tab)}>
          <strong>{guide(tab)} <ArrowRightOutlined aria-hidden /></strong>
          <span>{guide('uses.' + tab)}</span>
        </button>
      ))}
    </div>
  );

  const index = steps.indexOf(step);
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
  const help = {
    done: [],
    import: ['importHelp'],
    credentials: ['providerHelp', 'keyHelp'],
    simulation: failed ? ['accessHelp', 'limitHelp', 'networkHelp'] : ['modelHelp', 'modelChoice'],
    save: ['saveScope', 'saveHelp'],
    topic: ['topicHelp'],
    backend: ['pythonHelp', 'backendHelp'],
  }[step];
  const deferred = (key: WizardStep) =>
    (key === 'topic' && !hasTopic) || (key === 'backend' && !running);

  return (
    <section className="as-guide" aria-labelledby="guide-title">
      <ol aria-label={guide('wizardTitle')}>
        {steps.map((key, i) => (
          <li key={key} aria-current={i === index ? 'step' : undefined}>
            <button type="button" aria-label={guide(key + 'Label')} disabled={busy || i >= index} onClick={() => onStepChange(key)}>
              <span>{i < index && !deferred(key) ? <CheckOutlined /> : i + 1}</span>
              <b>{guide(key + 'Label')}</b>
            </button>
          </li>
        ))}
      </ol>
      <div className="as-guide-stage" key={stage}>
        <h2 id="guide-title" tabIndex={-1} ref={title}>{guide(stage + 'Title')}</h2>
        <p role="status">{hint}</p>
        {step !== 'done' && (
          <details className="as-guide-help">
            <summary>{guide(failed ? 'failureQuestion' : step + 'Question')}</summary>
            <ol className="as-guide-instructions">
              {help.map(key => <li key={key}>{guide(key)}</li>)}
            </ol>
          </details>
        )}
        {step === 'import' && (
          <div className="as-guide-choices">
            {webImport}
            {!connectionMissing && (
              <Button type="text" icon={<LinkOutlined />} disabled={busy} onClick={() => onStepChange(checked && !missing ? 'save' : 'simulation')}>
                <span>{guide('useCurrent')}<small title={config.llmModel}>{config.llmModel || guide('chooseModel')}</small></span>
                <ArrowRightOutlined />
              </Button>
            )}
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
            <div><dt>{t('configPage.llm.apiBase')}</dt><dd>{reviewEndpoint(config.llmApiBase ?? '')}</dd></div>
            <div><dt>{t('configPage.thinking.apiType')}</dt><dd>
              {modelProtocols[config.llmApiType || 'openai']}
            </dd></div>
          </dl>
        )}
        {stage === 'topic' && <div className="as-guide-example">{guide('topicExample')}</div>}
        {step === 'backend' && (
          <div className="as-guide-runtime">
            <div><strong>Python</strong><span title={config.pythonPath}>{config.pythonPath || guide('autoPython')}</span></div>
            <Button disabled={busy} onClick={() => onOpen('python')}>{guide('python')}</Button>
          </div>
        )}
        {step === 'backend' && autoStartControl}
        {step === 'done' && <>
          <ul className="as-guide-results">
            <li>{guide('saved')}</li>
            <li data-pending={!hasTopic}>{guide(hasTopic ? 'topicReady' : 'topicLater')}</li>
            <li data-pending={!running}>{guide(running ? 'backendReady' : 'backendLater')}</li>
          </ul>
          {shortcuts}
        </>}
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
              <Button type="primary" disabled={busy || !checked || !!missing} onClick={() => onSave(false)}>
                {guide('actionSave')}
              </Button>
              {offerStart && <Button loading={busy} disabled={!checked || !!missing} onClick={() => onSave(true)}>
                {t('configPage.saveAndStart')}
              </Button>}
            </>}
            {stage === 'topic' && <>
              <Button type="text" disabled={busy} onClick={() => onStepChange('backend')}>{guide('later')}</Button>
              <Button type="primary" loading={busy} onClick={onInitialize}>{guide('initialize')}</Button>
            </>}
            {stage === 'existingTopic' && (
              <Button type="primary" onClick={() => onStepChange('backend')}>{guide('next')}</Button>
            )}
            {stage === 'backend' && <>
              <Button type="text" disabled={busy} onClick={() => onStepChange('done')}>{guide('laterStart')}</Button>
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
        {step === 'import' && (
          <div className="as-guide-extras">
            <Button type="link" icon={<CodeOutlined />} disabled={busy} onClick={onAgents}>
              {guide('agentsOnly')} <ArrowRightOutlined />
            </Button>
            <details>
              <summary>{guide('optionalSettings')}</summary>
              {shortcuts}
            </details>
          </div>
        )}
      </div>
    </section>
  );
}
