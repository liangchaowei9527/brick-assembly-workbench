import PDFDocument from 'pdfkit';
import { makeIllustratedInstructions, makeInstructionDocument } from './instructionDocument';
import { loadInstructionFont } from './instructionFont';
import { printHeight, printWidth } from './instructionLayout';
import { illustratedPageDrawing, type PageDrawing } from './instructionPrint';
import { exportStatus, versionLabel, versionModel, type Project, type Version } from './project';

type Pdf = InstanceType<typeof PDFDocument>;
type Progress = (completed: number, total: number) => void;
type RasterDrawing = Extract<PageDrawing, { kind: 'art' }>;

const imageDpi = 300;
// Print artwork uses full resolution while the surrounding text and rules stay vector.
const artworkQuality = .60;
const chunkBudget = 512 * 1024;

function collectPdf(doc: Pdf) {
  let pending: BlobPart[] = [];
  let batchBytes = 0;
  const parts: Blob[] = [];
  function flush() {
    if (pending.length) parts.push(new Blob(pending));
    pending = [];
    batchBytes = 0;
  }
  function append(chunk: Uint8Array<ArrayBuffer>) {
    pending.push(chunk);
    batchBytes += chunk.byteLength;
    if (batchBytes >= chunkBudget) flush();
  }
  doc.on('data', append);
  let unsubscribe = () => {};
  const result = new Promise<Blob>((resolve, reject) => {
    function finish() {
      flush();
      resolve(new Blob(parts, { type: 'application/pdf' }));
    }
    doc.on('error', reject);
    doc.on('end', finish);
    unsubscribe = () => { doc.off('end', finish); doc.off('error', reject); };
  });
  // A stream failure can arrive while an artwork image is encoding.
  void result.catch(() => undefined);
  return {
    result,
    dispose() {
      doc.off('data', append);
      unsubscribe();
      pending = [];
      parts.length = 0;
    },
  };
}

async function encodeJpeg(canvas: HTMLCanvasElement, pageNumber: number, quality: number) {
  try {
    const image = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error(`第 ${pageNumber} 页图像编码失败，请重试。`));
    }, 'image/jpeg', quality));
    return await image.arrayBuffer();
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function writeArtwork(doc: Pdf, command: RasterDrawing, pageNumber: number) {
  const { box, background, paint } = command;
  const sx = doc.page.width / printWidth;
  const sy = doc.page.height / printHeight;
  const width = box.w * sx;
  const height = box.h * sy;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width / 72 * imageDpi);
  canvas.height = Math.ceil(height / 72 * imageDpi);
  try {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error(`第 ${pageNumber} 页无法创建图像画布，请重试。`);
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(canvas.width / box.w, canvas.height / box.h);
    paint(ctx, { ...box, x: 0, y: 0 });
  } catch (error) {
    canvas.width = 0;
    canvas.height = 0;
    throw error;
  }
  const image = await encodeJpeg(canvas, pageNumber, artworkQuality);
  // Byte input keeps the document engine from caching every image by a string key.
  doc.image(image, box.x * sx, box.y * sy, { width, height });
}

function writeVector(doc: Pdf, command: Exclude<PageDrawing, RasterDrawing>) {
  const sx = doc.page.width / printWidth;
  const sy = doc.page.height / printHeight;
  switch (command.kind) {
    case 'text': {
      const size = command.size * sx;
      doc.fontSize(size).fillColor(command.color).strokeColor(command.color).lineWidth(size * .025);
      const x = command.x * sx - (command.right ? doc.widthOfString(command.value) : 0);
      doc.text(command.value, x, command.y * sy, { baseline: 'alphabetic', lineBreak: false, fill: true, stroke: command.bold });
      break;
    }
    case 'rect': {
      const { x, y, w, h } = command.box;
      doc.rect(x * sx, y * sy, w * sx, h * sy).fill(command.fill);
      if (command.stroke) {
        doc.lineWidth(2 * sx).rect((x + 1) * sx, (y + 1) * sy, (w - 2) * sx, (h - 2) * sy).stroke(command.stroke);
      }
      break;
    }
    case 'marker': {
      const { value, x, y, radius } = command;
      doc.lineWidth(2 * sx).circle(x * sx, y * sy, radius * sx).fillAndStroke('#ffffff', '#20252c');
      doc.fontSize(radius * (value.length >= 3 ? .83 : 1.15) * sx).fillColor('#20252c');
      doc.text(value, x * sx - doc.widthOfString(value) / 2, (y + 1) * sy, { lineBreak: false, baseline: 'middle' });
      break;
    }
  }
}

async function writeCurrentPages(doc: Pdf, project: Project, version: Version, progress: Progress) {
  const { layout, art } = await makeIllustratedInstructions(project, version);
  try {
    doc.font(await loadInstructionFont());
    const total = layout.pages.length;
    progress(0, total);
    for (const [index, page] of layout.pages.entries()) {
      doc.addPage();
      const sx = doc.page.width / printWidth;
      const drawing = illustratedPageDrawing(layout, page, index,
        (value, size) => doc.fontSize(size * sx).widthOfString(value) / sx, art.draw);
      for (const command of drawing) {
        if (command.kind === 'art') await writeArtwork(doc, command, index + 1);
        else writeVector(doc, command);
      }
      // Emit this page before materializing another one.
      doc.flushPages();
      progress(index + 1, total);
      await Promise.resolve();
    }
  } finally {
    art.dispose();
  }
}

async function writeLegacyPages(doc: Pdf, project: Project, version: Version, progress: Progress) {
  const instructions = await makeInstructionDocument(project, version);
  try {
    const total = instructions.summaries.length;
    progress(0, total);
    for (let index = 0; index < total; index++) {
      doc.addPage();
      const image = await encodeJpeg(instructions.render(index), index + 1, .91);
      doc.image(image, 0, 0, { width: doc.page.width, height: doc.page.height });
      doc.flushPages();
      progress(index + 1, total);
    }
  } finally {
    instructions.dispose();
  }
}

export async function instructionPdf(project: Project, version: Version, onProgress: Progress): Promise<Blob> {
  const doc = new PDFDocument({ autoFirstPage: false, size: 'A4', margin: 0, compress: true, font: '', lang: 'zh-CN',
    info: { Title: `${versionModel(project, version).name} · ${versionLabel(project, version)}`,
      Subject: exportStatus(version), Creator: '积木 3D 搭建助手' } });
  const output = collectPdf(doc);
  try {
    if (version.instruction) await writeCurrentPages(doc, project, version, onProgress);
    else await writeLegacyPages(doc, project, version, onProgress);
    doc.end();
    return await output.result;
  } finally {
    output.dispose();
  }
}
