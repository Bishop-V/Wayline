// Copying to the clipboard, the Share or embed dialog, and the links they hand out.
import { writeLinkedStop } from './address';
import { clampEmbedSize, embedIframeHtml, embedPresets, embedUrlFromAppUrl, mapHash } from './embed-code';
import type { EmbedPreset } from './embed-code';
import { kindLabel, linkedStopOf, placeReference } from './places';
import type { Place, Point } from './places';
import { byId } from './ui';

export function formatPoint(point: Point) {
  return point[1].toFixed(5) + ', ' + point[0].toFixed(5);
}

/** A link that opens this place again. */
export function placeLink(place: Place) {
  const url = new URL(location.href);
  url.search = '';
  const [lon, lat] = place.point;
  const params = new URLSearchParams({ pin: lat.toFixed(6) + ',' + lon.toFixed(6) });
  const reference = placeReference(place);
  if (reference) params.set('place', reference);
  const stop = linkedStopOf(place);
  if (stop) writeLinkedStop(params, stop);
  url.hash = params.toString();
  return url.href;
}

type SharingHost = {
  /** The map's centre and zoom, once the map is up. */
  viewport(): { center: Point; zoom: number } | undefined;
  /** Where focus goes when the dialog closes and the button that opened it is gone. */
  focusFallback(): void;
};

