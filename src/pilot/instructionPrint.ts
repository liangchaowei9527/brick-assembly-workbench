import { partSpec } from '../assembly';
import { drawAssembly, drawTopView, printMarker, type PrintBox } from './instructionArt';
import type { IllustrationStep } from './instructionData';
import {
  bodyWidth, cardGap, cardWidth, footerY, margin, noteLineHeight, printFont, printHeight, printWidth, stepHeader,
  type InstructionLayout, type IllustratedPage, type StepBlock,
} from './instructionLayout';

const ink = '#20252c';
const muted = '#475565';
const accent = '#234a69';
const border = '#d2d9e0';
const cardBackground = '#f5f7fa';
const topBackground = '#f8fafc';

export type AssemblyPainter = (ctx: CanvasRenderingContext2D, step: IllustrationStep, box: PrintBox, mode?: 'overview' | 'focus' | 'part') => void;
export type PageDrawing =
  | { kind: 'text'; value: string; x: number; y: number; size: number; color: string; bold: boolean; right: boolean }
  | { kind: 'rect'; box: PrintBox; fill: string; stroke?: string }
  | { kind: 'marker'; value: string; x: number; y: number; radius: number }
  | { kind: 'art'; box: PrintBox; background: string; paint: (ctx: CanvasRenderingContext2D, box: PrintBox) => void };

export function printCanvas() {
  const canvas = document.createElement('canvas');
  canvas.width = printWidth;
  canvas.height = printHeight;
  return canvas;
}

