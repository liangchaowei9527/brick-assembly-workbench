import * as THREE from 'three';
import type { Part } from '../../src/assembly';
import { createBrickGeometry } from '../../src/brickGeometry';

export const viewportModelName = 'M3 视口性能样例';

export function makeViewportModel() {
  const kinds: Part['type'][] = ['1x1', 'plate-1x2', 'tile-1x2', 'slope-1x2', '1x2', 'placeholder'];
  const colors: Part['color'][] = ['R', 'Y', 'W', 'B', 'G', 'S'];
  return {
    schemaVersion: 2,
    name: viewportModelName,
    parts: Array.from({ length: 2_000 }, (_, index) => {
      const kind = index % kinds.length;
      return {
        id: `brick-${index}`,
        type: kinds[kind],
        color: colors[kind],
        sourcePart: `B-${kind}`,
        sourceColor: colors[kind],
        x: (index % 40) * 2.5,
        y: 0,
        z: Math.floor(index / 40) * 2,
        rotation: 0,
        sourceStep: Math.floor(index / 1_000),
        ...(kind === 4 ? { matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0] } : {}),
        ...(kind === 5 ? { size: [1.5, 2.5, 1.5] } : {}),
      };
    }),
  };
}

export function pickingProbe(canvas: HTMLCanvasElement) {
  const raycast = THREE.InstancedMesh.prototype.raycast;
  THREE.InstancedMesh.prototype.raycast = function (ray, results) {
    raycast.call(this, ray, results);
    const closest = results.reduce<THREE.Intersection | undefined>((nearest, hit) =>
      !nearest || hit.distance < nearest.distance ? hit : nearest, undefined);
    document.body.dataset.pickGeometry = closest ? (closest.object as THREE.Mesh).geometry.type : '';
  };

  // This two-brick fixture fits at the default minimum orthographic extent.
  const geometry = createBrickGeometry();
  const base: Part = { id: 'base-brick', color: 'R', type: '1x1', x: 3, y: 0, z: 3, height: 3, rotation: 0 };
  const below = geometry.get(base, 'pilot');
  const above = geometry.get({ ...base, y: 3 }, 'pilot');
  const studCap = above.studOffsets[0].clone().add(new THREE.Vector3(0, .07, 0)).applyMatrix4(above.rotation);
  const bodyFace = new THREE.Vector3(0, -.2, .5).applyMatrix4(below.matrix);
  const home = new THREE.Vector3(studCap.x, studCap.y / 2, studCap.z);
  const aspect = canvas.clientWidth / canvas.clientHeight;
  const extent = Math.max(2.7, 2.7 / aspect);
  const camera = new THREE.OrthographicCamera(-extent * aspect, extent * aspect, extent, -extent, .1, 100);
  camera.position.set(10.5, 10.2, 13.6).normalize().multiplyScalar(19).add(home);
  camera.lookAt(home);
  camera.updateMatrixWorld();
  function project(point: THREE.Vector3) {
    point.project(camera);
    return { x: (point.x + 1) / 2 * canvas.clientWidth, y: (1 - point.y) / 2 * canvas.clientHeight };
  }
  geometry.dispose();
  return { upperStud: project(studCap), lowerBody: project(bodyFace) };
}
