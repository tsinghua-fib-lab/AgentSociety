import type * as React from 'react';
import { Button } from 'antd';
import { BookOutlined, CheckCircleOutlined, FolderOpenOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { ValidationState } from './types';
import './literature.css';

type Props = {
  t: TFunction;
  dirty: boolean;
  validationState: ValidationState;
  disabledReason: string | null;
  onValidate: () => void;
  onOpenLibrary: () => void;
  children: React.ReactNode;
};

export function LiteratureConfigSection({
  t, dirty, validationState, disabledReason, onValidate, onOpenLibrary, children,
}: Props) {
  const { validating, valid, error, readerStatus } = validationState;
  const label = (key: string) => t('configPage.literature.' + key);
  return (
    <section className="as-literature">
      <div className="as-settings-section">
        <header className="lit-service-head">
          <span className="lit-symbol"><BookOutlined /></span>
          <div>
            <h2>{label('title')}</h2>
            <p>{label('hint')}</p>
          </div>
          <Button icon={<FolderOpenOutlined />} onClick={onOpenLibrary}>{label('library')}</Button>
        </header>
        <div className="as-model-pair as-model-credentials">{children}</div>
        <div className="lit-connection">
          <div role={error ? 'alert' : 'status'} className={error ? 'lit-failure' : ''}>
            {validating ? label('checking') : error || disabledReason || (
              valid ? <>
                <strong><CheckCircleOutlined /> {label('connected')}</strong>
                {!dirty && <span>{label('saved')}</span>}
                {readerStatus && <>
                  <span>{t('configPage.literature.records', { records: readerStatus.records.toLocaleString() })}</span>
                  <span title={readerStatus.statusTool}>{t('configPage.literature.tools', { count: readerStatus.toolCount })}</span>
                </>}
              </> : !dirty && label('ready')
            )}
            {dirty && <span className="lit-draft">{label('draft')}</span>}
          </div>
          <Button className="as-validate" data-guide="validate" type={valid ? 'default' : 'primary'}
            disabled={!!disabledReason || validating} loading={validating} onClick={onValidate}>
            {validating ? t('configPage.validating') : valid === null ? label('validateConfig') : t('configPage.revalidate')}
          </Button>
        </div>
      </div>
    </section>
  );
}
