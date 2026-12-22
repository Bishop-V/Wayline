// Plain questions for a kind of place ("Outdoor seating?", "Cuisines"), shared by "Add a missing place" and
// "Suggest an edit". Each answer maps to OpenStreetMap tags without the person ever typing one.
import { answerLabel } from './place-types';
import type { Answers, PlaceType, PlaceTypes, TypeQuestion } from './place-types';
import type { TagChanges } from './osm-api';
import { element } from './ui';

export function labelled(label: string, control: HTMLElement, hint?: string) {
  const wrapper = element('label', 'contribute-field');
  wrapper.append(element('span', '', label), control);
  if (hint) wrapper.append(element('small', 'muted', hint));
  return wrapper;
}

export function select(options: [string, string][], value = '') {
  const control = element('select');
  for (const [optionValue, label] of options) {
    const option = element('option', '', label);
    option.value = optionValue;
    control.append(option);
  }
  control.value = value;
  return control;
}

/** One type question as a plain form control, with "Not sure" when there is no answer yet. */
export function questionControl(question: TypeQuestion, answer: Answers[string]): [HTMLElement, () => Answers[string]] {
  if (question.type === 'check' || question.type === 'choice') {
    const options: [string, string][] = question.type === 'check' ? [['yes', 'Yes'], ['no', 'No']] : [...question.options ?? []];
    // A value already on OpenStreetMap that the list doesn't have stays selectable, so it is never lost.
    if (typeof answer === 'string' && answer && !options.some(([value]) => value === answer)) options.push([answer, answer]);
    const control = select([['', 'Not sure'], ...options], typeof answer === 'string' ? answer : '');
    return [labelled(question.label, control), () => control.value || undefined];
  }
  const set = element('fieldset', 'contribute-field place-editor-options');
  set.append(element('legend', '', question.label));
  const chosen = new Set(Array.isArray(answer) ? answer : []);
  const boxes: [string, HTMLInputElement][] = [];
  for (const [value, label] of question.options ?? []) {
    const row = element('label', 'contribute-check');
    const box = element('input');
    box.type = 'checkbox';
    box.checked = chosen.has(value);
    row.append(box, ' ' + label);
    set.append(row);
    boxes.push([value, box]);
  }
  return [set, () => boxes.filter(([, box]) => box.checked).map(([value]) => value)];
}

/** What a place's current tags already answer, to start the questions from what OpenStreetMap has. */
/** A type's questions and the other details it can have, in that order. */
export function typeQuestionIds(type: PlaceType) {
  return [...type.fields ?? [], ...(type.more ?? []).filter((id) => !type.fields?.includes(id))];
}

/** Whether the place already has a value for the question. */
export function answered(question: TypeQuestion, tags: Record<string, string>) {
  return question.type === 'multi'
    ? (question.options ?? []).some(([value]) => tags[question.key + value] !== undefined)
    : tags[question.key] !== undefined;
}

export function currentAnswers(types: PlaceTypes, type: PlaceType, tags: Record<string, string>): Answers {
  const answers: Answers = {};
  for (const id of typeQuestionIds(type)) {
    const question = types.fields[id];
    if (!question) continue;
    if (question.type === 'multi') {
      answers[id] = (question.options ?? []).filter(([value]) => tags[question.key + value] === 'yes').map(([value]) => value);
    } else if (tags[question.key]) {
      answers[id] = question.type === 'list' ? tags[question.key].split(';').map((value) => value.trim()) : tags[question.key];
    }
  }
  return answers;
}

/**
 * The tag changes for one answered question on a place already on the map. "Not sure" leaves a tag as it is,
 * values the question doesn't list are kept, and only an unticked box removes what was ticked before.
 */
export function questionChanges(question: TypeQuestion, answer: Answers[string], tags: Record<string, string>): TagChanges {
  if (question.type === 'check' || question.type === 'choice') {
    return typeof answer === 'string' && answer ? { [question.key]: answer } : {};
  }
  const chosen = new Set(Array.isArray(answer) ? answer : []);
  const listed = new Set((question.options ?? []).map(([value]) => value));
  if (question.type === 'multi') {
    const changes: TagChanges = {};
    for (const value of listed) {
      const key = question.key + value;
      if (chosen.has(value)) changes[key] = 'yes';
      else if (tags[key] === 'yes') changes[key] = null;
    }
    return changes;
  }
  const current = (tags[question.key] ?? '').split(';').map((value) => value.trim()).filter(Boolean);
  const kept = current.filter((value) => !listed.has(value));
  const next = [...kept, ...[...listed].filter((value) => chosen.has(value))];
  // Keep the existing order where nothing changed, so an untouched list is not rewritten.
  if (next.length === current.length && next.every((value) => current.includes(value))) return {};
  return { [question.key]: next.length ? next.join(';') : null };
}

/** Labels for the review list, so changes read "Outdoor Seating" and "Dietary Options: Vegan", not raw keys. */
export function questionLabels(types: PlaceTypes, type: PlaceType) {
  const labels: Record<string, string> = {};
  for (const id of typeQuestionIds(type)) {
    const question = types.fields[id];
    if (!question) continue;
    if (question.type === 'multi') for (const [value, label] of question.options ?? []) labels[question.key + value] = `${question.label}: ${label}`;
    else labels[question.key] = question.label;
  }
  return labels;
}

/** Shows a question's tag value in words, such as "Coffee Shop, Sandwich" for cuisine=coffee_shop;sandwich. */
export function questionValueText(types: PlaceTypes, type: PlaceType) {
  const byKey = new Map<string, TypeQuestion>();
  for (const id of typeQuestionIds(type)) {
    const question = types.fields[id];
    if (question && question.type !== 'multi') byKey.set(question.key, question);
  }
  return (key: string, value: string) => {
    const question = byKey.get(key);
    if (!question) return value;
    return value.split(';').map((part) => answerLabel(question, part.trim())).join(', ');
  };
}
