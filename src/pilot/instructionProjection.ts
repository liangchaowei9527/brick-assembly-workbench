import { hasVerticalGrid, partBounds, partSpec } from '../assembly';
import type { StepSettings } from './instructionSettings';
import type { PilotPart } from './model';

export type Point = [number, number];
export type View = StepSettings['view'];

export function orient(x: number, z: number, view: View): Point {
  switch (view) {
    case 'side': return [-z, x];
    case 'back': return [-x, -z];
    case 'opposite-side': return [z, -x];
    default: return [x, z];
  }
}

export function unorient(u: number, v: number, view: View): Point {
  switch (view) {
    case 'side': return [v, -u];
    case 'back': return [-u, -v];
    case 'opposite-side': return [-v, u];
    default: return [u, v];
  }
}

const tilt = .42;
const rise = .93;
export const camera = (u: number, y: number, v: number): Point => [.866 * (u - v), tilt * (u + v) - rise * y];
export function partTop(part: PilotPart) {
  const box = partBounds(part);
  return box.y + box.height;
}

export function hasTopStuds(part: PilotPart) {
  const spec = partSpec(part);
  return spec.studs && spec.kind !== 'slope' && hasVerticalGrid(part);
}

export function solid(part: PilotPart, view: View) {
  const { x, y, z, width, height, depth } = partBounds(part);
  const corners = [x, x + width].flatMap(u => [z, z + depth].map(v => orient(u, v, view)));
  return {
    part, l: Math.min(...corners.map(p => p[0])), r: Math.max(...corners.map(p => p[0])),
    b: Math.min(...corners.map(p => p[1])), f: Math.max(...corners.map(p => p[1])),
    low: y, high: y + height,
  };
}

export function projectedBounds({ l, r, b, f, low, high }: ReturnType<typeof solid>, topPadding = 0) {
  // The projection is linear and monotone in each coordinate.
  return {
    left: camera(l, 0, f)[0], right: camera(r, 0, b)[0],
    top: camera(l, high + topPadding, b)[1], bottom: camera(r, low, f)[1],
  };
}

export type ProjectionBounds = ReturnType<typeof projectedBounds>;

export function includeProjection(a: ProjectionBounds | undefined, b: ProjectionBounds): ProjectionBounds {
  return a ? { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right),
    top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) } : b;
}

export function assemblyBounds(parts: PilotPart[], view: View) {
  return parts.reduce<ProjectionBounds | undefined>((bounds, part) => includeProjection(bounds, projectedBounds(solid(part, view), .19)), undefined);
}

export function unobstructedTop(part: PilotPart, x: number, z: number, view: View,
  candidates: Iterable<ReturnType<typeof solid>>) {
  const [u, v] = orient(x, z, view);
  const y = partTop(part) + .12;
  // Along the viewing ray, u and v increase equally towards the viewer.
  const slope = 2 * tilt / rise;
  for (const other of candidates) {
    if (other.part.id === part.id || other.high <= y) continue;
    const enter = Math.max(.0001, other.l - u, other.b - v, (other.low - y) / slope);
    const leave = Math.min(other.r - u, other.f - v, (other.high - y) / slope);
    if (enter < leave) return false;
  }
  return true;
}

const cell = (coordinate: number) => Math.floor(coordinate / 4);

export function buildProjectionIndex(parts: PilotPart[], view: View) {
  type Entry = { body: ReturnType<typeof solid>; order: number };
  const buckets = new Map<string, Entry[]>();
  const broad: Entry[] = [];
  parts.forEach((part, order) => {
    const body = solid(part, view);
    const { left, right, top, bottom } = projectedBounds(body);
    const [x0, x1, y0, y1] = [left, right, top, bottom].map(cell);
    const entry = { body, order };
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 256) {
      broad.push(entry);
      return;
    }
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const key = `${x},${y}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.push(entry);
      else buckets.set(key, [entry]);
    }
  });
  function* candidates(part: PilotPart, x: number, z: number, limit: number) {
    const [u, v] = orient(x, z, view);
    const [px, py] = camera(u, partTop(part) + .12, v);
    for (const bucket of [broad, buckets.get(`${cell(px)},${cell(py)}`) ?? []]) {
      for (const { body, order } of bucket) {
        if (order >= limit) break;
        yield body;
      }
    }
  }
  return { visible: (part: PilotPart, x: number, z: number, limit: number) =>
    unobstructedTop(part, x, z, view, candidates(part, x, z, limit)) };
}
