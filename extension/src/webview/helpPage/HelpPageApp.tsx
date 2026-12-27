import { PageHeading } from '../PageHeading';
import * as React from 'react';
import { Alert, Button, ConfigProvider, Spin } from 'antd';
import {
  AppstoreOutlined, CompassOutlined, DownloadOutlined,
  ExportOutlined, FileTextOutlined, GithubOutlined, QuestionCircleOutlined,
  RightOutlined, SettingOutlined, UploadOutlined,
} from '@ant-design/icons';
import { XMarkdown } from '@ant-design/x-markdown';
import { useTranslation } from 'react-i18next';
import { useVscodeTheme } from '../theme';
import type { VSCodeAPI } from './types';
import './helpPage.css';

declare global {
  interface Window {
    HELP_CONTENT?: string;
    RTD_URL?: string;
  }
}

const shortcuts: Record<string, React.ReactNode> = {
  'aiSocialScientist.openConfigPage': <SettingOutlined />,
  'aiSocialScientist.openSkillMarketplace': <AppstoreOutlined />,
  'aiSocialScientist.exportWorkspaceZip': <DownloadOutlined />,
  'aiSocialScientist.importWorkspaceZip': <UploadOutlined />,
  'aiSocialScientist.openWalkthrough': <CompassOutlined />,
};

const repository = 'https://github.com/tsinghua-fib-lab/agentsociety';
type ViewMode = 'loading' | 'iframe' | 'fallback';

export const HelpPageApp: React.FC<{ vscode: VSCodeAPI }> = ({ vscode }) => {
  const { themeConfig } = useVscodeTheme();
  const { t } = useTranslation();
  // XMarkdown strips command: URLs. Use local fragments and dispatch only known shortcuts.
  const content = (window.HELP_CONTENT ?? '')
    .replace(/^# [^\n]*\n+/, '')
    .replace(/\]\(command:([\w.]+)\)/g, '](#shortcut-$1)')
    .trim();
  const rtdUrl = window.RTD_URL ?? 'https://agentsociety2.readthedocs.io/en/latest/';
  const [viewMode, setViewMode] = React.useState<ViewMode>('fallback');
  const [iframeError, setIframeError] = React.useState(false);
  const offline = viewMode === 'fallback';
  const showFallback = React.useCallback(() => {
    setIframeError(true);
    setViewMode('fallback');
  }, []);

  React.useEffect(() => {
    if (viewMode !== 'loading') return;
    const timer = window.setTimeout(showFallback, 8000);
    return () => window.clearTimeout(timer);
  }, [viewMode, showFallback]);

  const external = (url: string, label: React.ReactNode) => (
    <a href={url} onClick={event => {
      event.preventDefault();
      vscode.postMessage({ command: 'openUrl', url });
    }}>
      {label} <ExportOutlined />
    </a>
  );

  const markdownLink = ({ href, children }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => {
    if (href?.startsWith('#shortcut-')) {
      const commandId = href.slice('#shortcut-'.length);
      if (!Object.prototype.hasOwnProperty.call(shortcuts, commandId)) return <span>{children}</span>;
      return (
        <button className="help-shortcut" type="button"
          onClick={() => vscode.postMessage({ command: 'openCommand', commandId })}>
          {shortcuts[commandId]}
          <span>{children}</span>
          <RightOutlined />
        </button>
      );
    }
    if (href && /^https?:\/\//.test(href)) return external(href, children);
    return <span>{children}</span>;
  };

  return (
    <ConfigProvider theme={themeConfig}>
      <main className="help-guide">
        <header>
          <PageHeading title={t('helpPage.title')} />
          <Button type="primary" icon={offline ? <CompassOutlined /> : <FileTextOutlined />}
            onClick={() => {
              setIframeError(false);
              setViewMode(offline ? 'loading' : 'fallback');
            }}>
            {t(offline ? 'helpPage.online' : 'helpPage.offline')}
          </Button>
        </header>
        {offline ? (
          <>
            {iframeError && <Alert type="warning" showIcon title={t('helpPage.failed')} />}
            <section aria-label={t('helpPage.actions')}>
              {content
                ? <XMarkdown components={{ a: markdownLink }}>{content}</XMarkdown>
                : <p role="status">{t('helpPage.empty')} {external(rtdUrl, 'ReadTheDocs')}</p>}
            </section>
          </>
        ) : (
          <>
            {viewMode === 'loading' && (
              <div className="help-loading" role="status"><Spin />{t('helpPage.loading')}</div>
            )}
            <iframe
              hidden={viewMode === 'loading'}
              src={rtdUrl}
              onLoad={() => setViewMode('iframe')}
              onError={showFallback}
              title={t('helpPage.online')}
              sandbox="allow-same-origin allow-scripts allow-popups allow-forms allow-top-navigation-by-user-activation"
            />
          </>
        )}
        <footer aria-label={t('helpPage.resources')}>
          {offline && <h2>{t('helpPage.resources')}</h2>}
          {!offline && external(rtdUrl, t('helpPage.browser'))}
          {external(repository, <><GithubOutlined /> GitHub</>)}
          {external(`${repository}/issues`, <><QuestionCircleOutlined /> {t('helpPage.issues')}</>)}
        </footer>
      </main>
    </ConfigProvider>
  );
};
