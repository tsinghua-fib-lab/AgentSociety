import * as React from 'react';
import { useSaveShortcut } from './useSaveShortcut';
import { PageHeading } from './PageHeading';
import { Alert, Button, Space } from 'antd';
import { SaveOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

type Snapshot = { text: string; version: number };
type Host = { postMessage(message: object): void };

export function useJsonDraft<T extends object>(
  vscode: Host, valid: (value: T) => boolean, onLoad?: (data: any) => void
) {
  const [source, setSource] = React.useState<Snapshot>();
  const [raw, setRaw] = React.useState<string>();
  const [draft, setDraft] = React.useState<T>();
  const [state, setState] = React.useState<'idle' | 'saving' | 'failed' | 'saved'>('idle');
  const [loaded, setLoaded] = React.useState(false);

  React.useEffect(() => {
    const receive = ({ data }: MessageEvent) => {
      if (!['initialData', 'update', 'saveResult'].includes(data.command)) { return; }
      setSource({ text: data.text.replace(/\r\n/g, '\n'), version: data.version });
      if (data.command === 'initialData') {
        onLoad?.(data);
        setLoaded(true);
      }
      if (data.command === 'saveResult') {
        setState(data.success ? 'saved' : 'failed');
        if (data.success) { setDraft(undefined); }
      } else {
        setState(prev => prev === 'saved' ? 'idle' : prev);
      }
    };
    window.addEventListener('message', receive);
    vscode.postMessage({ command: 'requestData' });
    return () => window.removeEventListener('message', receive);
  }, [vscode, onLoad]);

  const file = React.useMemo(() => {
    try {
      const value = JSON.parse(source?.text || '{}');
      if (value && typeof value === 'object' && !Array.isArray(value) && valid(value)) { return value as T; }
    } catch {
      // Leave malformed files untouched until repaired in the text editor.
    }
    return undefined;
  }, [source, valid]);
  const content = React.useMemo(() => JSON.stringify(draft, null, 2), [draft]);
  const saving = state === 'saving';
  const changed = !!draft && !saving && source?.text !== raw && source?.text !== content;
  return {
    loaded, value: draft ?? file, saving,
    update(next: T) {
      if (saving) { return; }
      if (!draft) { setRaw(source?.text); }
      setState('idle');
      setDraft(next);
    },
    controls: {
      state, changed, dirty: !!draft, invalid: !file,
      restore() { setDraft(undefined); setState('idle'); },
      save() {
        if (!draft || saving || changed || !file) { return; }
        setState('saving');
        vscode.postMessage({ command: 'save', content, version: source?.version });
      },
    },
  };
}

export function JsonEditorHeader({ name, controls }: {
  name: 'simSettings' | 'initConfig';
  controls: ReturnType<typeof useJsonDraft>['controls'];
}) {
  const { t } = useTranslation();
  const { state, changed, dirty, invalid, restore, save } = controls;
  const canSave = dirty && !changed && !invalid && state !== 'saving';
  useSaveShortcut(canSave, save);
  const error = invalid ? 'invalid' : changed ? 'changed' : state === 'failed' ? 'failed' : null;
  return (
    <>
      <header className="as-settings-header">
        <PageHeading
          title={t(name + '.title')}
          description={t(name === 'initConfig' ? 'initConfig.subtitle' : 'simSettings.description')}
        />
        <Space wrap>
          <span role="status">{state === 'saved' ? t(name + '.saved') : dirty ? t('documentEditor.dirty') : ''}</span>
          <Button disabled={!dirty || state === 'saving'} onClick={restore}>
            {t(changed ? 'documentEditor.reload' : 'documentEditor.restore')}
          </Button>
          <Button type="primary" icon={<SaveOutlined />} aria-keyshortcuts="Control+S Meta+S" disabled={!canSave}
            loading={state === 'saving'} onClick={save}>{t(name + '.save')}</Button>
        </Space>
      </header>
      {error && <Alert showIcon type="error" message={t('documentEditor.' + error)} style={{ marginBottom: 16 }} />}
    </>
  );
}
