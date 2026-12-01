/**
 * The hidden Extract tab appears only after this exact sequence of keys is typed, one after
 * another, with no modifier keys held and no more than two seconds between presses. Change it
 * here. Keys are physical key codes, so the sequence works regardless of keyboard layout.
 */
export const UNLOCK_SEQUENCE = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "KeyX", "KeyV", "KeyC", "Digit7"];

const MAX_GAP_MS = 2000;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/** Calls `onMatch` each time the sequence is completed. Returns a cleanup function. */
export function watchSequence(sequence: string[], onMatch: () => void): () => void {
  let position = 0;
  let last = 0;

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || isTypingTarget(event.target)) return;

    const now = Date.now();
    if (position > 0 && now - last > MAX_GAP_MS) position = 0;
    last = now;

    if (event.code === sequence[position]) {
      position += 1;
      if (position === sequence.length) {
        position = 0;
        onMatch();
      }
    } else {
      position = event.code === sequence[0] ? 1 : 0;
    }
  };

  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}
