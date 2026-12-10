export type PartSpec = {
  name: string;
  width: number;
  depth: number;
  height: number;
  studs: boolean;
  kind: 'brick' | 'plate' | 'tile' | 'baseplate' | 'slope' | 'placeholder';
};

function brick(width: number, depth: number): PartSpec {
  return { name: `${depth}×${width} 砖`, width, depth, height: 3, studs: true, kind: 'brick' };
}

function flat(width: number, depth: number, kind: 'plate' | 'tile'): PartSpec {
  return {
    name: `${depth}×${width} ${kind === 'plate' ? '薄板' : '光面板'}`,
    width, depth, height: 1, studs: kind === 'plate', kind,
  };
}

function baseplate(size: number): PartSpec {
  return { name: `${size}×${size} 底板`, width: size, depth: size, height: 0.625, studs: true, kind: 'baseplate' };
}

function slope(width: number, depth: number): PartSpec {
  return { name: `${width}×${depth} 斜坡砖`, width, depth, height: 3, studs: true, kind: 'slope' };
}

// Local X is the long axis of standard rectangular bricks, plates and tiles.
export const partRegistry = {
  '1x1': brick(1, 1),
  '1x2': brick(2, 1),
  '1x3': brick(3, 1),
  '1x4': brick(4, 1),
  '1x6': brick(6, 1),
  '2x2': brick(2, 2),
  '2x3': brick(3, 2),
  '2x4': brick(4, 2),
  '2x6': brick(6, 2),
  'plate-1x1': flat(1, 1, 'plate'),
  'plate-1x2': flat(2, 1, 'plate'),
  'plate-1x3': flat(3, 1, 'plate'),
  'plate-1x4': flat(4, 1, 'plate'),
  'plate-1x6': flat(6, 1, 'plate'),
  'plate-2x2': flat(2, 2, 'plate'),
  'plate-2x3': flat(3, 2, 'plate'),
  'plate-2x4': flat(4, 2, 'plate'),
  'plate-2x6': flat(6, 2, 'plate'),
  'plate-8x8': flat(8, 8, 'plate'),
  'tile-1x1': flat(1, 1, 'tile'),
  'tile-1x2': flat(2, 1, 'tile'),
  'tile-1x3': flat(3, 1, 'tile'),
  'tile-1x4': flat(4, 1, 'tile'),
  'tile-1x6': flat(6, 1, 'tile'),
  'tile-2x2': flat(2, 2, 'tile'),
  'tile-2x3': flat(3, 2, 'tile'),
  'tile-2x4': flat(4, 2, 'tile'),
  'baseplate': baseplate(8),
  'baseplate-16x16': baseplate(16),
  'baseplate-32x32': baseplate(32),
  'baseplate-48x48': baseplate(48),
  'slope-1x2': slope(1, 2),
  'slope-2x2': slope(2, 2),
  'placeholder': { name: '特殊件占位', width: 1, depth: 1, height: 3, studs: false, kind: 'placeholder' } as PartSpec,
} satisfies Record<string, PartSpec>;
