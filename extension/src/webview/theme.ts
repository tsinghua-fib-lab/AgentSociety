import * as React from 'react';
import { theme } from 'antd';
import type { ThemeConfig } from 'antd';
import './webview.css';

export const isAccent = (value: string) => /^#[a-f0-9]{6}$/i.test(value);

export function previewTheme(value: string): void {
  if (isAccent(value)) {
    const rgb = [1, 3, 5].map(i => Number.parseInt(value.slice(i, i + 2), 16));
    const mix = (target: number, ratio: number) => rgb.map(n => Math.round(n + (target - n) * ratio));
    const style = document.documentElement.style;
    // Keep the chosen hue while making links and button labels legible in both editor modes.
    for (const mode of ['light', 'dark']) {
      const dark = mode === 'dark';
      const set = (key: string, channels: number[]) => style.setProperty('--as-' + mode + '-' + key,
        '#' + channels.map(n => n.toString(16).padStart(2, '0')).join(''));
      let amount = 0;
      for (; amount < 100; amount += 2) {
        const linear = mix(dark ? 255 : 0, amount / 100).map(n =>
          n <= 10 ? n / 3294.6 : ((n / 255 + 0.055) / 1.055) ** 2.4);
        const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
        if (dark ? luminance >= 0.42 : luminance <= 0.12) { break; }
      }
      set('primary', mix(dark ? 255 : 0, amount / 100));
      set('hover', mix(dark ? 255 : 0, Math.min(1, amount / 100 + 0.14)));
      set('paper', mix(dark ? 20 : 249, 0.97));
      set('surface', mix(dark ? 32 : 255, dark ? 0.96 : 1));
      set('subtle', mix(dark ? 42 : 245, 0.94));
      set('line', mix(dark ? 68 : 220, 0.92));
      set('selection', mix(dark ? 45 : 248, dark ? 0.82 : 0.89));
    }
  }
  document.body.dataset.asTheme = value;
}

if (document.body?.dataset.asTheme) { previewTheme(document.body.dataset.asTheme); }
window.addEventListener('message', ({ data }) => {
  if (data?.type === 'extensionThemeChanged' && document.body.dataset.asTheme !== data.theme) {
    previewTheme(data.theme);
  }
});

export const UI = {
  radius: { control: 8, card: 12, panel: 15 },
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 },
} as const;

export interface VscodeThemePalette {
  editorBackground: string;
  editorForeground: string;
  descriptionForeground: string;
  panelBorder: string;
  inputBackground: string;
  inputForeground: string;
  inputBorder: string;
  buttonBackground: string;
  buttonForeground: string;
  buttonHoverBackground: string;
  linkForeground: string;
  errorForeground: string;
  warningForeground: string;
  successForeground: string;
  listHoverBackground: string;
  inactiveSelectionBackground: string;
  activeSelectionBackground: string;
  activeSelectionForeground: string;
  badgeBackground: string;
  badgeForeground: string;
  focusBorder: string;
  surfaceBackground: string;
  surfaceMuted: string;
  codeBlockBackground: string;
}

interface VscodeThemeState {
  isDark: boolean;
  isHighContrast: boolean;
  reduceMotion: boolean;
  palette: VscodeThemePalette;
}

const FONT_FAMILY = `var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif)`;

const FALLBACK_LIGHT = {
  editorBackground: '#ffffff',
  editorForeground: '#1f1f1f',
  descriptionForeground: '#666666',
  panelBorder: '#d9d9d9',
  inputBackground: '#ffffff',
  inputForeground: '#1f1f1f',
  inputBorder: '#d9d9d9',
  buttonBackground: '#2164ad',
  buttonForeground: '#ffffff',
  buttonHoverBackground: '#4096ff',
  linkForeground: '#2164ad',
  errorForeground: '#ff4d4f',
  warningForeground: '#ac670b',
  successForeground: '#168162',
  listHoverBackground: 'rgba(0, 0, 0, 0.04)',
  inactiveSelectionBackground: 'rgba(0, 0, 0, 0.06)',
  activeSelectionBackground: 'rgba(22, 119, 255, 0.12)',
  activeSelectionForeground: '#1f1f1f',
  badgeBackground: '#d9d9d9',
  badgeForeground: '#1f1f1f',
  focusBorder: '#1677ff',
  surfaceBackground: '#f7f7f7',
  surfaceMuted: '#fafafa',
  codeBlockBackground: '#f5f5f5',
};

