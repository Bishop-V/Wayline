// Checks the edits for common mistakes before they are saved, in plain words. Errors stop the save; warnings
// are worth a look but can be saved anyway.
import type { AreaKeys, Changes, Entity, Graph, OsmWay } from './osm-graph';
import { hasDescriptiveTags, isArea, isClosed, isNew } from './osm-graph';
import { lineLength, ringArea, segmentsCross } from './geometry';

export type Issue = { severity: 'error' | 'warning'; entity: string; message: string };
type Describe = (entity: Entity) => { name: string; type: string };

const roads = (way: OsmWay) => Boolean(way.tags.highway) && way.tags.area !== 'yes';

function connected(graph: Graph, way: OsmWay) {
  return way.nodes.some((node) => graph.parentWays(node).some((other) => other.id !== way.id && roads(other)));
}

function crossings(graph: Graph, way: OsmWay) {
  const points = way.nodes.map((id) => graph.node(id)?.loc);
  const found = new Set<string>();
  const box = (list: (readonly [number, number] | undefined)[]) => {
    const xs = list.filter((p) => p).map((p) => p![0]); const ys = list.filter((p) => p).map((p) => p![1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  const [w, s, e, n] = box(points);
  for (const other of graph.entities()) {
    if (other.type !== 'way' || other.id === way.id || !roads(other) || found.has(other.id)) continue;
    if (other.tags.layer !== way.tags.layer || other.tags.bridge || other.tags.tunnel || way.tags.bridge || way.tags.tunnel) continue;
    const others = other.nodes.map((id) => graph.node(id)?.loc);
    const [ow, os, oe, on] = box(others);
    if (oe < w || ow > e || on < s || os > n) continue;
    for (let i = 1; i < points.length && !found.has(other.id); i++) {
      const a = points[i - 1]; const b = points[i];
      if (!a || !b) continue;
      for (let j = 1; j < others.length; j++) {
        const c = others[j - 1]; const d = others[j];
        if (c && d && segmentsCross(a, b, c, d)) { found.add(other.id); break; }
      }
    }
  }
  return [...found];
}

/** Every issue with the features that were added or changed. */
export function validate(graph: Graph, changes: Changes, areaKeys: AreaKeys, describe: Describe): Issue[] {
  const issues: Issue[] = [];
  const checked = new Set<string>();
  const check = (entity: Entity) => {
    if (checked.has(entity.id)) return;
    checked.add(entity.id);
    const { name, type } = describe(entity);
    if (entity.type === 'node') {
      const standalone = !graph.parentWays(entity.id).length;
      if (standalone && isNew(entity.id) && !hasDescriptiveTags(entity.tags)) {
        issues.push({ severity: 'error', entity: entity.id, message: 'This point needs a type. Choose what it is, or delete it.' });
      }
    } else if (entity.type === 'way') {
      const unique = new Set(entity.nodes).size;
      if (isClosed(entity) ? unique < 3 : unique < 2) {
        issues.push({ severity: 'error', entity: entity.id, message: `${name} needs more points. Add corners or delete it.` });
        return;
      }
      if (!hasDescriptiveTags(entity.tags)) {
        issues.push({ severity: 'error', entity: entity.id, message: `This ${isClosed(entity) ? 'area' : 'line'} needs a type. Choose what it is, or delete it.` });
        return;
      }
      const points = graph.wayPoints(entity);
      if (isArea(entity, areaKeys) ? ringArea(points) < 2 : lineLength(points) < 1) {
        issues.push({ severity: 'warning', entity: entity.id, message: `${name} is very small. Check that it’s drawn the right size.` });
      }
      if (roads(entity) && isNew(entity.id) && !connected(graph, entity)) {
        issues.push({ severity: 'warning', entity: entity.id, message: `${name} doesn’t join any other road or path. Drag an end onto the road it meets, so directions can use it.` });
      }
      if (roads(entity)) {
        for (const other of crossings(graph, entity)) {
          const otherEntity = graph.entity(other);
          const otherName = otherEntity ? describe(otherEntity).name : 'another road';
          issues.push({ severity: 'warning', entity: entity.id, message: `${name} crosses ${otherName} without joining it. If they meet, add a shared corner where they cross; if one goes over the other, mark it as a bridge.` });
        }
      }
    }
    const value = entity.tags.name?.trim().toLowerCase();
    if (value && value === type.toLowerCase()) {
      issues.push({ severity: 'warning', entity: entity.id, message: `The name “${entity.tags.name}” only says what it is. Leave the name empty unless it has a real name.` });
    }
  };
  for (const entity of [...changes.created, ...changes.modified]) {
    if (entity.type === 'node' && graph.parentWays(entity.id).length && !hasDescriptiveTags(entity.tags)) {
      for (const way of graph.parentWays(entity.id)) check(way);
    } else check(entity);
  }
  for (const entity of changes.deleted) {
    if (entity.type === 'node' && !hasDescriptiveTags(entity.tags)) continue;
    const { name } = describe(entity);
    if (entity.tags.name) {
      issues.push({ severity: 'warning', entity: entity.id, message: `You deleted ${name}. Only delete things that are really gone, not things that are just wrong; change those instead.` });
    }
  }
  return issues;
}
