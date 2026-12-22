import { useEffect, useRef, type RefObject } from "react";

/**
 * Closes a non-modal side drawer from the keyboard or a click outside of it.
 *
 * The drawer itself paints no scrim, so the three dismiss paths (X button in the
 * component, Escape, click outside) have to be wired explicitly. This hook owns
 * the last two:
 *
 * - `Escape` closes the drawer unless the key press belongs to a Radix dialog
 *   (e.g. the task-log modal rendered by `QueueDrawer`).
 * - `pointerdown` outside the drawer closes it, except when it starts on a
 *   `[data-drawer-toggle]` trigger (so clicking the titlebar button keeps
 *   behaving like a plain toggle) or while a modal dialog is open.
 */
const TOGGLE_SELECTOR = "[data-drawer-toggle]";
const OPEN_DIALOG_SELECTOR = '[role="dialog"][data-state="open"]';

function asElement(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : null;
}

function insideOpenDialog(target: Element | null): boolean {
  if (target?.closest('[role="dialog"]')) return true;
  return document.querySelector(OPEN_DIALOG_SELECTOR) !== null;
}

export function useDrawerDismiss(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onClose: () => void
): void {
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!active) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (insideOpenDialog(asElement(event.target))) return;
      onCloseRef.current();
    };

    const handlePointerDown = (event: PointerEvent) => {
      const target = asElement(event.target);
      if (!target) return;
      if (ref.current?.contains(target)) return;
      if (target.closest(TOGGLE_SELECTOR)) return;
      if (insideOpenDialog(target)) return;
      onCloseRef.current();
    };

    // Capture phase keeps the dismiss working even when the click lands on an
    // element that stops pointer events from bubbling.
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [active, ref]);
}
