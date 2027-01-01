import * as React from 'react';
import { Button } from 'antd';
import { CloseOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { AgentSection } from './AgentHub';
import { useAgentPreferences } from './agentPreferences';
import type { GuideTarget } from './ConfigSetupWizard';

const actions: Record<GuideTarget, string[]> = {
  python: ['scan', 'environment', 'validate', 'save'],
  literature: ['literatureSearchMcpUrl', 'literatureSearchApiKey', 'validate', 'save'],
  models: ['coder', 'coderConnection', 'coderLlmModel', 'validate', 'save'],
  embedding: ['vectorConnection', 'embeddingModel', 'embeddingDims', 'validate', 'save'],
  easypaper: ['writing', 'llmModelName', 'vision', 'savePaper'],
  claude: ['client', 'account', 'provider', 'usage'],
};

type Props = {
  t: TFunction;
  target: GuideTarget;
  gatewaySection: AgentSection;
  verified: boolean;
  onExit: () => void;
  onReturn: () => void;
};

/** Keep the actual settings usable while pointing out one action at a time. */
export function FeatureWalkthrough({ t, target, gatewaySection, verified, onExit, onReturn }: Props) {
  const [index, setIndex] = React.useState(0);
  const [inherited, setInherited] = React.useState(false);
  const { tool } = useAgentPreferences();
  const steps = target !== 'claude' ? actions[target]
    : gatewaySection !== 'providers' ? [gatewaySection]
    : tool === 'antigravity' ? ['client', 'googleAccount', 'accounts', 'usage']
    : actions.claude;
  const action = steps[index];
  const last = index === steps.length - 1;
  const hint = action === 'save' && target === 'literature' ? 'saveLiterature'
    : action === 'validate' ? (verified ? 'verified' : 'validate.' + target) : action;
  const guide = (key: string) => t('configPage.setupGuide.' + key);
  const panel = React.useRef<HTMLElement>(null);

  React.useEffect(() => {
    const root = panel.current?.closest('.as-config');
    if (!root) { return; }
    let field: HTMLElement | undefined;
    // Editing a provider or retrying validation can replace the highlighted control.
    const highlight = () => {
      const candidates = root.querySelectorAll<HTMLElement>(`[data-guide="${action}"], #${action}`);
      const visible = Array.from(candidates).find(element => element.getClientRects().length);
      if (target === 'models') {
        const usesDefault = !!root.querySelector('.as-coder-default');
        setInherited(usesDefault);
        if (usesDefault) { setIndex(0); }
      }
      const next = visible?.hasAttribute('data-guide')
        ? visible : visible?.closest<HTMLElement>('.ant-form-item') ?? visible;
      if (field === next && field?.classList.contains('as-guide-highlight')) { return; }
      field?.classList.remove('as-guide-highlight');
      field = next ?? undefined;
      field?.classList.add('as-guide-highlight');
      field?.scrollIntoView({ block: 'nearest' });
    };
    highlight();
    const observer = new MutationObserver(highlight);
    observer.observe(root, { childList: true, subtree: true, attributeFilter: ['class', 'hidden'] });
    return () => {
      observer.disconnect();
      field?.classList.remove('as-guide-highlight');
    };
  }, [action, target]);

  return (
    <aside className="as-walkthrough" ref={panel} aria-label={guide('wizardTitle')}>
      <div aria-live="polite">
        <strong>{guide(target)} · {index + 1} / {steps.length}</strong>
        <p>{guide('actions.' + hint)}</p>
      </div>
      <div>
        {steps.length > 1 && (
          <Button type="text" onClick={index ? () => setIndex(index - 1) : onReturn}>
            {guide(index ? 'actionPrev' : 'returnWizard')}
          </Button>
        )}
        <Button type="primary" disabled={inherited || (action === 'validate' && !verified)} onClick={last ? onReturn : () => setIndex(index + 1)}>
          {guide(last ? 'returnWizard' : 'next')}
        </Button>
        <Button type="text" icon={<CloseOutlined />} aria-label={guide('stopHints')} onClick={onExit} />
      </div>
    </aside>
  );
}
