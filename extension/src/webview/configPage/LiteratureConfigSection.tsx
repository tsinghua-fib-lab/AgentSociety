import * as React from 'react';
import { Collapse, Typography } from 'antd';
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
  showIntro?: boolean;
};

export function LiteratureConfigSection({
  t,
  palette,
  validationState,
  disabledReason,
  onValidate,
  sectionRef,
  children,
  showIntro = true,
}: Props) {
  return (
    <div ref={sectionRef} style={tabBodyStyle}>
      {showIntro ? (
        <Collapse size="small" style={{ marginBottom: 14 }} items={[{
          key: 'intro', label: t('configPage.pageTabs.literatureIntroTitle'), children: t('configPage.pageTabs.literatureIntroBody'),
        }]} />
      ) : null}
      {children}
      <div style={{ marginTop: 12 }}>
        <ValidationAction
          t={t}
          palette={palette}
          state={validationState}
          disabledReason={disabledReason}
          onValidate={onValidate}
          label={t('configPage.literature.validateConfig')}
          size="small"
          primary={false}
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
