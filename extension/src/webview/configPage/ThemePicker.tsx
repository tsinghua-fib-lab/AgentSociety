import * as React from 'react';
import { Button, Input } from 'antd';
import { CheckOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { isAccent, previewTheme } from '../theme';
import type { VSCodeAPI } from './types';
import './themePicker.css';

const swatches = {
  pine: '#256058', ocean: '#295d91', iris: '#66509c', clay: '#93492f', vscode: 'var(--vscode-button-background)',
};

export function ThemePicker({ t, vscode, close }: { t: TFunction; vscode: VSCodeAPI; close: () => void }) {
  const [original] = React.useState(document.body.dataset.asTheme || 'pine');
  const [choice, setChoice] = React.useState(original);
  const [hex, setHex] = React.useState(isAccent(original) ? original : '#256058');
  const [valid, setValid] = React.useState(true);
  const choose = (value: string) => {
    setValid(true);
    setChoice(value);
    previewTheme(value);
  };
  const edit = (value: string) => {
    setHex(value);
    if (isAccent(value)) { choose(value); }
    else { setValid(false); }
  };
  const cancel = () => { previewTheme(original); close(); };
  const apply = () => {
    if (!valid) { return; }
    if (choice !== original) { vscode.postMessage({ command: 'saveColorTheme', value: choice }); }
    close();
  };
  return (
    <section className="as-theme-picker" aria-label={t('configPage.colorTheme')}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); cancel(); } }}>
      <div className="as-theme-swatches">
        {Object.entries(swatches).map(([key, color]) => (
          <button type="button" key={key} aria-pressed={choice === key} title={t('configPage.themePicker.' + key)}
            aria-label={t('configPage.themePicker.' + key)} style={{ background: color }} onClick={() => choose(key)}>
            {choice === key && <CheckOutlined />}
          </button>
        ))}
      </div>
      <div className="as-custom-accent">
        <input type="color" aria-label={t('configPage.themePicker.custom')} value={isAccent(hex) ? hex : '#256058'}
          onChange={e => edit(e.target.value)} />
        <Input size="small" aria-label="HEX" value={hex} onFocus={e => e.target.select()} onPressEnter={apply}
          onChange={e => edit(e.target.value.trim())} status={valid ? undefined : 'error'} placeholder="#RRGGBB" />
      </div>
      <span className="as-theme-hc">{t('configPage.themePicker.contrast')}</span>
      <div className="as-theme-buttons">
        <Button size="small" type="text" onClick={cancel}>{t('initConfig.cancel')}</Button>
        <Button size="small" type="primary" onClick={apply} disabled={!valid}>{t('configPage.themePicker.apply')}</Button>
      </div>
    </section>
  );
}
