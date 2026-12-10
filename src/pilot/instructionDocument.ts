import { makeInstructionArtRenderer } from './instructionArt';
import { loadInstructionFont } from './instructionFont';
import { layoutInstructions } from './instructionLayout';
import { renderIllustratedPage } from './instructionPrint';
import { versionModel, type Project, type Version } from './project';

export type InstructionDocument = {
  summaries: string[];
  render: (index: number) => HTMLCanvasElement;
  dispose: () => void;
};

export async function makeIllustratedInstructions(project: Project, version: Version) {
  await loadInstructionFont();
  const measurement = document.createElement('canvas');
  try {
    const context = measurement.getContext('2d');
    if (!context) throw new Error('当前浏览器无法准备说明书页面。');
    return { layout: layoutInstructions(project, version, context), art: makeInstructionArtRenderer(versionModel(project, version).meshes) };
  } finally {
    measurement.width = 0;
    measurement.height = 0;
  }
}

export async function makeInstructionDocument(project: Project, version: Version): Promise<InstructionDocument> {
  if (!version.instruction) {
    const { legacyDocument } = await import('./legacyInstruction');
    return legacyDocument(project, version);
  }
  const { layout, art } = await makeIllustratedInstructions(project, version);
  return {
    summaries: layout.pages.map(page => page.summary),
    render: index => renderIllustratedPage(layout, layout.pages[index], index, art.draw),
    dispose: art.dispose,
  };
}
