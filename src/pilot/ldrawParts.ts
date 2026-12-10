import { palette, type BrickType, type Color } from '../assembly';

// LDraw library aliases share a footprint. Use the full source number in the BOM.
const types: Readonly<Partial<Record<string, BrickType>>> = {
  '3001': '2x4', '3002': '2x3', '3003': '2x2', '3004': '1x2', '3005': '1x1',
  '2456': '2x6', '3009': '1x6', '3010': '1x4', '3622': '1x3',
  '3020': 'plate-2x4', '3021': 'plate-2x3', '3022': 'plate-2x2',
  '3023': 'plate-1x2', '3023a': 'plate-1x2', '3023b': 'plate-1x2', '3024': 'plate-1x1',
  '3710': 'plate-1x4', '3623': 'plate-1x3',
  '3068': 'tile-2x2', '3068a': 'tile-2x2', '3068b': 'tile-2x2',
  '3069': 'tile-1x2', '3069a': 'tile-1x2', '3069b': 'tile-1x2',
  '3070': 'tile-1x1', '3070a': 'tile-1x1', '3070b': 'tile-1x1',
  '2431': 'tile-1x4', '63864': 'tile-1x3', '87079': 'tile-2x4',
  '3039': 'slope-2x2', '3040': 'slope-1x2', '3040a': 'slope-1x2', '3040b': 'slope-1x2',
  '3867': 'baseplate-16x16', '3811': 'baseplate-32x32', '4186': 'baseplate-48x48',
};

export function ldrawPart(sourcePart: string): BrickType | undefined {
  const key = sourcePart.toLowerCase();
  if (Object.hasOwn(types, key)) return types[key];
  // Patterned pieces have the same body geometry, but distinct source numbers.
  const unprinted = /^(\d+[a-z]?)[pd][0-9a-z]+$/.exec(key)?.[1];
  return unprinted && Object.hasOwn(types, unprinted) ? types[unprinted] : undefined;
}

// Standard LDraw colours, approximated in the workbench's smaller palette.
const colors: Readonly<Partial<Record<number, Color>>> = {
  0: 'K', 1: 'B', 2: 'G', 3: 'G', 4: 'R', 5: 'P', 6: 'N', 7: 'S', 8: 'S', 9: 'C',
  10: 'L', 11: 'C', 12: 'R', 13: 'P', 14: 'Y', 15: 'W', 16: 'S', 17: 'L', 18: 'Y', 19: 'N',
  20: 'V', 21: 'W', 22: 'V', 23: 'B', 24: 'K', 25: 'O', 26: 'P', 27: 'L', 28: 'N',
  29: 'P', 30: 'V', 31: 'V', 33: 'B', 34: 'G', 35: 'L', 36: 'R', 37: 'P', 38: 'O',
  40: 'S', 41: 'C', 42: 'L', 43: 'C', 44: 'V', 45: 'P', 46: 'Y', 47: 'W', 52: 'V',
  57: 'O', 68: 'O', 69: 'V', 70: 'N', 71: 'S', 72: 'S', 73: 'C', 74: 'L', 77: 'P',
  78: 'W', 84: 'N', 85: 'V', 86: 'N', 89: 'B', 92: 'N', 100: 'P', 110: 'V', 112: 'V',
  115: 'L', 118: 'L', 120: 'L', 125: 'O', 191: 'Y', 212: 'C', 216: 'N', 226: 'Y',
  232: 'C', 272: 'B', 288: 'G', 308: 'N', 313: 'C', 320: 'R', 321: 'C', 322: 'C',
  323: 'C', 326: 'Y', 330: 'G', 335: 'P', 351: 'P', 353: 'O', 366: 'N', 373: 'S', 378: 'G',
  379: 'S', 462: 'O', 484: 'N', 503: 'S',
};

function rgb(value: string): number[] {
  return [0, 2, 4].map(offset => Number.parseInt(value.slice(offset, offset + 2), 16));
}

const paletteRgb = (Object.keys(palette) as Color[]).map(color => ({ color, value: rgb(palette[color].hex.slice(1)) }));

export function ldrawColor(code: string, custom: ReadonlyMap<string, string>): Color {
  const rgbValue = custom.get(code) ?? /^0x[23]([\da-f]{6})$/i.exec(code)?.[1];
  if (!rgbValue) return colors[Number(code)] ?? 'S';
  const value = rgb(rgbValue);
  let nearest: Color = 'S';
  let distance = Infinity;
  for (const candidate of paletteRgb) {
    const candidateDistance = candidate.value.reduce((sum, channel, i) => sum + (channel - value[i]) ** 2, 0);
    if (candidateDistance < distance) {
      distance = candidateDistance;
      nearest = candidate.color;
    }
  }
  return nearest;
}
