import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { modelFloor, palette, pilotBrickHeight, type Assembly, type Part } from './assembly';
import { createBrickGeometry, sampleBrickHeight } from './brickGeometry';

export const dropDuration = 510;
const dropHeight = 1.8;
const detailedPartLimit = 300;
const studPixelThreshold = 6;
const studBudget = 120_000;

type Batch = { mesh: THREE.InstancedMesh; owners: string[] };
type Shape = ReturnType<ReturnType<typeof createBrickGeometry>['get']>;
type Brick = Shape & {
  part: Part;
  bounds: THREE.Box3;
  body: Batch;
  bodyIndex: number;
  studIndex: number;
  step: number;
};

function visualBounds(shape: Shape) {
  const { geometry, matrix, rotation, studOffsets } = shape;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const bounds = geometry.boundingBox!.clone().applyMatrix4(matrix);
  if (studOffsets.length) {
    const studs = new THREE.Box3().setFromPoints([studOffsets[0], studOffsets[studOffsets.length - 1]]);
    studs.min.sub(new THREE.Vector3(0.294, 0.07, 0.294));
    studs.max.add(new THREE.Vector3(0.294, 0.07, 0.294));
    bounds.union(studs.applyMatrix4(rotation));
  }
  return bounds;
}

export function createBrickScene(host: HTMLDivElement, model: Pick<Assembly, 'parts' | 'source' | 'meshes'>, onPick: (id: string | null) => void,
  printSize?: { width: number; height: number }) {
  const large = model.parts.length >= detailedPartLimit;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(printSize ? 1 : Math.min(window.devicePixelRatio || 1, large ? 1.35 : 1.7));
  renderer.setClearColor(0x000000, 0);
  renderer.shadowMap.enabled = !large;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.setAttribute('aria-label', '积木 3D 模型');
  host.append(renderer.domElement);

  const scene = new THREE.Scene();
  const pilot = model.source === 'pilot';
  const fitModel = pilot || model.parts.some(part => part.y >= 6);
  const brickHeight = pilot ? pilotBrickHeight : sampleBrickHeight;
  const camera = new THREE.OrthographicCamera(-7, 7, 6, -6, 0.1, 100);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minZoom = 0.65;
  controls.maxZoom = 2.7;
  controls.minPolarAngle = 0.12;
  controls.maxPolarAngle = Math.PI / 2 - 0.08;

  scene.add(new THREE.HemisphereLight(0xfff2e2, 0x7387a5, 2.1));
  const key = new THREE.DirectionalLight(0xffeed7, 2.35);
  key.position.set(-5, 11, 7);
  key.castShadow = !large;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 0.5, far: 26 });
  key.shadow.normalBias = 0.035;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x9dc4ff, 1.0);
  rim.position.set(5, 5, -7);
  scene.add(rim);

  const grid = new THREE.GridHelper(58, 58, 0x40566c, 0x40566c);
  grid.material.transparent = true;
  grid.material.opacity = 0.36;
  const floor = pilot ? modelFloor(model.parts) : -.25;
  grid.position.y = floor - .04;
  grid.visible = !printSize;
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(48, 48), new THREE.ShadowMaterial({ opacity: 0.28 }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = floor - .03;
  shadow.receiveShadow = true;
  shadow.visible = !large;
  scene.add(grid, shadow);

  const geometry = createBrickGeometry(model.meshes);
  const rounded = large ? null : new RoundedBoxGeometry(1, 1, 1, 1, 0.04);
  const opaque = new THREE.MeshStandardMaterial({ roughness: 0.38, metalness: 0.04 });
  const imported = new THREE.MeshStandardMaterial({ roughness: 0.38, metalness: 0.04, side: THREE.DoubleSide });
  const translucent = new THREE.MeshStandardMaterial({ roughness: 0.38, transparent: true, opacity: 0.55, depthWrite: false });
  const outline = new THREE.Box3Helper(new THREE.Box3(), 0xffc26d);
  outline.visible = false;
  if (!Array.isArray(outline.material)) outline.material.depthTest = false;
  outline.renderOrder = 2;
  scene.add(outline);

  const extents = new THREE.Box3();
  const shapes = model.parts.map(part => {
    const shape = geometry.get(part, model.source);
    const bounds = visualBounds(shape);
    extents.union(bounds);
    return { ...shape, part, bounds };
  });
  const studTotal = shapes.reduce((total, shape) => total + shape.studOffsets.length, 0);
  // Bound instance storage for unusually stud-heavy files, including repeated 48×48 baseplates.
  const studStride = Math.max(1, Math.ceil(studTotal / studBudget));
  const studCapacity = shapes.reduce((total, shape) => total + Math.ceil(shape.studOffsets.length / studStride), 0);
  const movingExtents = extents.clone();
  movingExtents.max.y += dropHeight;
  const sphere = movingExtents.getBoundingSphere(new THREE.Sphere());
  const batches = new Map<THREE.InstancedMesh, Batch>();

  function addBatch(body: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, capacity: number, castsShadow: boolean) {
    const mesh = new THREE.InstancedMesh(body, material, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
    mesh.boundingSphere = sphere;
    mesh.castShadow = !large && castsShadow;
    mesh.receiveShadow = !large;
    mesh.count = 0;
    scene.add(mesh);
    const batch: Batch = { mesh, owners: [] };
    batches.set(mesh, batch);
    return batch;
  }

  const bodyGroups = new Map<string, typeof shapes>();
  for (const shape of shapes) {
    const groupKey = `${shape.geometry.id}/${shape.placeholder}`;
    let group = bodyGroups.get(groupKey);
    if (!group) {
      group = [];
      bodyGroups.set(groupKey, group);
    }
    group.push(shape);
  }
  const bricks: Brick[] = [];
  for (const group of bodyGroups.values()) {
    const { geometry: bodyGeometry, placeholder } = group[0];
    const body = !placeholder && rounded && bodyGeometry.type === 'BoxGeometry' ? rounded : bodyGeometry;
    const batch = addBatch(body, placeholder ? translucent : body.userData.ldraw ? imported : opaque, group.length, !placeholder);
    for (const shape of group) bricks.push({ ...shape, body: batch, bodyIndex: -1, studIndex: 0, step: 0 });
  }
  const studs = studCapacity > 0 ? addBatch(geometry.stud, opaque, studCapacity, false) : null;
  const batchMeshes = Array.from(batches.keys());
  const bricksById = new Map(bricks.map(brick => [brick.part.id, brick]));

  const colors = new Map(Object.entries(palette).map(([code, entry]) => {
    const base = new THREE.Color(entry.hex);
    return [code, {
      base,
      active: base.clone().lerp(new THREE.Color(0xfff4d9), 0.13),
      selected: base.clone().lerp(new THREE.Color(0xffc26d), 0.42),
    }];
  }));
  const priorColor = new THREE.Color(0xa8b1be);
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  const mouse = new THREE.Vector2();
  let pointerStart: { x: number; y: number; id: number } | null = null;
  let frame = 0;
  let current = 0;
  let highlight = false;
  let liftStarted = 0;
  let lift = 0;
  let movingBricks: Brick[] = [];
  let selected: string | null = null;
  let selectedGroup: ReadonlySet<string> = new Set();
  let viewHeight = 1;
  const home = new THREE.Vector3(0, model.parts.reduce(
    (value, part) => Math.max(value, (part.y + 1) * brickHeight / 2 - 0.45), 0.75,
  ), 0);
  let fitSize = 5.25;
  if (fitModel) {
    extents.getCenter(home);
    const span = extents.getSize(new THREE.Vector3());
    grid.position.x = shadow.position.x = home.x;
    grid.position.z = shadow.position.z = home.z;
    const groundScale = Math.max(1, span.x / 44, span.z / 44);
    grid.scale.setScalar(groundScale);
    shadow.scale.setScalar(groundScale);
    fitSize = Math.max(2.7, span.length() * 0.54);
    controls.maxZoom = Math.max(controls.maxZoom, fitSize / 3);
    camera.far = Math.max(camera.far, fitSize * 4 + 20);
    Object.assign(key.shadow.camera, { left: -fitSize, right: fitSize, top: fitSize, bottom: -fitSize, far: 100 });
    key.shadow.camera.updateProjectionMatrix();
    key.target.position.copy(home);
    scene.add(key.target);
    key.position.add(home);
  }

  function writeMatrices(brick: Brick, offset: number) {
    matrix.copy(brick.matrix);
    matrix.elements[13] += offset;
    brick.body.mesh.setMatrixAt(brick.bodyIndex, matrix);
    if (!studs || !brick.studOffsets.length) return;
    matrix.copy(brick.rotation);
    for (let index = 0; index < brick.studOffsets.length; index += studStride) {
      position.copy(brick.studOffsets[index]).applyMatrix4(brick.rotation);
      position.y += offset;
      matrix.setPosition(position);
      studs.mesh.setMatrixAt(brick.studIndex + index / studStride, matrix);
    }
  }

  function writeColors(brick: Brick, print = false) {
    const paletteColors = colors.get(brick.part.color)!;
    const color = print && brick.step < current ? priorColor
      : (brick.part.id === selected || selectedGroup.has(brick.part.id)) && !print ? paletteColors.selected
      : highlight && brick.step === current ? paletteColors.active : paletteColors.base;
    brick.body.mesh.setColorAt(brick.bodyIndex, color);
    const count = Math.ceil(brick.studOffsets.length / studStride);
    for (let index = 0; studs && index < count; index += 1) studs.mesh.setColorAt(brick.studIndex + index, color);
  }

  function uploadVisibleParts(print: boolean) {
    const moving: Brick[] = [];
    for (const { mesh, owners } of batches.values()) {
      mesh.count = 0;
      owners.length = 0;
    }
    for (const brick of bricks) {
      if (brick.step > current) {
        brick.bodyIndex = -1;
        continue;
      }
      const { owners, mesh } = brick.body;
      brick.bodyIndex = mesh.count++;
      owners.push(brick.part.id);
      if (studs) {
        brick.studIndex = studs.mesh.count;
        const count = Math.ceil(brick.studOffsets.length / studStride);
        studs.mesh.count += count;
        for (let index = 0; index < count; index += 1) studs.owners.push(brick.part.id);
      }
      const offset = brick.step === current ? lift : 0;
      if (offset) moving.push(brick);
      writeMatrices(brick, offset);
      writeColors(brick, print);
    }
    movingBricks = moving;
    for (const { mesh } of batches.values()) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
  }

  function updateStudVisibility() {
    const pixelsPerStud = camera.zoom * viewHeight / (camera.top - camera.bottom);
    if (studs) studs.mesh.visible = !large || printSize !== undefined || pixelsPerStud >= studPixelThreshold;
  }

  function draw(now: number) {
    frame = 0;
    controls.update();
    if (movingBricks.length) {
      const progress = Math.min((now - liftStarted) / dropDuration, 1);
      lift = dropHeight * (1 - progress) ** 2;
      for (const brick of movingBricks) {
        writeMatrices(brick, lift);
        brick.body.mesh.instanceMatrix.needsUpdate = true;
      }
      if (studs) studs.mesh.instanceMatrix.needsUpdate = true;
      if (progress < 1) invalidate();
      else movingBricks = [];
    }
    const brick = selected && pilot ? bricksById.get(selected) : undefined;
    outline.visible = Boolean(brick && brick.bodyIndex >= 0);
    if (brick && outline.visible) {
      outline.box.copy(brick.bounds).expandByScalar(0.055);
      if (brick.step === current) outline.box.translate(position.set(0, lift, 0));
    }
    updateStudVisibility();
    renderer.render(scene, camera);
  }

  function invalidate() {
    if (!printSize && frame === 0) frame = requestAnimationFrame(draw);
  }

  function resize() {
    const width = printSize?.width ?? Math.max(1, host.clientWidth);
    viewHeight = printSize?.height ?? Math.max(1, host.clientHeight);
    const aspect = width / viewHeight;
    const size = fitModel ? Math.max(fitSize, fitSize / aspect) : Math.max(5.25, 6.05 / aspect);
    Object.assign(camera, { left: -size * aspect, right: size * aspect, top: size, bottom: -size });
    camera.updateProjectionMatrix();
    renderer.setSize(width, viewHeight);
    invalidate();
  }

  function resetView() {
    camera.position.set(10.5, 10.2, printSize ? -13.6 : 13.6);
    if (fitModel) camera.position.normalize().multiplyScalar(Math.max(19, fitSize * 2)).add(home);
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    controls.target.copy(home);
    controls.update();
    invalidate();
  }

  function update(step: number, showHighlight: boolean, motion: boolean) {
    current = step;
    highlight = showHighlight;
    lift = motion && !pilot && current > 0 ? dropHeight : 0;
    liftStarted = performance.now();
    uploadVisibleParts(false);
    invalidate();
  }

  function select(id: string | null, group: ReadonlySet<string> = new Set()) {
    const changed = new Set([...selectedGroup, ...group]);
    if (selected) changed.add(selected);
    if (id) changed.add(id);
    selected = id;
    selectedGroup = group;
    for (const key of changed) {
      const brick = bricksById.get(key);
      if (!brick || brick.bodyIndex < 0) continue;
      writeColors(brick);
      brick.body.mesh.instanceColor!.needsUpdate = true;
      if (studs && brick.studOffsets.length) studs.mesh.instanceColor!.needsUpdate = true;
    }
    invalidate();
  }

  function pointerDown(event: PointerEvent) {
    if (event.isPrimary && event.button === 0) pointerStart = { x: event.clientX, y: event.clientY, id: event.pointerId };
    else pointerStart = null;
  }

  function pointerCancel() {
    pointerStart = null;
  }

  function pointerUp(event: PointerEvent) {
    const start = pointerStart;
    pointerCancel();
    if (!start || start.id !== event.pointerId || Math.hypot(start.x - event.clientX, start.y - event.clientY) > 5) return;
    onPick(pickAt(event.clientX, event.clientY));
  }

  function pickAt(x: number, y: number) {
    const bounds = renderer.domElement.getBoundingClientRect();
    mouse.set((x - bounds.x) / bounds.width * 2 - 1, 1 - (y - bounds.y) / bounds.height * 2);
    camera.updateMatrixWorld();
    raycaster.setFromCamera(mouse, camera);
    updateStudVisibility();
    const hit = raycaster.intersectObjects(batchMeshes.filter(mesh => mesh.visible && mesh.count > 0), false)[0];
    return hit?.instanceId === undefined ? null : batches.get(hit.object as THREE.InstancedMesh)!.owners[hit.instanceId] ?? null;
  }

  function boxPick(x0: number, y0: number, x1: number, y1: number) {
    const rect = renderer.domElement.getBoundingClientRect();
    const left = Math.max(rect.left, Math.min(x0, x1)), right = Math.min(rect.right, Math.max(x0, x1));
    const top = Math.max(rect.top, Math.min(y0, y1)), bottom = Math.min(rect.bottom, Math.max(y0, y1));
    camera.updateMatrixWorld();
    const point = new THREE.Vector3();
    const picked: string[] = [];
    for (const brick of bricks) {
      if (brick.bodyIndex < 0) continue;
      brick.bounds.getCenter(point);
      if (brick.step === current) point.y += lift;
      point.project(camera);
      const x = rect.left + (point.x + 1) * rect.width / 2;
      const y = rect.top + (1 - point.y) * rect.height / 2;
      if (point.z >= -1 && point.z <= 1 && x >= left && x <= right && y >= top && y <= bottom) picked.push(brick.part.id);
    }
    return picked;
  }

  const observer = printSize ? null : new ResizeObserver(resize);
  if (observer) {
    observer.observe(host);
    controls.addEventListener('change', invalidate);
    renderer.domElement.addEventListener('pointerdown', pointerDown);
    renderer.domElement.addEventListener('pointerup', pointerUp);
    renderer.domElement.addEventListener('pointercancel', pointerCancel);
  }
  resetView();
  resize();
  update(0, false, false);

  return {
    update, select, resetView, pickAt, boxPick,
    focus(id: string) {
      const brick = bricksById.get(id);
      if (!brick) return;
      const target = brick.bounds.getCenter(new THREE.Vector3());
      const span = brick.bounds.getSize(new THREE.Vector3()).length();
      camera.position.add(target.clone().sub(controls.target));
      controls.target.copy(target);
      camera.zoom = THREE.MathUtils.clamp(fitSize / Math.max(4, span * 1.8), 1, controls.maxZoom);
      camera.updateProjectionMatrix();
      controls.update();
      invalidate();
    },
    assignSteps(stepById: ReadonlyMap<string, number>) {
      for (const brick of bricks) brick.step = stepById.get(brick.part.id) ?? 0;
    },
    drawPrintStep(context: CanvasRenderingContext2D, step: number, x: number, y: number) {
      const gl = renderer.getContext();
      if (gl.isContextLost()) return false;
      current = step;
      highlight = true;
      lift = 0;
      uploadVisibleParts(true);
      renderer.render(scene, camera);
      if (gl.isContextLost()) return false;
      context.drawImage(renderer.domElement, x, y);
      return true;
    },
    zoom(factor: number) {
      camera.zoom = THREE.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom);
      camera.updateProjectionMatrix();
      invalidate();
    },
    dispose() {
      observer?.disconnect();
      cancelAnimationFrame(frame);
      controls.removeEventListener('change', invalidate);
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', pointerDown);
      renderer.domElement.removeEventListener('pointerup', pointerUp);
      renderer.domElement.removeEventListener('pointercancel', pointerCancel);
      renderer.domElement.remove();
      for (const { mesh } of batches.values()) mesh.dispose();
      geometry.dispose();
      rounded?.dispose();
      opaque.dispose();
      imported.dispose();
      translucent.dispose();
      grid.dispose();
      shadow.geometry.dispose();
      shadow.material.dispose();
      key.shadow.dispose();
      outline.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
