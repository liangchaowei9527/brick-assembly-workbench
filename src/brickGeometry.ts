import * as THREE from 'three';
import {
  baseplateHeight, hasVerticalGrid, partBounds, partRotation, partSpec, plateHeight,
  type Assembly, type Part, type PartMeshes,
} from './assembly';

export const sampleBrickHeight = 0.76;

export function brickWorldPoint(x: number, y: number, z: number) {
  return new THREE.Vector3(x - 4, y, 4 - z);
}

function slopeBody() {
  const profile = new THREE.Shape();
  profile.moveTo(-0.5, -0.5);
  profile.lineTo(0.5, -0.5);
  profile.lineTo(0.5, 0.5);
  profile.lineTo(0, 0.5);
  profile.lineTo(-0.5, -0.365);
  profile.closePath();
  return new THREE.ExtrudeGeometry(profile, { depth: 1, bevelEnabled: false })
    .translate(0, 0, -0.5).rotateY(Math.PI / 2);
}

export function createBrickGeometry(meshes?: PartMeshes) {
  const box = new THREE.BoxGeometry(1, 1, 1);
  const slope = slopeBody();
  const stud = new THREE.CylinderGeometry(0.283, 0.294, 0.14, 18);
  const offsetsBySize = new Map<string, readonly THREE.Vector3[]>();
  const imported = new Map<string, THREE.BufferGeometry>();

  function mesh(key: string, mirrored: boolean) {
    const cacheKey = `${key}/${mirrored}`;
    const saved = imported.get(cacheKey);
    if (saved) return saved;
    const binary = atob(meshes![key]);
    const buffer = new DataView(Uint8Array.from(binary, char => char.charCodeAt(0)).buffer);
    const vertices = new Float32Array(buffer.byteLength / 2);
    for (let index = 0; index < vertices.length; index += 3) {
      const target = mirrored && index % 9 !== 0 ? index + (index % 9 === 3 ? 3 : -3) : index;
      vertices[target] = buffer.getInt16(index * 2, true) / 65534 * (mirrored ? -1 : 1);
      vertices[target + 1] = buffer.getInt16(index * 2 + 2, true) / 65534;
      vertices[target + 2] = buffer.getInt16(index * 2 + 4, true) / 65534;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
    geometry.computeVertexNormals();
    geometry.userData.ldraw = true;
    imported.set(cacheKey, geometry);
    return geometry;
  }

  function get(part: Part, source: Assembly['source']) {
    const spec = partSpec(part);
    const bounds = partBounds(part);
    const pilot = source === 'pilot';
    const base = spec.kind === 'baseplate';
    const sloped = spec.kind === 'slope';
    const exact = Boolean(pilot && part.mesh && meshes?.[part.mesh]);
    const physicalHeight = pilot ? spec.height * plateHeight : base ? baseplateHeight : sampleBrickHeight;
    const bodyHeight = base || exact ? physicalHeight : physicalHeight - Math.min(0.014, physicalHeight * 0.1);
    const gap = base || exact ? 0 : Math.min(0.038, spec.width * 0.1, spec.depth * 0.1);
    const y = pilot
      ? bounds.y + bounds.height / 2 - (hasVerticalGrid(part) ? (physicalHeight - bodyHeight) / 2 : 0)
      : base ? -baseplateHeight / 2 : part.y * sampleBrickHeight + bodyHeight / 2;
    const center = brickWorldPoint(bounds.x + bounds.width / 2, y, bounds.z + bounds.depth / 2);
    const [a, b, c, d, e, f, g, h, i] = partRotation(part);
    // Reflect the coordinate basis on both sides of the rotation so instance scales stay positive.
    const rotation = new THREE.Matrix4().set(
      a, b, -c, center.x,
      d, e, -f, center.y,
      -g, -h, i, center.z,
      0, 0, 0, 1,
    );
    // Imported mirrored submodels are valid. Reflection across the local X axis
    // can be absorbed by these X-symmetric bodies and stud grids.
    const mirrored = rotation.determinant() < 0;
    if (mirrored) rotation.scale(new THREE.Vector3(-1, 1, 1));
    const matrix = rotation.clone().scale(new THREE.Vector3(spec.width - gap, bodyHeight, spec.depth - gap));
    let studOffsets: readonly THREE.Vector3[] = [];
    if (spec.studs) {
      const key = [spec.width, spec.depth, bodyHeight, sloped].join('/');
      let offsets = offsetsBySize.get(key);
      if (!offsets) {
        const local: THREE.Vector3[] = [];
        const depth = Math.floor(spec.depth + 1e-8);
        const width = Math.floor(spec.width + 1e-8);
        for (let z = sloped ? depth - 1 : 0; z < depth; z += 1) {
          for (let x = 0; x < width; x += 1) {
            local.push(new THREE.Vector3(x + 0.5 - spec.width / 2, bodyHeight / 2 + 0.06, spec.depth / 2 - z - 0.5));
          }
        }
        offsets = local;
        offsetsBySize.set(key, offsets);
      }
      studOffsets = offsets;
    }
    return { geometry: exact ? mesh(part.mesh!, mirrored) : sloped ? slope : box, matrix, rotation, studOffsets,
      placeholder: spec.kind === 'placeholder' && !exact };
  }

  return {
    get, stud,
    dispose() {
      offsetsBySize.clear();
      for (const geometry of imported.values()) geometry.dispose();
      imported.clear();
      box.dispose();
      slope.dispose();
      stud.dispose();
    },
  };
}
