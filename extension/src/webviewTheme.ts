import * as vscode from 'vscode';
import { localize } from './i18n';

const themes = ['pine', 'ocean', 'iris', 'clay', 'vscode', 'custom'] as const;
type Theme = typeof themes[number];
const panels = new Set<vscode.WebviewPanel>();

function preference(): Theme {
  const value = vscode.workspace.getConfiguration('aiSocialScientist').get<Theme>('colorTheme');
  return value && themes.includes(value) ? value : 'pine';
}

const hex = /^#[\da-f]{6}$/i;

function customColor(): string {
  const color = vscode.workspace.getConfiguration('aiSocialScientist').get<string>('customColor');
  return color && hex.test(color) ? color : '#256058';
}

export function currentTheme(): string {
  const theme = preference();
  return theme === 'custom' ? customColor() : theme;
}

export async function saveColorTheme(value: string): Promise<void> {
  const config = vscode.workspace.getConfiguration('aiSocialScientist');
  const custom = hex.test(value);
  if (!custom && !themes.includes(value as Theme)) { return; }
  if (custom && value !== customColor()) {
    await config.update('customColor', value, vscode.ConfigurationTarget.Global);
  }
  const next = custom ? 'custom' : value;
  if (preference() !== next) {
    await config.update('colorTheme', next, vscode.ConfigurationTarget.Global);
  }
}

function applyTheme(theme: string) {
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
      if (event.affectsConfiguration('aiSocialScientist.colorTheme') ||
          event.affectsConfiguration('aiSocialScientist.customColor')) {
        applyTheme(currentTheme());
      }
    }),
    vscode.commands.registerCommand('aiSocialScientist.selectColorTheme', async () => {
      const current = preference();
      const items = [current, ...themes.filter(theme => theme !== current)].map(theme => ({
        theme,
        label: localize('colorTheme.' + theme),
        description: theme === current ? localize('colorTheme.current') : undefined,
      }));
      try {
        const selected = await vscode.window.showQuickPick(items, {
          placeHolder: localize('colorTheme.preview'),
          onDidSelectItem: (item: typeof items[number]) => applyTheme(item.theme === 'custom' ? customColor() : item.theme),
        });
        if (selected?.theme === 'custom') {
          const value = await vscode.window.showInputBox({
            title: localize('colorTheme.custom'), value: customColor(),
            validateInput: input => hex.test(input) ? undefined : '#RRGGBB',
          });
          if (value) { await saveColorTheme(value); }
        } else if (selected) {
          await saveColorTheme(selected.theme);
        }
      } finally {
        applyTheme(currentTheme());
      }
    })
  );
}
