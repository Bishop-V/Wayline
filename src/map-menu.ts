import { byId } from './ui';

export type MapMenuHooks = {
  /** Just before the menu opens from one of its buttons. */
  opening(button: HTMLButtonElement): void;
  /** The menu is closing and nothing else is about to open. */
  dismissed(): void;
};

/** The logo in the menu's title unfolds again when the pointer rests on it. */
function replayLogoOnHover(menu: HTMLDialogElement) {
  const title = byId('map-menu-title');
  const motion = matchMedia('(prefers-reduced-motion: no-preference)');
  let timer: number | undefined;
  const moves = (pointer: string) => pointer !== 'touch' && motion.matches;
  const unfold = () => {
    if (menu.open && title.matches(':hover') && motion.matches) title.setAttribute('data-unfolding', '');
  };
  title.addEventListener('pointerenter', (event) => {
    if (moves(event.pointerType) && !title.hasAttribute('data-unfolding')) timer = window.setTimeout(unfold, 180);
  });
  title.addEventListener('pointerleave', () => window.clearTimeout(timer));
  menu.addEventListener('close', () => window.clearTimeout(timer));
  foldWhenDone(title);
}

function foldWhenDone(title: HTMLElement) {
  for (const event of ['animationend', 'animationcancel'] as const) {
    title.addEventListener(event, (event) => {
      if (event.animationName === 'unfold-wayline-mark') title.removeAttribute('data-unfolding');
    });
  }
}

function outside(menu: HTMLDialogElement, event: MouseEvent) {
  const { left, right, top, bottom } = menu.getBoundingClientRect();
  return event.target === menu
    && (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom);
}

/** The map menu: the buttons that open it, and the ways it closes. */
export function setupMapMenu(menu: HTMLDialogElement, hooks: MapMenuHooks) {
  const buttons = document.querySelectorAll<HTMLButtonElement>('button[aria-controls="map-menu"]');

  /** Slides the menu away, then runs what was chosen from it. */
  function close(afterClose?: () => void) {
    if (menu.hasAttribute('data-closing')) return;
    const finish = () => {
      menu.close();
      menu.removeAttribute('data-closing');
      afterClose?.();
    };
    if (!afterClose) hooks.dismissed();
    menu.getBoundingClientRect();
    menu.setAttribute('data-closing', '');
    const slide = menu.getAnimations().find((animation) =>
      'transitionProperty' in animation && animation.transitionProperty === 'translate');
    if (slide) void slide.finished.then(finish, finish);
    else finish();
  }

  function show() {
    menu.showModal();
    for (const button of buttons) button.setAttribute('aria-expanded', 'true');
  }

  replayLogoOnHover(menu);
  for (const button of buttons) {
    button.addEventListener('click', () => {
      hooks.opening(button);
      menu.showModal();
      button.setAttribute('aria-expanded', 'true');
    });
  }
  for (const event of ['submit', 'cancel'] as const) {
    menu.addEventListener(event, (event) => {
      event.preventDefault();
      close();
    });
  }
  let startedOutside = false;
  menu.addEventListener('pointerdown', (event) => {
    startedOutside = outside(menu, event);
  });
  menu.addEventListener('click', (event) => {
    if (startedOutside && outside(menu, event)) close();
    startedOutside = false;
  });
  menu.addEventListener('close', () => {
    for (const button of buttons) button.setAttribute('aria-expanded', String(menu.open));
  });

  return { close, show };
}
