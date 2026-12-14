// The map data the editor works on: OpenStreetMap nodes, ways and relations, with every edit kept as a new
// version of the data so undo and redo are just steps back and forward. Nothing here touches the page.
export type Tags = Record<string, string>;
export type LonLat = [number, number];
export type OsmNode = { type: 'node'; id: string; loc: LonLat; tags: Tags; version?: number };
export type OsmWay = { type: 'way'; id: string; nodes: string[]; tags: Tags; version?: number };
export type RelationMember = { type: 'node' | 'way' | 'relation'; ref: string; role: string };
export type OsmRelation = { type: 'relation'; id: string; members: RelationMember[]; tags: Tags; version?: number };
export type Entity = OsmNode | OsmWay | OsmRelation;

/** OpenStreetMap's JSON shape, as /api/0.6/map.json returns it. */
export type JsonElement = {
  type: 'node' | 'way' | 'relation'; id: number; version?: number; lat?: number; lon?: number; nodes?: number[];
  members?: { type: 'node' | 'way' | 'relation'; ref: number; role?: string }[]; tags?: Tags; visible?: boolean;
};

const prefix = { node: 'n', way: 'w', relation: 'r' } as const;
export const entityId = (type: Entity['type'], id: number | string) => prefix[type] + id;
export const osmType = (id: string): Entity['type'] => id[0] === 'n' ? 'node' : id[0] === 'w' ? 'way' : 'relation';
export const osmNumber = (id: string) => Number(id.slice(1));
export const isNew = (id: string) => osmNumber(id) < 0;
/** The openstreetmap.org path of a feature, such as way/123. */
export const featurePath = (id: string) => osmType(id) + '/' + osmNumber(id);

export function fromJson(element: JsonElement): Entity | undefined {
  const id = entityId(element.type, element.id);
  const tags = { ...element.tags };
  if (element.type === 'node') {
    if (element.lon === undefined || element.lat === undefined) return;
    return { type: 'node', id, loc: [element.lon, element.lat], tags, version: element.version };
  }
  if (element.type === 'way') return { type: 'way', id, nodes: (element.nodes ?? []).map((ref) => 'n' + ref), tags, version: element.version };
  return {
    type: 'relation', id, tags, version: element.version,
    members: (element.members ?? []).map(({ type, ref, role }) => ({ type, ref: entityId(type, ref), role: role ?? '' })),
  };
}

/**
 * The data that was downloaded. It only grows as more of the map loads; edits never change it, so every version of
 * the edited data can share it.
 */
export class BaseData {
  readonly entities = new Map<string, Entity>();
  readonly wayParents = new Map<string, Set<string>>();
  readonly relationParents = new Map<string, Set<string>>();

  /** Adds downloaded features. Ones already loaded keep the copy that was loaded first, which any edit is based on. */
  add(elements: JsonElement[]) {
    let added = 0;
    for (const element of elements) {
      if (element.visible === false) continue;
      const entity = fromJson(element);
      if (!entity || this.entities.has(entity.id)) continue;
      this.entities.set(entity.id, entity);
      added++;
      if (entity.type === 'way') for (const node of entity.nodes) link(this.wayParents, node, entity.id);
      if (entity.type === 'relation') for (const member of entity.members) link(this.relationParents, member.ref, entity.id);
    }
    return added;
  }

  /** Puts back features kept with unsaved edits, as they were when the edits began. */
  addEntities(entities: Entity[]) {
    for (const entity of entities) {
      if (this.entities.has(entity.id)) continue;
      this.entities.set(entity.id, entity);
      if (entity.type === 'way') for (const node of entity.nodes) link(this.wayParents, node, entity.id);
      if (entity.type === 'relation') for (const member of entity.members) link(this.relationParents, member.ref, entity.id);
    }
  }
}

function link(index: Map<string, Set<string>>, child: string, parent: string) {
  let parents = index.get(child);
  if (!parents) index.set(child, parents = new Set());
  parents.add(parent);
}

/** One version of the map data: what was downloaded plus the local edits made so far. */
export class Graph {
  constructor(readonly base: BaseData, readonly local: ReadonlyMap<string, Entity | null> = new Map(), readonly nextId = -1) {}

  entity(id: string): Entity | undefined {
    if (this.local.has(id)) return this.local.get(id) ?? undefined;
    return this.base.entities.get(id);
  }

  node(id: string) {
    const entity = this.entity(id);
    return entity?.type === 'node' ? entity : undefined;
  }

  way(id: string) {
    const entity = this.entity(id);
    return entity?.type === 'way' ? entity : undefined;
  }

  /** Every feature there is now, edited ones included and deleted ones left out. */
  *entities(): Generator<Entity> {
    for (const [id, entity] of this.base.entities) if (!this.local.has(id)) yield entity;
    for (const entity of this.local.values()) if (entity) yield entity;
  }

  /** The ways a node is part of now. */
  parentWays(nodeId: string): OsmWay[] {
    return this.parents(nodeId, this.base.wayParents, 'way') as OsmWay[];
  }

  /** The relations (routes, multipolygons, turn restrictions) a feature belongs to now. */
  parentRelations(id: string): OsmRelation[] {
    return this.parents(id, this.base.relationParents, 'relation') as OsmRelation[];
  }

