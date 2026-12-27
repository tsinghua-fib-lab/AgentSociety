import * as React from 'react';
import { useTranslation } from 'react-i18next';

interface ConfigPageErrorBoundaryProps {
  children: React.ReactNode;
}

interface ConfigPageErrorBoundaryState {
  error: Error | null;
}

export class ConfigPageErrorBoundary extends React.Component<
  ConfigPageErrorBoundaryProps,
  ConfigPageErrorBoundaryState
> {
  state: ConfigPageErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ConfigPageErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('ConfigPage render error:', error, info.componentStack);
  }

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    return <ConfigPageFailure />;
  }
}

function ConfigPageFailure() {
  const { t } = useTranslation();
  return (
    <div
      style={{
        minHeight: '100vh',
        padding: 24,
        fontFamily: 'var(--vscode-font-family, sans-serif)',
        background: 'var(--vscode-editor-background)',
        color: 'var(--vscode-editor-foreground, #ccc)',
      }}
    >
      <h2 style={{ marginBottom: 12, fontSize: 18 }}>{t('configPage.loadErrorTitle')}</h2>
      <p style={{ marginBottom: 12, opacity: 0.85 }}>{t('configPage.loadErrorHint')}</p>
    </div>
  );
}
