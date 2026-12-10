import { hasStudAt, hasVerticalGrid, palette, partSpec, topStudFootprint, type PartMeshes } from '../assembly';
import { cellKey, footprint, type IllustrationStep } from './instructionData';
import { camera, orient, partTop, projectedBounds, solid, unorient, type Point, type View } from './instructionProjection';
import { createPrintWebGL } from './instructionWebGL';
import { type PilotPart } from './model';

export type PrintBox = { x: number; y: number; w: number; h: number };
const ink = '#20252c';

function face(ctx: CanvasRenderingContext2D, points: Point[], fill: string, border: string, thickness: number, shade?: string) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const p of points.slice(1)) ctx.lineTo(...p);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (shade) {
    ctx.fillStyle = shade;
    ctx.fill();
  }
  ctx.strokeStyle = border;
  ctx.lineWidth = thickness;
  ctx.stroke();
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, fill: string, border?: string, width = 2) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fillStyle = fill;
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = width;
    ctx.stroke();
  }
}

function arrow(ctx: CanvasRenderingContext2D, from: Point, to: Point, size: number) {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  ctx.beginPath();
  ctx.moveTo(...from);
  ctx.lineTo(...to);
  ctx.moveTo(to[0] - size * Math.cos(angle - .58), to[1] - size * Math.sin(angle - .58));
  ctx.lineTo(...to);
  ctx.lineTo(to[0] - size * Math.cos(angle + .58), to[1] - size * Math.sin(angle + .58));
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(4, size * .46);
  ctx.stroke();
  ctx.strokeStyle = ink;
  ctx.lineWidth = Math.max(2, size * .22);
  ctx.stroke();
}

function axis(ctx: CanvasRenderingContext2D, x: number, y: number, view: View, top: boolean) {
  ctx.save();
  ctx.font = 'bold 19px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const [label, wx, wz] of [['X', 1, 0], ['Z', 0, 1]] as const) {
    const [u, v] = orient(wx, wz, view);
    const [dx, dy] = top ? [u, v] : camera(u, 0, v);
    arrow(ctx, [x, y], [x + dx * 36, y + dy * 36], 9);
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'white';
    ctx.strokeText(label, x + dx * 53, y + dy * 55);
    ctx.fillStyle = ink;
    ctx.fillText(label, x + dx * 53, y + dy * 55);
  }
  ctx.restore();
}

function paintingOrder(solids: ReturnType<typeof solid>[]) {
  const separate = (lo: number, hi: number, nextLo: number, nextHi: number) => hi <= nextLo ? -1 : nextHi <= lo ? 1 : 0;
  const depth = ({ l, r, b, f, high, low }: ReturnType<typeof solid>) => l + r + b + f + high + low;
  const queue = [...solids].sort((a, b) => depth(a) - depth(b));
  const blockers = new Map(queue.map(b => [b, new Set(queue.filter(a => {
    if (a === b) return false;
    const signs = [separate(a.l, a.r, b.l, b.r), separate(a.b, a.f, b.b, b.f), separate(a.low, a.high, b.low, b.high)];
    return signs.includes(-1) && !signs.includes(1);
  }))]));
  const remaining = new Set(queue);
  const order = [];
  while (remaining.size) {
    const item = [...remaining].find(part => ![...blockers.get(part)!].some(blocker => remaining.has(blocker)))
      ?? remaining.values().next().value!;
    order.push(item);
    remaining.delete(item);
  }
  return order;
}

export function printMarker(ctx: CanvasRenderingContext2D, label: string, x: number, y: number, radius = 14) {
  circle(ctx, x, y, radius, 'white', ink, Math.max(1.25, radius * .17));
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `bold ${radius * (label.length >= 3 ? .83 : 1.15)}px "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif`;
  ctx.fillStyle = ink;
  ctx.fillText(label, x, y + 1);
  ctx.restore();
}

