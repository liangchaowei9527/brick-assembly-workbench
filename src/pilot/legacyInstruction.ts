import { indexSteps, palette, partBounds } from '../assembly';
import { createBrickScene } from '../brickScene';
import { bill, previewAssembly, type BillLine, type PilotPart } from './model';
import { exportStatus, versionLabel, versionModel, type Project, type Version } from './project';
import { printCanvas } from './instructionPrint';
import { csvMappingStatus } from './bomCsv';
import type { InstructionDocument } from './instructionDocument';
import { hasTopStuds } from './instructionProjection';

type Point = [number, number];
const width = 1240;
const ink = '#202d3c';
const muted = '#4f5d6d';
const accent = '#a24925';
const diagramBox = { x: 84, y: 252, width: width - 168, height: 730 };

function projectPoint(x: number, y: number, z: number): Point {
  return [0.866 * (x - z), 0.42 * (x + z) - 0.93 * y];
}

function bounds(part: PilotPart) {
  const { x, y, z, width, height, depth } = partBounds(part);
  return {
    left: x, right: x + width, back: z, front: z + depth, bottom: y, top: y + height,
  };
}

function drawDiagram(context: CanvasRenderingContext2D, visible: PilotPart[], added: Set<string>) {
  if (!visible.length) return;

  const box = diagramBox;
  const solids = visible.map(part => ({ part, ...bounds(part) }));
  const corners = solids.flatMap(solid => [solid.left, solid.right].flatMap(x =>
    [solid.back, solid.front].flatMap(z => [solid.bottom, solid.top + .18].map(y => projectPoint(x, y, z)))));
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const scale = Math.min(130, (box.width - 112) / (maxX - minX), (box.height - 112) / (maxY - minY));
  const ox = box.x + box.width / 2 - (minX + maxX) * scale / 2;
  const oy = box.y + box.height / 2 - (minY + maxY) * scale / 2;
  function point(x: number, y: number, z: number): Point {
    const [px, py] = projectPoint(x, y, z);
    return [ox + px * scale, oy + py * scale];
  }
  function face(points: Point[], color: string, shade: string, edge: string) {
    context.beginPath();
    context.moveTo(...points[0]);
    points.slice(1).forEach(p => context.lineTo(...p));
    context.closePath();
    context.fillStyle = color;
    context.fill();
    if (shade) {
      context.fillStyle = shade;
      context.fill();
    }
    context.strokeStyle = edge;
    context.lineWidth = Math.max(1.1, scale * .027);
    context.stroke();
  }

  // Respect occlusion dependencies when the browser cannot start WebGL.
  const separation = (minA: number, maxA: number, minB: number, maxB: number) => maxA <= minB ? -1 : maxB <= minA ? 1 : 0;
  const predecessors = solids.map((b, index) => solids.flatMap((a, other) => {
    if (other === index) return [];
    const signs = [separation(a.left, a.right, b.left, b.right), separation(a.back, a.front, b.back, b.front),
      separation(a.bottom, a.top, b.bottom, b.top)];
    return signs.includes(-1) && !signs.includes(1) ? [other] : [];
  }));
  const pending = new Set(solids.map((_, index) => index).sort((a, b) => {
    const depth = ({ left, right, back, front, top, bottom }: typeof solids[number]) => left + right + back + front + top + bottom;
    return depth(solids[a]) - depth(solids[b]);
  }));
  const ordered = [];
  while (pending.size) {
    const index = [...pending].find(item => predecessors[item].every(other => !pending.has(other))) ?? pending.values().next().value!;
    ordered.push(solids[index]);
    pending.delete(index);
  }
  for (const { part, left, right, back, front, top, bottom } of ordered) {
    const active = added.has(part.id);
    const color = active ? palette[part.color].hex : '#c3cbd5';
    const edge = active ? '#352f2b' : '#778392';
    const a = point(left, top, back);
    const b = point(right, top, back);
    const c = point(right, top, front);
    const d = point(left, top, front);
    face([b, c, point(right, bottom, front), point(right, bottom, back)], color, '#00000030', edge);
    face([d, c, point(right, bottom, front), point(left, bottom, front)], color, '#00000048', edge);
    face([a, b, c, d], color, '#ffffff21', edge);
    if (!hasTopStuds(part)) continue;
    for (let x = left + .5; x < right; x += 1) {
      for (let z = back + .5; z < front; z += 1) {
        const [cx, cy] = point(x, top + .12, z);
        context.beginPath();
        context.ellipse(cx, cy, .28 * scale, .137 * scale, 0, 0, Math.PI * 2);
        context.fillStyle = color;
        context.fill();
        context.strokeStyle = edge;
        context.stroke();
      }
    }
  }
}