export function illustratedPageDrawing(layout: InstructionLayout, page: IllustratedPage, index: number,
  measure: (text: string, size: number, bold: boolean) => number, drawMain: AssemblyPainter): PageDrawing[] {
  const commands: PageDrawing[] = [];
  function text(value: string, x: number, y: number, size: number, color = ink, bold = false, right = false) {
    if (value) commands.push({ kind: 'text', value, x, y, size, color, bold, right });
  }
  function rect(x: number, y: number, w: number, h: number, fill: string, stroke?: string) {
    commands.push({ kind: 'rect', box: { x, y, w, h }, fill, stroke });
  }
  function rule(y: number) {
    rect(margin, y, bodyWidth, 2, border);
  }
  function art(box: PrintBox, background: string, paint: Extract<PageDrawing, { kind: 'art' }>['paint']) {
    commands.push({ kind: 'art', box, background, paint });
  }

  layout.title.forEach((line, i) => text(line, margin, 118 + i * 51, 43, ink, true));
  const metaY = 118 + (layout.title.length - 1) * 51 + 42;
  text(layout.status, margin, metaY, 25, accent, true);
  text(layout.label, printWidth - margin, metaY, 25, muted, false, true);
  rule(metaY + 17);

  function drawBlock({ step, y, rows, continuation, diagram, notes, groups }: StepBlock) {
    if (y !== page.blocks[0].y) rule(y - 15);
    function drawStepNumber() {
      const number = String(step.index + 1);
      text(number, margin, y + 57, 62, ink, true);
      if (continuation) text('续页', margin + measure(number, 62, true) + 16, y + 54, 24, muted, true);
      text(rows.length ? `本步取件 ${step.added.length} 件` : diagram ? '装配图' : '操作提示',
        printWidth - margin, y + 50, 25, muted, false, true);
      y += stepHeader;
    }
    const referenceOrder = Boolean(diagram && !continuation && rows.length === 1 && !groups.length);
    if (!referenceOrder) drawStepNumber();
    if (groups.length) {
      rect(margin, y, bodyWidth, groups.length * noteLineHeight + 4, '#edf3f6', border);
      groups.forEach((group, index) => text(group, margin + 22, y + 25 + index * noteLineHeight, 22, accent, true));
      y += groups.length * noteLineHeight + 12;
    }
    for (const { cards, height } of rows) {
      const stripWidth = cards.length * cardWidth + (cards.length - 1) * cardGap;
      rect(margin, y, stripWidth, height, cardBackground, '#7b8b98');
      cards.forEach(({ data, labels, detail }, col) => {
        const x = margin + col * (cardWidth + cardGap);
        if (col) rect(x - cardGap / 2, y + 12, 2, height - 24, border);
        const part = { ...data.part, rotation: 0 as const, matrix: undefined };
        art({ x: x + 8, y: y + 12, w: 91, h: 88 }, cardBackground, (ctx, box) => {
          if (part.mesh || partSpec(part).kind === 'slope') drawMain(ctx, { ...step, added: [part], visible: [part], prior: new Map(), placements: [],
            settings: { ...step.settings, view: 'front' } }, box, 'part');
          else drawAssembly(ctx, [part], new Set([part.id]), box, 'front');
        });
        if (data.tag) commands.push({ kind: 'marker', value: String(data.tag), x: x + 52, y: y + height - 17, radius: 12 });
        labels.forEach((label, line) => text(label, x + 103, y + 31 + line * 32, 26, ink, true));
        detail.forEach((line, i) => text(line, x + 103, y + 32 + labels.length * 32 + i * 26, 20, muted));
      });
      y += height + 12;
    }
    if (referenceOrder) drawStepNumber();
    if (diagram) {
      const detail = layout.materializeStep(step.index);
      const main = { x: margin, y, w: step.showLocal ? 603 : bodyWidth, h: diagram - 4 };
      if (detail.focus) {
        const locatorHeight = 166;
        const locator = { ...main, h: locatorHeight };
        const closeup = { ...main, y: y + locatorHeight, h: main.h - locatorHeight - 31 };
        art(locator, '#f5f7fa', (ctx, box) => drawMain(ctx, detail, box, 'overview'));
        text('全局定位', locator.x + 16, locator.y + 31, 24, accent, true);
        art(closeup, '#ffffff', (ctx, box) => drawMain(ctx, detail, box, 'focus'));
        text('本步局部放大', closeup.x + 125, closeup.y + 34, 24, accent, true);
      } else art({ ...main, h: main.h - 31 }, '#ffffff', (ctx, box) => drawMain(ctx, detail, box));
      const arrowNote = detail.placements.length <= 8 && detail.placements.some(item => item.anchor && item.mode === 'vertical')
        ? '　↓ 垂直装入' : '';
      text('深描边：本步新增　浅灰：已安装' + arrowNote, main.x + 18, main.y + main.h - 15, 22, muted);
      if (step.showLocal) {
        const x = main.x + main.w + 18, w = bodyWidth - main.w - 18;
        rect(x, y, w, main.h, topBackground, '#7b8b98');
        text('局部俯视', x + 18, y + 40, 28, ink, true);
        art({ x: x + 2, y: y + 56, w: w - 4, h: main.h - 127 }, topBackground,
          (ctx, box) => drawTopView(ctx, detail, box));
        text('◎ 对准下方凸点　 → 砖体伸出', x + 18, y + main.h - 42, 21, muted);
        text('细灰线：上一步　 深轮廓：目标砖', x + 18, y + main.h - 14, 20, muted);
      }
      y += diagram;
    }
    if (notes.length) {
      rect(margin, y + 8, bodyWidth, notes.length * noteLineHeight + 9, '#f1f5f6');
      notes.forEach((line, i) => text(line, margin + 22, y + 34 + i * noteLineHeight, 24));
    }
  }
  page.blocks.forEach(drawBlock);
  rule(footerY);
  text(`积木搭建说明书\u3000共 ${layout.steps} 步`, margin, footerY + 53, 23, muted);
  text(`${index + 1} / ${layout.pages.length}`, printWidth - margin, footerY + 53, 23, muted, false, true);
  return commands;
}

export function renderIllustratedPage(layout: InstructionLayout, page: IllustratedPage, index: number, drawMain: AssemblyPainter) {
  const canvas = printCanvas();
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const measure = (value: string, size: number, bold: boolean) => {
    ctx.font = printFont(size, bold);
    return ctx.measureText(value).width;
  };
  try {
    for (const command of illustratedPageDrawing(layout, page, index, measure, drawMain)) {
      switch (command.kind) {
        case 'text':
          ctx.font = printFont(command.size, command.bold);
          ctx.fillStyle = command.color;
          ctx.textAlign = command.right ? 'right' : 'left';
          ctx.fillText(command.value, command.x, command.y);
          break;
        case 'rect': {
          const { x, y, w, h } = command.box;
          ctx.fillStyle = command.fill;
          ctx.fillRect(x, y, w, h);
          if (command.stroke) {
            ctx.strokeStyle = command.stroke;
            ctx.lineWidth = 2;
            ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
          }
          break;
        }
        case 'marker':
          printMarker(ctx, command.value, command.x, command.y, command.radius);
          break;
        case 'art':
          command.paint(ctx, command.box);
      }
    }
    return canvas;
  } catch (error) {
    canvas.width = 0;
    canvas.height = 0;
    throw error;
  }
}
