const place = (color: number, x: number, y: number, z: number, file: string) =>
  `1 ${color} ${x} ${y} ${z} 1 0 0 0 1 0 0 0 1 ${file}`;

// Original modular exhibition panel. No third-party model data is bundled.
export function makePanel(modules: number) {
  const root = ['0 FILE 展陈拼板.ldr'];
  for (let index = 0; index < modules; index++) {
    if (index % 2 === 0) root.push(`0 !BAG ${index / 2 + 1}`);
    root.push(place(16, index % 4 * 360, 0, Math.floor(index / 4) * 360, 'panel.ldr'), '0 STEP');
  }
  const last = modules - 1;
  root.push(place(1, last % 4 * 360 - 150, -32, Math.floor(last / 4) * 360 - 110, 'fixture-insert.dat'));
  root.push('0 FILE panel.ldr', place(16, 0, 0, 0, 'foundation.ldr'), '0 STEP');
  for (let z = 0; z < 8; z++) {
    for (let x = 0; x < 14; x++) root.push(place(4, x * 20 - 150, -8, z * 20 - 150, '3024.dat'));
  }
  root.push('0 STEP');
  for (let z = 0; z < 2; z++) {
    for (let x = 0; x < 8; x++) root.push(place(14, x * 20 - 150, -16, z * 20 - 150, '3070b.dat'));
  }
  root.push('0 FILE foundation.ldr', place(2, 0, 0, 0, '3867.dat'), '0 NOFILE');
  return root.join('\n');
}

export const panelCatalog = [
  ['3867', '2', '0001', '绿色'],
  ['3024', '4', '0002', '红色'],
  ['3070b', '14', '0003A', '黄色'],
  ['fixture-insert', '1', '0004', '蓝色'],
].map(([sourcePart, sourceColor, companyPart, companyColor]) => ({ sourcePart, sourceColor, companyPart, companyColor }));
