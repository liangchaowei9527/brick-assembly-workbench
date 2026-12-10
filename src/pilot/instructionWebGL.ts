import * as THREE from 'three';
import { palette, type PartMeshes } from '../assembly';
import { brickWorldPoint, createBrickGeometry } from '../brickGeometry';
import type { PrintBox } from './instructionArt';
import { camera as projectPoint, orient, type Point, type View } from './instructionProjection';
import type { PilotPart } from './model';

type Instance = { matrix: THREE.Matrix4; color: THREE.Color; edge: THREE.Color };
const activeEdge = new THREE.Color('#194772');
const olderEdge = new THREE.Color('#a5aeb7');
const placeholderEdge = new THREE.Color('#685037');
const darkStudEdge = new THREE.Color('#a5a2ae');
const olderFill = new THREE.Color('#eceff2');
const placeholderFill = new THREE.Color('#e7dfd3');
const capacityFor = (count: number) => 2 ** Math.ceil(Math.log2(Math.max(count, 1)));

function setCamera(camera: THREE.OrthographicCamera, view: View, center: Point, box: PrintBox, scale: number) {
  const [ux, vx] = orient(1, 0, view);
  const [uz, vz] = orient(0, 1, view);
  const [px, py] = projectPoint(ux, 0, vx);
  const [qx, qy] = projectPoint(uz, 0, vz);
  // The view matrices use the scene's reflected Z axis. Screen X is composited
  // in the opposite direction so Canvas labels use the same print projection.
  const right = new THREE.Vector3(px, 0, -qx);
  const up = new THREE.Vector3(-py, -projectPoint(0, 1, 0)[1], qy);
  const horizontal = scale * right.length();
  const vertical = scale * up.length();
  const target = brickWorldPoint(0, 0, 0)
    .addScaledVector(right.normalize(), center[0] * scale / horizontal)
    .addScaledVector(up.normalize(), -center[1] * scale / vertical);
  const toward = up.clone().cross(right);
  camera.up.copy(up);
  camera.left = -box.w / (2 * horizontal);
  camera.right = -camera.left;
  camera.bottom = -box.h / (2 * vertical);
  camera.top = -camera.bottom;
  return { target, toward };
}

