import { expect } from "vitest";

export function pressKey(field, key, init = {}) {
  const { KeyboardEvent } = field.ownerDocument.defaultView;
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  field.dispatchEvent(event);
  return event.defaultPrevented;
}

// Safari can mark the word as finished before sending its confirming key.
export function expectWordSelection(field, keys = ["Enter", "Escape"], modifiers = {}) {
  const value = field.value;
  field.focus();
  for (const ime of [{ isComposing: true }, { isComposing: false, keyCode: 229 }]) {
    for (const key of keys) {
      expect(pressKey(field, key, { ...ime, ...modifiers }), key).toBe(false);
      expect(field.ownerDocument.activeElement).toBe(field);
      expect(field.value).toBe(value);
    }
  }
}
