// Wayline's full map editor: select anything on the map and change it in plain words, draw new points, lines and
// areas, reshape them, undo and redo, then review every change before it is saved to OpenStreetMap in one changeset.
// It is made for people who have never used an OpenStreetMap editor, so it explains itself as it goes.
import './editor.css';
import {
  contributionError, downloadMap, loginAvailable, onSessionChange, osmWebsite, signedInUser, signIn, testServer, uploadEdits,
} from '../osm-api';
import type { Theme } from '../map-style';
import { element, externalLink, icon, iconAction } from '../ui';
import * as actions from './actions';
import { createEditorMap } from './editor-map';
import { editZoom } from './editor-layers';
import type { DrawingState, EditorMap, Hit } from './editor-map';
import { fieldControl, parseTagsText, tagsText } from './editor-fields';
import type { TagUpdate } from './editor-fields';
import { nearestSegment, tileBox, tilesCovering } from './geometry';
import { BaseData, changeCount, changes, featurePath, Graph, hasDescriptiveTags, History, isArea, isNew, sameTags } from './osm-graph';
import type { Entity, LonLat, Tags } from './osm-graph';
import { osmChangeXml } from './osm-change';
import { changeType, loadPresets, matchType, searchTypes, typeFields } from './presets';
import type { FeatureType, Geometry, Presets } from './presets';
import { entityPoint, phoneProblems, validate } from './validate';
import { countryAt, isPhoneKey, normalizePhone } from '../phone';
import type { Issue } from './validate';

export type EditorOptions = { center: LonLat; zoom: number; theme: Theme; onClose(view: { center: LonLat; zoom: number }): void };
type Mode = 'browse' | 'point' | 'line' | 'area';
type Panel = 'home' | 'feature' | 'type' | 'review' | 'saved';

const tileZoom = 16;
const maxTilesAtOnce = 16;
const draftKey = 'wayline-editor-draft';

let open: { close(): void } | undefined;
// Undoes the page changes of an editor that failed part way through opening, so Wayline isn't left behind an empty dialog.
let undoOpening: (() => void) | undefined;

export function openEditor(options: EditorOptions) {
  if (open) return open;
  try {
    open = createEditor(options);
  } catch (error) {
    undoOpening?.();
    throw error;
  } finally {
    undoOpening = undefined;
  }
  return open;
}