/** Sets up the copy confirmation and the Share or embed dialog from their sections in index.html. */
export function createSharing(host: SharingHost) {
  const clipboardStatus = byId('clipboard-status');
  const clipboardToast = byId('clipboard-toast');
  const clipboardDismiss = byId('clipboard-dismiss');
  let clipboardTimer: number | undefined;
  let clipboardTrigger: HTMLButtonElement | undefined;

  function dismissCopyConfirmation() {
    window.clearTimeout(clipboardTimer);
    if (document.activeElement === clipboardDismiss) clipboardTrigger?.focus({ preventScroll: true });
    clipboardToast.inert = true;
    clipboardToast.removeAttribute('data-visible');
    clipboardStatus.textContent = '';
    clipboardTrigger = undefined;
  }

  clipboardDismiss.addEventListener('click', dismissCopyConfirmation);

  /** A closing dialog that holds the confirmation hands it back to the page. */
  function releaseCopyConfirmation(dialog: HTMLElement) {
    if (clipboardToast.parentElement !== dialog) return;
    dismissCopyConfirmation();
    byId('app').append(clipboardToast, clipboardStatus);
  }

  async function copyToClipboard(value: string, prompt: string, trigger?: HTMLButtonElement) {
    try {
      await navigator.clipboard.writeText(value);
      const container = trigger?.closest('dialog[open]') ?? byId('app');
      if (clipboardToast.parentElement !== container) container.append(clipboardToast, clipboardStatus);
      window.clearTimeout(clipboardTimer);
      clipboardTrigger = trigger;
      clipboardToast.inert = false;
      clipboardToast.setAttribute('data-visible', '');
      clipboardStatus.textContent = 'Copied to clipboard';
      clipboardTimer = window.setTimeout(dismissCopyConfirmation, 3000);
    } catch {
      window.prompt(prompt, value);
    }
  }

  const shareDialog = byId<HTMLDialogElement>('share-dialog');
  const shareDialogTitle = byId('share-dialog-title');
  const shareDialogSubtitle = byId('share-dialog-subtitle');
  const shareTabLink = byId<HTMLButtonElement>('share-tab-link');
  const shareTabEmbed = byId<HTMLButtonElement>('share-tab-embed');
  const sharePanelLink = byId('share-panel-link');
  const sharePanelEmbed = byId('share-panel-embed');
  const shareLinkInput = byId<HTMLInputElement>('share-link-input');
  const shareLinkCopy = byId<HTMLButtonElement>('share-link-copy');
  const embedSizeSelect = byId<HTMLSelectElement>('embed-size');
  const embedCustomSizes = byId('embed-custom-sizes');
  const embedCustomWidth = byId<HTMLInputElement>('embed-custom-width');
  const embedCustomHeight = byId<HTMLInputElement>('embed-custom-height');
  const embedHtmlInput = byId<HTMLInputElement>('embed-html-input');
  const embedHtmlCopy = byId<HTMLButtonElement>('embed-html-copy');
  const embedPreviewFrame = byId<HTMLIFrameElement>('embed-preview-frame');
  let currentShare: { url: string; embedUrl: string; title: string } | undefined;
  let shareReturnFocus: HTMLElement | undefined;

  function selectedEmbedSize() {
    const choice = embedSizeSelect.value;
    if (choice !== 'custom' && choice in embedPresets) {
      const preset = embedPresets[choice as EmbedPreset];
      return { width: preset.width, height: preset.height, custom: false };
    }
    return {
      width: clampEmbedSize(Number(embedCustomWidth.value), embedPresets.medium.width),
      height: clampEmbedSize(Number(embedCustomHeight.value), embedPresets.medium.height),
      custom: true,
    };
  }

  function updateEmbedCode() {
    if (!currentShare) return;
    const { width, height, custom } = selectedEmbedSize();
    embedCustomSizes.hidden = !custom;
    embedHtmlInput.value = embedIframeHtml(currentShare.embedUrl, {
      width,
      height,
      title: currentShare.title,
    });
  }

  function selectShareTab(tab: 'link' | 'embed') {
    const isEmbed = tab === 'embed';
    shareTabLink.setAttribute('aria-selected', String(!isEmbed));
    shareTabEmbed.setAttribute('aria-selected', String(isEmbed));
    sharePanelLink.hidden = isEmbed;
    sharePanelEmbed.hidden = !isEmbed;
    if (isEmbed && currentShare) {
      updateEmbedCode();
      if (embedPreviewFrame.src !== currentShare.embedUrl) embedPreviewFrame.src = currentShare.embedUrl;
    }
  }

  shareTabLink.addEventListener('click', () => selectShareTab('link'));
  shareTabEmbed.addEventListener('click', () => selectShareTab('embed'));
  for (const tabButton of [shareTabLink, shareTabEmbed]) {
    tabButton.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const target = tabButton === shareTabLink ? 'embed' : 'link';
      selectShareTab(target);
      (target === 'embed' ? shareTabEmbed : shareTabLink).focus();
    });
  }
  embedSizeSelect.addEventListener('change', updateEmbedCode);
  embedCustomWidth.addEventListener('input', updateEmbedCode);
  embedCustomHeight.addEventListener('input', updateEmbedCode);
  shareLinkCopy.addEventListener('click', () => {
    if (currentShare) void copyToClipboard(currentShare.url, 'Copy this map link', shareLinkCopy);
  });
  embedHtmlCopy.addEventListener('click', () => {
    updateEmbedCode();
    void copyToClipboard(embedHtmlInput.value, 'Copy this embed HTML', embedHtmlCopy);
  });
  shareDialog.addEventListener('click', (event) => {
    if (event.target === shareDialog) shareDialog.close();
  });
  shareDialog.addEventListener('close', () => {
    releaseCopyConfirmation(shareDialog);
    embedPreviewFrame.removeAttribute('src');
    if (shareReturnFocus?.isConnected) shareReturnFocus.focus({ preventScroll: true });
    else host.focusFallback();
    shareReturnFocus = undefined;
  });

  function openShareDialog(options: {
    title: string;
    subtitle?: string;
    url: string;
    trigger?: HTMLElement;
    initialTab?: 'link' | 'embed';
  }) {
    const embedUrl = embedUrlFromAppUrl(options.url);
    currentShare = { url: options.url, embedUrl, title: options.title };
    shareReturnFocus = options.trigger;
    shareDialogTitle.textContent = options.title;
    shareDialogSubtitle.textContent = options.subtitle ?? '';
    shareDialogSubtitle.hidden = !options.subtitle;
    shareLinkInput.value = options.url;
    updateEmbedCode();
    selectShareTab(options.initialTab ?? 'link');
    shareDialog.showModal();
    if ((options.initialTab ?? 'link') === 'link') shareLinkCopy.focus({ preventScroll: true });
  }

  function viewLink() {
    const url = new URL(location.href);
    url.search = '';
    const view = host.viewport();
    if (view) {
      const { center, zoom } = view;
      url.hash = mapHash(center, zoom);
    }
    return url.href;
  }

  function shareView(trigger?: HTMLElement) {
    openShareDialog({ title: 'Share or embed map', url: viewLink(), trigger });
  }

  function share(place: Place, button?: HTMLButtonElement) {
    openShareDialog({
      title: place.name === 'Dropped pin' ? formatPoint(place.point) : place.name,
      subtitle: place.address || (place.name !== 'Dropped pin' ? kindLabel(place) : undefined),
      url: placeLink(place),
      trigger: button,
    });
  }

  return { copyToClipboard, releaseCopyConfirmation, openShareDialog, shareView, share };
}