  private parents(id: string, index: Map<string, Set<string>>, type: 'way' | 'relation') {
    const found = new Map<string, Entity>();
    for (const parentId of index.get(id) ?? []) {
      const parent = this.entity(parentId);
      if (parent && contains(parent, id)) found.set(parentId, parent);
    }
    for (const parent of this.local.values()) {
      if (parent?.type === type && contains(parent, id)) found.set(parent.id, parent);
    }
    return [...found.values()];
  }

  /** The points a way passes through, skipping any node that has not loaded. */
  wayPoints(way: OsmWay): LonLat[] {
    return way.nodes.map((id) => this.node(id)?.loc).filter((loc) => loc !== undefined);
  }

  /** Whether every node of a way has loaded, so it can safely be changed. */
  complete(way: OsmWay) {
    return way.nodes.every((id) => this.node(id));
  }

  replace(entity: Entity) {
    const local = new Map(this.local);
    local.set(entity.id, entity);
    return new Graph(this.base, local, this.nextId);
  }

  remove(id: string) {
    const local = new Map(this.local);
    if (isNew(id)) local.delete(id);
    else local.set(id, null);
    return new Graph(this.base, local, this.nextId);
  }

  /** A fresh id for a new feature: negative, as OpenStreetMap expects until the upload gives it a real one. */
  newId(type: Entity['type']): [Graph, string] {
    return [new Graph(this.base, this.local, this.nextId - 1), entityId(type, this.nextId)];
  }
}

function contains(parent: Entity, id: string) {
  if (parent.type === 'way') return parent.nodes.includes(id);
  if (parent.type === 'relation') return parent.members.some((member) => member.ref === id);
  return false;
}

export const isClosed = (way: OsmWay) => way.nodes.length > 2 && way.nodes[0] === way.nodes[way.nodes.length - 1];

export type AreaKeys = Record<string, Record<string, 1>>;

/** Whether a way is drawn as an area (a park, a building) rather than a line (a road, a fence), as iD decides it. */
export function isArea(way: OsmWay, areaKeys: AreaKeys) {
  if (!isClosed(way)) return false;
  if (way.tags.area === 'no') return false;
  if (way.tags.area === 'yes') return true;
  for (const [key, value] of Object.entries(way.tags)) {
    const exceptions = areaKeys[key];
    if (exceptions && !exceptions[value]) return true;
  }
  return false;
}

/** Tags with something in them besides the bookkeeping tags every feature may carry. */
export function hasDescriptiveTags(tags: Tags) {
  return Object.keys(tags).some((key) => key !== 'area' && key !== 'source' && key !== 'created_by' && !key.startsWith('note'));
}

export const sameTags = (a: Tags, b: Tags) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

export function sameEntity(a: Entity, b: Entity) {
  if (a.type !== b.type || !sameTags(a.tags, b.tags)) return false;
  if (a.type === 'node' && b.type === 'node') return a.loc[0] === b.loc[0] && a.loc[1] === b.loc[1];
  if (a.type === 'way' && b.type === 'way') return a.nodes.length === b.nodes.length && a.nodes.every((id, i) => id === b.nodes[i]);
  if (a.type === 'relation' && b.type === 'relation') {
    return a.members.length === b.members.length && a.members.every((m, i) => {
      const other = b.members[i];
      return m.type === other.type && m.ref === other.ref && m.role === other.role;
    });
  }
  return false;
}

export type Changes = { created: Entity[]; modified: Entity[]; deleted: Entity[] };

/** What the edits change compared with the downloaded data. An edit that was put back the way it was is no change. */
export function changes(graph: Graph): Changes {
  const result: Changes = { created: [], modified: [], deleted: [] };
  for (const [id, entity] of graph.local) {
    const original = graph.base.entities.get(id);
    if (!entity) {
      if (original) result.deleted.push(original);
    } else if (isNew(id)) result.created.push(entity);
    else if (!original || !sameEntity(original, entity)) result.modified.push(entity);
  }
  return result;
}

export const changeCount = ({ created, modified, deleted }: Changes) => created.length + modified.length + deleted.length;

/** Each step of the editing session, so undo and redo can move between them. */
export class History {
  private steps: { graph: Graph; label: string }[];
  private index = 0;

  constructor(base = new BaseData()) {
    this.steps = [{ graph: new Graph(base), label: '' }];
  }

  get graph() { return this.steps[this.index].graph; }
  get base() { return this.graph.base; }
  /** What Undo would take back, such as "Added a bench". */
  get undoLabel() { return this.index > 0 ? this.steps[this.index].label : undefined; }
  get redoLabel() { return this.steps[this.index + 1]?.label; }

  perform(label: string, graph: Graph) {
    this.steps = this.steps.slice(0, this.index + 1);
    this.steps.push({ graph, label });
    this.index++;
  }

  /** Swaps in a new version without a step of its own, such as each move while a corner is dragged. */
  replace(graph: Graph, label?: string) {
    this.steps[this.index] = { graph, label: label ?? this.steps[this.index].label };
  }

  undo() {
    if (this.index === 0) return;
    const { label } = this.steps[this.index];
    this.index--;
    return label;
  }

  redo() {
    if (this.index >= this.steps.length - 1) return;
    this.index++;
    return this.steps[this.index].label;
  }

  /** Starts over from the downloaded data, after a save or when the edits are thrown away. */
  reset(base = new BaseData()) {
    this.steps = [{ graph: new Graph(base), label: '' }];
    this.index = 0;
  }
}
