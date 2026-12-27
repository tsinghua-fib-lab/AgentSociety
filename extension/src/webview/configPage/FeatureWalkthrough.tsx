import * as React from 'react';
import { Button } from 'antd';
import { CloseOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { GuideTarget } from './ConfigSetupWizard';

const actions: Record<GuideTarget, string[]> = {
  python: ['environment', 'validate', 'save'],
  literature: ['reader', 'validate', 'save'],
  models: ['coder', 'validate', 'save'],
  embedding: ['vector', 'validate', 'save'],
  easypaper: ['writing', 'vision', 'savePaper'],
  claude: ['client', 'provider', 'routing'],
};

type Props = {
  t: TFunction;
  target: GuideTarget;
  verified: boolean;
  onExit: () => void;
  onReturn: () => void;
};

/** Keep the actual settings usable while pointing out one action at a time. */
export function FeatureWalkthrough({ t, target, verified, onExit, onReturn }: Props) {
  const [position, setPosition] = React.useState(0);
  const steps = actions[target];
  const index = steps[position] === 'validate' && verified ? position + 1 : position;
  const action = steps[index];
  const last = index === steps.length - 1;
  const hint = action === 'validate' ? 'validate.' + target : action;
  const guide = (key: string) => t('configPage.setupGuide.' + key);
  const panel = React.useRef<HTMLElement>(null);

  React.useEffect(() => {
    const root = panel.current?.closest('.as-config');
    if (!root) return;
    let field: HTMLElement | undefined;
    // Editing a provider or retrying validation can replace the highlighted control.
    const highlight = () => {
      const candidates = root.querySelectorAll<HTMLElement>('[data-guide="' + action + '"]');
      const next = Array.from(candidates).find(element => element.getClientRects().length)
        ?? (target === 'models' ? root.querySelector<HTMLElement>('.as-coder-default') : null);
      if (field === next) return;
      field?.classList.remove('as-guide-highlight');
      field = next ?? undefined;
      field?.classList.add('as-guide-highlight');
      field?.scrollIntoView({ block: 'nearest' });
    };
    highlight();
    const observer = new MutationObserver(highlight);
    observer.observe(root, { childList: true, subtree: true });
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
        <Button type="text" onClick={position ? () => setPosition(position - 1) : onReturn}>
          {guide(index ? 'actionPrev' : 'returnWizard')}
        </Button>
        <Button type="primary" disabled={action === 'validate'} onClick={last ? onReturn : () => setPosition(position + 1)}>
          {guide(last ? 'returnWizard' : 'next')}
        </Button>
        <Button type="text" icon={<CloseOutlined />} aria-label={guide('stopHints')} onClick={onExit} />
      </div>
    </aside>
  );
}
