// Edits to the map data. Each takes a version of the data and returns the next one, so undo is free.
import type { Graph, LonLat, OsmNode, OsmRelation, OsmWay, Tags } from './osm-graph';
import { hasDescriptiveTags, isClosed } from './osm-graph';

export function addNode(graph: Graph, loc: LonLat, tags: Tags = {}): [Graph, string] {
  const [next, id] = graph.newId('node');
  return [next.replace({ type: 'node', id, loc, tags }), id];
}

/** A new line or area through existing nodes. An area repeats its first node at the end. */
export function addWay(graph: Graph, nodes: string[], tags: Tags = {}): [Graph, string] {
  const [next, id] = graph.newId('way');
  return [next.replace({ type: 'way', id, nodes: [...nodes], tags }), id];
}

export function setTags(graph: Graph, id: string, tags: Tags) {
  const entity = graph.entity(id);
  if (!entity) return graph;
  const clean: Tags = {};
  for (const [key, value] of Object.entries(tags)) {
    const k = key.trim();
    const v = value.trim();
    if (k && v) clean[k] = v;
  }
  return graph.replace({ ...entity, tags: clean });
}

export function moveNode(graph: Graph, id: string, loc: LonLat) {
  const node = graph.node(id);
  return node ? graph.replace({ ...node, loc }) : graph;
}

/** Puts a node into a way at a position, such as a new corner in the middle of a side. */
export function insertNode(graph: Graph, wayId: string, nodeId: string, index: number) {
  const way = graph.way(wayId);
  if (!way) return graph;
  const nodes = [...way.nodes];
  nodes.splice(index, 0, nodeId);
  return graph.replace({ ...way, nodes });
}

/** Adds a node to the end (or, with atStart, the start) of a line being drawn or extended. */
export function extendWay(graph: Graph, wayId: string, nodeId: string, atStart = false) {
  const way = graph.way(wayId);
  if (!way) return graph;
  return graph.replace({ ...way, nodes: atStart ? [nodeId, ...way.nodes] : [...way.nodes, nodeId] });
}

/** Leaves out a repeated node next to itself, and keeps a closed way closed. */
function tidyNodes(nodes: string[], closed: boolean) {
  const out = nodes.filter((id, index) => index === 0 || id !== nodes[index - 1]);
  if (closed && out.length > 1 && out[0] !== out[out.length - 1]) out.push(out[0]);
  return out;
}

const tooShort = (way: OsmWay) => isClosed(way) ? new Set(way.nodes).size < 3 : new Set(way.nodes).size < 2;

function removeMember(graph: Graph, relation: OsmRelation, id: string) {
  const members = relation.members.filter((member) => member.ref !== id);
  return members.length ? graph.replace({ ...relation, members }) : graph.remove(relation.id);
}

/**
 * Deletes a point or a corner. It leaves every line it was part of; a line left with one point, or an area
 * left with two corners, goes too.
 */
export function deleteNode(graph: Graph, id: string): Graph {
  let next = graph;
  for (const way of graph.parentWays(id)) {
    const closed = isClosed(way);
    const nodes = tidyNodes(way.nodes.filter((node) => node !== id), closed);
    const changed: OsmWay = { ...way, nodes };
    next = tooShort(changed) ? deleteWay(next, way.id) : next.replace(changed);
  }
  for (const relation of next.parentRelations(id)) next = removeMember(next, relation, id);
  return next.entity(id) ? next.remove(id) : next;
}

/** Whether a node can go along with its way: untagged, in no other way and in no relation. */
function orphan(graph: Graph, node: OsmNode | undefined) {
  return node && !hasDescriptiveTags(node.tags) && !graph.parentWays(node.id).length && !graph.parentRelations(node.id).length;
}

/** Deletes a line or area with the untagged points that only it used. */
export function deleteWay(graph: Graph, id: string): Graph {
  const way = graph.way(id);
  if (!way) return graph;
  let next = graph;
  for (const relation of graph.parentRelations(id)) next = removeMember(next, relation, id);
  next = next.remove(id);
  for (const nodeId of new Set(way.nodes)) {
    if (orphan(next, next.node(nodeId))) next = next.remove(nodeId);
  }
  return next;
}

export function deleteFeature(graph: Graph, id: string) {
  const entity = graph.entity(id);
  if (entity?.type === 'node') return deleteNode(graph, id);
  if (entity?.type === 'way') return deleteWay(graph, id);
  return graph;
}

/** Moves a whole feature by the same distance, every corner together. */
export function moveFeature(graph: Graph, id: string, [dx, dy]: LonLat) {
  const entity = graph.entity(id);
  if (!entity || entity.type === 'relation') return graph;
  let next = graph;
  const ids = entity.type === 'node' ? [entity.id] : [...new Set(entity.nodes)];
  for (const nodeId of ids) {
    const node = next.node(nodeId);
    if (node) next = next.replace({ ...node, loc: [node.loc[0] + dx, node.loc[1] + dy] });
  }
  return next;
}

/** Reverses the direction of a line, as for a one-way street drawn the wrong way round. */
export function reverseWay(graph: Graph, id: string) {
  const way = graph.way(id);
  return way ? graph.replace({ ...way, nodes: [...way.nodes].reverse() }) : graph;
}

/**
 * Splits a line in two at one of its middle points, as when part of a road gets a different speed limit.
 * The new part keeps the same tags and joins the same relations.
 */
export function splitWay(graph: Graph, wayId: string, nodeId: string): [Graph, string | undefined] {
  const way = graph.way(wayId);
  if (!way || isClosed(way)) return [graph, undefined];
  const index = way.nodes.indexOf(nodeId);
  if (index <= 0 || index >= way.nodes.length - 1) return [graph, undefined];
  let [next, newId] = graph.newId('way');
  next = next.replace({ ...way, nodes: way.nodes.slice(0, index + 1) });
  next = next.replace({ type: 'way', id: newId, nodes: way.nodes.slice(index), tags: { ...way.tags } });
  for (const relation of next.parentRelations(wayId)) {
    const members = relation.members.flatMap((member) =>
      member.ref === wayId ? [member, { type: 'way' as const, ref: newId, role: member.role }] : [member]);
    next = next.replace({ ...relation, members });
  }
  return [next, newId];
}

/** Whether a corner can be split at: a middle point of a line that is not a loop. */
/** The lines a corner can split: ones it is inside of, not an end of. Loops such as buildings are left whole. */
export function splittableWays(graph: Graph, nodeId: string) {
  return graph.parentWays(nodeId).filter((way) => !isClosed(way) && way.nodes.indexOf(nodeId) > 0 && way.nodes.lastIndexOf(nodeId) < way.nodes.length - 1);
}

export function canSplit(graph: Graph, nodeId: string) {
  return splittableWays(graph, nodeId).length > 0;
}
