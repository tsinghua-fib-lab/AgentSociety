import * as React from 'react';
import { Alert, Button, Checkbox, Modal, Space, Spin, Tooltip, Typography } from 'antd';
import { ArrowRightOutlined, CloudDownloadOutlined, CopyOutlined, LinkOutlined, CheckCircleOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { formatGatewayClaudeModels } from '../../services/webConfigGatewayImport';
import type { ClaudeCodeConfigValues } from './claudeCodeTypes';
import type { ConfigValues, ImportedModelOptions, EasyPaperConfigValues, VSCodeAPI } from './types';

const { Text } = Typography;

export type WebImportGatewayProviderDraft = {
  name: string;
  baseUrl: string;
  apiKey: string;
  apiKind?: 'anthropic' | 'openai';
  model?: string;
  codexModel?: string;
  sonnetModel?: string;
  opusModel?: string;
  fableModel?: string;
  haikuModel?: string;
  declareSonnet1m?: boolean;
  declareOpus1m?: boolean;
  declareFable1m?: boolean;
  codexEnable1m?: boolean;
};

export type WebImportCliTargets = { claude: boolean; codex: boolean };

export type DeviceAuthState = {
  status: 'idle' | 'starting' | 'waiting' | 'polling' | 'failed';
  error?: string;
  userCode?: string;
  verificationUri?: string;
  verificationUriComplete?: string;
  expiresIn?: number;
  authPath?: string;
};

export type PendingWebImport = {
  config?: Partial<ConfigValues>;
  claudeConfig?: Partial<ClaudeCodeConfigValues>;
  easyPaperConfig?: Partial<EasyPaperConfigValues>;
  gatewayProvider?: WebImportGatewayProviderDraft;
  gatewayProviderHasApiKey?: boolean;
  modelOptions?: ImportedModelOptions;
  authPath?: string;
};

type Props = {
  t: TFunction;
  vscode: VSCodeAPI;
  deviceAuth: DeviceAuthState;
  pendingImport: PendingWebImport | null;
  applying: boolean;
  onStart: () => void;
  onCancel: () => void;
  onConfirm: (imported: PendingWebImport, targets: WebImportCliTargets) => void;
  onDismissConfirm: () => void;
  guided?: boolean;
};

export function WebConfigImportPanel({
  t,
  vscode,
  deviceAuth,
  pendingImport,
  applying,
  onStart,
  onCancel,
  onConfirm,
  onDismissConfirm,
  guided = false,
}: Props) {
  const [copyStatus, setCopyStatus] = React.useState('');
  const { userCode } = deviceAuth;
  React.useEffect(() => { setCopyStatus(''); }, [userCode]);
  const loginUrl = deviceAuth.verificationUriComplete || deviceAuth.verificationUri;
  const copyToClipboard = async (value: string, message: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus(message);
    } catch {
      setCopyStatus(t('configPage.webImport.copyFailed'));
    }
  };

  const gateway = pendingImport?.gatewayProvider;

  const [targets, setTargets] = React.useState<WebImportCliTargets>({ claude: false, codex: false });
  React.useEffect(() => {
    setTargets({ claude: false, codex: false });
  }, [pendingImport]);

  const handleApply = () => { if (pendingImport) { onConfirm(pendingImport, targets); } };

  return (
    <>
      <Modal
        className="as-import-dialog"
        width={660}
        centered
        open={Boolean(pendingImport)}
        title={t('configPage.webImport.confirmTitle')}
        okText={t('configPage.webImport.confirmApply')}
        cancelText={t('configPage.webImport.confirmCancel')}
        confirmLoading={applying}
        cancelButtonProps={{ disabled: applying }}
        closable={!applying}
        maskClosable={!applying}
        onOk={handleApply}
        onCancel={onDismissConfirm}
      >
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <Text type="secondary">{t('configPage.webImport.confirmDesc')}</Text>
          {gateway ? <Space direction="vertical" size={6}>
            <Text strong>{t('configPage.webImport.applyTargets')}</Text>
            <Checkbox disabled={applying} checked={targets.claude} onChange={(event) => setTargets((previous) => ({ ...previous, claude: event.target.checked }))}>{t('configPage.webImport.applyClaude')}</Checkbox>
            <Checkbox disabled={applying} checked={targets.codex} onChange={(event) => setTargets((previous) => ({ ...previous, codex: event.target.checked }))}>{t('configPage.webImport.applyCodex')}</Checkbox>
            <Text type="secondary" style={{ fontSize: 14 }}>{t('configPage.webImport.inventoryHint')}</Text>
          </Space> : null}
          <Text strong style={{ fontSize: 14 }}>
            {t('configPage.webImport.sectionSimulation')}
          </Text>
          <Text>
            {t('configPage.llm.apiBase')}: <code>{pendingImport?.config?.llmApiBase || '-'}</code>
          </Text>
          <Text>
            {t('configPage.llm.modelName')}: <code>{pendingImport?.config?.llmModel || '-'}</code>
          </Text>
          <Text>
            {t('configPage.llm.apiKey')}:{' '}
            <code>{pendingImport?.config?.llmApiKey ? '********' : '-'}</code>
          </Text>
          {gateway ? (
            <>
              <Text strong style={{ fontSize: 14, marginTop: 4 }}>
                {t('configPage.webImport.sectionGateway')}
              </Text>
              <Text>
                {t('configPage.webImport.gatewayName')}: <code>{gateway.name}</code>
              </Text>
              <Text>
                {t('configPage.llm.apiBase')}: <code>{gateway.baseUrl}</code>
              </Text>
              <Text>
                {t('configPage.llm.modelName')}: <code>{gateway.model || '-'}</code>
              </Text>
              <Text>
                {t('configPage.webImport.codexModel')}: <code>{gateway.codexModel || '-'}</code>
              </Text>
              <Text>
                {t('configPage.llm.apiKey')}:{' '}
                <code>
                  {pendingImport?.gatewayProviderHasApiKey || pendingImport?.config?.llmApiKey
                    ? '********'
                    : '-'}
                </code>
              </Text>
              <Text>
                Sonnet / Opus / Fable / Haiku:{' '}
                <code>{formatGatewayClaudeModels(gateway)}</code>
              </Text>
              {gateway.declareSonnet1m || gateway.declareOpus1m || gateway.declareFable1m ? (
                <Text>
                  Claude 1M:{' '}
                  <code>
                    {[
                      gateway.declareSonnet1m ? 'Sonnet' : '',
                      gateway.declareOpus1m ? 'Opus' : '',
                      gateway.declareFable1m ? 'Fable' : '',
                    ]
                      .filter(Boolean)
                      .join(' · ') || '-'}
                  </code>
                </Text>
              ) : null}
              {gateway.codexEnable1m ? (
                <Text>
                  Codex 1M: <code>{t('configPage.webImport.codex1mEnabled')}</code>
                </Text>
              ) : null}
            </>
          ) : null}
          <Text strong style={{ fontSize: 14, marginTop: 4 }}>
            {t('configPage.webImport.sectionEasyPaper')}
          </Text>
          <Text>
            EasyPaper LLM: <code>{pendingImport?.easyPaperConfig?.llmModelName || '-'}</code>
          </Text>
          <Text>
            EasyPaper VLM: <code>{pendingImport?.easyPaperConfig?.vlmModel || '-'}</code>
          </Text>
        </Space>
      </Modal>

      <Tooltip title={deviceAuth.authPath ? t('configPage.webImport.cachedTooltip', { path: deviceAuth.authPath }) : undefined}>
        <Button
          type="text"
          icon={deviceAuth.authPath ? <CheckCircleOutlined /> : <CloudDownloadOutlined />}
          onClick={onStart}
        >
          <span>{t('configPage.webImport.button')}{guided && <small>{t('configPage.setupGuide.webHint')}</small>}</span>
          {guided && <ArrowRightOutlined />}
        </Button>
      </Tooltip>

      <Modal
        className="as-import-dialog"
        title={t('configPage.webImport.deviceTitle')}
        open={deviceAuth.status !== 'idle' && !pendingImport}
        centered
        width={520}
        maskClosable={false}
        onCancel={onCancel}
        footer={
          <Space wrap>
            <Button onClick={onCancel}>{t('configPage.webImport.cancel')}</Button>
            {deviceAuth.status === 'failed' && (
              <Button type="primary" onClick={onStart}>{t('configPage.webImport.retry')}</Button>
            )}
            {loginUrl && (
              <Button type="primary" icon={<LinkOutlined />}
                onClick={() => vscode.postMessage({ command: 'openUrl', url: loginUrl })}>
                {t('configPage.webImport.openLogin')}
              </Button>
            )}
          </Space>
        }
      >
        {deviceAuth.status === 'failed' ? (
          <Alert showIcon type="error" message={t('configPage.webImport.failed')} description={deviceAuth.error} />
        ) : loginUrl ? (
          <>
            <p>{t('configPage.webImport.openedLogin')}</p>
            {userCode && (
              <div className="as-login-code">
                <strong aria-label={t('configPage.webImport.userCode')}>{userCode}</strong>
                <Button icon={<CopyOutlined />}
                  onClick={() => copyToClipboard(userCode, t('configPage.webImport.codeCopied'))}>
                  {t('configPage.webImport.copyCode')}
                </Button>
              </div>
            )}
            <div className="as-login-url">
              <span>{loginUrl}</span>
              <Button type="text" icon={<CopyOutlined />} title={t('configPage.webImport.copyLoginUrl')}
                aria-label={t('configPage.webImport.copyLoginUrl')}
                onClick={() => copyToClipboard(loginUrl, t('configPage.webImport.linkCopied'))} />
            </div>
            <span role="status">{copyStatus}</span>
          </>
        ) : (
          <Space role="status"><Spin size="small" />{t('configPage.webImport.connecting')}</Space>
        )}
      </Modal>
    </>
  );
}
