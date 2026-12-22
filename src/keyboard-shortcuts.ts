// Desktop keyboard shortcut matching and reference catalog for Wayline.
// Matches Google Maps' Ctrl+/ shortcut set where Wayline has the feature, while keeping Wayline's own Escape and / behaviour.

export type ShortcutAction =
  | 'help'
  | 'search'
  | 'toggle-menu'
  | 'toggle-panel'
  | 'locate'
  | 'share'
  | 'directions'
  | 'layer-satellite'
  | 'layer-transit'
  | 'layer-biking'
  | 'layer-terrain';

export type ShortcutEntry = { keys: string[]; label: string };
export type ShortcutGroup = { title: string; items: ShortcutEntry[] };

export const shortcutGroups: readonly ShortcutGroup[] = [
  {
    title: 'Everywhere',
    items: [
      { keys: ['←', '↑', '↓', '→'], label: 'Pan the map' },
      { keys: ['+', '−'], label: 'Zoom in and out' },
      { keys: ['/'], label: 'Jump to the search box' },
      { keys: ['Esc'], label: 'Close popup or active panel' },
      { keys: ['Ctrl', 'Shift', 'L'], label: 'Centre on your location' },
      { keys: ['Ctrl', 'Shift', 'E'], label: 'Copy link to current view, place, or route' },
      { keys: ['Ctrl', '/'], label: 'Show or hide keyboard shortcuts (also ?)' },
    ],
  },
  {
    title: 'Map and layers',
    items: [
      { keys: ['.'], label: 'Show or hide main menu' },
      { keys: [','], label: 'Show or hide side panel' },
      { keys: ['Ctrl', 'Shift', 'D'], label: 'Open Directions or add a destination' },
      { keys: ['Ctrl', 'Shift', '1'], label: 'Toggle Satellite map' },
      { keys: ['Ctrl', 'Shift', '3'], label: 'Toggle Transit layer' },
      { keys: ['Ctrl', 'Shift', '4'], label: 'Toggle Biking layer' },
      { keys: ['Ctrl', 'Shift', '5'], label: 'Toggle Terrain layer' },
      { keys: ['Shift', 'F10'], label: 'Open map menu at the centre of the map' },
    ],
  },
];

export type KeyEventLike = {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  target?: EventTarget | null;
};

/** True when keyboard focus is inside a text input, textarea, select, or editable region. */
export function isTypingTarget(target?: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; closest?: (s: string) => unknown };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.closest === 'function' && el.closest('[contenteditable="true"], [contenteditable=""]')) return true;
  return false;
}

/** Matches a global Wayline keyboard shortcut, returning undefined when typing or unmatched. */
export function matchKeyboardShortcut(event: KeyEventLike): ShortcutAction | undefined {
  if (event.isComposing || event.altKey) return undefined;
  if (isTypingTarget(event.target)) return undefined;

  const mod = event.ctrlKey || event.metaKey;
  // Many keyboards type /, . and , with Shift (/ is Shift+7 in Germany, Shift+: in France), so the key typed counts,
  // with or without Shift.
  if (mod && (event.key === '/' || (!event.shiftKey && event.code === 'Slash'))) {
    return 'help';
  }
  if (!mod) {
    if (event.key === '?') return 'help';
    if (event.key === '/') return 'search';
    if (event.key === '.') return 'toggle-menu';
    if (event.key === ',') return 'toggle-panel';
    return undefined;
  }
  if (mod && event.shiftKey) {
    const lower = event.key.toLowerCase();
    if (lower === 'l') return 'locate';
    if (lower === 'e') return 'share';
    if (lower === 'd') return 'directions';
    if (event.code === 'Digit1' || event.key === '1' || event.key === '!') return 'layer-satellite';
    if (event.code === 'Digit3' || event.key === '3' || event.key === '#') return 'layer-transit';
    if (event.code === 'Digit4' || event.key === '4' || event.key === '$') return 'layer-biking';
    if (event.code === 'Digit5' || event.key === '5' || event.key === '%') return 'layer-terrain';
  }
  return undefined;
}

/**
 * Whether a dialog is open, such as Share, Settings or an edit form. Keys pressed then belong to it, so Escape closes
 * the dialog and not the page or panel behind it.
 */
export function dialogOpen(root: Pick<ParentNode, 'querySelector'>) {
  return root.querySelector('dialog[open]') !== null;
}
