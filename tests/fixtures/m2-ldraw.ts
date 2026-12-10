const identity = '1 0 0 0 1 0 0 0 1';

export function makeLargeMpd(columns = 24, rows = 16) {
  const place = (color: number, x: number, y: number, z: number, file: string) =>
    `1 ${color} ${x} ${y} ${z} ${identity} ${file}`;
  const lines = ['0 FILE main.ldr'];
  for (let row = 0; row < rows; row++) {
    if (row % 4 === 0) lines.push(`0 !BAG ${row / 4 + 1}`);
    for (let col = 0; col < columns; col++) lines.push(place(4, col * 120, 0, row * 80, 'module.ldr'));
    lines.push('0 STEP');
  }
  lines.push('0 FILE module.ldr',
    place(16, 0, -24, 0, '3001.dat'), '0 STEP',
    place(71, 0, -32, 0, '3020.dat'), '0 STEP',
    place(14, -20, -40, -10, '3069b.dat'),
    place(1, 20, -40, 10, 'unknown-fixture.dat'), '0 NOFILE');
  return lines.join('\n');
}