export function createPrintWebGL(partMeshes?: PartMeshes) {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.setClearColor(0xffffff, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 20);
  const bricks = createBrickGeometry(partMeshes);
  const key = new THREE.DirectionalLight(0xffffff, 1.8);
  key.position.set(-3, 7, 1);
  scene.add(new THREE.AmbientLight(0xffffff, 1.5), key);
  const surface = new THREE.MeshLambertMaterial({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const imported = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const meshes = new Map<THREE.BufferGeometry, THREE.InstancedMesh>();
  const edges = new Map<THREE.BufferGeometry, THREE.EdgesGeometry>();
  const lines = new THREE.LineSegments(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ vertexColors: true, depthWrite: false }));
  lines.frustumCulled = false;
  lines.renderOrder = 1;
  scene.add(lines);
  let vertices = 0;
  let positions = new Float32Array(0);
  let colors = new Float32Array(0);
  const point = new THREE.Vector3();
  const bodyPosition = new THREE.Vector3();
  const rotationMatrix = new THREE.Matrix4();

  function edgeGeometry(geometry: THREE.BufferGeometry) {
    let result = edges.get(geometry);
    if (!result) {
      result = new THREE.EdgesGeometry(geometry, 26);
      edges.set(geometry, result);
    }
    return result.getAttribute('position');
  }

  function composeEdges(groups: Map<THREE.BufferGeometry, Instance[]>, studOutline: boolean) {
    const outlines = [...groups].flatMap(([geometry, instances]) => {
      if (geometry === bricks.stud && !studOutline) return [];
      const drawn = geometry.userData.ldraw ? instances.filter(({ edge }) => edge === activeEdge) : instances;
      return drawn.length ? [{ instances: drawn, source: edgeGeometry(geometry) }] : [];
    });
    const count = outlines.reduce((total, { instances, source }) => total + instances.length * source.count, 0);
    if (count > vertices) {
      vertices = capacityFor(count);
      positions = new Float32Array(vertices * 3);
      colors = new Float32Array(vertices * 3);
      lines.geometry.dispose();
      lines.geometry = new THREE.BufferGeometry();
      lines.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
      lines.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage));
    }
    let offset = 0;
    for (const { instances, source } of outlines) for (const { matrix, edge } of instances) {
      for (let i = 0; i < source.count; i++, offset += 3) {
        point.fromBufferAttribute(source, i).applyMatrix4(matrix).toArray(positions, offset);
        edge.toArray(colors, offset);
      }
    }
    lines.visible = count > 0;
    lines.geometry.setDrawRange(0, count);
    if (!count) return;
    for (const name of ['position', 'color']) {
      const buffer = lines.geometry.getAttribute(name) as THREE.BufferAttribute;
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, offset);
      buffer.needsUpdate = true;
    }
  }

  function draw(ctx: CanvasRenderingContext2D, box: PrintBox, parts: PilotPart[], added: ReadonlySet<string>,
    view: View, center: Point, scale: number) {
    const gl = renderer.getContext();
    if (gl.isContextLost()) throw new Error('WebGL context lost');
    const { target, toward } = setCamera(camera, view, center, box, scale);
    const groups = new Map<THREE.BufferGeometry, Instance[]>();
    function place(geometry: THREE.BufferGeometry, item: Instance) {
      const instances = groups.get(geometry);
      if (instances) instances.push(item);
      else groups.set(geometry, [item]);
    }
    let distance = 1;
    for (const part of parts) {
      const { geometry, matrix, rotation, studOffsets, placeholder } = bricks.get(part, 'pilot');
      const active = added.has(part.id);
      const color = active ? new THREE.Color(palette[part.color].hex) : olderFill;
      if (placeholder && active) color.lerp(placeholderFill, .55);
      const edge = active ? placeholder ? placeholderEdge : activeEdge : olderEdge;
      place(geometry, { matrix, color, edge });
      for (const offset of studOffsets) {
        const studMatrix = rotation.clone().multiply(rotationMatrix.makeTranslation(offset.x, offset.y, offset.z));
        place(bricks.stud, { matrix: studMatrix, color, edge: active && part.color === 'K' ? darkStudEdge : edge });
      }
      bodyPosition.setFromMatrixPosition(matrix).sub(target);
      const depth = Math.abs(bodyPosition.dot(toward)) + matrix.getMaxScaleOnAxis() * .9 + .5;
      distance = Math.max(distance, depth);
    }
    camera.position.copy(target).addScaledVector(toward, distance + 1);
    camera.far = distance * 2 + 4;
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    for (const mesh of meshes.values()) mesh.visible = false;
    for (const [geometry, instances] of groups) {
      let mesh = meshes.get(geometry);
      if (!mesh || mesh.instanceMatrix.count < instances.length) {
        if (mesh) {
          scene.remove(mesh);
          mesh.dispose();
        }
        mesh = new THREE.InstancedMesh(geometry, geometry.userData.ldraw ? imported : surface, capacityFor(instances.length));
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.frustumCulled = false;
        meshes.set(geometry, mesh);
        scene.add(mesh);
      }
      mesh.visible = true;
      mesh.count = instances.length;
      instances.forEach(({ matrix, color }, index) => {
        mesh.setMatrixAt(index, matrix);
        mesh.setColorAt(index, color);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
    const transform = ctx.getTransform();
    const ratioX = Math.hypot(transform.a, transform.b);
    const ratioY = Math.hypot(transform.c, transform.d);
    composeEdges(groups, scale * ratioX > 8);
    const width = Math.max(1, Math.ceil(box.w * ratioX));
    const height = Math.max(1, Math.ceil(box.h * ratioY));
    if (renderer.domElement.width !== width || renderer.domElement.height !== height) renderer.setSize(width, height, false);
    renderer.render(scene, camera);
    if (gl.isContextLost()) throw new Error('WebGL context lost');
    ctx.save();
    ctx.translate(box.x + box.w, box.y);
    ctx.scale(-1, 1);
    ctx.drawImage(renderer.domElement, 0, 0, box.w, box.h);
    ctx.restore();
  }

  return {
    draw,
    dispose() {
      for (const mesh of meshes.values()) mesh.dispose();
      for (const edge of edges.values()) edge.dispose();
      surface.dispose();
      imported.dispose();
      lines.geometry.dispose();
      lines.material.dispose();
      bricks.dispose();
      renderer.dispose();
      if (!renderer.getContext().isContextLost()) renderer.forceContextLoss();
      renderer.domElement.width = 1;
      renderer.domElement.height = 1;
    },
  };
}