const FALLBACK_DARK = {
  editorBackground: '#1e1e1e',
  editorForeground: '#d4d4d4',
  descriptionForeground: '#9d9d9d',
  panelBorder: '#3c3c3c',
  inputBackground: '#252526',
  inputForeground: '#d4d4d4',
  inputBorder: '#3c3c3c',
  buttonBackground: '#2164ad',
  buttonForeground: '#ffffff',
  buttonHoverBackground: '#4096ff',
  linkForeground: '#4da3ff',
  errorForeground: '#ff7875',
  warningForeground: '#ffc53d',
  successForeground: '#73d13d',
  listHoverBackground: 'rgba(255, 255, 255, 0.06)',
  inactiveSelectionBackground: 'rgba(255, 255, 255, 0.08)',
  activeSelectionBackground: 'rgba(22, 119, 255, 0.22)',
  activeSelectionForeground: '#ffffff',
  badgeBackground: '#4d4d4d',
  badgeForeground: '#ffffff',
  focusBorder: '#4096ff',
  surfaceBackground: '#252526',
  surfaceMuted: '#2d2d30',
  codeBlockBackground: '#1f1f1f',
};

const readCssVar = (styles: CSSStyleDeclaration, name: string, fallback: string): string => {
  const value = styles.getPropertyValue(name).trim();
  return value || fallback;
};

const readThemeState = (): VscodeThemeState => {
  const classList = document.body?.classList;
  const hasExplicitThemeClass = Boolean(
    classList?.contains('vscode-light') ||
    classList?.contains('vscode-dark') ||
    classList?.contains('vscode-high-contrast') ||
    classList?.contains('vscode-high-contrast-light')
  );
  const prefersDark = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false;
  const isDark = Boolean(
    classList?.contains('vscode-dark') ||
    classList?.contains('vscode-high-contrast') ||
    (!hasExplicitThemeClass && prefersDark)
  );
  const isHighContrast = Boolean(
    classList?.contains('vscode-high-contrast') ||
    classList?.contains('vscode-high-contrast-light')
  );
  const fallbacks = isDark ? FALLBACK_DARK : FALLBACK_LIGHT;
  const styles = getComputedStyle(document.body ?? document.documentElement);

  // The webviews and Ant Design share the site colors. High contrast uses the editor palette.
  const color = (name: string, editorVar: string, fallback: string) =>
    readCssVar(styles, '--as-' + name, readCssVar(styles, editorVar, fallback));

  return {
    isDark,
    isHighContrast,
    reduceMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    palette: {
      editorBackground: color('paper', '--vscode-editor-background', fallbacks.editorBackground),
      editorForeground: color('ink', '--vscode-editor-foreground', fallbacks.editorForeground),
      descriptionForeground: color('muted', '--vscode-descriptionForeground', fallbacks.descriptionForeground),
      panelBorder: isHighContrast
        ? readCssVar(styles, '--vscode-contrastBorder', fallbacks.editorForeground)
        : color('line', '--vscode-panel-border', fallbacks.panelBorder),
      inputBackground: color('surface', '--vscode-input-background', fallbacks.inputBackground),
      inputForeground: color('ink', '--vscode-input-foreground', fallbacks.inputForeground),
      inputBorder: color('line', '--vscode-input-border', fallbacks.inputBorder),
      buttonBackground: color('primary', '--vscode-button-background', fallbacks.buttonBackground),
      buttonForeground: color('on-primary', '--vscode-button-foreground', fallbacks.buttonForeground),
      buttonHoverBackground: color('hover', '--vscode-button-hoverBackground', fallbacks.buttonHoverBackground),
      linkForeground: color('accent', '--vscode-textLink-foreground', fallbacks.linkForeground),
      errorForeground: readCssVar(styles, '--vscode-errorForeground', fallbacks.errorForeground),
      warningForeground: color('ochre', '--vscode-editorWarning-foreground', fallbacks.warningForeground),
      successForeground: color('teal', '--vscode-testing-iconPassed', fallbacks.successForeground),
      listHoverBackground: color('subtle', '--vscode-list-hoverBackground', fallbacks.listHoverBackground),
      inactiveSelectionBackground: readCssVar(
        styles,
        '--vscode-editor-inactiveSelectionBackground',
        fallbacks.inactiveSelectionBackground
      ),
      activeSelectionBackground: color('selection', '--vscode-list-activeSelectionBackground', fallbacks.activeSelectionBackground),
      activeSelectionForeground: readCssVar(
        styles,
        '--vscode-list-activeSelectionForeground',
        fallbacks.activeSelectionForeground
      ),
      badgeBackground: readCssVar(styles, '--vscode-badge-background', fallbacks.badgeBackground),
      badgeForeground: readCssVar(styles, '--vscode-badge-foreground', fallbacks.badgeForeground),
      focusBorder: readCssVar(styles, '--vscode-focusBorder', fallbacks.focusBorder),
      surfaceBackground: color('surface', '--vscode-sideBar-background', fallbacks.surfaceBackground),
      surfaceMuted: color('surface', '--vscode-editorWidget-background', fallbacks.surfaceMuted),
      codeBlockBackground: color(
        'subtle',
        '--vscode-textCodeBlock-background',
        fallbacks.codeBlockBackground
      ),
    },
  };
};

