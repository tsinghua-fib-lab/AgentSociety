import { useAgentPreferences } from './agentPreferences';
import * as React from 'react';
import { Alert, Button, Checkbox, Modal, Space, Spin, Tooltip } from 'antd';
import { ArrowRightOutlined, CloudDownloadOutlined, CopyOutlined, LinkOutlined, CheckCircleOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { WebImportGatewayProviderDraft } from '../../services/webConfigGatewayImport';
import type { ConfigValues, WebImportTargets, EasyPaperConfigValues, VSCodeAPI } from './types';

export type DeviceAuthState = {
  status: 'idle' | 'starting' | 'waiting' | 'polling' | 'failed';
  error?: string;
  userCode?: string;
  verificationUri?: string;
  verificationUriComplete?: string;
  expiresIn?: number;
  cached?: boolean;
};

export type PendingWebImport = {
  config?: Partial<ConfigValues>;
  easyPaperConfig?: Partial<EasyPaperConfigValues>;
  gatewayProvider: Omit<WebImportGatewayProviderDraft, 'apiKey' | 'webAccountRef'>;
  gatewayExists?: boolean;
  gatewayProxyTargets?: { claude: boolean; codex: boolean };
  gatewayRepair?: boolean;
  gatewayDuplicates?: number;
  hasWorkspace: boolean;
  existingFiles?: { simulation: boolean; paper: boolean };
  substituted?: boolean;
};

type Props = {
  t: TFunction;
  vscode: VSCodeAPI;
  deviceAuth: DeviceAuthState;
  pendingImport: PendingWebImport | null;
  applying: boolean;
  onStart: () => void;
  onCancel: () => void;
  onConfirm: (targets: WebImportTargets) => void;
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

  const { clients } = useAgentPreferences();
  const gateway = pendingImport?.gatewayProvider;
  const canConfigureClaude = clients.includes('claude') && Boolean(gateway?.model);
  const canConfigureCodex = clients.includes('codex') && Boolean(gateway?.codexModel);

  const hasWorkspace = Boolean(pendingImport?.hasWorkspace);
  const gatewayExists = Boolean(pendingImport?.gatewayExists);
  const repair = Boolean(pendingImport?.gatewayRepair);
  const duplicates = pendingImport?.gatewayDuplicates ?? 0;
  const defaultTargets = React.useMemo<WebImportTargets>(() => ({
    gateway: guided && !gatewayExists && !repair,
    simulation: guided && hasWorkspace,
    paper: guided && hasWorkspace,
    claude: false,
    codex: false,
  }), [guided, hasWorkspace, gatewayExists, repair]);
  const [overwrite, setOverwrite] = React.useState(false);
  const [choices, setChoices] = React.useState(defaultTargets);
  React.useEffect(() => {
    setOverwrite(false);
    setChoices(defaultTargets);
  }, [pendingImport, defaultTargets]);

  // Selecting a CLI also saves its provider. Keep the user's own provider choice separate.
  const claude = canConfigureClaude && choices.claude;
  const codex = canConfigureCodex && choices.codex;
  const proxy = (claude && pendingImport?.gatewayProxyTargets?.claude) ||
    (codex && pendingImport?.gatewayProxyTargets?.codex);
  const merge = gatewayExists && duplicates > 0 && choices.gateway;
  const targets = {
    ...choices, gateway: (!gatewayExists && choices.gateway) || merge || claude || codex, claude, codex,
    ...(merge && { mergeDuplicates: true }),
  };
  const label = (name: string) => t('configPage.webImport.' + name);
  const config = pendingImport?.config;
  const paper = pendingImport?.easyPaperConfig;
  const existing = pendingImport?.existingFiles;
  const files = [targets.simulation && existing?.simulation && '.env',
    targets.paper && existing?.paper && 'easypaper_config.yaml'].filter(Boolean);
  const selected = targets.gateway || targets.simulation || targets.paper;
  const confirmLabel = guided && files.length ? 'confirmUpdate' : 'confirmApply';

  const roles = [
    ['Sonnet', gateway?.sonnetModel],
    ['Opus', gateway?.opusModel],
    ['Fable', gateway?.fableModel],
    ['Haiku', gateway?.haikuModel],
  ];
  const rows = [
    { key: 'gateway', choice: repair ? 'repairGateway' : 'sectionGateway', available: Boolean(gateway),
      detail: gateway?.name, fields: [[label('gatewayAddress'), gateway?.baseUrl]] },
    { key: 'claude', choice: 'applyClaude', available: canConfigureClaude,
      detail: gateway?.model, fields: roles },
    { key: 'codex', choice: 'applyCodex', available: canConfigureCodex,
      detail: gateway?.codexModel, fields: [[label('contextWindow'), gateway?.codexContextWindow?.toLocaleString()]] },
    { key: 'simulation', choice: 'sectionSimulation', available: pendingImport?.hasWorkspace,
      detail: config?.llmModel, fields: [
        ['Coder', config?.coderLlmModel],
        [label('embedding'), config?.embeddingModel
          ? [config.embeddingModel, config.embeddingDims].filter(Boolean).join(' · ')
          : label('skipVector')],
        [label('search'), config?.literatureSearchMcpUrl || label('included')],
      ] },
    { key: 'paper', choice: 'sectionEasyPaper', available: pendingImport?.hasWorkspace,
      detail: paper?.llmModelName, fields: [[label('vision'), paper?.vlmModel || label('visionOff')]] },
  ] as const;

  return (
    <>
      <Modal
        className="as-import-dialog"
        width={660}
        centered
        open={Boolean(pendingImport)}
        destroyOnHidden
        title={label('confirmTitle')}
        okText={label(confirmLabel)}
        cancelText={label('confirmCancel')}
        confirmLoading={applying}
        cancelButtonProps={{ disabled: applying }}
        closable={!applying}
        maskClosable={!applying}
        okButtonProps={{ disabled: !selected || (!guided && files.length > 0 && !overwrite) }}
        onOk={() => onConfirm(targets)}
        onCancel={onDismissConfirm}
      >
        {!guided && (targets.simulation || targets.paper
          ? <p>{label('confirmDesc')}</p>
          : !proxy && !gatewayExists && (canConfigureClaude || canConfigureCodex) && <p>{label('gatewayHint')}</p>)}
        {proxy && <p>{label('proxyHint')}</p>}
        {pendingImport?.substituted && <Alert showIcon type="info" title={label('substituted')} />}
        <ul className="as-import-summary">
          {rows.map(({ key, choice, available, detail, fields }) => available && (
            <li key={key} className="as-import-row">
              <div className="as-import-heading">
                {key === 'gateway' && gatewayExists ? (
                  duplicates > 0 ? (
                    <Checkbox disabled={applying} checked={merge}
                      onChange={event => setChoices({ ...choices, gateway: event.target.checked })}>
                      {t('configPage.webImport.mergeDuplicates', { count: duplicates })}
                    </Checkbox>
                  ) : <span><CheckCircleOutlined /> {label('gatewayExists')}</span>
                ) : (
                  <Checkbox
                    disabled={applying}
                    checked={targets[key]}
                    onChange={event => {
                      const checked = event.target.checked;
                      if (key === 'simulation' || key === 'paper') { setOverwrite(false); }
                      setChoices(prev => key === 'gateway' && !checked
                        ? { ...prev, gateway: false, claude: false, codex: false }
                        : { ...prev, [key]: checked });
                    }}
                  >
                    {label(choice)}
                  </Checkbox>
                )}
                {detail && <code>{detail}</code>}
              </div>
              <dl className="as-import-fields">
                {fields.map(([field, value]) => value && (
                  <div key={field}><dt>{field}</dt><dd><code>{value}</code></dd></div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
        {pendingImport && !pendingImport.hasWorkspace && <p>{label('noWorkspace')}</p>}
        {files.length > 0 && (
          <div className="as-import-overwrite">
            {guided
              ? t('configPage.webImport.updateFiles', { files: files.join(', ') })
              : <Checkbox checked={overwrite} disabled={applying} onChange={e => setOverwrite(e.target.checked)}>
                  {t('configPage.webImport.overwrite', { files: files.join(', ') })}
                </Checkbox>}
          </div>
        )}
      </Modal>

      <Tooltip title={deviceAuth.cached ? label('cachedTooltip') : undefined}>
        <Button
          type="text"
          icon={deviceAuth.cached ? <CheckCircleOutlined /> : <CloudDownloadOutlined />}
          onClick={onStart}
        >
          <span>{label(guided ? 'guidedButton' : 'button')}</span>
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
