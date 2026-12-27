import * as React from 'react';
import { Button, Tooltip, Typography } from 'antd';
import { CheckCircleOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { VscodeThemePalette } from '../theme';
import type { ValidationState } from './types';

const { Text } = Typography;

export interface ValidationActionProps {
  t: TFunction;
  palette: VscodeThemePalette;
  state: ValidationState;
  disabledReason: string | null;
  onValidate: () => void;
  label?: string;
  size?: 'small' | 'middle' | 'large';
  primary?: boolean;
}

export const ValidationAction: React.FC<ValidationActionProps> = ({
  t,
  palette,
  state,
  disabledReason,
  onValidate,
  label = t('configPage.validate'),
  size = 'middle',
  primary = true,
}) => {
  const buttonType = primary ? 'primary' : 'default';

  if (state.validating) {
    return (
      <Button data-guide="validate" className="as-validate" size={size} type={buttonType} loading disabled>
        {t('configPage.validating')}
      </Button>
    );
  }

  if (state.valid === true) {
    return (
      <Button data-guide="validate" className="as-validate"
        size={size}
        icon={<CheckCircleOutlined />}
        onClick={onValidate}
        style={{
          color: palette.successForeground,
          borderColor: palette.successForeground,
          background: `${palette.successForeground}14`,
        }}
      >
        {t('configPage.validationSuccess')}
      </Button>
    );
  }

  if (state.valid === false && state.error) {
    return (
      <div className="as-validation-message" role="alert">
        <Text type="danger" style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>
          {state.error}
        </Text>
        <Button data-guide="validate" className="as-validate" size={size} type={buttonType} icon={<CheckCircleOutlined />} onClick={onValidate}>
          {t('configPage.revalidate')}
        </Button>
      </div>
    );
  }

  if (disabledReason) {
    return (
      <Tooltip title={disabledReason} trigger={['hover', 'focus']}>
        <span className="as-blocked-action" tabIndex={0} aria-label={disabledReason}>
          <Button data-guide="validate" className="as-validate" size={size} type={buttonType} icon={<CheckCircleOutlined />} disabled>
            {label}
          </Button>
        </span>
      </Tooltip>
    );
  }

  return (
    <Button data-guide="validate" className="as-validate"
      size={size}
      type={buttonType}
      icon={<CheckCircleOutlined />}
      onClick={onValidate}
    >
      {label}
    </Button>
  );
};
