export const epsilon = 1e-5;

type Footprint = { x: number; z: number; width: number; depth: number };
type Volume = Footprint & { y: number; height: number; order: number; imprecise: boolean };

export function sharesFootprint(a: Footprint, b: Footprint) {
  return a.x < b.x + b.width - epsilon && b.x < a.x + a.width - epsilon
    && a.z < b.z + b.depth - epsilon && b.z < a.z + a.depth - epsilon;
}

const cell = (coordinate: number) => Math.floor(coordinate / 4);

function limits(box: Volume) {
  return {
    left: cell(box.x), right: cell(box.x + box.width),
    back: cell(box.z), front: cell(box.z + box.depth),
    floor: cell(box.y - epsilon), ceiling: cell(box.y + box.height + epsilon),
  };
}

function columns(box: ReturnType<typeof limits>) {
  return (box.right - box.left + 1) * (box.front - box.back + 1);
}

function* columnKeys(box: ReturnType<typeof limits>) {
  for (let x = box.left; x <= box.right; x++) {
    for (let z = box.back; z <= box.front; z++) yield `${x},${z}`;
  }
}

function addTo<T>(index: Map<string, T[]>, key: string, value: T) {
  const bucket = index.get(key);
  if (bucket) bucket.push(value);
  else index.set(key, [value]);
}

// A height-sorted column can skip a whole range if all of it was placed later.
type HeightRange<T> = { high: number; firstOrder: number; leaf?: T; children?: [HeightRange<T>, HeightRange<T>] };

function heightRange<T extends Volume>(items: T[], start = 0, end = items.length): HeightRange<T> {
  if (end === start + 1) {
    const leaf = items[start];
    return { high: leaf.y, firstOrder: leaf.order, leaf };
  }
  const middle = (start + end) >>> 1;
  const left = heightRange(items, start, middle);
  const right = heightRange(items, middle, end);
  return { high: right.high, firstOrder: Math.min(left.firstOrder, right.firstOrder), children: [left, right] };
}

function* placedAbove<T extends Volume>(range: HeightRange<T>, threshold: number, before: number): Generator<T> {
  if (range.high <= threshold || range.firstOrder >= before) return;
  if (range.leaf) yield range.leaf;
  else if (range.children) for (const child of range.children) yield* placedAbove(child, threshold, before);
}

export class SpatialHash<T extends Volume> {
  private readonly voxels = new Map<string, T[]>();
  private readonly oversized: T[] = [];
  private readonly paths = new Map<string, HeightRange<T>>();
  private readonly widePaths: T[] = [];

  constructor(private readonly solids: T[]) {
    const vertical = new Map<string, T[]>();
    for (const solid of solids) {
      const box = limits(solid);
      const columnsUsed = columns(box);
      if (columnsUsed * (box.ceiling - box.floor + 1) > 1024) this.oversized.push(solid);
      else for (const key of columnKeys(box)) {
        for (let y = box.floor; y <= box.ceiling; y++) addTo(this.voxels, `${key},${y}`, solid);
      }
      if (solid.imprecise || !Number.isFinite(solid.order)) continue;
      if (columnsUsed > 128) this.widePaths.push(solid);
      else for (const key of columnKeys(box)) addTo(vertical, key, solid);
    }
    for (const [key, items] of vertical) {
      items.sort((a, b) => a.y - b.y);
      this.paths.set(key, heightRange(items));
    }
  }

  contacts(solid: T): Iterable<T> {
    const box = limits(solid);
    if (columns(box) * (box.ceiling - box.floor + 1) > 1024) return this.solids;
    const matches = new Set(this.oversized);
    for (const key of columnKeys(box)) {
      for (let y = box.floor; y <= box.ceiling; y++) {
        const bucket = this.voxels.get(`${key},${y}`);
        if (bucket) for (const candidate of bucket) matches.add(candidate);
      }
    }
    return matches;
  }

  *abovePlaced(solid: T): Generator<T> {
    const box = limits(solid);
    const threshold = solid.y + epsilon;
    if (columns(box) > 128) {
      for (const other of this.solids) {
        if (!other.imprecise && other.y > threshold && other.order < solid.order) yield other;
      }
      return;
    }
    for (const candidate of this.widePaths) if (candidate.y > threshold && candidate.order < solid.order) yield candidate;
    const seen = new Set<T>();
    for (const key of columnKeys(box)) {
      const range = this.paths.get(key);
      if (!range) continue;
      for (const candidate of placedAbove(range, threshold, solid.order)) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        yield candidate;
      }
    }
  }
}
