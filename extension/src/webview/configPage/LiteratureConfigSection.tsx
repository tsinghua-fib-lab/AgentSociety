import * as React from 'react';
import { Typography } from 'antd';
import type { TFunction } from 'i18next';
import type { VscodeThemePalette } from '../theme';
import type { ValidationState } from './types';
import { ValidationAction } from './ValidationAction';
import { tabBodyStyle } from './configPageStyles';

type Props = {
  t: TFunction;
  palette: VscodeThemePalette;
  validationState: ValidationState;
  disabledReason: string | null;
  onValidate: () => void;
  sectionRef: React.RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
};

export function LiteratureConfigSection({
  t,
  palette,
  validationState,
  disabledReason,
  onValidate,
  sectionRef,
  children,
}: Props) {
  return (
    <div ref={sectionRef} style={tabBodyStyle}>
      <h2 className="as-literature-title">{t('configPage.pageTabs.literatureIntroTitle')}</h2>
      <Typography.Paragraph type="secondary">{t('configPage.pageTabs.literatureIntroBody')}</Typography.Paragraph>
      <div data-guide="reader" className="as-model-pair as-model-credentials">{children}</div>
      <div>
        <ValidationAction
          t={t}
          palette={palette}
          state={validationState}
          disabledReason={disabledReason}
          onValidate={onValidate}
          label={t('configPage.literature.validateConfig')}
        />
        {validationState.readerStatus && (
          <Typography.Paragraph role="status" type="secondary" style={{ margin: '8px 0 0', overflowWrap: 'anywhere' }}>
            {t('configPage.validation.literatureValidateSuccessDesc', {
              tool: validationState.readerStatus.statusTool,
              count: validationState.readerStatus.toolCount,
              records: validationState.readerStatus.records.toLocaleString(),
            })}
          </Typography.Paragraph>
        )}
      </div>
    </div>
  );
}
