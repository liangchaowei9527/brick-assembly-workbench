import { partSpec, type Part } from '../assembly';
import { ldrawColor, ldrawPart } from './ldrawParts';
import { meshStringLimit, modelMeshLimit, modelPartLimit, parseModel, type PilotModel, type PilotPart } from './model';

type Point = [number, number, number];
type Matrix = [number, number, number, number, number, number, number, number, number];
type Bounds = { min: Point; max: Point };
type Transform = { matrix: Matrix; origin: Point };
type Reference = Transform & { file: string; color: string; line: number; step: number; bag?: string };
type ModelFile = { name: string; references: Reference[]; geometry?: Bounds; faces?: number[]; isPart: boolean };
type Submodel = { id: string; name: string; dependencies?: string[] };
type Instance = { id: string; submodelId: string; parentId?: string; bagId?: string };

const identity: Matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const numbers = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i;
const mpdHeader = /^0\s+(FILE|!DATA)(?:\s+(.+))?$/i;
const lduPerStud = 20;
const lduPerPlate = 8;
const maxDepth = 64;
const maxReferences = 100_000;
export const modelFileLimit = 16 * 1024 * 1024;

const basename = (path: string) => path.split(/[/\\]/).at(-1) ?? '';
const fileKey = (path: string) => path.replaceAll('\\', '/').toLowerCase();
const partNumber = (path: string) => basename(path).replace(/\.dat$/i, '');
const sum = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const clean = (value: number) => Math.abs(value) < 1e-9 ? 0 : value;

function invalid(line: number, message: string): never {
  throw new Error(`LDraw 第 ${line} 行${message}。`);
}

function vector(matrix: Matrix, p: Point): Point {
  const [a, b, c, d, e, f, g, h, i] = matrix;
  return [a * p[0] + b * p[1] + c * p[2], d * p[0] + e * p[1] + f * p[2], g * p[0] + h * p[1] + i * p[2]];
}

function compose(parent: Transform, child: Transform): Transform {
  const [a, d, g] = vector(parent.matrix, [child.matrix[0], child.matrix[3], child.matrix[6]]);
  const [b, e, h] = vector(parent.matrix, [child.matrix[1], child.matrix[4], child.matrix[7]]);
  const [c, f, i] = vector(parent.matrix, [child.matrix[2], child.matrix[5], child.matrix[8]]);
  return { matrix: [a, b, c, d, e, f, g, h, i], origin: sum(parent.origin, vector(parent.matrix, child.origin)) };
}

function include(bounds: Bounds | undefined, point: Point): Bounds {
  if (!bounds) return { min: [...point], max: [...point] };
  for (let axis = 0; axis < 3; axis++) {
    bounds.min[axis] = Math.min(bounds.min[axis], point[axis]);
    bounds.max[axis] = Math.max(bounds.max[axis], point[axis]);
  }
  return bounds;
}

function transformBounds(bounds: Bounds, transform: Transform): Bounds {
  const center: Point = [0, 1, 2].map(axis => (bounds.max[axis] + bounds.min[axis]) / 2) as Point;
  const half: Point = [0, 1, 2].map(axis => (bounds.max[axis] - bounds.min[axis]) / 2) as Point;
  const worldCenter = sum(transform.origin, vector(transform.matrix, center));
  const worldHalf = vector(transform.matrix.map(Math.abs) as Matrix, half);
  return { min: sum(worldCenter, worldHalf.map(value => -value) as Point), max: sum(worldCenter, worldHalf) };
}

function readNumbers(tokens: string[], line: number): number[] {
  const parsed = tokens.map(Number);
  if (tokens.some((token, index) => !numbers.test(token) || !Number.isFinite(parsed[index]) || Math.abs(parsed[index]) > 1e6)) {
    invalid(line, '的坐标或变换矩阵无效');
  }
  return parsed;
}

function determinant([a, b, c, d, e, f, g, h, i]: Matrix) {
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
}