export function drawAssembly(ctx: CanvasRenderingContext2D, parts: PilotPart[], added: Set<string>, box: PrintBox,
  view: View, step?: IllustrationStep) {
  if (!parts.length) return;
  const solids = parts.map(part => solid(part, view));
  const { point, scale } = assemblyFrame(solids, box, Boolean(step));
  for (const { part, l, r, b, f, low, high } of paintingOrder(solids)) {
    const active = added.has(part.id);
    const color = active ? palette[part.color].hex : '#f1f2f4';
    const edge = active ? '#194772' : '#a6aeb7';
    const thickness = active ? Math.max(step ? 2.6 : 1.2, Math.min(scale * .042, 4.6)) : 1.6;
    face(ctx, [point(r, high, b), point(r, high, f), point(r, low, f), point(r, low, b)], color, edge, thickness, '#00000020');
    face(ctx, [point(l, high, f), point(r, high, f), point(r, low, f), point(l, low, f)], color, edge, thickness, '#00000040');
    face(ctx, [point(l, high, b), point(r, high, b), point(r, high, f), point(l, high, f)], color, edge, thickness, '#ffffff16');
    const roof = topStudFootprint(part);
    for (const { x, z } of roof ? footprint(part) : []) {
      if (!hasStudAt(roof, x, z)) continue;
      const [u, v] = orient(x + .5, z + .5, view);
      const [cx, cy] = point(u, high + .12, v);
      ctx.beginPath();
      ctx.ellipse(cx, cy, .30 * scale, .155 * scale, 0, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = active && part.color === 'K' ? '#a5a2ae' : edge;
      ctx.lineWidth = Math.max(.9, thickness * .68);
      ctx.stroke();
    }
  }
  if (step) drawPlacementMarks(ctx, box, step, point, scale);
}

function assemblyFrame(solids: ReturnType<typeof solid>[], box: PrintBox, assembly: boolean) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const body of solids) {
    const { left, right, top, bottom } = projectedBounds(body, .19);
    minX = Math.min(minX, left);
    maxX = Math.max(maxX, right);
    minY = Math.min(minY, top);
    maxY = Math.max(maxY, bottom);
  }
  const scale = Math.min((box.w - (assembly ? 76 : 14)) / (maxX - minX), (box.h - (assembly ? 82 : 8)) / (maxY - minY));
  const ox = box.x + box.w / 2 - (minX + maxX) * scale / 2;
  const oy = box.y + box.h / 2 - (minY + maxY) * scale / 2 + (assembly ? 11 : 0);
  return {
    scale,
    center: [(box.x + box.w / 2 - ox) / scale, (box.y + box.h / 2 - oy) / scale] as Point,
    point(u: number, y: number, v: number): Point {
      const [px, py] = camera(u, y, v);
      return [ox + px * scale, oy + py * scale];
    },
  };
}

