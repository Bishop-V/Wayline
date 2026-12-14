// Turns the editor's changes into the osmChange document OpenStreetMap's upload takes.
import type { Changes, Entity } from './osm-graph';
import { osmNumber } from './osm-graph';

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;').replace(/\t/g, '&#9;');
const coordinate = (value: number) => value.toFixed(7);

function tagsXml(entity: Entity) {
  return Object.entries(entity.tags).map(([k, v]) => `<tag k="${escape(k)}" v="${escape(v.slice(0, 255))}"/>`).join('');
}

function elementXml(entity: Entity, changeset: number, withContent = true) {
  const id = osmNumber(entity.id);
  const version = entity.version === undefined ? '' : ` version="${entity.version}"`;
  const head = `id="${id}"${version} changeset="${changeset}"`;
  if (entity.type === 'node') {
    const location = ` lat="${coordinate(entity.loc[1])}" lon="${coordinate(entity.loc[0])}"`;
    return `<node ${head}${location}>${withContent ? tagsXml(entity) : ''}</node>`;
  }
  if (!withContent) return `<${entity.type} ${head}/>`;
  if (entity.type === 'way') {
    return `<way ${head}>${entity.nodes.map((ref) => `<nd ref="${osmNumber(ref)}"/>`).join('')}${tagsXml(entity)}</way>`;
  }
  const members = entity.members.map((m) => `<member type="${m.type}" ref="${osmNumber(m.ref)}" role="${escape(m.role)}"/>`).join('');
  return `<relation ${head}>${members}${tagsXml(entity)}</relation>`;
}

const order = { node: 0, way: 1, relation: 2 };
const byType = (reverse: boolean) => (a: Entity, b: Entity) => (order[a.type] - order[b.type]) * (reverse ? -1 : 1);

/**
 * The upload, in the order OpenStreetMap needs: new points before the lines that use them, and deleted lines
 * before the points they used.
 */
export function osmChangeXml({ created, modified, deleted }: Changes, changeset: number) {
  const parts = ['<osmChange version="0.6" generator="Wayline">'];
  if (created.length) parts.push('<create>', ...[...created].sort(byType(false)).map((e) => elementXml(e, changeset)), '</create>');
  if (modified.length) parts.push('<modify>', ...[...modified].sort(byType(false)).map((e) => elementXml(e, changeset)), '</modify>');
  if (deleted.length) parts.push('<delete>', ...[...deleted].sort(byType(true)).map((e) => elementXml(e, changeset, false)), '</delete>');
  parts.push('</osmChange>');
  return parts.join('');
}

/** The ids OpenStreetMap gave the new features, read from the upload's reply: old id to new id. */
export function uploadedIds(diff: string) {
  const ids = new Map<string, string>();
  for (const match of diff.matchAll(/<(node|way|relation)\b([^>]*)\/?>/g)) {
    const attributes = Object.fromEntries([...match[2].matchAll(/(\w+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
    const prefix = match[1][0];
    if (attributes.old_id && attributes.new_id) ids.set(prefix + attributes.old_id, prefix + attributes.new_id);
  }
  return ids;
}

