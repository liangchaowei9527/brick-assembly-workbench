import { indexInstructions, type IllustrationStep, type IllustrationStepSummary, type PickCard } from './instructionData';
import { instructionFontFamily } from './instructionFont';
import { exportStatus, versionLabel, versionModel, type Project, type Version } from './project';

export const printWidth = 1240;
export const printHeight = 1754;
export const margin = 72;
export const bodyWidth = printWidth - 2 * margin;
export const footerY = 1641;
export const cardGap = 16;
export const cardWidth = (bodyWidth - 2 * cardGap) / 3;
export const stepHeader = 78;
export const noteLineHeight = 32;
export const printFont = (size: number, bold = false) =>
  `${bold ? 700 : 400} ${size}px "${instructionFontFamily}", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif`;
export const mappingStatus = { matched: '已匹配', unmapped: '未匹配', ambiguous: '匹配有歧义' };

type Card = { data: PickCard; labels: string[]; detail: string[] };
type CardRow = { height: number; cards: Card[] };
export type StepBlock = {
  step: IllustrationStepSummary; rows: CardRow[]; y: number; height: number; diagram: number;
  notes: string[]; groups: string[]; continuation: boolean;
};
export type IllustratedPage = { blocks: StepBlock[]; summary: string };
export type InstructionLayout = {
  title: string[]; status: string; label: string; steps: number; pages: IllustratedPage[];
  materializeStep: (index: number) => IllustrationStep;
};

function wrap(ctx: CanvasRenderingContext2D, value: string, width: number, font: string): string[] {
  ctx.font = font;
  return value.split('\n').flatMap(paragraph => {
    if (!paragraph) return [''];
    const lines = [];
    let line = '';
    for (const char of paragraph) {
      if (line && ctx.measureText(line + char).width > width) {
        const space = line.lastIndexOf(' ');
        if (space > line.length * .6) {
          lines.push(line.slice(0, space));
          line = line.slice(space + 1);
        } else {
          lines.push(line);
          line = '';
        }
      }
      line += char;
    }
    lines.push(line);
    return lines;
  });
}

function layoutRows(ctx: CanvasRenderingContext2D, cards: PickCard[]): CardRow[] {
  const width = cardWidth - 117;
  const rows = [];
  for (let offset = 0; offset < cards.length; offset += 3) {
    const group = cards.slice(offset, offset + 3).map(data => {
      const matched = data.status === 'matched';
      const detail = wrap(ctx, [
        (matched ? '料号 ' : '来源料号 ') + data.partNumber,
        (matched ? '色号 ' : '来源颜色 ') + data.colorNumber,
        ...(matched ? [] : [mappingStatus[data.status]]),
      ].join('\n'), width, printFont(20));
      return { data, detail, labels: wrap(ctx, data.label, width, printFont(26, true)) };
    });
    const height = Math.max(118, ...group.map(card => card.labels.length * 32 + card.detail.length * 26 + 30));
    rows.push({ cards: group, height });
  }
  return rows;
}

const rowsHeight = (rows: CardRow[]) => rows.reduce((sum, row) => sum + row.height + 12, 0);
const groupHeight = (groups: string[]) => groups.length ? 12 + groups.length * noteLineHeight : 0;
const blockHeight = (rows: CardRow[], diagram: number, notes: string[], groups: string[]) =>
  stepHeader + rowsHeight(rows) + diagram + groupHeight(groups) + (notes.length ? 17 + notes.length * noteLineHeight : 0);

export function layoutInstructions(project: Project, version: Version, ctx: CanvasRenderingContext2D): InstructionLayout {
  const title = wrap(ctx, versionModel(project, version).name, bodyWidth, printFont(43, true));
  const start = 134 + title.length * 51;
  const space = footerY - start - 28;
  const { steps, materializeStep } = indexInstructions(project, version);
  const sections = steps.map(step => {
    const rows = layoutRows(ctx, step.cards);
    const notes = [...step.notes, ...(step.settings.tip ? ['提示　' + step.settings.tip] : [])]
      .flatMap(note => wrap(ctx, note, bodyWidth - 56, printFont(24)));
    const allGroups = (step.groups ?? []).flatMap(group => wrap(ctx, group, bodyWidth - 56, printFont(22)));
    const groups = allGroups.slice(0, 5);
    notes.push(...allGroups.slice(5));
    return { step, rows, notes, groups, compact: !step.settings.solo && !step.complex && !step.showLocal };
  });
  const pages: IllustratedPage[] = [];
  const block = (step: IllustrationStepSummary, rows: CardRow[], diagram: number, notes: string[], groups: string[],
    continuation = false, y = start): StepBlock =>
    ({ step, rows, diagram, notes, groups, continuation, y, height: blockHeight(rows, diagram, notes, groups) });
  function add(blocks: StepBlock[]) {
    const first = blocks[0];
    const startNumber = first.step.index + 1;
    const summary = blocks.length === 1 ? `第 ${startNumber} 步${first.continuation ? ' · 续页' : ''}`
      : `第 ${startNumber}–${blocks.at(-1)!.step.index + 1} 步`;
    pages.push({ blocks, summary });
  }
  for (let i = 0; i < sections.length; i++) {
    const { step, rows, notes, groups, compact } = sections[i];
    const next = sections[i + 1];
    const small = 428;
    const gap = 28;
    const first = block(step, rows, small, notes, groups);
    if (compact && next?.compact && step.bagKey === next.step.bagKey
      && first.height + gap + blockHeight(next.rows, small, next.notes, next.groups) <= space) {
      add([first, block(next.step, next.rows, small, next.notes, next.groups, false, start + first.height + gap)]);
      i += 1;
      continue;
    }
    const diagram = step.showLocal ? 700 : 720;
    const roomForCards = space - stepHeader - groupHeight(groups) - diagram - (notes.length ? 17 + 2 * noteLineHeight : 0);
    let firstDiagramRow = rows.length;
    let diagramRowsHeight = 0;
    while (firstDiagramRow > 0 && diagramRowsHeight + rows[firstDiagramRow - 1].height + 12 <= roomForCards) {
      firstDiagramRow -= 1;
      diagramRowsHeight += rows[firstDiagramRow].height + 12;
    }
    let offset = 0;
    while (offset < firstDiagramRow) {
      const begin = offset;
      let height = stepHeader + groupHeight(groups);
      do {
        height += rows[offset++].height + 12;
      } while (offset < firstDiagramRow && height + rows[offset].height + 12 <= space);
      add([block(step, rows.slice(begin, offset), 0, [], groups, begin > 0)]);
    }
    const diagramRows = rows.slice(firstDiagramRow);
    const maxNotes = Math.floor((space - blockHeight(diagramRows, diagram, [], groups) - 17) / noteLineHeight);
    const firstNotes = Math.max(0, Math.min(maxNotes, notes.length));
    add([block(step, diagramRows, diagram, notes.slice(0, firstNotes), groups, offset > 0)]);
    const notesPerPage = Math.floor((space - stepHeader - 17) / noteLineHeight);
    for (let note = firstNotes; note < notes.length; note += notesPerPage) {
      add([block(step, [], 0, notes.slice(note, note + notesPerPage), [], true)]);
    }
  }
  return { title, status: exportStatus(version), label: versionLabel(project, version), steps: steps.length, pages, materializeStep };
}