function readReference(tokens: string[], textLine: string, line: number, step: number, bag?: string): Reference {
  const color = tokens[1];
  if (tokens.length < 15 || !/^(?:\d+|0x[23][\da-f]{6})$/i.test(color) || color.length > 16) invalid(line, '的零件引用格式无效');
  const coordinates = readNumbers(tokens.slice(2, 14), line);
  const matrix = coordinates.slice(3) as Matrix;
  if (determinant(matrix) === 0) invalid(line, '的变换矩阵不可逆');
  const file = textLine.replace(/^(?:\S+\s+){14}/, '');
  if (file.length > 255) invalid(line, '引用的文件名超过 255 字');
  return { file, color, origin: coordinates.slice(0, 3) as Point, matrix, line, step, bag };
}

function bagName(comment: string) {
  // !BAG is a project convention. Also accept common human-entered bag comments.
  const match = /^(?:\/\/\s*)?!?BAG(?:\s+NUMBER)?(?:\s*[:=]\s*|\s+)(.+)$/i.exec(comment)
    ?? /^(?:\/\/\s*)?第?\s*(\d+)\s*(?:号|號)?\s*袋$/.exec(comment);
  if (!match) return undefined;
  const name = match[1].trim();
  return /^\d+$/.test(name) ? `${name}号袋` : name.slice(0, 60).trim();
}

function readFiles(text: string, filename: string, libraryPart = false) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  const mpd = lines.some(line => mpdHeader.test(line.trim()));
  const files = new Map<string, ModelFile>();
  const bags = new Map<string, { id: string; name: string }>();
  const colors = new Map<string, string>();
  let file: ModelFile | undefined = mpd ? undefined : { name: filename, references: [], isPart: libraryPart };
  if (file) files.set(fileKey(filename), file);
  let started = false;
  let step = 1;
  let bag: string | undefined;
  let references = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = index + 1;
    const textLine = lines[index].trim();
    if (!textLine) continue;
    const header = mpdHeader.exec(textLine);
    if (header) {
      started = true;
      const name = header[2]?.trim();
      if (!name || name.length > 255) invalid(line, '的 MPD 文件名无效');
      if (header[1].toUpperCase() === '!DATA') {
        file = undefined;
        continue;
      }
      const key = fileKey(name);
      if (files.has(key)) invalid(line, `的 MPD 定义重复（${name}）`);
      file = { name, references: [], isPart: /\.dat$/i.test(name) };
      files.set(key, file);
      step = 1;
      bag = undefined;
      continue;
    }
    if (/^0\s+NOFILE$/i.test(textLine)) {
      file = undefined;
      started = true;
      continue;
    }
    if (!file) {
      if (!started && /^[1-5](?:\s|$)/.test(textLine)) invalid(line, '的几何出现在首个 MPD 文件定义之前');
      continue;
    }
    const tokens = textLine.split(/\s+/);
    if (tokens[0] === '0') {
      const comment = textLine.slice(1).trimStart();
      if (/^(?:STEP|ROTSTEP)(?:\s|$)/i.test(comment)) step++;
      if (/^!LDRAW_ORG\s+(?:Unofficial_)?(?:Part|Shortcut|Subpart|(?:\d+_)?Primitive)(?:\s|$)/i.test(comment)) file.isPart = true;
      const customColor = /^!COLOUR\s+\S+\s+CODE\s+(\d+)\s+VALUE\s+#([\da-f]{6})(?:\s|$)/i.exec(comment);
      if (customColor) colors.set(customColor[1], customColor[2]);
      const name = bagName(comment);
      if (name) {
        const key = name.toLowerCase();
        if (!bags.has(key)) bags.set(key, { id: `bag-${bags.size + 1}`, name });
        bag = bags.get(key)!.id;
      }
    } else if (tokens[0] === '1') {
      if (++references > maxReferences) invalid(line, '引用太多，最多支持 100,000 条 LDraw 零件引用');
      file.references.push(readReference(tokens, textLine, line, step, bag));
    } else if (/^[2-5]$/.test(tokens[0])) {
      const vertices = [0, 0, 2, 3, 4, 4][Number(tokens[0])];
      if (tokens.length !== 2 + 3 * vertices) invalid(line, '的内嵌零件几何格式无效');
      const coordinates = readNumbers(tokens.slice(2), line);
      if (file.isPart && (tokens[0] === '3' || tokens[0] === '4')) {
        const faces = file.faces ??= [];
        faces.push(...coordinates.slice(0, 9));
        if (tokens[0] === '4') faces.push(...coordinates.slice(0, 3), ...coordinates.slice(6, 12));
      }
      const included = tokens[0] === '5' ? 2 : vertices;
      for (let offset = 0; offset < included * 3; offset += 3) {
        file.geometry = include(file.geometry, coordinates.slice(offset, offset + 3) as Point);
      }
    } else {
      invalid(line, '不是支持的 LDraw 行类型');
    }
  }
  return { files, bags, colors };
}

