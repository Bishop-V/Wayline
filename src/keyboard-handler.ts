// Global desktop keyboard handling: modal dialog gates, Escape dismissal priority,
// typing-to-search from recent searches, and shortcut action dispatch.
import { dialogOpen, matchKeyboardShortcut } from './keyboard-shortcuts';
import type { ShortcutAction } from './keyboard-shortcuts';

export type EscapeStep = () => boolean;

export type KeyboardHost = {
  shortcutsDialogOpen: () => boolean;
  closeShortcutsDialog: () => void;
  mapMenuOpen: () => boolean;
  closeMapMenu: () => void;
  isRecentSearchFocused: () => boolean;
  focusRecentSearchInput: () => void;
  /** True when the full map editor (or another overlay) makes the main panels inert. */
  isInert: () => boolean;
  /** False when the map details popover or right-click menu owns Escape itself. */
  canEscape: () => boolean;
  /** Ordered Escape dismissal steps; the first step returning true handles the key. */
  escapeSteps: readonly EscapeStep[];
  actions: Record<ShortcutAction, () => void>;
  root?: Pick<ParentNode, 'querySelector'>;
};

function isPrintableKey(event: KeyboardEvent) {
  return event.key.length === 1
    && event.key !== ' '
    && !event.ctrlKey
    && !event.metaKey
    && !event.altKey
    && !event.isComposing;
}

function handleOpenDialog(event: KeyboardEvent, host: KeyboardHost): boolean {
  if (host.shortcutsDialogOpen()) {
    if (matchKeyboardShortcut(event) === 'help') {
      event.preventDefault();
      host.closeShortcutsDialog();
    }
    return true;
  }
  if (host.mapMenuOpen()) {
    if (matchKeyboardShortcut(event) === 'toggle-menu') {
      event.preventDefault();
      host.closeMapMenu();
    }
    return true;
  }
  return dialogOpen(host.root ?? document);
}

function handleEscape(event: KeyboardEvent, host: KeyboardHost) {
  for (const step of host.escapeSteps) {
    if (step()) {
      event.preventDefault();
      return;
    }
  }
}

export function createKeyboardHandler(host: KeyboardHost) {
  return function onKeydown(event: KeyboardEvent) {
    if (handleOpenDialog(event, host)) return;
    if (host.isRecentSearchFocused() && isPrintableKey(event)) {
      host.focusRecentSearchInput();
    }
    if (host.isInert()) return;
    if (event.key === 'Escape' && host.canEscape()) {
      handleEscape(event, host);
      return;
    }
    const action = matchKeyboardShortcut(event);
    if (!action) return;
    event.preventDefault();
    host.actions[action]();
  };
}
