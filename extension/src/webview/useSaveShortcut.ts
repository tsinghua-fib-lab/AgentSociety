import * as React from 'react';

/** Let VS Code handle the shortcut when a dialog is active or the editor is clean. */
export function useSaveShortcut(enabled: boolean, save: () => void) {
  React.useEffect(() => {
    if (!enabled) { return; }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
        !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's' ||
        Array.from(document.querySelectorAll('[role="dialog"]')).some(dialog => dialog.getClientRects().length)) { return; }
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) { save(); }
    };
    // Handle the edit before the workbench forwards the shortcut to the text document.
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [enabled, save]);
}
