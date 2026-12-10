export const instructionFontFamily = 'Brick Instruction CJK';

let loaded: Promise<ArrayBuffer> | undefined;

export function loadInstructionFont(): Promise<ArrayBuffer> {
  loaded ??= (async () => {
    const response = await fetch(`${import.meta.env.BASE_URL}fonts/NotoSansCJKsc-Regular.otf`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    const font = await new FontFace(instructionFontFamily, bytes).load();
    document.fonts.add(font);
    return bytes;
  })().catch(() => {
    loaded = undefined;
    throw new Error('中文说明书字体加载失败，请重试。');
  });
  return loaded;
}
