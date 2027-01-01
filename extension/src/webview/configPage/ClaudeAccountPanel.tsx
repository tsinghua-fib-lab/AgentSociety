import * as React from 'react';
import { Button, Space, Tag } from 'antd';
import { LoginOutlined, ReloadOutlined, UserOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { ClaudeLoginStatus } from '../../services/claudeOfficialLogin';
import type { VSCodeAPI } from './types';

type Account = {
  status: ClaudeLoginStatus | 'checking';
  terminalOpen: boolean;
  usingAccount: boolean;
  applying: boolean;
  refresh: () => void;
  start: () => void;
  useAccount: () => void;
};

const Context = React.createContext<Account | null>(null);

export function useClaudeAccount() {
  const value = React.useContext(Context);
  if (!value) {
    throw new Error('ClaudeAccountProvider is required');
  }
  return value;
}

export function ClaudeAccountProvider({
  vscode,
  visible,
  children,
  usingAccount,
  applying,
  useAccount,
}: React.PropsWithChildren<
  Pick<Account, 'usingAccount' | 'applying' | 'useAccount'> & {
    vscode: VSCodeAPI;
    visible: boolean;
  }
>) {
  const [status, setStatus] = React.useState<Account['status']>('checking');
  const [terminalOpen, setTerminalOpen] = React.useState(false);
  const check = React.useCallback(() => {
    vscode.postMessage({ command: 'claudeOfficialLogin', action: 'status' });
  }, [vscode]);

  React.useEffect(() => {
    const receive = ({ data }: MessageEvent) => {
      if (data?.command !== 'claudeOfficialLoginStatus') {
        return;
      }
      setStatus(data.status);
      setTerminalOpen(data.terminalOpen);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);

  React.useEffect(() => {
    if (visible) {
      check();
    }
  }, [visible, check]);
  React.useEffect(() => {
    // Some terminal profiles keep the terminal open after the CLI exits.
    if (!visible || !terminalOpen || status === 'signedIn') {
      return;
    }
    let remaining = 36;
    const timer = window.setInterval(() => {
      check();
      if (--remaining === 0) {
        window.clearInterval(timer);
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [visible, terminalOpen, status, check]);

  return (
    <Context.Provider
      value={{
        status,
        terminalOpen,
        usingAccount,
        applying,
        useAccount,
        refresh: () => {
          setStatus('checking');
          check();
        },
        start: () => {
          vscode.postMessage({ command: 'claudeOfficialLogin', action: 'start' });
        },
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function ClaudeAccountPanel({ t, onAction }: { t: TFunction; onAction?: () => void }) {
  const { status, terminalOpen, usingAccount, applying, refresh, start, useAccount } = useClaudeAccount();
  const detected = status === 'signedIn';
  return (
    <section data-guide="account" className="as-official-account" aria-label={t('providerSetup.claudeAccount')}>
      <div>
        <Space wrap>
          <UserOutlined />
          <strong>{t('providerSetup.claudeAccount')}</strong>
          <Tag color={detected ? 'green' : 'default'}>
            {t(detected && usingAccount ? 'claudeCodeConfig.deviceLoginInUse' : 'providerSetup.status_' + status)}
          </Tag>
        </Space>
        <Space wrap>
          <Button
            size="small"
            type="text"
            icon={<ReloadOutlined />}
            onClick={refresh}
            loading={status === 'checking'}
            aria-label={t('claudeCodeConfig.deviceLoginRefresh')}
          />
          {detected && !usingAccount && (
            <Button
              size="small"
              type="primary"
              loading={applying}
              onClick={() => {
                onAction?.();
                useAccount();
              }}
            >
              {t('claudeCodeConfig.deviceLoginUseAccount')}
            </Button>
          )}
          {status !== 'missing' && (
            <Button
              size="small"
              type={onAction && !detected ? 'primary' : 'link'}
              icon={<LoginOutlined />}
              onClick={() => {
                onAction?.();
                start();
              }}
            >
              {t(
                terminalOpen
                  ? 'providerSetup.returnTerminal'
                  : detected
                    ? 'providerSetup.loginAgain'
                    : 'providerSetup.loginClaude'
              )}
            </Button>
          )}
        </Space>
      </div>
      {(onAction || terminalOpen || status === 'missing') && <p>
        {t(
          status === 'missing'
            ? 'providerSetup.installClaude'
            : terminalOpen && !detected
              ? 'providerSetup.finishClaude'
              : 'providerSetup.claudeHint'
        )}
      </p>}
    </section>
  );
}
