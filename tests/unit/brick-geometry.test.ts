import { Box3, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { type Part } from '../../src/assembly';
import { brickWorldPoint, createBrickGeometry } from '../../src/brickGeometry';

const slope: Part = {
  id: 'slope', type: 'slope-2x2', color: 'R', x: 0, y: 0, z: 0, height: 3, rotation: 0,
};

describe('shared render geometry', () => {
  it('keeps studs on the high side of the slope after planar and mirrored rotation', () => {
    const geometry = createBrickGeometry();
    const regular = geometry.get(slope, 'pilot');
    const rotated = geometry.get({ ...slope, rotation: 90 }, 'pilot');
    const mirrored = geometry.get({ ...slope, matrix: [-1, 0, 0, 0, 1, 0, 0, 0, 1] }, 'pilot');
    function centers(shape: typeof regular) {
      return shape.studOffsets.map(offset => offset.clone().applyMatrix4(shape.rotation));
    }
    expect(centers(regular).map(point => point.z)).toEqual([2.5, 2.5]);
    expect(centers(rotated).map(point => point.x)).toEqual([-2.5, -2.5]);
    expect(centers(mirrored)).toEqual(centers(regular));
    expect(mirrored.matrix.determinant()).toBeGreaterThan(0);
    geometry.dispose();
  });

  it('fits vertical-grid plates and reflected SNOT tiles into their own physical bounds', () => {
    const geometry = createBrickGeometry();
    const plate = geometry.get({ ...slope, type: 'plate-1x2', height: 1, y: 3 }, 'pilot');
    const tile = geometry.get({
      ...slope, type: 'tile-1x2', height: 1, matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0],
    }, 'pilot');
    const modelBounds = new Box3(new Vector3(-0.5, -0.5, -0.5), new Vector3(0.5, 0.5, 0.5));
    expect(modelBounds.clone().applyMatrix4(plate.matrix).min.y).toBeCloseTo(1.2);
    expect(modelBounds.clone().applyMatrix4(tile.matrix).getCenter(new Vector3()))
      .toEqual(brickWorldPoint(1, 0.5, 0.2));
    expect(plate.studOffsets).toHaveLength(2);
    expect(tile.studOffsets).toHaveLength(0);
    geometry.dispose();
  });
});
