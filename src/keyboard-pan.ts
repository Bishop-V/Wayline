type Offset = [number, number];
type ScreenPoint = { x: number; y: number };
type Pan = (offset: Offset, duration: number, easeOut: boolean) => boolean;

const directions = new Map<string, Offset>([
  ['ArrowLeft', [-1, 0]], ['ArrowRight', [1, 0]],
  ['ArrowUp', [0, -1]], ['ArrowDown', [0, 1]],
]);
const speed = 0.82; // CSS pixels per millisecond
const holdDuration = 1500;
const releaseDuration = 280;
const tapDistance = 250;
const reducedMotionStep = 80;

export function boundedPan([x, y]: Offset, width: number, height: number, northwest: ScreenPoint, southeast: ScreenPoint): Offset {
  return [
    Math.max(Math.min(northwest.x, 0), Math.min(x, Math.max(southeast.x - width, 0))),
    Math.max(Math.min(northwest.y, 0), Math.min(y, Math.max(southeast.y - height, 0))),
  ];
}

export function enableKeyboardPan(surface: HTMLElement, pan: Pan, stop: () => void) {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const held = new Map<string, Offset>();
  let timer: number | undefined;
  let startedAt = 0;

  function cancel() {
    held.clear();
    window.clearTimeout(timer);
    stop();
  }

  function moveHeld() {
    window.clearTimeout(timer);
    stop();
    let x = 0;
    let y = 0;
    for (const [dx, dy] of held.values()) {
      x += dx;
      y += dy;
    }
    const length = Math.hypot(x, y);
    if (!length) return;
    const distance = speed * holdDuration / length;
    if (pan([x * distance, y * distance], holdDuration, false)) {
      timer = window.setTimeout(moveHeld, holdDuration);
    }
  }

  surface.addEventListener('keydown', (event) => {
    const direction = directions.get(event.key);
    if (event.target !== surface || event.defaultPrevented || !direction) return;
    const modified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
    if (modified && !held.has(event.key)) {
      cancel();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (reducedMotion.matches) {
      pan([direction[0] * reducedMotionStep, direction[1] * reducedMotionStep], 0, false);
    } else if (!event.repeat && !held.has(event.key)) {
      if (!held.size) startedAt = performance.now();
      held.set(event.key, direction);
      moveHeld();
    }
  }, options);

  surface.addEventListener('keyup', (event) => {
    const direction = held.get(event.key);
    if (!direction) return;
    held.delete(event.key);
    if (held.size) {
      moveHeld();
      return;
    }
    window.clearTimeout(timer);
    stop();
    const traveled = (performance.now() - startedAt) * speed;
    const distance = Math.max(tapDistance - traveled, speed * releaseDuration / 2);
    pan([direction[0] * distance, direction[1] * distance], 2 * distance / speed, true);
  }, options);

  surface.addEventListener('blur', cancel, options);
  surface.addEventListener('pointerdown', cancel, options);
  surface.addEventListener('wheel', cancel, { ...options, passive: true });
  window.addEventListener('blur', cancel, options);
  reducedMotion.addEventListener('change', cancel, options);
  return () => {
    listeners.abort();
    window.clearTimeout(timer);
  };
}
