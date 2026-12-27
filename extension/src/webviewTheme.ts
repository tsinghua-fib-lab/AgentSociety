import * as vscode from 'vscode';
import { localize } from './i18n';

const themes = ['pine', 'ocean', 'iris', 'clay', 'vscode'] as const;
type Theme = typeof themes[number];
const panels = new Set<vscode.WebviewPanel>();

export function currentTheme(): Theme {
  const value = vscode.workspace.getConfiguration('aiSocialScientist').get<Theme>('colorTheme');
  return value && themes.includes(value) ? value : 'pine';
}

function applyTheme(theme: Theme) {
  for (const panel of panels) {
    if (panel.visible) {
      void panel.webview.postMessage({ type: 'extensionThemeChanged', theme });
    }
  }
}

/** Update existing views in place so switching colors never reloads a form. */
export function syncWebviewTheme(panel: vscode.WebviewPanel) {
  panels.add(panel);
  const show = panel.onDidChangeViewState(() => {
    if (panel.visible) {
      void panel.webview.postMessage({ type: 'extensionThemeChanged', theme: currentTheme() });
    }
  });
  panel.onDidDispose(() => {
    panels.delete(panel);
    show.dispose();
  });
}

export function registerColorTheme(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('aiSocialScientist.colorTheme')) {
        applyTheme(currentTheme());
      }
    }),
    vscode.commands.registerCommand('aiSocialScientist.selectColorTheme', async () => {
      const current = currentTheme();
      const items = [current, ...themes.filter(theme => theme !== current)].map(theme => ({
        theme,
        label: localize('colorTheme.' + theme),
        description: theme === current ? localize('colorTheme.current') : undefined,
      }));
      try {
        const selected = await vscode.window.showQuickPick(items, {
          placeHolder: localize('colorTheme.preview'),
          onDidSelectItem: (item: typeof items[number]) => applyTheme(item.theme),
        });
        if (selected && selected.theme !== current) {
          await vscode.workspace.getConfiguration('aiSocialScientist')
            .update('colorTheme', selected.theme, vscode.ConfigurationTarget.Global);
        }
      } finally {
        applyTheme(currentTheme());
      }
    })
  );
}
