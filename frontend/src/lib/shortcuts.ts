const KEY = "fylo-single-key-shortcuts";

export const singleKeyShortcutsEnabled = () => {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
};

export const setSingleKeyShortcuts = (enabled: boolean) => {
  try {
    if (enabled) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "off");
  } catch {
    // They stay as they are when the browser blocks storage
  }
};

/** False while someone is typing, or while a menu or dialog is open. */
export const canUseShortcut = (event: KeyboardEvent) =>
  !event.ctrlKey && !event.metaKey && !event.altKey && !event.defaultPrevented && singleKeyShortcutsEnabled() &&
  !(event.target instanceof Element && event.target.closest("input, textarea, select, [role='menu']")) &&
  !document.querySelector("dialog[open]");