function printedPage(project: Project, version: Version, step: number, partIds: string[], visible: PilotPart[], rows: BillLine[],
  section: number, page: number, total: number, scene: ReturnType<typeof createBrickScene> | null) {
  const canvas = printCanvas();
  const context = canvas.getContext('2d')!;
  function text(value: string, x: number, y: number, size: number, color = ink, bold = false, maxWidth = width - x - 84) {
    context.fillStyle = color;
    context.font = `${bold ? 700 : 400} ${size}px "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif`;
    context.fillText(value, x, y, maxWidth);
  }
  function line(y: number) {
    context.fillStyle = '#dce2e7';
    context.fillRect(84, y, width - 168, 2);
  }
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, canvas.height);
  context.fillStyle = accent;
  context.fillRect(84, 56, 52, 8);
  text(versionModel(project, version).name, 84, 124, 52, ink, true);
  text(exportStatus(version), 84, 183, 30, accent, true);
  context.textAlign = 'right';
  text(versionLabel(project, version), width - 84, 183, 30, muted, false, 630);
  context.textAlign = 'left';
  line(207);
  const stepLabel = `第 ${step + 1} / ${version.steps.length} 步`;
  text(section ? stepLabel + '  ·  用料续表' : stepLabel, 84, 248 - 12, 25, ink, true);
  const tableY = section ? 300 : 1086;
  if (!section) {
    context.fillStyle = '#eef2f7';
    context.fillRect(diagramBox.x, diagramBox.y, diagramBox.width, diagramBox.height);
    if (!scene?.drawPrintStep(context, step, diagramBox.x, diagramBox.y)) {
      drawDiagram(context, visible, new Set(partIds));
    }
    text('本步新增以零件原色显示，已安装零件以浅灰显示。', 84, 1027, 23, muted);
  }
  text(`本步新增 ${partIds.length} 件`, 84, tableY, 31, ink, true);
  text('企业料号 / 原始料号', 84, tableY + 46, 24, muted);
  text('色号', 708, tableY + 46, 24, muted);
  text('数量', 1060, tableY + 46, 24, muted);
  line(tableY + 60);
  rows.forEach((row, index) => {
    const y = tableY + 102 + index * 49;
    text(row.companyPart || `${row.sourcePart}（${csvMappingStatus[row.status]}）`, 84, y, 25, ink, false, 592);
    text(row.companyColor || row.sourceColor, 708, y, 25, ink, false, 320);
    text(String(row.ids.length), 1060, y, 25);
    line(y + 13);
  });
  line(1623);
  text('积木搭建说明书', 84, 1685, 24, muted);
  text(`${page} / ${total}`, 1055, 1685, 24, muted);
  return canvas;
}

export function legacyDocument(project: Project, version: Version): InstructionDocument {
  const model = versionModel(project, version);
  const byId = new Map(model.parts.map(part => [part.id, part]));
  const placed = new Set<string>();
  const pages = version.steps.flatMap((ids, step) => {
    ids.forEach(id => placed.add(id));
    const visible = model.parts.filter(part => placed.has(part.id));
    const added = ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
    const rows = bill(added, version.catalog);
    const sections = [rows.slice(0, 8)];
    for (let offset = 8; offset < rows.length; offset += 24) sections.push(rows.slice(offset, offset + 24));
    return sections.map((rows, section) => ({ ids, step, visible, rows, section }));
  });
  let scene: ReturnType<typeof createBrickScene> | null | undefined;
  return {
    summaries: pages.map(({ step, section }) => `第 ${step + 1} 步${section ? ' · 续页' : ''}`),
    render(index) {
      const { ids, step, visible, rows, section } = pages[index];
      if (!section && scene === undefined) {
        try {
          const assembly = previewAssembly(model, version.steps);
          scene = createBrickScene(document.createElement('div'), assembly, () => {}, diagramBox);
          scene.assignSteps(indexSteps(assembly));
        } catch {
          scene = null;
        }
      }
      return printedPage(project, version, step, ids, visible, rows, section, index + 1, pages.length, scene ?? null);
    },
    dispose() { scene?.dispose(); },
  };
}