function createEditor(options: EditorOptions) {
  const root = element('div', 'editor');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Map editor');
  const bar = element('header', 'editor-bar');
  const side = element('aside', 'editor-panel');
  side.setAttribute('aria-live', 'polite');
  const mapBox = element('div', 'editor-map');
  const status = element('p', 'editor-status');
  status.setAttribute('role', 'status');
  const toast = element('div', 'editor-toast');
  toast.hidden = true;
  // Messages sit over the map itself, so they never cover the bar or the panel on a phone.
  const stage = element('div', 'editor-stage');
  stage.append(mapBox, status, toast);
  root.append(bar, side, stage);
  // The rest of Wayline sits under the editor; keep keyboard focus and screen readers out of it until the editor closes.
  const behind = [...document.body.children].filter((child): child is HTMLElement => child instanceof HTMLElement && !child.inert && !child.hasAttribute('popover'));
  for (const child of behind) child.inert = true;
  document.body.append(root);
  document.documentElement.classList.add('editor-open');
  undoOpening = () => {
    root.remove();
    for (const child of behind) child.inert = false;
    document.documentElement.classList.remove('editor-open');
  };

  const history = new History();
  let presets: Presets | undefined;
  let mode: Mode = 'browse';
  let panel: Panel = 'home';
  let selected: string | undefined;
  let hovered: string | undefined;
  let drawing: DrawingState | undefined;
  let typeFor: string | undefined;
  let typeQuery = '';
  let saved: { url: string; count: number } | undefined;
  // A press on a corner, point or side handle. A side handle only adds a corner once it actually moves.
  let dragged: { node: string; moved: boolean; label: string; insert?: { way: string; index: number } } | undefined;
  let justDragged = false;
  let uploading = false;
  let issues: Issue[] = [];
  const loadedTiles = new Set<string>();
  const loadingTiles = new Set<string>();
  let loadError = '';

  const editorMap: EditorMap = createEditorMap(mapBox, options.theme, { center: options.center, zoom: Math.max(options.zoom, 17) }, {
    click: onMapClick,
    doubleClick: (_loc, hit) => { if (drawing) finishDrawing(hit); },
    dragStart: onDragStart,
    drag: onDrag,
    dragEnd: onDragEnd,
    pointerMove: (loc, hit) => {
      const next = hit && hit.kind !== 'midpoint' ? hit.id : undefined;
      const cursorChanged = drawing && mode !== 'browse';
      if (cursorChanged && drawing) drawing = { ...drawing, cursor: loc };
      if (next !== hovered || cursorChanged) {
        hovered = next;
        scheduleRender();
      }
    },
    moveEnd: () => { void loadView(); updateBar(); if (panel === 'home') renderPanel(); },
  });

  const graph = () => history.graph;

  // Lets browser tests turn map coordinates into screen points. Only in development builds.
  if (import.meta.env.DEV) {
    (window as unknown as { __editorProject?: (loc: LonLat) => { x: number; y: number } }).__editorProject = (loc) => editorMap.map.project(loc);
  }

  // ---------- Loading map data ----------

  async function loadView() {
    const view = editorMap.view();
    if (view.zoom < editZoom) { showStatus(); return; }
    const tiles = tilesCovering(view.bounds, tileZoom).filter(([x, y]) => !loadedTiles.has(x + '/' + y) && !loadingTiles.has(x + '/' + y));
    if (tiles.length > maxTilesAtOnce) tiles.length = maxTilesAtOnce;
    if (!tiles.length) { showStatus(); return; }
    await Promise.all(tiles.map(async ([x, y]) => {
      const key = x + '/' + y;
      loadingTiles.add(key);
      showStatus();
      try {
        const elements = await downloadMap(tileBox(x, y, tileZoom));
        if (history.base.add(elements)) scheduleRender();
        loadedTiles.add(key);
        loadError = '';
      } catch (error) {
        loadError = 'The map data could not load. ' + contributionError(error);
      } finally {
        loadingTiles.delete(key);
        showStatus();
      }
    }));
    if (panel === 'home') renderPanel();
  }

  function showStatus() {
    const zoom = editorMap.view().zoom;
    status.replaceChildren();
    status.hidden = false;
    if (loadError) status.textContent = loadError;
    else if (zoom < editZoom) {
      status.append('Zoom in to see what you can edit. ', button('Zoom in', () => editorMap.flyTo(editorMap.view().center, 17), 'editor-link'));
    } else if (loadingTiles.size) status.textContent = 'Loading map data…';
    else if (mode === 'point') status.textContent = 'Click the map where it is.';
    else if (mode === 'line' || mode === 'area') status.textContent = drawingHint();
    else status.hidden = true;
  }

  function drawingHint() {
    const count = drawing?.nodes.length ?? 0;
    if (!count) return mode === 'line' ? 'Click where the line starts.' : 'Click the first corner of the area.';
    if (mode === 'area') return count < 3 ? 'Click the next corner.' : 'Click the next corner, or click the first corner to finish.';
    return 'Click the next point. Click the last point again, or press Enter, to finish.';
  }

  // ---------- Drawing on the map ----------

  let frame = 0;
  function scheduleRender() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      editorMap.render(graph(), { selected, hovered, drawing, areaKeys: presets?.areaKeys ?? {} });
    });
  }

  function geometryOf(entity: Entity, g: Graph = graph()): Geometry {
    if (entity.type === 'node') return g.parentWays(entity.id).length ? 'vertex' : 'point';
    if (entity.type === 'way' && presets && (isArea(entity, presets.areaKeys) || (entity.nodes.length > 3 && entity.nodes[0] === entity.nodes[entity.nodes.length - 1] && !hasDescriptiveTags(entity.tags)))) return 'area';
    return 'line';
  }

  function typeOf(entity: Entity): FeatureType | undefined {
    return presets ? matchType(presets, entity.tags, geometryOf(entity)) : undefined;
  }

  /** How a feature is named to people: its own name, or what kind of thing it is. */
  function describe(entity: Entity) {
    const type = entity.type === 'relation' ? undefined : typeOf(entity);
    const generic = entity.type !== 'relation' && (!type || ['point', 'line', 'area'].includes(type.id));
    // A plain point on a line is a corner, or a junction where lines meet.
    const vertexName = entity.type === 'node' && geometryOf(entity) === 'vertex' ? (graph().parentWays(entity.id).length > 1 ? 'Junction' : 'Corner') : undefined;
    const typeName = entity.type === 'relation' ? relationName(entity.tags) : (generic && vertexName) || type?.name || 'Feature';
    const own = entity.tags.name || entity.tags.ref;
    const number = entity.tags['addr:housenumber'];
    const address = number && (entity.tags['addr:street'] ? number + ' ' + entity.tags['addr:street'] : 'number ' + number);
    const kind = generic ? (vertexName?.toLowerCase() ?? (entity.type === 'node' ? 'point' : geometryOf(entity) === 'area' ? 'area' : 'line')) : typeName.toLowerCase();
    // A building with only an address reads as "the building at 12 Main Street", never as a bare number.
    const phrase = own || (address ? 'the ' + kind + ' at ' + address : undefined);
    const name = phrase || (generic ? article(kind) : 'the ' + kind);
    return { name, own: phrase, type: typeName, title: own || (address ? typeName + ' at ' + address : typeName) };
  }

  // ---------- Steps that change the data ----------

  function perform(label: string, next: Graph) {
    history.perform(label, next);
    afterChange();
  }

  function afterChange() {
    if (selected && !graph().entity(selected)) selected = undefined;
    if (panel === 'feature' && !selected) panel = 'home';
    saveDraft();
    scheduleRender();
    updateBar();
    if (panel === 'review') refreshIssues();
    if (panel !== 'type') renderPanel();
  }

  function undo() {
    if (drawing) { removeLastDrawn(); return; }
    const label = history.undo();
    if (label) { showToast('Undid: ' + label, 'Redo', redo); afterChange(); }
  }

  function redo() {
    if (drawing) return;
    const label = history.redo();
    if (label) { showToast('Redid: ' + label, 'Undo', undo); afterChange(); }
  }

  function select(id: string | undefined, focusPanel = false) {
    selected = id;
    if (id) panel = 'feature';
    else if (panel === 'feature' || panel === 'type') panel = 'home';
    scheduleRender();
    renderPanel(focusPanel);
  }

  function deleteSelected() {
    const entity = selected ? graph().entity(selected) : undefined;
    if (!entity) return;
    const { name } = describe(entity);
    const label = 'Deleted ' + name;
    const next = actions.deleteFeature(graph(), entity.id);
    selected = undefined;
    panel = 'home';
    perform(label, next);
    showToast(label + '.', 'Undo', undo);
  }

  /**
   * Phone numbers typed any normal way are saved in the format OpenStreetMap uses in the feature's country.
   * Numbers that can't be valid there are kept as typed, and the panel and the review say what to fix.
   */
  function tidyPhones(entity: Entity, tags: Tags): Tags {
    const next = { ...tags };
    let country: string | undefined | null = null;
    for (const [key, value] of Object.entries(tags)) {
      if (!isPhoneKey(key) || value === entity.tags[key]) continue;
      if (country === null) country = countryAt(entityPoint(graph(), entity));
      const result = normalizePhone(value, country, entity.tags[key] ?? '');
      if (result.value) next[key] = result.value;
    }
    return next;
  }

  function setTags(id: string, update: TagUpdate, label?: string) {
    const entity = graph().entity(id);
    if (!entity) return;
    const tags: Tags = { ...entity.tags };
    for (const [key, value] of Object.entries(update)) {
      if (value === undefined) delete tags[key];
      else tags[key] = value;
    }
    const next = actions.setTags(graph(), id, tidyPhones(entity, tags));
    if (next.entity(id) === entity) return;
    perform(label ?? 'Changed ' + describe(entity).name, next);
  }

  // ---------- Adding points, lines and areas ----------

  function setMode(next: Mode) {
    if (drawing) finishDrawing();
    mode = next;
    drawing = next === 'line' || next === 'area' ? { nodes: [], area: next === 'area' } : undefined;
    editorMap.setDrawing(next !== 'browse');
    if (next !== 'browse') { selected = undefined; panel = 'home'; }
    updateBar();
    showStatus();
    renderPanel();
    scheduleRender();
  }

  /** A node for a click while adding: an existing corner, a new corner on a line that was clicked, or a new point. */
  function nodeAt(g: Graph, loc: LonLat, hit: Hit | undefined, own?: string): [Graph, string] {
    if (hit?.kind === 'vertex' && g.node(hit.id)) return [g, hit.id];
    if ((hit?.kind === 'line' || hit?.kind === 'area') && hit.id !== own) {
      const way = g.way(hit.id);
      const spot = way && g.complete(way) ? nearestSegment(g, way, loc) : undefined;
      if (way && spot && editorMap.pixels(loc, spot.loc) < 14) {
        // Corners are hidden until a line is hovered, so a click close to one joins at that corner instead of beside it.
        const corner = way.nodes.map((id) => g.node(id)).find((node) => node && editorMap.pixels(loc, node.loc) < 10);
        if (corner) return [g, corner.id];
        const [withNode, id] = actions.addNode(g, spot.loc);
        return [actions.insertNode(withNode, way.id, id, spot.index), id];
      }
    }
    return actions.addNode(g, loc);
  }

  function onMapClick(loc: LonLat, hit: Hit | undefined) {
    if (justDragged) return;
    if (mode === 'point') {
      const [next, id] = nodeAt(graph(), loc, hit);
      if (next !== graph()) perform('Added a point', next);
      mode = 'browse';
      editorMap.setDrawing(false);
      selected = id;
      openTypePicker(id);
      return;
    }
    if (drawing && (mode === 'line' || mode === 'area')) { drawClick(loc, hit); return; }
    if (!hit || hit.kind === 'midpoint') { select(undefined); return; }
    select(hit.id, false);
  }

  function drawClick(loc: LonLat, hit: Hit | undefined) {
    if (!drawing) return;
    const nodes = drawing.nodes;
    // Clicking the last point again finishes; for an area, so does clicking the first corner.
    if (hit?.kind === 'vertex' && nodes.length && (hit.id === nodes[nodes.length - 1] || (drawing.area && hit.id === nodes[0] && nodes.length >= 3))) {
      finishDrawing(hit);
      return;
    }
    if (!drawing.way) {
      const [withNode, node] = nodeAt(graph(), loc, hit);
      const [withWay, way] = actions.addWay(withNode, drawing.area ? [node, node] : [node], drawing.area ? { area: 'yes' } : {});
      history.perform(drawing.area ? 'Drew an area' : 'Drew a line', withWay);
      drawing = { ...drawing, way, nodes: [node], cursor: loc };
    } else {
      const [withNode, node] = nodeAt(graph(), loc, hit, drawing.way);
      const way = withNode.way(drawing.way)!;
      const nodesNext = drawing.area ? [...way.nodes.slice(0, -1), node, way.nodes[0]] : [...way.nodes, node];
      history.replace(withNode.replace({ ...way, nodes: nodesNext }));
      drawing = { ...drawing, nodes: [...drawing.nodes, node], cursor: loc };
    }
    saveDraft();
    updateBar();
    showStatus();
    scheduleRender();
  }

  function removeLastDrawn() {
    if (!drawing?.way) { setMode('browse'); return; }
    const way = graph().way(drawing.way);
    if (!way || drawing.nodes.length <= 1) {
      history.undo();
      drawing = { nodes: [], area: drawing.area };
    } else {
      const last = drawing.nodes[drawing.nodes.length - 1];
      const nodes = drawing.area ? [...way.nodes.slice(0, -2), way.nodes[0]] : way.nodes.slice(0, -1);
      let next = graph().replace({ ...way, nodes });
      // A new corner that was only on this line goes; one that joined another line is taken out of it too.
      if (isNew(last)) next = actions.deleteNode(next.replace({ ...way, nodes }), last);
      history.replace(next);
      drawing = { ...drawing, nodes: drawing.nodes.slice(0, -1) };
    }
    afterChange();
    showStatus();
  }

  function finishDrawing(_hit?: Hit) {
    const current = drawing;
    if (!current) return;
    drawing = undefined;
    mode = 'browse';
    editorMap.setDrawing(false);
    const way = current.way ? graph().way(current.way) : undefined;
    const enough = way && new Set(way.nodes).size >= (current.area ? 3 : 2);
    if (way && !enough) {
      history.undo();
      showToast(current.area ? 'An area needs at least three corners.' : 'A line needs at least two points.');
      afterChange();
      showStatus();
      return;
    }
    updateBar();
    showStatus();
    if (way) {
      selected = way.id;
      openTypePicker(way.id);
    } else renderPanel();
    scheduleRender();
  }

  // ---------- Dragging corners and points ----------

  function onDragStart(hit: Hit, loc: LonLat) {
    if (mode !== 'browse') return false;
    const g = graph();
    const selectedWay = selected ? g.way(selected) : undefined;
    if (hit.kind === 'midpoint' && hit.way === selected && selectedWay && g.complete(selectedWay)) {
      dragged = { node: '', moved: false, label: 'Added a corner to ' + describe(selectedWay).name, insert: { way: selectedWay.id, index: hit.index! } };
      return true;
    }
    const node = (hit.kind === 'vertex' || hit.kind === 'point') ? g.node(hit.id) : undefined;
    if (!node) return false;
    const partOfSelection = selected === node.id || Boolean(selectedWay?.nodes.includes(node.id));
    if (!partOfSelection) return false;
    if (g.parentWays(node.id).some((way) => !g.complete(way))) {
      showToast('Part of this goes outside the loaded map. Zoom out a little so all of it loads, then try again.');
      return false;
    }
    const kind = hit.kind === 'point' ? describe(node).name : 'a corner';
    dragged = { node: node.id, moved: false, label: 'Moved ' + kind };
    return true;
  }

  function onDrag(loc: LonLat) {
    if (!dragged) return;
    if (!dragged.moved && dragged.insert) {
      const [withNode, node] = actions.addNode(graph(), loc);
      history.perform(dragged.label, actions.insertNode(withNode, dragged.insert.way, node, dragged.insert.index));
      dragged = { ...dragged, node, moved: true };
    } else if (!dragged.moved) {
      history.perform(dragged.label, actions.moveNode(graph(), dragged.node, loc));
      dragged.moved = true;
    } else history.replace(actions.moveNode(graph(), dragged.node, loc));
    scheduleRender();
  }

  function onDragEnd() {
    if (!dragged) return;
    const { moved } = dragged;
    dragged = undefined;
    if (!moved) return;
    justDragged = true;
    setTimeout(() => { justDragged = false; }, 0);
    afterChange();
  }

  // ---------- The top bar ----------

  const toolButtons: Record<Exclude<Mode, 'browse'>, HTMLButtonElement> = {
    point: tool('map-pin', 'Point', 'Add a point (1)', 'point'),
    line: tool('spline', 'Line', 'Draw a line (2)', 'line'),
    area: tool('pentagon', 'Area', 'Draw an area (3)', 'area'),
  };
  const undoButton = iconAction('undo-2', 'Undo', undo, 'editor-icon-button');
  const redoButton = iconAction('redo-2', 'Redo', redo, 'editor-icon-button');
  const saveButton = button('Save', openReview, 'editor-save primary-button');
  saveButton.prepend(icon('cloud-upload'));
  const doneButton = button('Done', close, 'editor-done');
  doneButton.prepend(icon('arrow-left'));
  const title = element('div', 'editor-title');
  title.append(element('strong', '', 'Edit the map'));
  // The editor is still being built, so it says so plainly next to its name.
  const wip = element('span', 'editor-wip', 'W.I.P.');
  wip.title = 'Work in progress: the editor is still being built.';
  wip.setAttribute('aria-label', 'Work in progress');
  title.append(wip);
  if (testServer) title.append(element('span', 'editor-badge', 'Test server'));
  const tools = element('div', 'editor-tools');
  tools.setAttribute('role', 'toolbar');
  tools.setAttribute('aria-label', 'Add to the map');
  tools.append(toolButtons.point, toolButtons.line, toolButtons.area);
  const historyTools = element('div', 'editor-tools');
  historyTools.append(undoButton, redoButton);
  bar.append(doneButton, title, tools, historyTools, saveButton);

  function tool(glyph: string, text: string, hint: string, kind: Exclude<Mode, 'browse'>) {
    const control = button(text, () => setMode(mode === kind ? 'browse' : kind), 'editor-tool');
    control.prepend(icon(glyph));
    control.dataset.tooltip = hint;
    return control;
  }

  function updateBar() {
    const count = changeCount(changes(graph()));
    const zoomedOut = editorMap.view().zoom < editZoom;
    for (const [kind, control] of Object.entries(toolButtons)) {
      control.setAttribute('aria-pressed', String(mode === kind));
      control.disabled = zoomedOut || !presets;
    }
    undoButton.disabled = !history.undoLabel && !drawing?.nodes.length;
    redoButton.disabled = Boolean(drawing) || !history.redoLabel;
    undoButton.dataset.tooltip = drawing?.nodes.length ? 'Undo the last point' : history.undoLabel ? 'Undo: ' + history.undoLabel : 'Undo';
    redoButton.dataset.tooltip = history.redoLabel ? 'Redo: ' + history.redoLabel : 'Redo';
    saveButton.disabled = !count || Boolean(drawing);
    saveButton.lastChild!.textContent = count ? 'Save (' + count + ')' : 'Save';
  }

  // ---------- The side panel ----------

  function renderPanel(focus = false) {
    side.replaceChildren();
    if (panel === 'type' && typeFor && graph().entity(typeFor)) renderTypePicker();
    else if (panel === 'feature' && selected && graph().entity(selected)) renderFeature();
    else if (panel === 'review') renderReview();
    else if (panel === 'saved' && saved) renderSaved();
    else { panel = 'home'; renderHome(); }
    if (focus) side.querySelector<HTMLElement>('h2')?.focus();
  }

  function heading(text: string) {
    const h = element('h2', 'editor-heading', text);
    h.tabIndex = -1;
    return h;
  }

  function renderHome() {
    const titles = { browse: 'Edit the map', point: 'Add a point', line: 'Draw a line', area: 'Draw an area' };
    side.append(heading(titles[mode]));
    if (mode !== 'browse') {
      // The steps change with each click, so they show over the map; this stays the same while drawing.
      const leads = {
        point: 'Click the map where the new point goes.',
        line: 'Click on the map to draw the line, one point at a time.',
        area: 'Click on the map to draw the outline, one corner at a time.',
      };
      side.append(element('p', 'editor-lead', leads[mode]));
      const tips = element('ul', 'editor-tips');
      if (mode !== 'point') {
        tips.append(element('li', '', 'Click on an existing road or corner to join to it.'),
          element('li', '', 'Press Backspace to take back the last point, or Escape to stop.'));
      }
      side.append(tips, button('Cancel', () => {
        if (drawing?.way) history.undo();
        drawing = undefined;
        setMode('browse');
        afterChange();
      }, 'editor-secondary'));
      return;
    }
    side.append(element('p', 'editor-lead', 'Click anything on the map to see what it is and change it, or add something new.'));
    const adds = element('div', 'editor-add-list');
    const add = (glyph: string, label: string, detail: string, kind: Exclude<Mode, 'browse'>) => {
      const control = button('', () => setMode(kind), 'editor-add');
      const text = element('span');
      text.append(element('strong', '', label), element('span', '', detail));
      control.append(icon(glyph), text);
      control.disabled = editorMap.view().zoom < editZoom || !presets;
      adds.append(control);
    };
    add('map-pin', 'Add a point', 'A shop, bench, tree or anything at one spot', 'point');
    add('spline', 'Draw a line', 'A road, path, fence or stream', 'line');
    add('pentagon', 'Draw an area', 'A building, park, parking lot or pond', 'area');
    side.append(adds);
    if (editorMap.view().zoom < editZoom) {
      const zoom = element('p', 'editor-note');
      zoom.append('Zoom in closer to see what you can edit. ', button('Zoom in', () => editorMap.flyTo(editorMap.view().center, 17), 'editor-link'));
      side.append(zoom);
    }
    const count = changeCount(changes(graph()));
    if (count) {
      const pending = element('p', 'editor-note');
      pending.append(count === 1 ? 'You have 1 change that isn’t saved yet. ' : `You have ${count} changes that aren’t saved yet. `,
        button('Review and save', openReview, 'editor-link'));
      side.append(pending);
    }
    const help = element('details', 'editor-help');
    help.append(element('summary', '', 'How editing works'));
    const list = element('ul', 'editor-tips');
    list.append(
      element('li', '', 'Your changes go to OpenStreetMap, the free map anyone can edit. Wayline and many other maps use it.'),
      element('li', '', 'Only add what you know is there, from seeing it yourself. Please don’t copy from other maps.'),
      element('li', '', 'Select a road or area to drag its corners. Drag a small circle between two corners to add one.'),
      element('li', '', 'Nothing is saved until you press Save and check your changes. Ctrl+Z undoes a step.'),
    );
    help.append(list);
    side.append(help);
  }

  function renderFeature() {
    const g = graph();
    const entity = g.entity(selected!)!;
    if (!presets) { side.append(heading('Loading…')); return; }
    const type = entity.type === 'relation' ? undefined : typeOf(entity);
    const { title: name, type: typeName } = describe(entity);
    const head = element('div', 'editor-feature-head');
    head.append(iconAction('arrow-left', 'Back', () => select(undefined), 'editor-icon-button'));
    const titles = element('div');
    titles.append(heading(name));
    const kind = element('p', 'editor-kind');
    kind.append(element('span', '', typeName));
    if (entity.type !== 'relation') kind.append(button('Change', () => openTypePicker(entity.id), 'editor-link'));
    titles.append(kind);
    head.append(titles);
    side.append(head);

    if (entity.type === 'way' && !g.complete(entity)) {
      side.append(element('p', 'editor-note', 'Part of this goes outside the loaded map, so its shape can’t be changed here. Its details can.'));
    }
    const relations = g.parentRelations(entity.id);
    if (relations.length) {
      const part = element('p', 'editor-note');
      part.textContent = 'Part of ' + relations.map((relation) => relation.tags.name ? relation.tags.name + ' (' + relationName(relation.tags).toLowerCase() + ')' : relationName(relation.tags).toLowerCase()).join(', ') + '.';
      side.append(part);
    }

    const form = element('div', 'editor-fields');
    if (type) {
      const { shown, more } = typeFields(presets, type, entity.tags);
      for (const id of shown) form.append(fieldControl(presets.fields[id], entity.tags, (update) => setTags(entity.id, update)));
      if (more.length) {
        const options: [string, string][] = [['', 'Add more information…'], ...more.map((id): [string, string] => [id, presets!.fields[id].label])];
        const adder = element('select', 'editor-select editor-more');
        adder.setAttribute('aria-label', 'Add more information');
        for (const [value, text] of options) adder.append(new Option(text, value));
        adder.addEventListener('change', () => {
          const id = adder.value;
          if (!id) return;
          const field = fieldControl(presets!.fields[id], entity.tags, (update) => setTags(entity.id, update));
          adder.before(field);
          adder.querySelector(`option[value="${CSS.escape(id)}"]`)?.remove();
          adder.value = '';
          field.querySelector<HTMLElement>('input, select, textarea')?.focus();
        });
        form.append(adder);
      }
    }
    side.append(form);
    for (const message of phoneProblems(entity, history.base.entities.get(entity.id)?.tags ?? {}, entityPoint(g, entity))) {
      const problem = element('p', 'editor-error', message);
      problem.setAttribute('role', 'alert');
      side.append(problem);
    }

    const raw = element('details', 'editor-raw');
    raw.open = localStorage.getItem('wayline-editor-tags') === 'open';
    raw.addEventListener('toggle', () => localStorage.setItem('wayline-editor-tags', raw.open ? 'open' : 'closed'));
    raw.append(element('summary', '', `All tags (${Object.keys(entity.tags).length})`));
    const text = element('textarea', 'editor-input editor-tags');
    text.value = tagsText(entity.tags);
    text.rows = Math.max(3, Object.keys(entity.tags).length + 1);
    text.spellcheck = false;
    text.setAttribute('aria-label', 'All tags, one key=value a line');
    text.addEventListener('change', () => {
      const next = actions.setTags(graph(), entity.id, tidyPhones(entity, parseTagsText(text.value)));
      if (next.entity(entity.id) !== graph().entity(entity.id)) perform('Changed the tags of ' + describe(entity).name, next);
    });
    raw.append(element('p', 'editor-hint', 'This is how OpenStreetMap stores the details: one key=value a line.'), text);
    side.append(raw);

    const tools = element('div', 'editor-actions');
    if (entity.type === 'node' && actions.canSplit(g, entity.id)) {
      const split = button('Split the line here', () => {
        // At a junction every road through it splits, as in iD.
        const ways = actions.splittableWays(graph(), entity.id);
        let next = graph();
        for (const way of ways) [next] = actions.splitWay(next, way.id, entity.id);
        const names = [...new Set(ways.map((way) => describe(way).name))];
        perform('Split ' + names.join(' and '), next);
        showToast(ways.length > 1 ? 'Split each line here. Select a part to change it on its own.' : 'Split into two parts. Select either part to change it on its own.');
      }, 'editor-secondary');
      split.prepend(icon('scissors'));
      tools.append(split);
    }
    if (entity.type === 'way' && geometryOf(entity) === 'line') {
      const reverse = button('Reverse direction', () => perform('Reversed ' + describe(entity).name, actions.reverseWay(graph(), entity.id)), 'editor-secondary');
      reverse.prepend(icon('arrow-left-right'));
      tools.append(reverse);
    }
    if (entity.type !== 'relation') {
      const remove = button(entity.type === 'node' && g.parentWays(entity.id).length ? 'Delete this corner' : 'Delete', deleteSelected, 'editor-secondary editor-danger');
      remove.prepend(icon('trash-2'));
      if (entity.type === 'way' && !g.complete(entity)) remove.disabled = true;
      tools.append(remove);
    }
    side.append(tools);
    if (!isNew(entity.id)) {
      const link = externalLink('See its history on OpenStreetMap', osmWebsite + '/' + featurePath(entity.id));
      link.className = 'editor-osm-link';
      side.append(link);
    }
  }

  function openTypePicker(id: string) {
    typeFor = id;
    typeQuery = '';
    panel = 'type';
    scheduleRender();
    updateBar();
    showStatus();
    renderPanel();
    side.querySelector<HTMLInputElement>('input')?.focus();
  }

  function renderTypePicker() {
    const entity = graph().entity(typeFor!)!;
    if (!presets || entity.type === 'relation') return;
    const geometry = geometryOf(entity);
    const current = hasDescriptiveTags(entity.tags) ? typeOf(entity) : undefined;
    const head = element('div', 'editor-feature-head');
    head.append(iconAction('arrow-left', 'Back', () => { panel = 'feature'; renderPanel(); }, 'editor-icon-button'));
    head.append(heading(geometry === 'line' ? 'What kind of line is this?' : geometry === 'area' ? 'What kind of area is this?' : 'What is this?'));
    side.append(head);
    const search = element('input', 'editor-input editor-type-search');
    search.type = 'search';
    search.placeholder = geometry === 'line' ? 'Search, like “road”, “path” or “fence”' : geometry === 'area' ? 'Search, like “building”, “park” or “parking”' : 'Search, like “bench”, “cafe” or “tree”';
    search.setAttribute('aria-label', 'Search for a kind of feature');
    search.value = typeQuery;
    const list = element('ul', 'editor-type-list');
    const fill = () => {
      list.replaceChildren();
      const found = searchTypes(presets!, search.value, geometry, 12);
      if (!found.length) list.append(element('li', 'editor-hint', 'Nothing matches. Try another word.'));
      for (const type of found) {
        const item = element('li');
        const choose = button(type.name, () => chooseType(entity.id, type, current), 'editor-type');
        if (type.id === current?.id) choose.setAttribute('aria-current', 'true');
        item.append(choose);
        list.append(item);
      }
    };
    search.addEventListener('input', () => { typeQuery = search.value; fill(); });
    search.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') list.querySelector<HTMLButtonElement>('button')?.click();
    });
    fill();
    side.append(search, list);
  }

  function chooseType(id: string, type: FeatureType, from?: FeatureType) {
    const entity = graph().entity(id);
    if (!entity || !presets) return;
    const tags = changeType(entity.tags, from, type, presets.areaKeys);
    const label = isNew(id) && !hasDescriptiveTags(entity.tags) ? 'Added ' + article(type.name) : 'Changed ' + describe(entity).name + ' to ' + article(type.name);
    const next = actions.setTags(graph(), id, tags);
    selected = id;
    panel = 'feature';
    if (next !== graph()) perform(label, next);
    else renderPanel();
    side.querySelector<HTMLInputElement>('.editor-fields input')?.focus();
  }

  // ---------- Review and save ----------

  function refreshIssues() {
    issues = presets ? validate(graph(), changes(graph()), presets.areaKeys, describe) : [];
  }

  function openReview() {
    if (drawing) finishDrawing();
    refreshIssues();
    panel = 'review';
    selected = undefined;
    scheduleRender();
    renderPanel(true);
  }

  let comment = '';
  let survey = true;
  let uploadError = '';

  /** New lines that are a piece split off an existing line, mapped to that line, so a split reads as one change. */
  function splitPieces(all: ReturnType<typeof changes>) {
    const pieces = new Map<string, string>();
    for (const piece of all.created) {
      if (piece.type !== 'way' || !hasDescriptiveTags(piece.tags)) continue;
      const ends = [piece.nodes[0], piece.nodes[piece.nodes.length - 1]];
      const original = all.modified.find((way) => way.type === 'way' && sameTags(way.tags, piece.tags) && ends.some((end) => way.nodes.includes(end)));
      if (original) pieces.set(piece.id, original.id);
    }
    return pieces;
  }

  /** A change that keeps a feature's details but not its shape or members, like a road with a new junction. */
  function sameDetails(entity: Entity) {
    const before = history.base.entities.get(entity.id);
    return Boolean(before && sameTags(before.tags, entity.tags));
  }

  function renderReview() {
    const all = changes(graph());
    const head = element('div', 'editor-feature-head');
    head.append(iconAction('arrow-left', 'Back to editing', () => { panel = 'home'; renderPanel(); }, 'editor-icon-button'));
    head.append(heading('Check your changes'));
    side.append(head);
    if (!changeCount(all)) {
      side.append(element('p', 'editor-lead', 'There’s nothing to save yet.'));
      return;
    }
    side.append(element('p', 'editor-lead', 'These go to OpenStreetMap together when you save. Select one to look at it on the map.'));
    const list = element('ul', 'editor-change-list');
    const row = (entity: Entity, verb: string, glyph: string) => {
      const item = element('li');
      const show = button('', () => {
        const target = entity.type === 'node' && !hasDescriptiveTags(entity.tags) ? graph().parentWays(entity.id)[0] ?? entity : entity;
        const loc = locOf(target);
        if (verb !== 'Deleted' && graph().entity(target.id)) { selected = target.id; panel = 'feature'; renderPanel(); }
        if (loc) editorMap.flyTo(loc);
        scheduleRender();
      }, 'editor-change');
      const { own, type } = describe(entity);
      const text = element('span');
      text.append(element('strong', '', verb + ' ' + (own ?? article(type))), element('span', '', type));
      show.append(icon(glyph), text);
      item.append(show);
      list.append(item);
    };
    const visible = (entity: Entity) => !(entity.type === 'node' && !hasDescriptiveTags(entity.tags) && (graph().parentWays(entity.id).length || !isNew(entity.id)));
    const reshaped = new Set<string>();
    const pieces = splitPieces(all);
    const splitWays = new Set(pieces.values());
    for (const entity of all.created.filter((e) => visible(e) && !pieces.has(e.id))) row(entity, 'Added', 'plus');
    for (const entity of all.modified) {
      const verb = splitWays.has(entity.id) ? 'Split' : !sameDetails(entity) ? 'Changed'
        : entity.type === 'relation' ? 'Updated' : 'Reshaped';
      if (visible(entity)) row(entity, verb, verb === 'Split' ? 'scissors' : 'pencil');
      else for (const way of graph().parentWays(entity.id)) if (!reshaped.has(way.id) && !all.modified.some((m) => m.id === way.id) && !isNew(way.id)) { reshaped.add(way.id); row(way, 'Reshaped', 'pencil'); }
    }
    for (const entity of all.created.filter((e) => !visible(e))) {
      for (const way of graph().parentWays(entity.id)) if (!isNew(way.id) && !reshaped.has(way.id) && !all.modified.some((m) => m.id === way.id)) { reshaped.add(way.id); row(way, 'Reshaped', 'pencil'); }
    }
    for (const entity of all.deleted.filter((e) => e.type !== 'node' || hasDescriptiveTags(e.tags))) row(entity, 'Deleted', 'trash-2');
    if (!list.children.length) for (const entity of all.deleted) { row(entity, 'Deleted', 'trash-2'); break; }
    side.append(list);

    const errors = issues.filter((issue) => issue.severity === 'error');
    if (issues.length) {
      const box = element('ul', 'editor-issues');
      for (const issue of issues) {
        const item = element('li', 'editor-issue editor-issue-' + issue.severity);
        const fix = button('', () => { if (graph().entity(issue.entity)) { select(issue.entity); const loc = locOf(graph().entity(issue.entity)!); if (loc) editorMap.flyTo(loc); } }, 'editor-issue-button');
        fix.append(icon('triangle-alert'), element('span', '', issue.message));
        item.append(fix);
        box.append(item);
      }
      side.append(element('h3', 'editor-subheading', errors.length ? 'Fix before saving' : 'Worth a look'), box);
    }

    const form = element('form', 'editor-save-form');
    const commentLabel = element('label', 'editor-field-label', 'Describe your changes');
    const commentBox = element('textarea', 'editor-input');
    commentBox.id = 'editor-comment';
    commentLabel.htmlFor = commentBox.id;
    commentBox.rows = 2;
    commentBox.maxLength = 255;
    commentBox.required = true;
    // Other mappers read this with the edit, so the person writes it; the box starts empty.
    commentBox.placeholder = 'For example: added the new bike path along the river';
    commentBox.value = comment;
    commentBox.addEventListener('input', () => {
      comment = commentBox.value;
      submit.disabled = !canSave();
      if (!errors.length) submit.title = comment.trim().length < 3 ? 'Describe your changes first.' : '';
    });
    const commentHint = element('p', 'editor-hint', 'Write what you changed and how you know. Other mappers see this with your edit.');
    const surveyLabel = element('label', 'editor-check');
    const surveyBox = element('input');
    surveyBox.type = 'checkbox';
    surveyBox.checked = survey;
    surveyBox.addEventListener('change', () => { survey = surveyBox.checked; });
    surveyLabel.append(surveyBox, document.createTextNode('I saw these in person'));
    const account = element('p', 'editor-account');
    const user = signedInUser();
    const submit = button('Save to OpenStreetMap', () => undefined, 'primary-button editor-submit');
    submit.type = 'submit';
    const canSave = () => testServer && Boolean(signedInUser()) && !errors.length && comment.trim().length >= 3 && !uploading;
    if (!testServer) account.textContent = 'Saving from the full map editor is only available on the test server for now. Open Wayline with ?osm=test to try it.';
    else if (user) account.append('Saving as ', element('strong', '', user.name));
    else if (loginAvailable) {
      account.append('Sign in to OpenStreetMap to save. It’s free, and your edits stay here while you sign in. ');
      const login = button('Sign in', () => { signIn().catch((error: unknown) => { uploadError = contributionError(error); renderPanel(); }); }, 'editor-secondary');
      login.prepend(icon('log-in'));
      account.append(login);
    } else account.textContent = 'Signing in to the test server isn’t set up yet, so these changes can’t be saved here.';
    submit.disabled = !canSave();
    if (errors.length) submit.title = 'Fix the problems above first.';
    else if (comment.trim().length < 3) submit.title = 'Describe your changes first.';
    const problem = element('p', 'editor-error', uploadError);
    problem.setAttribute('role', 'alert');
    problem.hidden = !uploadError;
    form.append(commentLabel, commentBox, commentHint, surveyLabel, account, problem, submit);
    form.addEventListener('submit', (event) => { event.preventDefault(); if (canSave()) void upload(); });
    side.append(form);
  }

  async function upload() {
    const all = changes(graph());
    const count = changeCount(all);
    if (!count || uploading) return;
    uploading = true;
    uploadError = '';
    renderPanel();
    side.querySelector<HTMLButtonElement>('.editor-submit')!.textContent = 'Saving…';
    try {
      const result = await uploadEdits((changeset) => osmChangeXml(all, changeset), comment, survey, { 'created_by': 'Wayline editor' });
      saved = { url: result.url, count };
      comment = '';
      clearDraft();
      // Start again from what OpenStreetMap has now, with the new features and their new ids.
      history.reset(new BaseData());
      loadedTiles.clear();
      selected = undefined;
      panel = 'saved';
      toast.hidden = true;
      void loadView();
    } catch (error) {
      uploadError = contributionError(error);
    } finally {
      uploading = false;
      afterChange();
    }
  }

  function renderSaved() {
    side.append(heading('Saved. Thank you!'));
    side.append(element('p', 'editor-lead', 'Your changes are on OpenStreetMap now. Wayline’s map shows them after its next map update.'));
    const link = externalLink('See your changes on OpenStreetMap', saved!.url);
    link.className = 'editor-osm-link';
    side.append(link, button('Keep editing', () => { saved = undefined; panel = 'home'; renderPanel(); }, 'editor-secondary'));
  }

  // ---------- Keeping unsaved edits ----------

  function saveDraft() {
    try {
      const all = changes(graph());
      if (!changeCount(all)) { localStorage.removeItem(draftKey); return; }
      const local = [...graph().local].map(([id, entity]) => [id, entity]);
      const originals = [...graph().local.keys()].map((id) => graph().base.entities.get(id)).filter(Boolean);
      const neededNodes = new Set<string>();
      for (const [, entity] of local) if (entity && typeof entity === 'object' && entity.type === 'way') for (const node of entity.nodes) neededNodes.add(node);
      const context = [...neededNodes].map((id) => graph().base.entities.get(id)).filter(Boolean);
      localStorage.setItem(draftKey, JSON.stringify({ server: testServer ? 'test' : 'live', nextId: graph().nextId, local, base: [...originals, ...context], center: editorMap.view().center, saved: Date.now() }));
    } catch { /* Storage can be full or blocked; editing still works. */ }
  }

  function clearDraft() {
    try { localStorage.removeItem(draftKey); } catch { /* Nothing to clear. */ }
  }

  function restoreDraft() {
    let draft: { server: string; nextId: number; local: [string, Entity | null][]; base: Entity[]; center: LonLat; saved: number } | undefined;
    try { draft = JSON.parse(localStorage.getItem(draftKey) ?? 'null') ?? undefined; } catch { draft = undefined; }
    if (!draft || draft.server !== (testServer ? 'test' : 'live') || !Array.isArray(draft.local)) return;
    history.base.addEntities(draft.base);
    const next = new Graph(history.base, new Map(draft.local), draft.nextId);
    history.perform('Brought back your unsaved changes', next);
    const count = changeCount(changes(graph()));
    showToast(count === 1 ? 'Your unsaved change from last time is back.' : `Your ${count} unsaved changes from last time are back.`, 'Throw away', () => {
      history.reset(history.base);
      clearDraft();
      afterChange();
    });
  }

  // ---------- Messages, keys and closing ----------

  let toastTimer = 0;
  function showToast(text: string, actionLabel?: string, run?: () => void) {
    toast.replaceChildren(element('span', '', text));
    if (actionLabel && run) toast.append(button(actionLabel, () => { toast.hidden = true; run(); }, 'editor-link'));
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toast.hidden = true; }, 6000);
  }

  function onKey(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    const typing = target && (target.matches('input, textarea, select') || target.isContentEditable);
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === 'z' && !typing) { event.preventDefault(); if (event.shiftKey) redo(); else undo(); return; }
    if (mod && event.key.toLowerCase() === 'y' && !typing) { event.preventDefault(); redo(); return; }
    if (typing) return;
    if (event.key === 'Escape') {
      if (drawing) finishDrawing();
      else if (mode !== 'browse') setMode('browse');
      else if (selected || panel !== 'home') select(undefined);
      return;
    }
    if (event.key === 'Enter' && drawing) { finishDrawing(); return; }
    if ((event.key === 'Backspace' || event.key === 'Delete') && drawing) { event.preventDefault(); removeLastDrawn(); return; }
    if ((event.key === 'Backspace' || event.key === 'Delete') && selected) { event.preventDefault(); deleteSelected(); return; }
    if (event.key === '1') setMode('point');
    else if (event.key === '2') setMode('line');
    else if (event.key === '3') setMode('area');
  }

  function locOf(entity: Entity): LonLat | undefined {
    if (entity.type === 'node') return entity.loc;
    if (entity.type === 'way') {
      const points = graph().wayPoints(entity);
      if (!points.length) return;
      return [points.reduce((s, p) => s + p[0], 0) / points.length, points.reduce((s, p) => s + p[1], 0) / points.length];
    }
  }

  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (changeCount(changes(graph()))) event.preventDefault();
  };
  document.addEventListener('keydown', onKey);
  window.addEventListener('beforeunload', beforeUnload);
  const stopSession = onSessionChange(() => { if (panel === 'review') renderPanel(); });

  function close() {
    if (drawing) finishDrawing();
    const count = changeCount(changes(graph()));
    if (count) saveDraft();
    const view = editorMap.view();
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('beforeunload', beforeUnload);
    stopSession();
    editorMap.remove();
    root.remove();
    for (const child of behind) child.inert = false;
    document.documentElement.classList.remove('editor-open');
    open = undefined;
    options.onClose({ center: view.center, zoom: view.zoom });
  }

  renderPanel();
  updateBar();
  showStatus();
  void loadPresets().then((loaded) => {
    presets = loaded;
    restoreDraft();
    updateBar();
    renderPanel();
    scheduleRender();
  });
  void loadView();
  doneButton.focus();
  return { close };
}

function button(text: string, click: () => void, className = '') {
  const control = element('button', className);
  control.type = 'button';
  control.append(document.createTextNode(text));
  control.addEventListener('click', click);
  return control;
}

const article = (name: string) => (/^[aeiou]/i.test(name) ? 'an ' : 'a ') + name.toLowerCase();

const relationNames: Record<string, string> = {
  multipolygon: 'Area with holes', route: 'Route', restriction: 'Turn restriction', boundary: 'Boundary',
  associatedStreet: 'Street', public_transport: 'Transit stop area', site: 'Site', building: 'Building',
};

function relationName(tags: Tags) {
  if (tags.type === 'route' && tags.route) return tags.route.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) + ' route';
  return relationNames[tags.type] ?? 'Relation';
}

