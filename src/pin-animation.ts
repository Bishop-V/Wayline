import type { PinFrame } from './pin-placement';
import type { Point } from './places';

// The selected place's red pin grows out of the place when it is picked and shrinks back into it when it is let go,
// as in Google Maps (docs/google-maps/observations.md, "Pins"). The keyframes are in styles/map.css; these timings match
// them, and the Android app uses the same numbers (SelectedPinMotion.kt).

/** How long the red pin takes to grow in, overshoot and settle. */
export const selectedPinGrowMs = 300;
/** How long it takes to shrink away when the place is closed or another is picked. */
export const selectedPinShrinkMs = 160;

export type PinMotionStep = { key: string; point: Point };
export type PinMotion = { enter?: PinMotionStep; leave?: PinMotionStep };

export const motionAllowed = () =>
  typeof matchMedia !== 'function' || !matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Follows the selected pin across layouts and says when it should grow in or shrink away. A pin grows once per
 * selection, the first time it is on screen, so a redraw, a theme change or panning it out of view and back doesn't
 * play it again. It shrinks only when the selection moves away from a pin that had grown in.
 */
export function selectionMotion() {
  let shown: PinMotionStep | undefined;
  return ({ pins, width, height, selectedKey }: Pick<PinFrame, 'pins' | 'width' | 'height' | 'selectedKey'>): PinMotion => {
    const motion: PinMotion = {};
    if (shown && shown.key !== selectedKey) {
      motion.leave = shown;
      shown = undefined;
    }
    const pin = selectedKey === undefined ? undefined : pins.find(({ id }) => id === selectedKey);
    if (!shown && pin && pin.x >= 0 && pin.x <= width && pin.y >= 0 && pin.y <= height) {
      shown = motion.enter = { key: pin.id, point: pin.place.point };
    }
    return motion;
  };
}

/**
 * Plays the grow or shrink on a pin's red marker. `target` holds the marker (an element with `.selected-pin-marker`
 * inside); the class is removed when the animation ends, or at once when motion is turned off.
 */
export function playPinMotion(target: Element, kind: 'enter' | 'leave', done?: () => void) {
  const className = kind === 'enter' ? 'pin-entering' : 'pin-leaving';
  target.classList.remove('pin-entering', 'pin-leaving');
  if (!motionAllowed()) {
    done?.();
    return;
  }
  // Restart the animation if the same pin is played twice in a row.
  void (target as HTMLElement).offsetWidth;
  target.classList.add(className);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    target.classList.remove(className);
    done?.();
  };
  target.addEventListener('animationend', finish, { once: true });
  // A hidden tab or a page that never paints sends no animationend; don't leave the pin half drawn.
  setTimeout(finish, (kind === 'enter' ? selectedPinGrowMs : selectedPinShrinkMs) + 200);
}