function knownBounds(type: Part['type']): Bounds {
  const spec = partSpec({ type });
  const centerZ = spec.kind === 'slope' ? -10 : 0;
  const x = spec.width * lduPerStud / 2;
  const z = spec.depth * lduPerStud / 2;
  const height = spec.kind === 'baseplate' ? 4 : spec.height * lduPerPlate;
  return { min: [-x, 0, centerZ - z], max: [x, height, centerZ + z] };
}

function measurePart(file: ModelFile, files: Map<string, ModelFile>, cache: Map<ModelFile, Bounds | undefined>, stack: Set<ModelFile>): Bounds | undefined {
  if (cache.has(file)) return cache.get(file);
  if (stack.size >= maxDepth || stack.has(file)) throw new Error(`LDraw 内嵌零件循环引用或嵌套过深（${file.name}）。`);
  stack.add(file);
  let bounds = file.geometry && { min: [...file.geometry.min] as Point, max: [...file.geometry.max] as Point };
  for (const ref of file.references) {
    const embedded = files.get(fileKey(ref.file));
    const type = ldrawPart(partNumber(ref.file));
    const local = type ? knownBounds(type) : embedded && measurePart(embedded, files, cache, stack);
    if (!local) continue;
    const transformed = transformBounds(local, ref);
    bounds = include(include(bounds, transformed.min), transformed.max);
  }
  stack.delete(file);
  cache.set(file, bounds);
  return bounds;
}

function isOrthogonal(matrix: Matrix) {
  for (let i = 0; i < 3; i++) {
    for (let j = i; j < 3; j++) {
      const dot = matrix[i] * matrix[j] + matrix[i + 3] * matrix[j + 3] + matrix[i + 6] * matrix[j + 6];
      if (Math.abs(dot - Number(i === j)) > 0.002) return false;
    }
  }
  return true;
}

function flatRotation([a, b, c, d, e, f, g, h, i]: Matrix): Part['rotation'] | undefined {
  if (Math.abs(b) + Math.abs(d) + Math.abs(f) + Math.abs(h) + Math.abs(e - 1) > 1e-7
    || Math.abs(a - i) + Math.abs(c + g) > 1e-7) return undefined;
  const angle = ((Math.atan2(c, a) * 180 / Math.PI) + 360) % 360;
  const rounded = Math.round(angle / 90) * 90;
  return Math.abs(angle - rounded) < 1e-5 ? (rounded % 360) as Part['rotation'] : undefined;
}

function makePart(ref: Reference, transform: Transform, color: PilotPart['color'], sourceColor: string,
  id: string, localBounds: Bounds, registered?: Part['type']): PilotPart {
  const [a, b, c, d, e, f, g, h, i] = transform.matrix;
  // Conjugate by the Y reflection in both frames, before converting LDU to studs/plates.
  const matrix = [a, -b, c, -d, e, -f, g, -h, i].map(clean) as Matrix;
  const orthogonal = isOrthogonal(matrix);
  const rotation = flatRotation(matrix);
  const world = transformBounds(localBounds, transform);
  const sizeBounds = orthogonal ? localBounds : world;
  const size: Point = [
    Math.max(1, sizeBounds.max[0] - sizeBounds.min[0]) / lduPerStud,
    Math.max(1, sizeBounds.max[1] - sizeBounds.min[1]) / lduPerPlate,
    Math.max(1, sizeBounds.max[2] - sizeBounds.min[2]) / lduPerStud,
  ];
  const type = orthogonal && registered ? registered : 'placeholder';
  // Axis-aligned slope bodies have a sloping top, which the support checker treats conservatively.
  const manual = type === 'placeholder' || rotation === undefined;
  return {
    id, type, color, sourcePart: partNumber(ref.file), sourceColor,
    x: clean(world.min[0] / lduPerStud), y: clean(-world.max[1] / lduPerPlate), z: clean(world.min[2] / lduPerStud),
    height: size[1], rotation: rotation ?? 0, sourceStep: ref.step,
    ...(orthogonal && { matrix }),
    ...(type === 'placeholder' && { size }),
    ...(manual && { insertion: 'manual' }),
  };
}

