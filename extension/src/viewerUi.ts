/** Shared reading surfaces and toolbars for the native file viewers. */
const viewerTheme = `
  body.vscode-light {
    --viewer-paper: #f5f6f6;
    --viewer-ink: #242e32;
    --viewer-muted: #586569;
    --viewer-line: #d8dedf;
    --viewer-surface: #fff;
    --viewer-action: #365e69;
    --viewer-on-action: #fff;
    --viewer-hover: #294a54;
  }
  body.vscode-dark {
    --viewer-paper: #171d20;
    --viewer-ink: #e7ebf1;
    --viewer-muted: #b7c2d0;
    --viewer-line: #3b4859;
    --viewer-surface: #20282c;
    --viewer-action: #a1c9d1;
    --viewer-on-action: #171d20;
    --viewer-hover: #b7dbe1;
  }
  body:is(.vscode-light, .vscode-dark) {
    color: var(--viewer-ink);
    background: var(--viewer-paper);
    font-variant-numeric: tabular-nums;
  }

  :focus-visible { outline: 2px solid var(--vscode-focusBorder, Highlight); outline-offset: 2px; }
  @media (prefers-reduced-motion: no-preference) {
    button { transition: background-color 150ms ease, border-color 150ms ease; }
  }
`;

export const viewerStyles = `
  ${viewerTheme}
  * { box-sizing: border-box; }
  html { overflow-y: scroll; }
  body { font: 13px/1.6 var(--vscode-font-family, system-ui); color: var(--vscode-editor-foreground, CanvasText);
    background: var(--vscode-editor-background, Canvas); overflow-wrap: anywhere; margin: 0 auto; padding: 20px 24px; max-width: 1200px; }
  body h1, body :is(.toolbar, .header) h1 {
    font: 600 17px/1.45 var(--vscode-font-family, system-ui);
    margin: 0; letter-spacing: -.01em;
  }
  body h1::before {
    content: ""; display: inline-block; vertical-align: -.08em; margin-right: 9px;
    width: 4px; height: 1em; border-radius: 3px; background: var(--viewer-action, Highlight);
  }
  body > :is(.header, .head, .toolbar:has(h1)), body > .container > .header {
    display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap;
    gap: 12px; margin: 0 0 16px; padding: 0 0 14px; border-bottom: 1px solid var(--viewer-line, #8885);
  }
  body :is(.source-path, .path, .sub, .subtitle) {
    font-size: 13px; color: var(--viewer-muted, var(--vscode-descriptionForeground)); margin-top: 4px;
    overflow-wrap: anywhere;
  }
  body :is(.wrap, #tree, .panel, .card, .summary, .info-grid, .step, .entry) {
    border-radius: 11px; border: 1px solid var(--viewer-line, #8885);
    background: var(--viewer-surface, var(--vscode-editor-background));
  }
  #tree, .info-grid { padding: 14px 18px; }
  [role=alert] { color: var(--vscode-errorForeground, #a43236); }
  button, input, summary { font: inherit; color: inherit; }
  button, summary { cursor: pointer; }
  button:disabled { opacity: .65; cursor: default; }
  .tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 12px 0; }
  body :is(.tools button, .copy-btn, .btn, .head .toolbar button, .batch-btn, .snippet-btn) {
    color: var(--viewer-ink, ButtonText); background: var(--viewer-surface, ButtonFace);
    border: 1px solid var(--viewer-line, #8885); border-radius: 7px; font: inherit;
    height: 32px; padding: 0 10px; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  body :is(.tools button, .copy-btn, .btn, .head .toolbar button, .batch-btn, .snippet-btn):hover:enabled {
    border-color: var(--viewer-action, Highlight);
    background: color-mix(in srgb, var(--viewer-action, Highlight) 7%, var(--viewer-surface, Canvas));
  }
  body :is(.tools button.primary, .batch-btn.primary, .copy-btn:not(.secondary)) {
    background: var(--viewer-action, Highlight); color: var(--viewer-on-action, HighlightText);
    border-color: transparent;
  }
  body :is(.tools button.primary, .batch-btn.primary, .copy-btn:not(.secondary)):hover:enabled {
    background: var(--viewer-hover, Highlight);
  }
  body :is(.tools input, .search-box input, .ingest-bar input, .sort-select) {
    min-width: 0; height: 32px; background: var(--viewer-surface, Canvas); color: var(--viewer-ink, CanvasText);
    border: 1px solid var(--viewer-line, #8885); padding: 4px 10px; border-radius: 7px;
  }
  .tools input { flex: 1 1 200px; }
  output { color: var(--viewer-muted, var(--vscode-descriptionForeground)); min-width: 9ch; text-align: end; }
  .copy-notice {
    position: fixed; bottom: 16px; inset-inline: 0; margin: auto; width: fit-content;
    max-width: calc(100% - 32px); z-index: 5; pointer-events: none;
    background: var(--viewer-ink, CanvasText); color: var(--viewer-paper, Canvas);
    padding: 7px 14px; border-radius: 9px;
  }
  .copy-notice:empty { display: none; }
  @media (max-width: 540px) { body { padding: 12px; } }
  @media (forced-colors: active) { button { border: 1px solid ButtonText; } }
`;

export function scriptValue(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

export function clipboardScript(zh: boolean): string {
  return `
    const copyNotice = document.createElement('div');
    copyNotice.className = 'copy-notice';
    copyNotice.setAttribute('role', 'status');
    document.body.appendChild(copyNotice);
    let copyTimer;
    async function copyText(button, text) {
      button.disabled = true;
      try {
        await navigator.clipboard.writeText(text);
        copyNotice.textContent = '${zh ? '已复制' : 'Copied'}';
      } catch {
        copyNotice.textContent = '${zh ? '无法复制，请检查剪贴板权限' : 'Check clipboard permission'}';
      } finally {
        button.disabled = false;
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { copyNotice.textContent = ''; }, 1800);
      }
    }`;
}
