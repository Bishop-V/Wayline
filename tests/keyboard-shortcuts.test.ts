import assert from 'node:assert/strict';
import test from 'node:test';
import { dialogOpen, isTypingTarget, matchKeyboardShortcut, shortcutGroups } from '../src/keyboard-shortcuts.ts';

function keyEvent(overrides: Partial<Parameters<typeof matchKeyboardShortcut>[0]> = {}) {
  return {
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
    target: null,
    ...overrides,
  };
}

test('matchKeyboardShortcut handles Ctrl+/ and ? for the shortcuts dialog', () => {
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '/', code: 'Slash', ctrlKey: true })), 'help');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '/', code: 'Slash', metaKey: true })), 'help');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '?', shiftKey: true })), 'help');
});

test('matchKeyboardShortcut handles /, ., , and Ctrl+Shift control shortcuts', () => {
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '/' })), 'search');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '.' })), 'toggle-menu');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: ',' })), 'toggle-panel');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: 'L', ctrlKey: true, shiftKey: true })), 'locate');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: 'e', metaKey: true, shiftKey: true })), 'share');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: 'D', ctrlKey: true, shiftKey: true })), 'directions');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '!', code: 'Digit1', ctrlKey: true, shiftKey: true })), 'layer-satellite');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '#', code: 'Digit3', ctrlKey: true, shiftKey: true })), 'layer-transit');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '$', code: 'Digit4', ctrlKey: true, shiftKey: true })), 'layer-biking');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '%', code: 'Digit5', ctrlKey: true, shiftKey: true })), 'layer-terrain');
});

test('matchKeyboardShortcut ignores typing targets, IME composition, and Alt combinations', () => {
  const inputTarget = { tagName: 'INPUT' } as unknown as EventTarget;
  const textareaTarget = { tagName: 'TEXTAREA' } as unknown as EventTarget;
  const editableTarget = { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget;

  assert.equal(isTypingTarget(inputTarget), true);
  assert.equal(isTypingTarget(textareaTarget), true);
  assert.equal(isTypingTarget(editableTarget), true);
  assert.equal(isTypingTarget({ tagName: 'BUTTON' } as unknown as EventTarget), false);

  assert.equal(matchKeyboardShortcut(keyEvent({ key: '/', target: inputTarget })), undefined);
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '?', shiftKey: true, target: textareaTarget })), undefined);
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '.', target: editableTarget })), undefined);
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '/', isComposing: true })), undefined);
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '.', altKey: true })), undefined);
});

test('shortcutGroups exposes non-empty Everywhere and Map groups', () => {
  assert.ok(shortcutGroups.length >= 2);
  for (const group of shortcutGroups) {
    assert.ok(group.title.length > 0);
    assert.ok(group.items.length > 0);
  }
});

test('keys belong to an open dialog, such as Share, and not to the page behind it', () => {
  const asked: string[] = [];
  const page = (open: boolean) => ({ querySelector: (selector: string) => (asked.push(selector), open ? {} as Element : null) });
  assert.equal(dialogOpen(page(true)), true);
  assert.equal(dialogOpen(page(false)), false);
  assert.deepEqual(asked, ['dialog[open]', 'dialog[open]']);
});

test('/, . and , work on keyboards that type them with Shift', () => {
  // German: / is Shift+7. French: / is Shift+: and . is Shift+;.
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '/', code: 'Digit7', shiftKey: true })), 'search');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '/', code: 'Period', shiftKey: true })), 'search');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '.', code: 'Comma', shiftKey: true })), 'toggle-menu');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: ',', shiftKey: true })), 'toggle-panel');
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '/', code: 'Digit7', ctrlKey: true, shiftKey: true })), 'help');
  // On a US keyboard Shift with these keys types other characters, which stay unmatched.
  assert.equal(matchKeyboardShortcut(keyEvent({ key: '>', code: 'Period', shiftKey: true })), undefined);
});