function readModelFiles(text: string, filename: string) {
  if (new TextEncoder().encode(text).byteLength > modelFileLimit) throw new Error('LDraw 文件最大 16 MiB。');
  return readFiles(text, basename(filename));
}

export type ReadLDrawPart = (name: string) => Promise<string | undefined>;

export async function parseLDrawWithLibrary(text: string, filename: string, readPart: ReadLDrawPart): Promise<PilotModel> {
  const data = readModelFiles(text, filename);
  const queued = new Set(data.files.keys());
  const pending: string[] = [];
  function collect(file: ModelFile) {
    for (const ref of file.references) {
      const key = fileKey(ref.file);
      if (!/^(?:[a-z0-9_-]+\/)*[a-z0-9_.+-]+\.dat$/.test(key) || queued.has(key)) continue;
      queued.add(key);
      if (pending.length < 6000) pending.push(key);
    }
  }
  for (const file of data.files.values()) collect(file);
  for (let cursor = 0; cursor < pending.length;) {
    const names = pending.slice(cursor, cursor + 16);
    cursor += names.length;
    const batch = await Promise.all(names.map(async key => {
      try {
        const raw = await readPart(key);
        if (!raw || raw.length > 3 * 1024 * 1024) return undefined;
        return readFiles(raw, key, true).files.get(key);
      } catch { return undefined; }
    }));
    for (const file of batch) {
      if (!file) continue;
      data.files.set(fileKey(file.name), file);
      collect(file);
    }
  }
  return expandModel(data);
}

export function parseLDraw(text: string, filename = '模型.ldr'): PilotModel {
  return expandModel(readModelFiles(text, filename));
}

