// The Overview, Reviews and About tabs of a place page, with its Back button and the departure board that takes their
// place when it's open.
import type { Place } from './places';
import { action, element } from './ui';

const detailTabLabels = { overview: 'Overview', reviews: 'Reviews', about: 'About' } as const;
export type DetailTab = keyof typeof detailTabLabels;
const detailTabNames = Object.keys(detailTabLabels) as DetailTab[];

type PlaceTabsHost = {
  /** Opens the place that Back returns to. */
  open(place: Place): void;
  /** A tab was chosen on this page, whose Back button may have changed. */
  select(detail: HTMLElement, back: HTMLButtonElement): void;
  /** Scrolls the panel that holds the page back to its top. */
  toTop(): void;
  /** The Back button to focus when the departure board opens: the page's own, or the search box's. */
  boardBack(back: HTMLButtonElement): HTMLElement;
};

export function createPlaceTabs(host: PlaceTabsHost) {
  return function placeDetailTabs(detail: HTMLElement, panels: Record<DetailTab, HTMLElement>, departuresPanel?: HTMLElement, origin?: Place) {
    const { id } = detail;
    let boardTrigger: HTMLButtonElement | undefined;
    const back = action('', 'arrow-left', () => {
      if (origin && current !== 'departures') {
        host.open(origin);
        return;
      }
      select('overview');
      if (boardTrigger) {
        boardTrigger.focus();
        boardTrigger = undefined;
      } else focusTab();
    }, 'icon-button detail-back');
    const tabList = element('div', 'detail-tabs');
    tabList.setAttribute('role', 'tablist');
    tabList.setAttribute('aria-label', 'Place details');
    const tabs = detailTabNames.map((name) => {
      const button = element('button');
      button.append(element('span', '', detailTabLabels[name]));
      const panel = panels[name];
      button.id = id + '-tab-' + name;
      button.type = 'button';
      button.setAttribute('role', 'tab');
      panel.id = id + '-panel-' + name;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', button.id);
      panel.tabIndex = 0;
      button.setAttribute('aria-controls', panel.id);
      button.addEventListener('click', () => select(name));
      tabList.append(button);
      return button;
    });
    let current: DetailTab | 'departures' = 'overview';
    function select(name: DetailTab | 'departures') {
      const changed = name !== current;
      current = name;
      detail.dataset.tab = name;
      back.hidden = name === 'overview' && !origin;
      back.dataset.tooltip = origin && name !== 'departures' ? 'Back to ' + origin.name : 'Back to overview';
      back.setAttribute('aria-label', back.dataset.tooltip);
      host.select(detail, back);
      tabList.hidden = name === 'departures';
      if (departuresPanel) departuresPanel.hidden = name !== 'departures';
      detailTabNames.forEach((tab, index) => {
        const active = tab === name;
        tabs[index].setAttribute('aria-selected', String(active));
        tabs[index].tabIndex = active ? 0 : -1;
        panels[tab].hidden = !active;
      });
      if (changed) {
        host.toTop();
        detail.scrollTop = 0;
      }
    }
    function focusTab() {
      if (current === 'departures') host.boardBack(back).focus();
      else tabs[detailTabNames.indexOf(current)].focus();
    }
    tabList.addEventListener('keydown', (event) => {
      if (current === 'departures') return;
      const key = event.key;
      const index = detailTabNames.indexOf(current);
      const last = detailTabNames.length - 1;
      const next = key === 'Home' ? 0 : key === 'End' ? last
        : key === 'ArrowLeft' ? (index + last) % detailTabNames.length
          : key === 'ArrowRight' ? (index + 1) % detailTabNames.length : undefined;
      if (next === undefined) return;
      event.preventDefault();
      select(detailTabNames[next]);
      focusTab();
    });
    select(current);
    return { tabList, back, select, focusTab, openBoard: (trigger: HTMLButtonElement) => {
      boardTrigger = trigger;
      select('departures');
      focusTab();
    } };
  };
}