function drawPlacementMarks(ctx: CanvasRenderingContext2D, box: PrintBox, step: IllustrationStep,
  point: (u: number, y: number, v: number) => Point, scale: number) {
    const view = step.settings.view;
    axis(ctx, box.x + 65, box.y + 49, view, false);
    for (const { part, anchor, mode, tag } of step.placements) {
      const { l, r, b, f, high } = solid(part, view);
      if (!anchor) {
        const corners = [point(l, high, b), point(r, high, b), point(r, high, f), point(l, high, f)];
        ctx.beginPath();
        ctx.moveTo(...corners[0]);
        corners.slice(1).forEach(corner => ctx.lineTo(...corner));
        ctx.closePath();
        ctx.setLineDash([8, 5]);
        ctx.strokeStyle = 'white';
        ctx.lineWidth = 6;
        ctx.stroke();
        ctx.strokeStyle = ink;
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const [u, v] = anchor ? orient(...anchor, view) : [(l + r) / 2, (b + f) / 2];
      const tip = point(u, partTop(part) + .22, v);
      if (mode === 'manual') printMarker(ctx, '手', tip[0], tip[1]);
      if (anchor && mode === 'vertical' && step.placements.length <= 8) {
        arrow(ctx, [tip[0], tip[1] - Math.min(40, scale * .63)], tip, Math.min(13, scale * .25));
      }
      if (tag && (!step.showLocal || step.placements.length <= 8)) {
        printMarker(ctx, String(tag), tip[0] + 16, tip[1] - 2, 11);
      }
    }
}

export function makeInstructionArtRenderer(meshes?: PartMeshes) {
  let webGL: ReturnType<typeof createPrintWebGL> | undefined;
  return {
    draw(ctx: CanvasRenderingContext2D, step: IllustrationStep, box: PrintBox, mode?: 'overview' | 'focus' | 'part') {
      if (!step.visible.length) return;
      const view = step.settings.view;
      const framing = mode === 'focus' ? step.added : step.visible;
      const { point, scale, center } = assemblyFrame(framing.map(part => solid(part, view)), box, mode !== 'part' && mode !== 'overview');
      const detailScale = mode === 'focus' ? Math.min(scale * .74, 64) : scale;
      const parts = mode === 'focus' ? step.visible.filter(part => {
        const bounds = projectedBounds(solid(part, view), .2);
        const w = box.w / detailScale / 2, h = box.h / detailScale / 2;
        return bounds.left <= center[0] + w && bounds.right >= center[0] - w
          && bounds.top <= center[1] + h && bounds.bottom >= center[1] - h;
      }) : step.visible;
      try {
        webGL ??= createPrintWebGL(meshes);
        webGL.draw(ctx, box, parts, new Set(step.added.map(part => part.id)), view, center, detailScale);
      } catch (failure) {
        webGL?.dispose();
        webGL = undefined;
        throw new Error('说明书主图暂时无法使用 WebGL。请重试，或启用浏览器硬件加速后重新打开预览。', { cause: failure });
      }
      if (mode === 'overview') {
        const frames = step.added.map(part => projectedBounds(solid(part, view), .19));
        const centerX = (Math.min(...frames.map(frame => frame.left)) + Math.max(...frames.map(frame => frame.right))) / 2;
        const centerY = (Math.min(...frames.map(frame => frame.top)) + Math.max(...frames.map(frame => frame.bottom))) / 2;
        const x = box.x + box.w / 2 + (centerX - center[0]) * scale;
        const y = box.y + box.h / 2 + (centerY - center[1]) * scale;
        circle(ctx, x, y, 11, '#ffffff20', '#194772', 2.8);
      } else if (mode !== 'part') {
        const detailPoint = (u: number, y: number, v: number): Point => mode !== 'focus' ? point(u, y, v)
          : camera(u, y, v).map((value, axis) => (axis ? box.y + box.h / 2 : box.x + box.w / 2)
            + (value - center[axis]) * detailScale) as Point;
        drawPlacementMarks(ctx, box, step, detailPoint, detailScale);
      }
    },
    dispose() {
      webGL?.dispose();
      webGL = undefined;
    },
  };
}

export function drawTopView(ctx: CanvasRenderingContext2D, step: IllustrationStep, box: PrintBox) {
  if (!step.placements.length) return;
  const view = step.settings.view;
  const rotateCell = (x: number, z: number) => orient(x + .5, z + .5, view);
  const occupied = step.placements.flatMap(({ part }) => {
    const { l, r, b, f } = solid(part, view);
    const dx = Math.min(.5, (r - l) / 2), dz = Math.min(.5, (f - b) / 2);
    return [[l + dx, b + dz], [r - dx, f - dz]];
  });
  let l = Math.min(...occupied.map(p => p[0])) - 1, r = Math.max(...occupied.map(p => p[0])) + 1;
  let t = Math.min(...occupied.map(p => p[1])) - 1, b = Math.max(...occupied.map(p => p[1])) + 1;
  const irregular = (part: PilotPart) => part.type === 'placeholder' || !hasVerticalGrid(part);
  const previousStuds = [...step.prior].filter(([, part]) => !irregular(part)).map(([key, part]) => {
    const [x, z] = key.split(',').map(Number);
    return { x, z, part, position: rotateCell(x, z) };
  });
  const distance = ([u, v]: Point) => Math.max(0, l - u, u - r) + Math.max(0, t - v, v - b);
  const nearest = previousStuds.reduce<Point | undefined>((nearest, { position }) =>
    !nearest || distance(position) < distance(nearest) ? position : nearest, undefined);
  if (nearest && distance(nearest) > 0 && distance(nearest) <= 3) {
    l = Math.min(l, nearest[0] - 1); r = Math.max(r, nearest[0] + 1);
    t = Math.min(t, nearest[1] - 1); b = Math.max(b, nearest[1] + 1);
  }
  const plotTop = 119;
  const plotHeight = box.h - plotTop - 22;
  const scale = Math.min(78, (box.w - 106) / (r - l + 1), plotHeight / (b - t + 1));
  const x0 = box.x + box.w / 2 - (l + r) * scale / 2;
  const y0 = box.y + plotTop + plotHeight / 2 - (t + b) * scale / 2;
  const pos = (u: number, v: number): Point => [x0 + u * scale, y0 + v * scale];
  if (nearest && scale >= 5) {
    ctx.strokeStyle = '#dce2e7';
    ctx.lineWidth = 1;
    for (let u = l; u <= r; u++) for (let v = t; v <= b; v++) {
      const [x, y] = pos(u - .5, v - .5);
      ctx.strokeRect(x, y, scale, scale);
    }
  }
  const added = new Set(step.added.map(part => part.id));
  for (const part of step.visible) {
    if (added.has(part.id) || !irregular(part)) continue;
    const body = solid(part, view);
    const left = Math.max(body.l, l - .5), right = Math.min(body.r, r + .5);
    const near = Math.max(body.b, t - .5), far = Math.min(body.f, b + .5);
    if (left >= right || near >= far) continue;
    const [x, y] = pos(left, near);
    const w = (right - left) * scale, h = (far - near) * scale;
    ctx.fillStyle = '#e2e6ea';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#87919c';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
  }
  for (const { x, z, part: support, position: [u, v] } of previousStuds) {
    if (u < l || u > r || v < t || v > b) continue;
    const [cx, cy] = pos(u, v);
    const half = scale / 2;
    ctx.fillStyle = partSpec(support).kind === 'baseplate' ? '#e8ebef' : '#e2e6ea';
    ctx.fillRect(cx - half, cy - half, scale, scale);
    ctx.strokeStyle = '#b2bac4';
    ctx.lineWidth = 1;
    ctx.strokeRect(cx - half, cy - half, scale, scale);
    if (hasStudAt(topStudFootprint(support), x, z)) circle(ctx, cx, cy, scale * .21, '#f8f9fa', '#a0aab5', 1.5);
    for (const [du, dv] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const [dx, dz] = unorient(du, dv, view);
      if (step.prior.get(cellKey({ x: x + dx, z: z + dz }))?.id === support.id) continue;
      ctx.beginPath();
      ctx.moveTo(cx + du * half - dv * half, cy + dv * half - du * half);
      ctx.lineTo(cx + du * half + dv * half, cy + dv * half + du * half);
      ctx.strokeStyle = '#677683';
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }
  }
  const items = [...step.placements].sort((a, b) =>
    (Number(a.mode === 'manual') - Number(b.mode === 'manual')) || a.part.y - b.part.y);
  for (const { part, mode, contacts, extension, tag } of items) {
    const { l, r, b, f } = solid(part, view);
    const [x, y] = pos(l, b);
    const w = (r - l) * scale, h = (f - b) * scale;
    ctx.fillStyle = palette[part.color].hex + '55';
    const inset = Math.min(2, scale * .12);
    ctx.fillRect(x + inset, y + inset, w - inset * 2, h - inset * 2);
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.min(4, scale * .14);
    if (mode === 'manual' || mode === 'uncertain') ctx.setLineDash([9, 5]);
    ctx.strokeRect(x + inset, y + inset, w - inset * 2, h - inset * 2);
    ctx.setLineDash([]);
    const dot = Math.max(2.5, scale * .20);
    for (const { x, z } of contacts) {
      const [cx, cy] = pos(...rotateCell(x, z));
      circle(ctx, cx, cy, dot, 'white', ink, 2.5);
      circle(ctx, cx, cy, dot * .29, ink);
    }
    if (extension) {
      const [dx, dy] = orient(...extension, view);
      const [cx, cy] = pos((l + r) / 2, (b + f) / 2);
      const extensionGap = scale * .1;
      arrow(ctx, [cx, cy], [cx + dx * (w / 2 + extensionGap), cy + dy * (h / 2 + extensionGap)], Math.min(scale * .22, 15));
    }
    if (mode === 'manual') printMarker(ctx, '手', x + w / 2, y + h / 2);
    if (tag) {
      const radius = Math.min(10, scale * .16);
      printMarker(ctx, String(tag), x + radius + 2, y + radius + 2, radius);
    }
  }
  axis(ctx, box.x + 70, box.y + 52, view, true);
}