function partMesh(file: ModelFile, files: Map<string, ModelFile>, matrix: Matrix) {
  const vertices: number[] = [];
  let bounds: Bounds | undefined;
  const active = new Set<ModelFile>();
  let references = 0;
  function append(current: ModelFile, transform: Transform): boolean {
    if (++references > maxReferences || active.size >= maxDepth || active.has(current)) return false;
    active.add(current);
    const faces = current.faces ?? [];
    if ((vertices.length + faces.length) / 9 * 24 > meshStringLimit) return false;
    for (let i = 0; i < faces.length; i += 3) {
      const point = sum(transform.origin, vector(transform.matrix, [faces[i], faces[i + 1], faces[i + 2]]));
      vertices.push(...point);
      bounds = include(bounds, point);
    }
    for (const reference of current.references) {
      const next = files.get(fileKey(reference.file));
      if (!next?.isPart || !append(next, compose(transform, reference))) return false;
    }
    active.delete(current);
    return true;
  }
  if (!append(file, { matrix, origin: [0, 0, 0] }) || !bounds) return undefined;
  const { min, max } = bounds;
  const span = max.map((end, axis) => Math.max(1, end - min[axis]));
  if (span[0] > 2560 || span[1] > 2560 || span[2] > 2560) return undefined;
  const bytes = new Uint8Array(vertices.length * 2);
  const writer = new DataView(bytes.buffer);
  for (let i = 0; i < vertices.length; i++) {
    const axis = i % 3;
    // Local draw coordinates reflect LDraw's Y and the viewport's Z axes.
    const value = (vertices[i] - (min[axis] + max[axis]) / 2) / span[axis] * (axis === 0 ? 1 : -1);
    writer.setInt16(i * 2, Math.round(value * 65534), true);
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const center = min.map((start, axis) => (start + max[axis]) / 2);
  return { bounds: { min: center.map((mid, axis) => mid - span[axis] / 2) as Point,
    max: center.map((mid, axis) => mid + span[axis] / 2) as Point }, encoded: btoa(binary) };
}

function expandModel({ files, bags, colors }: ReturnType<typeof readFiles>): PilotModel {
  const root = files.values().next().value;
  if (!root) throw new Error('LDraw 文件没有可导入的零件。');
  const submodels = new Map<ModelFile, Submodel>();
  const submodelInstances: Instance[] = [];
  const parts: PilotPart[] = [];
  const active = new Set<ModelFile>();
  const measures = new Map<ModelFile, Bounds | undefined>();
  const meshes: Record<string, string> = {};
  const meshIds = new Map<string, { id: string; bounds: Bounds } | undefined>();
  let meshBytes = 0;
  let expanded = 0;

  function expand(file: ModelFile, parent: Transform, inheritedColor: string, instance?: Instance) {
    if (active.has(file)) throw new Error(`LDraw 子模型循环引用（${file.name}）。`);
    if (active.size >= maxDepth) throw new Error('LDraw 子模型嵌套超过 64 层。');
    active.add(file);
    for (const ref of file.references) {
      if (++expanded > maxReferences) invalid(ref.line, '展开后的引用太多，最多支持 100,000 条 LDraw 零件引用');
      const transform = compose(parent, ref);
      const usedColor = Number(ref.color) === 16 ? inheritedColor : ref.color;
      const target = files.get(fileKey(ref.file));
      const bagId = ref.bag ?? instance?.bagId;
      if (target && !target.isPart) {
        if (submodelInstances.length >= modelPartLimit) invalid(ref.line, `展开后的子模型实例超过 ${modelPartLimit} 个`);
        let definition = submodels.get(target);
        if (!definition) {
          definition = { id: `sub-${submodels.size + 1}`, name: target.name };
          submodels.set(target, definition);
        }
        const owner = submodels.get(file);
        if (owner && !owner.dependencies?.includes(definition.id)) (owner.dependencies ??= []).push(definition.id);
        const child = { id: `instance-${submodelInstances.length + 1}`, submodelId: definition.id,
          ...(instance && { parentId: instance.id }), ...(bagId && { bagId }) };
        submodelInstances.push(child);
        expand(target, transform, usedColor, child);
      } else {
        if (!target && !/\.dat$/i.test(ref.file)) invalid(ref.line, `找不到子模型 ${ref.file}，请将其打包为 MPD`);
        if (parts.length >= modelPartLimit) invalid(ref.line, `展开后的零件超过 ${modelPartLimit} 件`);
        const orthogonal = isOrthogonal(transform.matrix);
        const registered = ldrawPart(partNumber(ref.file));
        const type = orthogonal ? registered : undefined;
        const shapeKey = `${fileKey(ref.file)}:${orthogonal ? '' : transform.matrix.join(',')}`;
        if (!type && target && !meshIds.has(shapeKey)) {
          const shape = partMesh(target, files, orthogonal ? identity : transform.matrix);
          if (shape && meshBytes + shape.encoded.length <= modelMeshLimit) {
            const id = `mesh-${meshIds.size + 1}`;
            meshes[id] = shape.encoded;
            meshBytes += shape.encoded.length;
            meshIds.set(shapeKey, { id, bounds: shape.bounds });
          } else meshIds.set(shapeKey, undefined);
        }
        const shape = target && meshIds.get(shapeKey);
        const bounds = shape?.bounds ?? (registered ? knownBounds(registered)
          : (target && measurePart(target, files, measures, new Set())) ?? knownBounds('placeholder'));
        const placement = shape && !orthogonal ? { ...transform, matrix: identity } : transform;
        const part = makePart(ref, placement, ldrawColor(usedColor, colors), usedColor, `part-${parts.length + 1}`, bounds, type);
        parts.push({
          ...part,
          ...(shape && part.matrix && { mesh: shape.id }),
          sourceOrder: parts.length,
          ...(bagId && { bagId }),
          ...(instance && { submodelId: instance.submodelId, submodelInstanceId: instance.id }),
        });
      }
    }
    active.delete(file);
  }

  expand(root, { origin: [0, 0, 0], matrix: identity }, '16');
  if (!parts.length) throw new Error('LDraw 文件没有可导入的零件。');
  if (!submodels.size && parts.every(part => part.sourceStep === 1)) {
    for (const part of parts) {
      delete part.sourceOrder;
      delete part.sourceStep;
    }
  }
  return parseModel({
    schemaVersion: 2, name: basename(root.name).replace(/\.[^.]+$/, '').trim().slice(0, 60).trim() || 'LDraw 模型', parts,
    ...(bags.size && { bags: [...bags.values()] }),
    ...(submodels.size && { submodels: [...submodels.values()], submodelInstances }),
    ...(Object.keys(meshes).length && { meshes }),
  });
}