export const useVscodeTheme = (): VscodeThemeState & { themeConfig: ThemeConfig } => {
  const [themeState, setThemeState] = React.useState<VscodeThemeState>(() => readThemeState());

  React.useEffect(() => {
    let frameId = 0;

    const scheduleUpdate = () => {
      if (frameId) {
        cancelAnimationFrame(frameId);
      }
      frameId = requestAnimationFrame(() => {
        setThemeState(readThemeState());
      });
    };

    scheduleUpdate();

    const observer = new MutationObserver(scheduleUpdate);
    if (document.body) {
      observer.observe(document.body, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-as-theme'],
      });
    }

    const mediaQueries = ['(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)']
      .map((query) => window.matchMedia(query));
    mediaQueries.forEach((query) => query.addEventListener('change', scheduleUpdate));

    window.addEventListener('focus', scheduleUpdate);

    return () => {
      observer.disconnect();
      if (frameId) {
        cancelAnimationFrame(frameId);
      }
      mediaQueries.forEach((query) => query.removeEventListener('change', scheduleUpdate));
      window.removeEventListener('focus', scheduleUpdate);
    };
  }, []);

  const { isDark, isHighContrast, reduceMotion, palette } = themeState;

  const themeConfig = React.useMemo<ThemeConfig>(
    () => ({
      algorithm: isDark ? theme.darkAlgorithm : theme.defaultAlgorithm,
      token: {
        colorPrimary: palette.buttonBackground,
        colorInfo: palette.linkForeground,
        colorLink: palette.linkForeground,
        colorPrimaryHover: palette.buttonHoverBackground,
        colorSuccess: palette.successForeground,
        colorWarning: palette.warningForeground,
        colorError: palette.errorForeground,
        colorTextBase: palette.editorForeground,
        colorText: palette.editorForeground,
        colorTextHeading: palette.editorForeground,
        colorTextSecondary: palette.descriptionForeground,
        colorTextDescription: palette.descriptionForeground,
        colorTextTertiary: palette.descriptionForeground,
        colorBgBase: palette.editorBackground,
        colorBgContainer: isHighContrast ? palette.editorBackground : palette.inputBackground,
        colorBgElevated: isHighContrast ? palette.editorBackground : palette.surfaceMuted,
        colorBorder: isHighContrast ? palette.focusBorder : palette.panelBorder,
        colorBorderSecondary: isHighContrast ? palette.focusBorder : palette.panelBorder,
        colorFillSecondary: palette.listHoverBackground,
        colorFillTertiary: palette.inactiveSelectionBackground,
        controlItemBgHover: palette.listHoverBackground,
        controlItemBgActive: palette.activeSelectionBackground,
        controlItemBgActiveHover: palette.activeSelectionBackground,
        borderRadius: UI.radius.control,
        borderRadiusSM: UI.radius.control,
        borderRadiusLG: UI.radius.panel,
        controlHeight: 31,
        controlHeightSM: 26,
        controlHeightLG: 36,
        fontSize: 13,
        fontSizeSM: 13,
        lineHeight: 1.55,
        fontFamily: FONT_FAMILY,
        motion: !reduceMotion,
        ...(isHighContrast ? { boxShadow: 'none', boxShadowSecondary: 'none' } : {}),
      },
      components: {
        Button: { primaryColor: palette.buttonForeground, defaultShadow: 'none', primaryShadow: 'none', dangerShadow: 'none', paddingInline: 11, paddingInlineSM: 8 },
        Card: { borderRadiusLG: UI.radius.panel, headerFontSize: 14, headerHeight: 44, paddingLG: 16 },
        Modal: { borderRadiusLG: UI.radius.panel },
        Alert: { borderRadiusLG: UI.radius.card },
        Collapse: { borderRadiusLG: UI.radius.card, headerPadding: '10px 14px' },
        Tabs: { horizontalItemGutter: 24, titleFontSize: 13, itemSelectedColor: palette.linkForeground, inkBarColor: palette.linkForeground },
        Form: { itemMarginBottom: 16 },
        Table: { borderRadiusLG: UI.radius.card, headerBg: palette.surfaceBackground },
      },
    }),
    [isDark, isHighContrast, reduceMotion, palette]
  );

  return {
    ...themeState,
    themeConfig,
  };
};
