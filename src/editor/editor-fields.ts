// The controls for a feature's details in plain words, and the All tags view for people who know OpenStreetMap tags.
import { element } from '../ui';
import type { Tags } from './osm-graph';
import type { Field } from './presets';

export type TagUpdate = Record<string, string | undefined>;

let fieldCount = 0;

function labelled(text: string, control: HTMLElement) {
  const id = 'editor-field-' + ++fieldCount;
  control.id = id;
  const label = element('label', 'editor-field-label', text);
  label.htmlFor = id;
  const wrap = element('div', 'editor-field');
  wrap.append(label, control);
  return wrap;
}

function select(options: [string, string][], value: string) {
  const control = element('select', 'editor-select');
  for (const [optionValue, text] of options) control.append(new Option(text, optionValue, false, optionValue === value));
  return control;
}

const inputTypes: Partial<Record<Field['type'], string>> = { number: 'text', url: 'url', email: 'email', tel: 'tel', text: 'text' };

/** One field, such as Name, Surface or Speed limit. onChange gets the tags to set; undefined takes a tag off. */
export function fieldControl(field: Field, tags: Tags, onChange: (update: TagUpdate) => void): HTMLElement {
  const value = tags[field.key] ?? '';
  if (field.type === 'check') {
    const options: [string, string][] = [['', 'Not sure'], ['yes', 'Yes'], ['no', 'No']];
    if (value && value !== 'yes' && value !== 'no') options.push([value, value]);
    const control = select(options, value);
    control.addEventListener('change', () => onChange({ [field.key]: control.value || undefined }));
    return labelled(field.label, control);
  }
  if (field.type === 'choice') {
    const options: [string, string][] = [['', 'Not set'], ...(field.options ?? [])];
    if (value && !options.some(([option]) => option === value)) options.push([value, value]);
    const control = select(options, value);
    control.addEventListener('change', () => onChange({ [field.key]: control.value || undefined }));
    return labelled(field.label, control);
  }
  if (field.type === 'structure') {
    // Bridge, tunnel and the like are separate tags; choosing one takes the others off.
    const keys = field.keys ?? [];
    const current = keys.find((key) => tags[key] && tags[key] !== 'no') ?? '';
    const control = select([['', 'None'], ...(field.options ?? [])], current);
    control.addEventListener('change', () => {
      const chosen = control.value;
      const update: TagUpdate = {};
      for (const key of keys) if (key !== chosen && key in tags) update[key] = undefined;
      if (chosen && !(tags[chosen] && tags[chosen] !== 'no')) update[chosen] = 'yes';
      // Bridges sit above other roads and tunnels below them, as in iD.
      const layers: Record<string, string> = { bridge: '1', tunnel: '-1' };
      if (current && tags.layer === layers[current]) update.layer = undefined;
      if (layers[chosen] && (!tags.layer || tags.layer === layers[current])) update.layer = layers[chosen];
      onChange(update);
    });
    return labelled(field.label, control);
  }
  if (field.type === 'multi') {
    const box = element('fieldset', 'editor-field editor-field-multi');
    box.append(element('legend', 'editor-field-label', field.label));
    const options = [...(field.options ?? [])];
    for (const key of Object.keys(tags)) {
      const suffix = key.startsWith(field.key) ? key.slice(field.key.length) : '';
      if (suffix && !options.some(([option]) => option === suffix)) options.push([suffix, suffix]);
    }
    for (const [option, text] of options) {
      const key = field.key + option;
      const label = element('label', 'editor-check');
      const check = element('input');
      check.type = 'checkbox';
      check.checked = tags[key] === 'yes';
      check.addEventListener('change', () => onChange({ [key]: check.checked ? 'yes' : undefined }));
      label.append(check, document.createTextNode(text));
      box.append(label);
    }
    return box;
  }
  const control = field.type === 'textarea' ? element('textarea', 'editor-input') : element('input', 'editor-input');
  let list: HTMLDataListElement | undefined;
  if (control instanceof HTMLInputElement) {
    control.type = inputTypes[field.type] ?? 'text';
    if (field.type === 'number') control.inputMode = 'decimal';
    if (field.type === 'list' && field.options?.length) {
      list = element('datalist');
      list.id = 'editor-list-' + ++fieldCount;
      for (const [option, text] of field.options) list.append(new Option(text, option));
      control.setAttribute('list', list.id);
    }
  }
  control.value = value;
  control.maxLength = 255;
  if (field.placeholder) control.placeholder = field.placeholder;
  control.addEventListener('change', () => onChange({ [field.key]: control.value.trim() || undefined }));
  const wrap = labelled(field.label, control);
  if (list) wrap.append(list);
  return wrap;
}

/** Tags as text, one key=value a line, the way iD's text view shows them. */
export function tagsText(tags: Tags) {
  return Object.entries(tags).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => k + '=' + v).join('\n');
}

/** Reads the text view back. Lines without an = and empty values are left out. */
export function parseTagsText(text: string): Tags {
  const tags: Tags = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf('=');
    if (at <= 0) continue;
    const key = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (key && value) tags[key] = value.slice(0, 255);
  }
  return tags;
}

/** The changes that turn one set of tags into another, for onChange. */
export function tagUpdate(from: Tags, to: Tags): TagUpdate {
  const update: TagUpdate = {};
  for (const key of Object.keys(from)) if (!(key in to)) update[key] = undefined;
  for (const [key, value] of Object.entries(to)) if (from[key] !== value) update[key] = value;
  return update;
}
