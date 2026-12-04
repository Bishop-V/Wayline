const maxZoom = 4;
const zoomStep = 1.5;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function createPhotoZoom(
  stage: HTMLElement, navigator: HTMLElement, zoomIn: HTMLButtonElement, zoomOut: HTMLButtonElement,
) {
  const navigatorFrame = navigator.querySelector<HTMLElement>('.photo-viewer-navigator-image')!;
  const navigatorImage = navigatorFrame.querySelector('img')!;
  const viewport = navigator.querySelector<HTMLElement>('.photo-viewer-window')!;
  const pointers = new Map<number, PointerEvent>();
  let image: HTMLImageElement | undefined;
  let scale = 1;
  let x = 0;
  let y = 0;

  function size() {
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    if (!width || !height || !image?.naturalWidth) return;
    const fit = Math.min(width / image.naturalWidth, height / image.naturalHeight);
    return { width, height, photoWidth: image.naturalWidth * fit, photoHeight: image.naturalHeight * fit };
  }

  function render() {
    const frame = size();
    zoomIn.disabled = !frame || scale >= maxZoom;
    zoomOut.disabled = !frame || scale <= 1;
    navigator.hidden = !frame || scale <= 1;
    stage.classList.toggle('is-zoomed', !navigator.hidden);
    if (!frame || !image) return;
    const { width, height, photoWidth, photoHeight } = frame;
    const scaledWidth = photoWidth * scale;
    const scaledHeight = photoHeight * scale;
    const edgeX = Math.max(0, (scaledWidth - width) / 2);
    const edgeY = Math.max(0, (scaledHeight - height) / 2);
    x = clamp(x, -edgeX, edgeX);
    y = clamp(y, -edgeY, edgeY);
    image.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    navigator.style.setProperty('--photo-aspect', String(photoWidth / photoHeight));
    const visibleWidth = Math.min(1, width / scaledWidth);
    const visibleHeight = Math.min(1, height / scaledHeight);
    viewport.style.left = `${((1 - visibleWidth) / 2 - x / scaledWidth) * 100}%`;
    viewport.style.top = `${((1 - visibleHeight) / 2 - y / scaledHeight) * 100}%`;
    viewport.style.width = `${visibleWidth * 100}%`;
    viewport.style.height = `${visibleHeight * 100}%`;
  }

  function zoom(next: number, atX = 0, atY = 0, dx = 0, dy = 0) {
    if (!size()) return;
    const target = clamp(next, 1, maxZoom);
    const ratio = target / scale;
    x = atX + (x - atX) * ratio + dx;
    y = atY + (y - atY) * ratio + dy;
    scale = target;
    render();
  }

  zoomIn.addEventListener('click', () => zoom(scale * zoomStep));
  zoomOut.addEventListener('click', () => zoom(scale / zoomStep));
  new ResizeObserver(render).observe(stage);
  stage.addEventListener('wheel', (event) => {
    if (!size() || !event.deltaY) return;
    event.preventDefault();
    const box = stage.getBoundingClientRect();
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? box.height : 1;
    zoom(scale * Math.exp(clamp(-event.deltaY * units * 0.002, -1, 1)),
      event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2);
  }, { passive: false });
  stage.addEventListener('keydown', (event) => {
    if (event.key === '+' || event.key === '=' || event.key === '-') {
      event.preventDefault();
      zoom(scale * (event.key === '-' ? 1 / zoomStep : zoomStep));
      return;
    }
    if (scale <= 1) return;
    const offsets: Record<string, [number, number]> = {
      ArrowLeft: [48, 0], ArrowRight: [-48, 0], ArrowUp: [0, 48], ArrowDown: [0, -48],
    };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    event.stopPropagation();
    x += offset[0];
    y += offset[1];
    render();
  });
  stage.addEventListener('pointerdown', (event) => {
    if (!size() || event.button !== 0 || pointers.size >= 2 || (event.pointerType === 'mouse' && scale <= 1)) return;
    stage.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, event);
  });
  stage.addEventListener('pointermove', (event) => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    pointers.set(event.pointerId, event);
    const other = [...pointers.values()].find(pointer => pointer.pointerId !== event.pointerId);
    const dx = event.clientX - previous.clientX;
    const dy = event.clientY - previous.clientY;
    if (!other) {
      x += dx;
      y += dy;
      render();
      return;
    }
    const distance = Math.hypot(previous.clientX - other.clientX, previous.clientY - other.clientY);
    if (!distance) return;
    const current = Math.hypot(event.clientX - other.clientX, event.clientY - other.clientY);
    const box = stage.getBoundingClientRect();
    zoom(scale * current / distance, (previous.clientX + other.clientX) / 2 - box.left - box.width / 2,
      (previous.clientY + other.clientY) / 2 - box.top - box.height / 2, dx / 2, dy / 2);
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    stage.addEventListener(event, (pointer) => pointers.delete(pointer.pointerId));
  }

  function panFromNavigator(event: PointerEvent) {
    const frame = size();
    if (!frame) return;
    const box = navigatorFrame.getBoundingClientRect();
    x = (0.5 - (event.clientX - box.left) / box.width) * frame.photoWidth * scale;
    y = (0.5 - (event.clientY - box.top) / box.height) * frame.photoHeight * scale;
    render();
  }
  navigator.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    navigator.setPointerCapture(event.pointerId);
    panFromNavigator(event);
  });
  navigator.addEventListener('pointermove', (event) => {
    if (navigator.hasPointerCapture(event.pointerId)) panFromNavigator(event);
  });

  return (next: HTMLImageElement) => {
    image = next;
    scale = 1;
    x = y = 0;
    pointers.clear();
    image.draggable = false;
    navigatorImage.src = image.src;
    stage.replaceChildren(image);
    image.addEventListener('load', render, { once: true });
    render();
  };
}
