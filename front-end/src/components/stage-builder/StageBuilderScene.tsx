import React, { useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import OpenWithIcon from '@mui/icons-material/OpenWith';
import RotateRightIcon from '@mui/icons-material/RotateRight';
import { evaluateLineGeometry, MAX_LINE_SEGMENTS } from '../../simulator/stages/lineGeometryCore';
import { applyLabelLocalTransform, freeLabelOrientation } from '../../simulator/stages/labelAttachment';
import { makeArrowGeometry, makeWedgeGeometry } from '../../simulator/stages/primitiveGeometry';
import { buildLineVisual } from '../../simulator/stages/visuals';
import { rotateLine, lineRotationCenter, translateLine, previewLineInsertion, canCloseLine, closeLine, adjustLineCorner, moveLinePoint, setLineCorner, type LineOperation } from './stageBuilderLineEditing';
import type { EditorLineObject } from './types';
import { pickEditorLine } from './stageBuilderLinePicking';
import { editorSelectionBounds, createLineMoveHandle, positionLineMoveHandle, createLinePointHandle, updateLinePointHandle, lineCornerHandles } from './stageBuilderLineHandles';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { disposeScene, initScene, renderScene, type SceneHandle } from 'src/simulator/scene/scene';
import { loadRobotV2 } from 'src/simulator/robot/v2';
import { SENSOR_LAYOUT } from 'src/simulator/sensors/layout';
import { createStageAssetResolver } from 'src/simulator/stages/assets';
import { applyTileImage } from 'src/simulator/stages/tileImage';
import { surfaceDetails } from 'src/simulator/stages/surfaceDetails';
import { faceDragDirection, faceGeometry, highlightResizeFace, isResizableShape, pickResizeFace } from './stageBuilderFaceResize';
import { StageResizeHandles, type ResizeControl } from './StageResizeHandles';
import { objectVisualKey } from './stageBuilderVisualKey';
import type { EditorStageObject, StageBuilderGroup, StageBuilderMode, StageBuilderSkyboxSettings, StageBuilderTransformSpace, StageLabelAttachment, StageTextStyle, Vec3 } from './types';
import type { StageBuilderControlScheme, StageBuilderLockMode, StageBuilderStyleVariant } from './stageBuilderPreferences';
import type { StageBuilderSnapSettings } from './stageBuilderSnapping';
import { commitObjectTransform, getSnapSettings, snapAngle, snapConstrainedPosition, snapDimensions, snapPosition, type TransformOperation } from './stageBuilderSnapping';
import type { StageBuilderValidationResult } from './stageBuilderValidation';
import { cloneStage, placementFitsStage, cameraLookDirection, translateObject } from './stageBuilderGeometry';
import { getEditorColors, getEditorTones } from './stageBuilderEditorTheme';
import { normalizeStageBuilderSkybox } from './stageBuilderSkybox';
import { CUSTOM_OBJECT_MIN_SCALE } from './stageBuilderCustomObjects';
import { applyAttachedLabelTransform, freeLabelRotation, transformAttachedLabel, attachmentAtHit, attachmentAtModelHit, canAttachLabelTo, parentLabelFrame } from './stageBuilderLabelPlacement';
import { lowestGeometryPoint } from './stageBuilderFloorPlacement';
import { createStageBuilderRenderScheduler } from './stageBuilderRenderScheduler';
import { listenForViewportMultiSelect, movableSelectionMembers } from './stageBuilderSelection';

export type StageBuilderTransformMode = 'select' | 'translate' | 'rotate' | 'scale';
export type StageBuilderCameraView = 'perspective' | 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right' | 'camera';
/** remember saves the current camera before moving; restore puts a remembered camera back instead of the preset. */
export type StageBuilderCameraViewRequest = { view: StageBuilderCameraView; nonce: number; remember?: boolean; restore?: boolean };

export interface StageBuilderSceneProps {
  keyboardEnabled?: boolean;
  lineOperation?: LineOperation;
  onLineOperationChange?: (operation: LineOperation) => void;
  onAppendLinePoint?: (point: [number, number]) => void;
  onObjectPreview?: (object: EditorStageObject | null) => void;
  onLinePreview?: (line: EditorLineObject | null) => void;
  objects: EditorStageObject[];
  groups?: StageBuilderGroup[];
  selectedId: string | null;
  selectedIds?: string[];
  selectedGroupId?: string | null;
  transformMode: StageBuilderTransformMode;
  builderMode?: StageBuilderMode;
  placementObjects?: EditorStageObject[];
  stageDimensions?: [number, number];
  floorColor?: string;
  skybox?: StageBuilderSkyboxSettings;
  gridVisible?: boolean;
  gridSize?: number;
  snapSettings?: StageBuilderSnapSettings;
  transformSpace?: StageBuilderTransformSpace;
  controlScheme?: StageBuilderControlScheme;
  lockMode?: StageBuilderLockMode;
  styleVariant?: StageBuilderStyleVariant;
  validationResults?: StageBuilderValidationResult[];
  focusRequestNonce?: number;
  cameraViewRequest?: StageBuilderCameraViewRequest | null;
  lookThroughCameraId?: string | null;
  sensorHelpersVisible?: boolean;
  collisionWireVisible?: boolean;
  stageAssetBaseUrl?: string | null;
  onSelect: (id: string | null) => void;
  onSelectionChange?: (ids: string[]) => void;
  onObjectChange: (object: EditorStageObject) => void;
  onObjectsChange?: (objects: EditorStageObject[]) => void;
  onPlaceObjects?: (objects: EditorStageObject[]) => void;
  onPlacementValidityChange?: (valid: boolean | null) => void;
  onLockedSelectionAttempt?: () => void;
}

export type StageBuilderSceneHandle = {
  /** Renders the current stage from the default preview camera and returns a small PNG data URL. */
  captureStagePreview: (width?: number, height?: number) => string | null;
  measureLowestPoint: (object: EditorStageObject) => Promise<number>;
};

export type MeshRecord = {
  labelSurfaces?: THREE.Object3D[];
  objectId: string;
  root: THREE.Object3D;
  pickables: THREE.Object3D[];
};

type GroupTransformState = {
  pivotStartInverse: THREE.Matrix4;
  rootStartMatrices: Map<string, THREE.Matrix4>;
  rootStartScales: Map<string, THREE.Vector3>;
  objectSnapshots: Map<string, EditorStageObject>;
};

type FriendlyHandleKind = 'move' | 'rotate' | 'resize';

type FriendlyHandleRecord = {
  root: THREE.Group;
  pickables: THREE.Object3D[];
};

type FriendlyDragState = {
  kind: FriendlyHandleKind;
  startAngle?: number;
  lastAngle?: number;
  accumulatedAngle?: number;
  startRotation?: number;
  startDistance?: number;
  startDimensions?: number[];
};

type AxisLock = 'x' | 'y' | 'z' | null;

export type ObjectVisualOptions = {
  ghost?: boolean;
  ghostValid?: boolean;
  validationSeverity?: 'error' | 'warning' | 'info';
  sensorHelpersVisible?: boolean;
  collisionWireVisible?: boolean;
  /** Pre-resolved model asset URL, so callers that already resolved it avoid a second call. */
  resolvedAssetUrl?: string;
};

type ColorableMaterial = THREE.Material & { color?: THREE.Color; _color?: THREE.Color };
type TransformGuideObject = THREE.Object3D & { tag?: string; material?: THREE.Material | THREE.Material[] };

const transformAxisGuideColors = {
  X: 0xff0000,
  Y: 0x00ff00,
  Z: 0x0000ff,
};

// Named so `applyObjectVisualTransform` can re-anchor the range ring when an audio
// source is moved without rebuilding its TubeGeometry.
const AUDIO_RANGE_RING_NAME = 'audio range ring';
const transformGuideNeutralColor = 0xffffff;

const stageBuilderObjLoader = new OBJLoader();
const stageBuilderStlLoader = new STLLoader();
const stageBuilderGltfLoader = new GLTFLoader();
const stageBuilderObjCache = new Map<string, Promise<THREE.Group>>();
const stageBuilderStlCache = new Map<string, Promise<THREE.BufferGeometry>>();
const stageBuilderGlbCache = new Map<string, Promise<THREE.Group>>();

const tmpPointer = new THREE.Vector2();
const raycaster = new THREE.Raycaster();
const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const floorHit = new THREE.Vector3();
const dragStartHit = new THREE.Vector3();
const dragStartPosition = new THREE.Vector3();
const robotSpawnForward = new THREE.Vector3();

function cloneObjectForTransform(object: EditorStageObject): EditorStageObject {
  return cloneStage(object);
}

function loadStageBuilderOBJ(url: string): Promise<THREE.Group> {
  let pending = stageBuilderObjCache.get(url);
  if (!pending) {
    pending = new Promise<THREE.Group>((resolve, reject) => {
      stageBuilderObjLoader.load(url, resolve, undefined, reject);
    });
    stageBuilderObjCache.set(url, pending);
  }
  return pending.then((group) => {
    const clone = group.clone(true);
    clone.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (mesh.geometry) mesh.geometry = mesh.geometry.clone();
      if (Array.isArray(mesh.material)) mesh.material = mesh.material.map((material) => material.clone());
      else if (mesh.material) mesh.material = mesh.material.clone();
    });
    return clone;
  });
}

function loadStageBuilderSTL(url: string): Promise<THREE.BufferGeometry> {
  let pending = stageBuilderStlCache.get(url);
  if (!pending) {
    pending = new Promise<THREE.BufferGeometry>((resolve, reject) => {
      stageBuilderStlLoader.load(url, resolve, undefined, reject);
    });
    stageBuilderStlCache.set(url, pending);
  }
  return pending.then((geometry) => geometry.clone());
}

function cloneGltfScene(scene: THREE.Group): THREE.Group {
  const clone = scene.clone(true);
  clone.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry) mesh.geometry = mesh.geometry.clone();
    if (Array.isArray(mesh.material)) mesh.material = mesh.material.map((material) => material.clone());
    else if (mesh.material) mesh.material = mesh.material.clone();
  });
  return clone;
}

function loadStageBuilderGLB(url: string): Promise<THREE.Group> {
  let pending = stageBuilderGlbCache.get(url);
  if (!pending) {
    pending = new Promise<THREE.Group>((resolve, reject) => {
      stageBuilderGltfLoader.load(url, (gltf) => resolve(gltf.scene), undefined, reject);
    });
    stageBuilderGlbCache.set(url, pending);
  }
  return pending.then(cloneGltfScene);
}

async function loadStageBuilderModel(object: Extract<EditorStageObject, { kind: 'model' }>, resolveAssetUrl: (url: string) => string = (url) => url, resolvedUrl?: string): Promise<THREE.Object3D> {
  const name = (object.originalFileName || object.filename).toLowerCase();
  const modelUrl = resolvedUrl ?? resolveAssetUrl(object.filename);
  if (object.format === 'stl' || (!object.format && name.endsWith('.stl'))) {
    const geometry = await loadStageBuilderSTL(modelUrl);
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geometry));
    return group;
  }
  if (object.format === 'glb' || (!object.format && name.endsWith('.glb'))) return loadStageBuilderGLB(modelUrl);
  return loadStageBuilderOBJ(modelUrl);
}

function disposeSceneBackgroundTexture(scene: THREE.Scene): void {
  const background = scene.background;
  if (background instanceof THREE.Texture) background.dispose();
}

function applySceneSkybox(sceneHandle: SceneHandle, skyboxInput: StageBuilderSkyboxSettings | undefined, fallbackColor: string): void {
  const skybox = normalizeStageBuilderSkybox(skyboxInput);
  disposeSceneBackgroundTexture(sceneHandle.scene);
  const backgroundColor = skybox.mode === 'color' ? skybox.color || fallbackColor : fallbackColor;
  sceneHandle.scene.background = new THREE.Color(backgroundColor);
  sceneHandle.renderer.setClearColor(new THREE.Color(backgroundColor), 1);
}

// Multi-level floor grid. Each level is a fat-line (LineSegments2) layer drawn at a
// multiple of the base cell size. Lines are unlit (no specular) and depth-tested with
// polygonOffset so they read as part of the floor instead of a floating overlay.
// To add a third tier, append another entry here.
// Color strength (`shade`) is kept similar across levels so every tier reads on
// both light and dark floors; the major/minor hierarchy comes from linewidth +
// opacity, not from making minors lighter.
const GRID_LEVELS = [
  { cellStep: 1, opacity: 0.5, shade: 0.5, linewidth: 1 },   // minor — every cell
  { cellStep: 5, opacity: 0.9, shade: 0.6, linewidth: 2 },  // major — every 5 cells
] as const;

const GRID_Y = 0.002;
const gridOppositeColor = new THREE.Color();

// Lines are tinted toward the opposite end of the luminance range from the floor,
// so light floors get darker lines and dark floors get lighter lines. `shade`
// controls how far; opacity then lets the floor bleed through so lines feel
// "one with" the surface.
function gridLineColor(floor: THREE.Color, lum: number, shade: number): THREE.Color {
  gridOppositeColor.set(lum >= 0.5 ? 0x000000 : 0xffffff);
  return floor.clone().lerp(gridOppositeColor, shade);
}

function buildGridLevel(width: number, depth: number, spacing: number, level: (typeof GRID_LEVELS)[number], floor: THREE.Color, lum: number): LineSegments2 {
  const positions: number[] = [];
  const halfW = width / 2;
  const halfD = depth / 2;
  const eps = 1e-4;
  // Lines parallel to X (stepping along Z).
  for (let z = -halfD; z <= halfD + eps; z += spacing) {
    const zz = Math.min(z, halfD);
    positions.push(-halfW, 0, zz, halfW, 0, zz);
  }
  // Lines parallel to Z (stepping along X).
  for (let x = -halfW; x <= halfW + eps; x += spacing) {
    const xx = Math.min(x, halfW);
    positions.push(xx, 0, -halfD, xx, 0, halfD);
  }
  const geometry = new LineSegmentsGeometry();
  geometry.setPositions(positions);
  const material = new LineMaterial({
    color: gridLineColor(floor, lum, level.shade),
    linewidth: level.linewidth, // pixels (worldUnits: false)
    transparent: true,
    opacity: level.opacity,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const line = new LineSegments2(geometry, material);
  line.position.y = GRID_Y;
  line.renderOrder = 1;
  return line;
}

function color(value: string): THREE.Color {
  try { return new THREE.Color(value || '#ffffff'); } catch { return new THREE.Color('#ffffff'); }
}

function transformAxisGuideColor(axis: string | null | undefined): number | null {
  const normalized = axis?.toUpperCase();
  if (normalized === 'X') return transformAxisGuideColors.X;
  if (normalized === 'Y') return transformAxisGuideColors.Y;
  if (normalized === 'Z') return transformAxisGuideColors.Z;
  return null;
}

function usesActiveAxisGuideColor(name: string): boolean {
  return name === 'START' || name === 'END' || name === 'DELTA' || name === 'AXIS';
}

function transformHelperGuideColor(name: string, activeAxis: string | null | undefined): number | null {
  const axisColor = transformAxisGuideColor(name);
  if (axisColor !== null) return axisColor;
  if (usesActiveAxisGuideColor(name)) return transformAxisGuideColor(activeAxis) ?? transformGuideNeutralColor;
  return null;
}

function setTransformGuideMaterialColor(material: THREE.Material | THREE.Material[] | undefined, colorHex: number): void {
  const materials = Array.isArray(material) ? material : material ? [material] : [];
  for (const item of materials) {
    const colorable = item as ColorableMaterial;
    if (!colorable.color) continue;
    colorable.color.setHex(colorHex);
    if (colorable._color) colorable._color.setHex(colorHex);
    item.needsUpdate = true;
  }
}

function applyTransformGuideColors(transform: TransformControls): void {
  const axis = (transform as { axis?: unknown }).axis;
  const activeAxis = typeof axis === 'string' ? axis : null;
  transform.traverse((child) => {
    const guide = child as TransformGuideObject;
    if (guide.tag !== 'helper') return;
    const guideColor = transformHelperGuideColor(guide.name, activeAxis);
    if (guideColor === null) return;
    setTransformGuideMaterialColor(guide.material, guideColor);
  });
}

function isTransformControlHandleActive(transform: TransformControls | null): boolean {
  if (!transform) return false;
  const state = transform as { axis?: unknown; dragging?: unknown; object?: unknown };
  return !!state.object && (state.dragging === true || typeof state.axis === 'string');
}

function isTransformControlDragging(transform: TransformControls | null): boolean {
  return (transform as { dragging?: unknown } | null)?.dragging === true;
}

function validationTint(severity: 'error' | 'warning' | 'info' | undefined, colors: ReturnType<typeof getEditorColors>): string | undefined {
  if (severity === 'error') return colors.friendlyHandleInvalid;
  if (severity === 'warning') return colors.warning;
  if (severity === 'info') return colors.accentText;
  return undefined;
}

function materialColor(base: string, options: ObjectVisualOptions = {}, colors: ReturnType<typeof getEditorColors>): THREE.Color {
  if (options.ghost) return new THREE.Color(options.ghostValid === false ? colors.friendlyHandleInvalid : colors.friendlyHandleValid);
  return color(validationTint(options.validationSeverity, colors) || base);
}

function standardMaterial(base: string, options: ObjectVisualOptions = {}, opacity = 1, colors: ReturnType<typeof getEditorColors>): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: materialColor(base, options, colors), transparent: options.ghost || opacity < 1, opacity: options.ghost ? 0.42 : opacity });
  const tint = validationTint(options.validationSeverity, colors);
  if (tint && !options.ghost) {
    mat.emissive = new THREE.Color(tint);
    mat.emissiveIntensity = options.validationSeverity === 'error' ? 0.18 : 0.1;
  }
  return mat;
}

function basicMaterial(base: string, options: ObjectVisualOptions = {}, opacity = 1, colors: ReturnType<typeof getEditorColors>): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ color: materialColor(base, options, colors), transparent: options.ghost || opacity < 1, opacity: options.ghost ? 0.42 : opacity });
}

function setObjectUserData(root: THREE.Object3D, id: string): void {
  root.userData.stageObjectId = id;
  root.traverse((child) => {
    child.userData.stageObjectId = id;
  });
}

function normalizeImportedModelRoot(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  root.position.x -= center.x;
  root.position.y -= box.min.y;
  root.position.z -= center.z;
}

function makeImportedModelPickProxy(root: THREE.Object3D, objectId: string): THREE.Mesh | null {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) return null;
  const size = box.getSize(new THREE.Vector3());
  const padding = Math.max(size.x, size.y, size.z) * 0.0001;
  const center = box.getCenter(new THREE.Vector3());
  const proxy = new THREE.Mesh(
    new THREE.BoxGeometry(size.x || padding, size.y || padding, size.z || padding),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
  );
  proxy.position.copy(center);
  proxy.userData.resizeBounds = box;
  proxy.name = 'custom object pick proxy';
  proxy.userData.stageBuilderHelper = true;
  setObjectUserData(proxy, objectId);
  return proxy;
}

function applyImportedModelMaterial(root: THREE.Object3D, object: Extract<EditorStageObject, { kind: 'model' }>, options: ObjectVisualOptions, colors: ReturnType<typeof getEditorColors>): void {
  const preserveGlbMaterials = object.format === 'glb';
  const tint = materialColor(object.color, options, colors);
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (preserveGlbMaterials) {
      const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
      for (const material of materials) {
        material.transparent = !!options.ghost || material.transparent;
        if (options.ghost && 'opacity' in material) material.opacity = 0.42;
        material.needsUpdate = true;
      }
    } else {
      mesh.material = new THREE.MeshStandardMaterial({ color: tint, transparent: !!options.ghost, opacity: options.ghost ? 0.42 : 1 });
    }
    mesh.castShadow = !options.ghost;
  });
}

function collisionWireMaterial(colors: ReturnType<typeof getEditorColors>): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ color: colors.warning, wireframe: true, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false });
}

function addCollisionWireVisual(root: THREE.Object3D, object: EditorStageObject, colors: ReturnType<typeof getEditorColors>): void {
  if ((object.kind === 'cube' || object.kind === 'cylinder' || object.kind === 'sphere' || object.kind === 'wedge') && object.collision === 'none') return;
  let wire: THREE.Mesh | null = null;
  if (object.kind === 'cube') {
    wire = new THREE.Mesh(new THREE.BoxGeometry(object.dimensions[0], object.dimensions[1], object.dimensions[2]), collisionWireMaterial(colors));
  } else if (object.kind === 'cylinder') {
    const radius = (object.dimensions[0] + object.dimensions[1]) / 2;
    wire = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, object.dimensions[2], 24), collisionWireMaterial(colors));
  } else if (object.kind === 'sphere') {
    wire = new THREE.Mesh(new THREE.SphereGeometry(object.dimensions[0] / 2, 24, 16), collisionWireMaterial(colors));
  } else if (object.kind === 'wedge') {
    wire = new THREE.Mesh(makeWedgeGeometry(object.dimensions[0], object.dimensions[1], object.dimensions[2]), collisionWireMaterial(colors));
  }
  if (!wire) return;
  wire.name = 'collision wire';
  wire.userData.stageBuilderHelper = true;
  wire.renderOrder = 30;
  root.add(wire);
}

function makeCollisionEdgesLocal(root: THREE.Object3D, anchor: THREE.Object3D, colors: ReturnType<typeof getEditorColors>): THREE.LineSegments | null {
  anchor.updateMatrixWorld(true);
  root.updateMatrixWorld(true);
  const inverseAnchor = new THREE.Matrix4().copy(anchor.matrixWorld).invert();

  const meshes: THREE.Mesh[] = [];
  root.traverse((child) => {
    const m = child as THREE.Mesh;
    if (m.isMesh && m.geometry?.attributes?.position) meshes.push(m);
  });
  if (!meshes.length) return null;

  const vertices: number[] = [];
  const indices: number[] = [];
  const vertex = new THREE.Vector3();

  for (const mesh of meshes) {
    const positions = mesh.geometry.attributes.position;
    const baseVertex = vertices.length / 3;
    for (let i = 0; i < positions.count; i++) {
      vertex.fromBufferAttribute(positions, i);
      vertex.applyMatrix4(mesh.matrixWorld);
      vertex.applyMatrix4(inverseAnchor);
      vertices.push(vertex.x, vertex.y, vertex.z);
    }
    if (mesh.geometry.index) {
      const src = mesh.geometry.index.array;
      for (let i = 0; i < src.length; i++) indices.push(baseVertex + src[i]);
    } else {
      for (let i = 0; i < positions.count; i++) indices.push(baseVertex + i);
    }
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  merged.setIndex(indices);
  const edgeGeom = new THREE.EdgesGeometry(merged);
  merged.dispose();

  const line = new THREE.LineSegments(
    edgeGeom,
    new THREE.LineBasicMaterial({ color: colors.warning, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false }),
  );
  line.name = 'collision wire';
  line.renderOrder = 30;
  return line;
}

function makeImportedModelRoot(object: Extract<EditorStageObject, { kind: 'model' }>, options: ObjectVisualOptions, colors: ReturnType<typeof getEditorColors>, pickables: THREE.Object3D[], labelSurfaces: THREE.Object3D[], resolveAssetUrl?: (url: string) => string, onVisualReady?: () => void): THREE.Group {
  const group = new THREE.Group();
  applyImportedModelTransform(group, object);

  const placeholder = new THREE.Mesh(
    new THREE.BoxGeometry(0.4, 0.4, 0.4),
    new THREE.MeshStandardMaterial({ color: materialColor(object.color, options, colors), transparent: true, opacity: options.ghost ? 0.28 : 0.42, wireframe: true }),
  );
  group.add(placeholder);
  pickables.push(placeholder);

  // Initial bounding-box wire (shown immediately while model loads).
  let initialWire: THREE.Mesh | null = null;
  if (options.collisionWireVisible && object.collision !== 'none') {
    const dims = object.nativeDimensions || [1, 1, 1];
    initialWire = new THREE.Mesh(new THREE.BoxGeometry(dims[0], dims[1], dims[2]), collisionWireMaterial(colors));
    initialWire.position.y = dims[1] / 2;
    initialWire.name = 'collision wire';
    initialWire.renderOrder = 30;
    group.add(initialWire);
  }

  group.userData.stageBuilderVisualReady = loadStageBuilderModel(object, resolveAssetUrl, options.resolvedAssetUrl).then((loaded) => {
    if (group.userData.stageBuilderDisposed) {
      disposeObject(loaded);
      return;
    }
    group.remove(placeholder);
    placeholder.geometry.dispose();
    (placeholder.material as THREE.Material).dispose();
    pickables.splice(0, pickables.length);
    if (object.normalize) normalizeImportedModelRoot(loaded);
    applyImportedModelMaterial(loaded, object, options, colors);
    if (!options.ghost) setObjectUserData(loaded, object.id);
    const pickProxy = makeImportedModelPickProxy(loaded, object.id);
    if (pickProxy) pickables.push(pickProxy);
    loaded.traverseVisible(child => { if ((child as THREE.Mesh).isMesh) labelSurfaces.push(child); });
    group.add(loaded);
    if (pickProxy) group.add(pickProxy);

    // Replace bounding-box wire with exact mesh-edge wire.
    if (initialWire) {
      group.remove(initialWire);
      initialWire.geometry.dispose();
      (initialWire.material as THREE.Material).dispose();
      initialWire = null;
    }
    if (options.collisionWireVisible && object.collision !== 'none') {
      const edgeWire = makeCollisionEdgesLocal(loaded, group, colors);
      if (edgeWire) group.add(edgeWire);
    }
    onVisualReady?.();
    return true;
  }).catch(() => {
    // Keep the editor placeholder selectable, but never export it as finished artwork.
    return false;
  });

  return group;
}

function applyImportedModelTransform(root: THREE.Object3D, object: Extract<EditorStageObject, { kind: 'model' }>): void {
  root.position.set(...object.position);
  root.scale.setScalar(object.scale);
  if (object.orientation) root.rotation.set(...object.orientation);
  else root.rotation.set(0, object.rotationY, 0);
}

/**
 * Re-applies an object's transform to a reused root. Must mirror exactly how
 * `makeObjectRoot` positions each kind at construction time; the matching visual
 * key excludes these fields. Line and text visuals bake their transform into
 * geometry/textures and are never reused, so they are intentionally absent.
 */
function applyObjectVisualTransform(root: THREE.Object3D, object: EditorStageObject): void {
  // A friendly resize previews by scaling the live root; clear that unless the model
  // branch below sets the object's own scale.
  if (object.kind !== 'model') root.scale.setScalar(1);
  switch (object.kind) {
    case 'base':
      root.position.set(object.position[0], 0.006, object.position[2]);
      return;
    case 'camera':
      root.position.set(...object.position);
      root.rotation.order = 'YXZ';
      root.rotation.set(-object.pitch, object.rotationY, 0);
      return;
    case 'light':
      root.position.set(...object.position);
      root.rotation.y = object.rotationY;
      return;
    case 'audio': {
      root.position.set(...object.position);
      const ring = root.getObjectByName(AUDIO_RANGE_RING_NAME);
      if (ring) ring.position.y = -object.position[1] + 0.04;
      return;
    }
    case 'model':
      applyImportedModelTransform(root, object);
      return;
    case 'fossbot':
      root.position.set(...object.position);
      root.rotation.y = object.rotationY;
      return;
    case 'cylinder':
    case 'sphere':
      root.position.set(...object.position);
      return;
    case 'cube':
    case 'wedge':
    case 'arrow':
      root.position.set(...object.position);
      if (object.orientation) root.rotation.set(...object.orientation);
      else root.rotation.set(0, object.rotationY, 0);
      return;
    case 'text':
      root.rotation.set(...freeLabelOrientation(object));
      root.position.set(...object.position);
      return;
    default:
      return;
  }
}

function yawFromObject(root: THREE.Object3D, fallback = 0): number {
  robotSpawnForward.set(0, 0, -1).applyQuaternion(root.quaternion);
  if (Math.hypot(robotSpawnForward.x, robotSpawnForward.z) < 0.0001) return fallback;
  return Math.atan2(-robotSpawnForward.x, -robotSpawnForward.z);
}

function constrainRobotSpawnTransform(root: THREE.Object3D, fallbackYaw = 0): void {
  root.rotation.set(0, yawFromObject(root, fallbackYaw), 0);
  root.scale.set(1, 1, 1);
}

function textStyleValue<T>(style: StageTextStyle | undefined, key: keyof StageTextStyle, fallback: T): T {
  const value = style?.[key];
  return value === undefined ? fallback : value as T;
}

const LABEL_CANVAS_SIZE = [512, 160] as const;
const LABEL_HEIGHT_RATIO = LABEL_CANVAS_SIZE[1] / LABEL_CANVAS_SIZE[0];

function labelTextSize(object: Extract<EditorStageObject, { kind: 'text' }>): [number, number] {
  return [Math.max(0.05, object.scale), Math.max(0.03, object.scale * LABEL_HEIGHT_RATIO)];
}

function labelDecorSize(object: Extract<EditorStageObject, { kind: 'text' }>): [number, number] {
  const size = object.style?.backgroundSize;
  return [Math.max(0.05, size?.[0] ?? object.scale), Math.max(0.03, size?.[1] ?? object.scale * LABEL_HEIGHT_RATIO)];
}

function labelSize(object: Extract<EditorStageObject, { kind: 'text' }>): [number, number] {
  const textSize = labelTextSize(object);
  const hasDecor = textStyleValue(object.style, 'backgroundVisible', true) || textStyleValue(object.style, 'borderVisible', true);
  if (!hasDecor) return textSize;
  const decorSize = labelDecorSize(object);
  return [Math.max(textSize[0], decorSize[0]), Math.max(textSize[1], decorSize[1])];
}

function makeTextCanvas(text: string, colorValue: string, style: StageTextStyle | undefined, planeSize: [number, number], textSize: [number, number], decorSize: [number, number]): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = LABEL_CANVAS_SIZE[0];
  canvas.height = LABEL_CANVAS_SIZE[1];
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const backgroundVisible = textStyleValue(style, 'backgroundVisible', true);
  const borderVisible = textStyleValue(style, 'borderVisible', true);
  const borderWidth = borderVisible ? Math.max(0, textStyleValue(style, 'borderWidth', 8)) : 0;
  const background = color(textStyleValue(style, 'backgroundColor', '#ffffff'));
  const opacity = backgroundVisible ? Math.min(1, Math.max(0, textStyleValue(style, 'backgroundOpacity', 0.9))) : 0;
  const decorWidth = Math.min(canvas.width, canvas.width * decorSize[0] / Math.max(0.001, planeSize[0]));
  const decorHeight = Math.min(canvas.height, canvas.height * decorSize[1] / Math.max(0.001, planeSize[1]));
  const decorX = (canvas.width - decorWidth) / 2;
  const decorY = (canvas.height - decorHeight) / 2;
  const inset = Math.max(0, Math.min(borderWidth / 2, decorWidth / 2, decorHeight / 2));
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (backgroundVisible) {
    ctx.fillStyle = `rgba(${Math.round(background.r * 255)},${Math.round(background.g * 255)},${Math.round(background.b * 255)},${opacity})`;
    ctx.fillRect(decorX, decorY, decorWidth, decorHeight);
  }
  if (borderWidth > 0) {
    ctx.strokeStyle = color(textStyleValue(style, 'borderColor', '#0f172a')).getStyle();
    ctx.lineWidth = borderWidth;
    ctx.strokeRect(decorX + inset, decorY + inset, Math.max(0, decorWidth - inset * 2), Math.max(0, decorHeight - inset * 2));
  }
  ctx.fillStyle = color(colorValue).getStyle();
  const baseFontSize = Math.max(8, textStyleValue(style, 'fontSize', 56));
  const canvasFontSize = Math.max(1, baseFontSize * textSize[1] / Math.max(0.001, planeSize[1]));
  ctx.font = `700 ${canvasFontSize}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text || 'Label', canvas.width / 2, canvas.height / 2);
  return canvas;
}

function labelPlaneMaterial(texture: THREE.CanvasTexture, options: ObjectVisualOptions): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: options.ghost ? 0.45 : 1, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
}

function makeLabelPlane(object: Extract<EditorStageObject, { kind: 'text' }>, options: ObjectVisualOptions): THREE.Mesh {
  const textSize = labelTextSize(object);
  const decorSize = labelDecorSize(object);
  const size = labelSize(object);
  const texture = new THREE.CanvasTexture(makeTextCanvas(object.text, object.color, object.style, size, textSize, decorSize));
  const [width, height] = size;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), labelPlaneMaterial(texture, options));
  mesh.userData.isStageLabel = true;
  mesh.renderOrder = 4;
  return mesh;
}

function applyAttachedLabelTransformFromRoot(mesh: THREE.Object3D, attachment: StageLabelAttachment, parent: EditorStageObject, parentRoot: THREE.Object3D): void {
  if (parent.kind === 'base') {
    applyAttachedLabelTransform(mesh, attachment, parent);
    mesh.position.x = parentRoot.position.x + attachment.offset[0];
    mesh.position.z = parentRoot.position.z - attachment.offset[1];
    return;
  }
  if (parent.kind === 'model' && attachment.surface) {
    applyAttachedLabelTransform(mesh, attachment, { ...parent, position: parentRoot.position.toArray() as Vec3,
      orientation: [parentRoot.rotation.x, parentRoot.rotation.y, parentRoot.rotation.z], scale: parentRoot.scale.x });
    return;
  }
  parentRoot.updateMatrixWorld(true);
  applyLabelLocalTransform(mesh, attachment, parentLabelFrame(parent, attachment));
  mesh.position.applyMatrix4(parentRoot.matrixWorld);
  const parentQ = new THREE.Quaternion();
  parentRoot.getWorldQuaternion(parentQ);
  mesh.quaternion.premultiply(parentQ);
}

function makeAttachedLabelRoot(object: Extract<EditorStageObject, { kind: 'text' }>, parent: EditorStageObject, options: ObjectVisualOptions): { root: THREE.Mesh; pickables: THREE.Object3D[] } {
  const mesh = makeLabelPlane(object, options);
  applyAttachedLabelTransform(mesh, object.attachment!, parent);
  return { root: mesh, pickables: [mesh] };
}

function makeAudioWave(radius: number, colorValue: THREE.Color, options: ObjectVisualOptions): THREE.Line {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 20; i++) {
    const t = -0.75 + (1.5 * i / 20);
    points.push(new THREE.Vector3(Math.sin(t) * radius, Math.cos(t) * radius * 0.85, -0.09 - radius * 0.18));
  }
  return new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({ color: colorValue, transparent: true, opacity: options.ghost ? 0.42 : 0.84 }),
  );
}

function makeAudioRangeRing(range: number, colorValue: THREE.Color, options: ObjectVisualOptions): THREE.Mesh {
  const points: THREE.Vector3[] = [];
  const radius = Math.max(0.1, range);
  for (let i = 0; i < 96; i++) {
    const angle = (Math.PI * 2 * i) / 96;
    points.push(new THREE.Vector3(Math.cos(angle) * radius, 0, Math.sin(angle) * radius));
  }
  return new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points, true), 96, 0.025, 6, true),
    new THREE.MeshBasicMaterial({ color: colorValue, transparent: true, opacity: options.ghost ? 0.45 : 0.9, depthWrite: false }),
  );
}

function robotSpawnAccent(options: ObjectVisualOptions, colors: ReturnType<typeof getEditorColors>): string {
  if (options.ghostValid === false) return colors.friendlyHandleInvalid;
  return validationTint(options.validationSeverity, colors) || '#bcbcbc';
}

function robotSpawnOpacity(options: ObjectVisualOptions, opacity: number): number {
  if (!options.ghost) return opacity;
  return Math.min(opacity, Math.max(0.16, opacity * 0.74));
}

type RobotSpawnMaterialRole = 'accent' | 'glow' | 'rim';

function tagRobotSpawnMaterial<T extends THREE.Material>(material: T, role: RobotSpawnMaterialRole): T {
  material.userData.robotSpawnRole = role;
  material.userData.robotSpawnBaseOpacity = material.opacity;
  return material;
}

function robotSpawnBasicMaterial(colorValue: string, opacity: number, role: RobotSpawnMaterialRole, side: THREE.Side = THREE.FrontSide): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({ color: color(colorValue), transparent: true, opacity, depthWrite: false, side, toneMapped: false });
  return tagRobotSpawnMaterial(mat, role);
}

function sensorHelperColor(kind: string, colors: ReturnType<typeof getEditorColors>): string {
  if (kind === 'ultrasonic') return colors.sensorUltrasonic;
  if (kind === 'ir-proximity') return colors.sensorIrProximity;
  if (kind === 'ir-floor') return colors.sensorIrFloor;
  if (kind === 'ldr') return colors.sensorLdr;
  return colors.sensorOther;
}

function sensorHelperLength(entry: (typeof SENSOR_LAYOUT)[number]): number {
  if (entry.kind === 'microphone') return 0;
  if (entry.kind === 'ultrasonic') return Math.min(1.4, entry.maxRange);
  if (entry.kind === 'ir-floor') return 0.12;
  if (entry.kind === 'ldr') return 0.22;
  return entry.maxRange;
}

function makeSensorHelpersVisual(colors: ReturnType<typeof getEditorColors>): THREE.Group {
  const group = new THREE.Group();
  group.name = 'sensor_helpers';
  group.renderOrder = 20;

  for (const entry of SENSOR_LAYOUT) {
    const accent = sensorHelperColor(entry.kind, colors);
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(entry.kind === 'microphone' ? 0.016 : 0.01, 10, 8),
      new THREE.MeshBasicMaterial({ color: color(accent), transparent: true, opacity: 0.9, depthWrite: false }),
    );
    marker.position.set(entry.localPos[0], entry.localPos[1], entry.localPos[2]);
    marker.renderOrder = 21;
    group.add(marker);

    // Microphone is omnidirectional — show a small ring instead of a ray.
    if (entry.kind === 'microphone') {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.022, 0.002, 8, 32),
        new THREE.MeshBasicMaterial({ color: color(accent), transparent: true, opacity: 0.8, depthWrite: false }),
      );
      ring.position.copy(marker.position);
      ring.rotation.x = Math.PI / 2;
      ring.renderOrder = 21;
      group.add(ring);
      continue;
    }

    if (!('localDir' in entry)) continue;
    const dir = new THREE.Vector3(entry.localDir[0], entry.localDir[1], entry.localDir[2]);
    if (dir.lengthSq() < 1e-8) continue;
    dir.normalize();
    const length = sensorHelperLength(entry);
    const end = marker.position.clone().add(dir.clone().multiplyScalar(length));
    const ray = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([marker.position.clone(), end]),
      new THREE.LineBasicMaterial({ color: color(accent), transparent: true, opacity: 0.72, depthWrite: false }),
    );
    ray.renderOrder = 21;
    group.add(ray);

    if (entry.kind === 'ultrasonic') {
      const half = entry.halfAngleDeg * Math.PI / 180;
      const right = new THREE.Vector3(1, 0, 0);
      const edges = [half, -half].map((angle) => dir.clone().applyAxisAngle(right, angle).normalize());
      for (const edge of edges) {
        const edgeEnd = marker.position.clone().add(edge.multiplyScalar(length));
        const edgeLine = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([marker.position.clone(), edgeEnd]),
          new THREE.LineBasicMaterial({ color: color(accent), transparent: true, opacity: 0.32, depthWrite: false }),
        );
        edgeLine.renderOrder = 20;
        group.add(edgeLine);
      }
    }
  }

  return group;
}

function applyRobotSpawnTint(root: THREE.Object3D, accentValue: string, colors: ReturnType<typeof getEditorColors>): void {
  const accent = color(accentValue);
  const rim = accentValue === colors.friendlyHandleInvalid || accentValue === colors.warning ? accent : color('#ffffff');
  for (const child of root.children) {
    const mat = (child as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
    const role = mat?.userData?.robotSpawnRole;
    if (mat && role) mat.color.copy(role === 'rim' ? rim : accent);
  }
}

function applyRobotSpawnSelectionState(root: THREE.Object3D, active: boolean): void {
  if (root.userData.stageBuilderVisualKind !== 'robotSpawn') return;
  if (!active) {
    if (!root.userData.spawnSelectionActive) return;
    root.userData.spawnSelectionActive = false;
    root.traverse((child) => {
      const role = child.userData.robotSpawnAnimationRole as string | undefined;
      if (!role) return;
      if (role === 'pulseRing') child.scale.set(1, 1, 1);
      const material = (child as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      const materials = Array.isArray(material) ? material : material ? [material] : [];
      for (const mat of materials) {
        const base = mat.userData.robotSpawnBaseOpacity;
        if (typeof base !== 'number') continue;
        mat.opacity = base;
        mat.needsUpdate = true;
      }
    });
    return;
  }
  if (root.userData.spawnSelectionActive) return;
  root.userData.spawnSelectionActive = true;
  root.traverse((child) => {
    const role = child.userData.robotSpawnAnimationRole as string | undefined;
    if (!role) return;
    if (role === 'pulseRing') {
      const scale = 1.025;
      child.scale.set(scale, scale, scale);
    }
    const material = (child as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    const materials = Array.isArray(material) ? material : material ? [material] : [];
    const opacityLift = role === 'directionArrow' ? 0.08 : role === 'spawnField' ? 0.025 : 0.04;
    for (const mat of materials) {
      const base = mat.userData.robotSpawnBaseOpacity;
      if (typeof base !== 'number') continue;
      mat.opacity = Math.min(0.92, base + opacityLift * 0.5);
      mat.needsUpdate = true;
    }
  });
}

let robotSpawnModelTemplatePromise: Promise<THREE.Group> | null = null;

function loadRobotSpawnModelTemplate(): Promise<THREE.Group> {
  if (!robotSpawnModelTemplatePromise) {
    robotSpawnModelTemplatePromise = loadRobotV2(undefined, '/simulator/models/robots/v2').then((robot) => {
      robot.aiCameraTop.removeFromParent();
      robot.root.getObjectByName('v2_internal_board')?.removeFromParent();
      robot.root.getObjectByName('v2_pen_holder')?.removeFromParent();

      // Keep the top plate's size and position, with a smooth face in place of the stud grid.
      const top = robot.legoTop;
      const bounds = new THREE.Box3().setFromBufferAttribute(top.geometry.getAttribute('position') as THREE.BufferAttribute);
      const size = bounds.getSize(new THREE.Vector3());
      const centre = bounds.getCenter(new THREE.Vector3());
      top.geometry.dispose();
      top.geometry = new THREE.CylinderGeometry(size.x / 2, size.x / 2, size.z, 48)
        .rotateX(Math.PI / 2).translate(centre.x, centre.y, centre.z);
      return robot.root;
    }).catch((error) => {
      robotSpawnModelTemplatePromise = null;
      throw error;
    });
  }
  return robotSpawnModelTemplatePromise;
}

function attachRobotSpawnModel(host: THREE.Group, pickables: THREE.Object3D[], opacity: number, onVisualReady?: () => void): void {
  host.userData.stageBuilderVisualReady = loadRobotSpawnModelTemplate().then((template) => {
    if (host.userData.stageBuilderDisposed) return false;
    const model = template.clone(true);
    const translucent = (source: THREE.Material) => {
      const mat = source.clone() as THREE.MeshStandardMaterial | THREE.MeshPhongMaterial;
      const { r, g, b } = mat.color;
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      mat.color.setScalar(THREE.MathUtils.lerp(0.16, 1, luminance));
      mat.transparent = true;
      mat.opacity = opacity;
      mat.depthWrite = false;
      return mat;
    };
    model.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry = mesh.geometry.clone();
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(translucent) : translucent(mesh.material);
      mesh.castShadow = mesh.receiveShadow = false;
      mesh.renderOrder = 7;
      pickables.push(mesh);
    });
    if (host.userData.stageObjectId) setObjectUserData(model, host.userData.stageObjectId);

    // Draw the nearest shell depth first so transparency reveals the stage through a single surface.
    const depth = model.clone(true);
    const depthMaterial = new THREE.MeshBasicMaterial({ transparent: true, colorWrite: false, depthWrite: true });
    depth.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.material = depthMaterial;
      mesh.renderOrder = 6;
    });
    host.add(depth, model);
    onVisualReady?.();
    return true;
  }).catch((error) => {
    console.warn('[stage-builder] failed to load Fossbot spawn model', error);
    return false;
  });
}

function makeRobotSpawnChevronGeometry(): THREE.ShapeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.5);
  shape.lineTo(-0.1, 0.31);
  shape.lineTo(-0.042, 0.31);
  shape.lineTo(0, 0.39);
  shape.lineTo(0.042, 0.31);
  shape.lineTo(0.1, 0.31);
  shape.lineTo(0, 0.5);
  return new THREE.ShapeGeometry(shape);
}

function makeRobotSpawnVisual(object: Extract<EditorStageObject, { kind: 'fossbot' }>, options: ObjectVisualOptions, colors: ReturnType<typeof getEditorColors>, onVisualReady?: () => void): { root: THREE.Group; pickables: THREE.Object3D[] } {
  const group = new THREE.Group();
  const accent = robotSpawnAccent(options, colors);
  group.userData.stageBuilderVisualKind = 'robotSpawn';

  const field = new THREE.Mesh(
    new THREE.CircleGeometry(0.42, 48),
    robotSpawnBasicMaterial(accent, robotSpawnOpacity(options, 0.045), 'glow', THREE.DoubleSide),
  );
  field.rotation.x = -Math.PI / 2;
  field.position.y = 0.008;
  field.renderOrder = 1;
  field.userData.robotSpawnAnimationRole = 'spawnField';

  const halo = new THREE.Mesh(
    new THREE.TorusGeometry(0.24, 0.007, 8, 80),
    robotSpawnBasicMaterial(accent, robotSpawnOpacity(options, 0.72), 'accent'),
  );
  halo.rotation.x = Math.PI / 2;
  halo.position.y = 0.022;
  halo.renderOrder = 3;
  halo.userData.robotSpawnAnimationRole = 'pulseRing';

  const outerHalo = new THREE.Mesh(
    new THREE.TorusGeometry(0.265, 0.004, 8, 96),
    robotSpawnBasicMaterial('#ffffff', robotSpawnOpacity(options, 0.86), 'rim'),
  );
  outerHalo.rotation.x = Math.PI / 2;
  outerHalo.position.y = 0.024;
  outerHalo.renderOrder = 4;
  outerHalo.userData.robotSpawnAnimationRole = 'pulseRing';

  const directionArrow = new THREE.Mesh(
    makeRobotSpawnChevronGeometry(),
    robotSpawnBasicMaterial('#ffffff', robotSpawnOpacity(options, 0.84), 'rim', THREE.DoubleSide),
  );
  directionArrow.rotation.x = -Math.PI / 2;
  directionArrow.position.y = 0.026;
  directionArrow.renderOrder = 5;
  directionArrow.userData.robotSpawnAnimationRole = 'directionArrow';

  const pickables: THREE.Object3D[] = [field, halo, outerHalo, directionArrow];
  group.add(...pickables);
  if (options.sensorHelpersVisible) group.add(makeSensorHelpersVisual(colors));
  attachRobotSpawnModel(group, pickables, robotSpawnOpacity(options, 0.56), onVisualReady);
  group.position.set(...object.position);
  group.rotation.y = object.rotationY;
  applyRobotSpawnTint(group, accent, colors);
  return { root: group, pickables };
}

export function makeObjectRoot(object: EditorStageObject, options: ObjectVisualOptions = {}, context: { objects?: EditorStageObject[]; colors?: ReturnType<typeof getEditorColors>; resolveAssetUrl?: (url: string) => string; onVisualReady?: () => void } = {}): MeshRecord {
  const colors = context.colors ?? getEditorColors('studio');
  let pickables: THREE.Object3D[] = [];
  let labelSurfaces: THREE.Object3D[] | undefined;
  let root: THREE.Object3D;

  if (object.kind === 'cube') {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...object.dimensions), standardMaterial(object.color, options, 1, colors));
    mesh.castShadow = true;
    if (Number.isInteger(object.floorMaterialCode)) {
      const group = new THREE.Group();
      group.add(mesh);
      for (const detail of surfaceDetails({ position: [0, 0, 0], dimensions: object.dimensions, floorMaterialCode: object.floorMaterialCode })) {
        const dimensions = detail.dimensions as number[];
        const detailMesh = detail.type === 'sphere'
          ? new THREE.Mesh(new THREE.SphereGeometry(dimensions[0] / 2, 12, 8), standardMaterial(String((detail.material as { color?: string })?.color || '#888888'), options, 1, colors))
          : new THREE.Mesh(new THREE.BoxGeometry(dimensions[0], dimensions[1], dimensions[2]), standardMaterial(String((detail.material as { color?: string })?.color || '#888888'), options, 1, colors));
        detailMesh.position.fromArray(detail.position as number[]);
        group.add(detailMesh);
      }
      group.position.set(...object.position);
      if (object.orientation) group.rotation.set(...object.orientation);
      else group.rotation.y = object.rotationY;
      root = group;
    } else {
      mesh.position.set(...object.position);
      if (object.orientation) mesh.rotation.set(...object.orientation);
      else mesh.rotation.y = object.rotationY;
      root = mesh;
    }
    pickables.push(mesh);
  } else if (object.kind === 'cylinder') {
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(object.dimensions[0], object.dimensions[1], object.dimensions[2], object.dimensions[3] || 16),
      standardMaterial(object.color, options, 1, colors),
    );
    mesh.position.set(...object.position);
    mesh.castShadow = true;
    root = mesh;
    pickables.push(mesh);
  } else if (object.kind === 'sphere') {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(object.dimensions[0] / 2, 32, 20),
      standardMaterial(object.color, options, 1, colors),
    );
    mesh.position.set(...object.position);
    mesh.castShadow = true;
    root = mesh;
    pickables.push(mesh);
  } else if (object.kind === 'wedge') {
    const mesh = new THREE.Mesh(
      makeWedgeGeometry(object.dimensions[0], object.dimensions[1], object.dimensions[2]),
      standardMaterial(object.color, options, 1, colors),
    );
    mesh.position.set(...object.position);
    if (object.orientation) mesh.rotation.set(object.orientation[0], object.orientation[1], object.orientation[2]);
    else mesh.rotation.y = object.rotationY;
    mesh.castShadow = true;
    root = mesh;
    pickables.push(mesh);
  } else if (object.kind === 'arrow') {
    const mesh = new THREE.Mesh(
      makeArrowGeometry(object.dimensions[0], object.dimensions[1], object.dimensions[2]),
      new THREE.MeshStandardMaterial({
        color: materialColor(object.color, options, colors),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: options.ghost ? 0.42 : 0.92,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    mesh.position.set(...object.position);
    if (object.orientation) mesh.rotation.set(object.orientation[0], object.orientation[1], object.orientation[2]);
    else mesh.rotation.y = object.rotationY;
    mesh.renderOrder = 5;
    root = mesh;
    pickables.push(mesh);
  } else if (object.kind === 'base') {
    const softOpacity = object.texture ? 1 : ['target', 'checkpoint', 'dangerZone', 'sensorZone'].includes(object.semanticKind || '') ? 0.62 : 0.9;
    const material = new THREE.MeshStandardMaterial({
      color: materialColor(object.color, options, colors),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: options.ghost ? 0.42 : softOpacity,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    if (object.texture && !options.ghost) {
      applyTileImage(material, options.resolvedAssetUrl ?? context.resolveAssetUrl?.(object.texture) ?? object.texture, object.dimensions, object.tile, context.onVisualReady);
      const tint = validationTint(options.validationSeverity, colors);
      if (tint) material.color.set(tint);
    }
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(object.dimensions[0], object.dimensions[1]), material);
    // After the see-through editor floor, before other floor markers so they stay on top of images.
    mesh.renderOrder = object.texture ? 1 : 2;
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(object.position[0], 0.006, object.position[2]);
    root = mesh;
    pickables.push(mesh);
  } else if (object.kind === 'line') {
    const group = new THREE.Group();
    group.name = object.name;
    const evaluation = evaluateLineGeometry(object);
    if (evaluation.runnable) {
      const line = buildLineVisual({ ...object, type: 'line' }, evaluation).object;
      group.add(line);
      line.traverse(child => {
        if (!(child as THREE.Mesh).isMesh) return;
        // The editor floor is transparent, so draw its line surface in the same pass.
        const material = (child as THREE.Mesh).material as THREE.Material;
        material.transparent = true;
        material.opacity = options.ghost ? 0.42 : 1;
        pickables.push(child);
      });
    }
    group.userData.stageBuilderLine = true;
    group.userData.lastLinePoint = object.points.length - 1;
    for (const [index, point] of object.points.entries()) {
      if (!point.every(Number.isFinite)) continue;
      const marker = createLinePointHandle(index, colors);
      marker.position.set(point[0], (object.y ?? 0.001) + 0.006, point[1]);
      group.add(marker);
    }
    root = group;
  } else if (object.kind === 'model') {
    labelSurfaces = [];
    root = makeImportedModelRoot(object, options, colors, pickables, labelSurfaces, context.resolveAssetUrl, context.onVisualReady);
  } else if (object.kind === 'text') {
    const parent = object.attachment?.parentId ? context.objects?.find((item) => item.id === object.attachment?.parentId) : null;
    if (object.attachment && parent) {
      const label = makeAttachedLabelRoot(object, parent, options);
      root = label.root;
      pickables = label.pickables;
    } else {
      const mesh = makeLabelPlane(object, options);
      applyObjectVisualTransform(mesh, object);
      root = mesh;
      pickables.push(mesh);
    }
  } else if (object.kind === 'light') {
    const group = new THREE.Group();
    const realColor = color(object.color);
    const iconColor = materialColor(object.color, options, colors);
    const intensity = Math.max(0, object.intensity);
    let light: THREE.Light;
    if (object.subtype === 'ambient') {
      light = new THREE.AmbientLight(realColor, intensity);
    } else if (object.subtype === 'directional') {
      const dir = new THREE.DirectionalLight(realColor, intensity);
      dir.target.position.set(0, 0, -1);
      group.add(dir.target);
      light = dir;
    } else if (object.subtype === 'spot') {
      const spot = new THREE.SpotLight(
        realColor,
        intensity,
        Math.max(0, object.range),
        Math.min(Math.PI / 2, Math.max(0, object.angle)),
        Math.min(1, Math.max(0, object.penumbra)),
      );
      spot.target.position.set(0, 0, -1);
      group.add(spot.target);
      light = spot;
    } else {
      light = new THREE.PointLight(realColor, intensity, Math.max(0, object.range));
    }
    if (!options.ghost) group.add(light);

    const icon = new THREE.Mesh(
      new THREE.SphereGeometry(0.08, 20, 14),
      new THREE.MeshStandardMaterial({
        color: iconColor,
        emissive: iconColor,
        emissiveIntensity: options.ghost ? 0.4 : 1.1,
        transparent: !!options.ghost,
        opacity: options.ghost ? 0.5 : 1,
        depthWrite: !options.ghost,
      }),
    );
    group.add(icon);
    pickables.push(icon);

    if (object.subtype === 'directional' || object.subtype === 'spot') {
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(0.05, 0.16, 16),
        new THREE.MeshBasicMaterial({ color: iconColor, transparent: true, opacity: options.ghost ? 0.5 : 0.9, depthWrite: false }),
      );
      cone.rotation.x = -Math.PI / 2;
      cone.position.set(0, 0, -0.14);
      group.add(cone);
      pickables.push(cone);
    }

    root = group;
    group.position.set(...object.position);
    group.rotation.y = object.rotationY;
  } else if (object.kind === 'camera') {
    const group = new THREE.Group();
    const cameraIconColor = colors.sensorUltrasonic;
    const iconColor = materialColor(cameraIconColor, options, colors);
    const bodyMat = standardMaterial(cameraIconColor, options, 1, colors);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.09), bodyMat);
    group.add(body);
    pickables.push(body);
    const lens = new THREE.Mesh(
      new THREE.CylinderGeometry(0.045, 0.045, 0.05, 20),
      new THREE.MeshStandardMaterial({ color: iconColor, emissive: iconColor, emissiveIntensity: options.ghost ? 0.3 : 0.5, transparent: !!options.ghost, opacity: options.ghost ? 0.5 : 1 }),
    );
    lens.rotation.x = Math.PI / 2;
    lens.position.set(0, 0, -0.07);
    group.add(lens);
    pickables.push(lens);
    const halfAngle = Math.min(Math.PI / 2 - 0.05, Math.max(0.05, (object.fov * Math.PI / 180) / 2));
    const frustum = new THREE.Mesh(
      new THREE.ConeGeometry(Math.tan(halfAngle) * 0.3, 0.3, 24, 1, true),
      new THREE.MeshBasicMaterial({ color: iconColor, transparent: true, opacity: options.ghost ? 0.18 : 0.28, depthWrite: false, side: THREE.DoubleSide }),
    );
    frustum.rotation.x = -Math.PI / 2;
    frustum.position.set(0, 0, -0.25);
    group.add(frustum);
    root = group;
    group.position.set(...object.position);
    group.rotation.order = 'YXZ';
    group.rotation.set(-object.pitch, object.rotationY, 0);
  } else if (object.kind === 'audio') {
    const group = new THREE.Group();
    const audioColor = colors.sensorOther;
    const iconColor = materialColor(audioColor, options, colors);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.13, 0.09), standardMaterial(audioColor, options, 1, colors));
    body.position.set(-0.035, 0, 0);
    group.add(body);
    pickables.push(body);

    const horn = new THREE.Mesh(
      new THREE.ConeGeometry(0.07, 0.12, 18),
      new THREE.MeshStandardMaterial({ color: iconColor, emissive: iconColor, emissiveIntensity: options.ghost ? 0.24 : 0.42, transparent: !!options.ghost, opacity: options.ghost ? 0.5 : 1 }),
    );
    horn.rotation.x = -Math.PI / 2;
    horn.position.set(0.04, 0, -0.035);
    group.add(horn);
    pickables.push(horn);

    const waveNear = makeAudioWave(0.11, iconColor, options);
    const waveFar = makeAudioWave(0.18, iconColor, options);
    group.add(waveNear, waveFar);

    if (object.spatial) {
      const ring = makeAudioRangeRing(object.range, iconColor, options);
      ring.name = AUDIO_RANGE_RING_NAME;
      ring.position.y = -object.position[1] + 0.04;
      ring.renderOrder = 6;
      group.add(ring);
    }

    root = group;
    group.position.set(...object.position);
  } else {
    const spawn = makeRobotSpawnVisual(object, options, colors, context.onVisualReady);
    root = spawn.root;
    pickables = spawn.pickables;
  }

  if (options.collisionWireVisible) addCollisionWireVisual(root, object, colors);
  root.name = object.name;
  if (!options.ghost) setObjectUserData(root, object.id);
  return { objectId: object.id, root, pickables, labelSurfaces };
}

export function disposeObject(root: THREE.Object3D): void {
  root.userData.stageBuilderDisposed = true;
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((item) => item.dispose());
    else material?.dispose();
  });
}

function canTransform(object: EditorStageObject | undefined): boolean {
  return !!object && !object.locked && object.kind !== 'line';
}

function physicalScale(value: number): number {
  return Math.max(0.01, Math.abs(value));
}

function scaleRatio(value: number, baseline?: number): number {
  return physicalScale(value) / (baseline === undefined ? 1 : physicalScale(baseline));
}

function objectFromRootTransform(object: EditorStageObject, root: THREE.Object3D, snap: StageBuilderSnapSettings, baselineScale?: THREE.Vector3): EditorStageObject | null {
  if (object.kind === 'line') return null;
  const scaleX = scaleRatio(root.scale.x, baselineScale?.x);
  const scaleY = scaleRatio(root.scale.y, baselineScale?.y);
  const scaleZ = scaleRatio(root.scale.z, baselineScale?.z);

  if (object.kind === 'base') {
    return {
      ...object,
      position: snapPosition([root.position.x, 0, root.position.z], snap),
      dimensions: snapDimensions([object.dimensions[0] * scaleX, object.dimensions[1] * scaleY], snap) as [number, number],
    };
  }
  if (object.kind === 'cube') {
    const orientation: Vec3 = [snapAngle(root.rotation.x, snap), snapAngle(root.rotation.y, snap), snapAngle(root.rotation.z, snap)];
    const hasFullOrientation = object.semanticKind === 'ramp' || object.orientation || Math.abs(orientation[0]) > 0.001 || Math.abs(orientation[2]) > 0.001;
    return {
      ...object,
      position: snapPosition([root.position.x, root.position.y, root.position.z], snap),
      rotationY: orientation[1],
      orientation: hasFullOrientation ? orientation : undefined,
      rampAngle: object.semanticKind === 'ramp' ? orientation[0] : object.rampAngle,
      dimensions: snapDimensions([object.dimensions[0] * scaleX, object.dimensions[1] * scaleY, object.dimensions[2] * scaleZ], snap) as [number, number, number],
    };
  }
  if (object.kind === 'cylinder') {
    const radialScale = Math.max(scaleX, scaleZ);
    return {
      ...object,
      position: snapPosition([root.position.x, root.position.y, root.position.z], snap),
      dimensions: snapDimensions([object.dimensions[0] * radialScale, object.dimensions[1] * radialScale, object.dimensions[2] * scaleY, object.dimensions[3]], snap) as [number, number, number, number],
    };
  }
  if (object.kind === 'sphere') {
    const radialScale = Math.max(scaleX, scaleY, scaleZ);
    return {
      ...object,
      position: snapPosition([root.position.x, root.position.y, root.position.z], snap),
      dimensions: snapDimensions([object.dimensions[0] * radialScale], snap) as [number],
    };
  }
  if (object.kind === 'wedge') {
    const orientation: Vec3 = [snapAngle(root.rotation.x, snap), snapAngle(root.rotation.y, snap), snapAngle(root.rotation.z, snap)];
    const hasFullOrientation = object.orientation || Math.abs(orientation[0]) > 0.001 || Math.abs(orientation[2]) > 0.001;
    return {
      ...object,
      position: snapPosition([root.position.x, root.position.y, root.position.z], snap),
      rotationY: orientation[1],
      orientation: hasFullOrientation ? orientation : undefined,
      dimensions: snapDimensions([object.dimensions[0] * scaleX, object.dimensions[1] * scaleY, object.dimensions[2] * scaleZ], snap) as [number, number, number],
    };
  }
  if (object.kind === 'arrow') {
    const orientation: Vec3 = [snapAngle(root.rotation.x, snap), snapAngle(root.rotation.y, snap), snapAngle(root.rotation.z, snap)];
    const hasFullOrientation = object.orientation || Math.abs(orientation[0]) > 0.001 || Math.abs(orientation[2]) > 0.001;
    return {
      ...object,
      position: snapPosition([root.position.x, root.position.y, root.position.z], snap),
      rotationY: orientation[1],
      orientation: hasFullOrientation ? orientation : undefined,
      dimensions: [
        ...snapDimensions([object.dimensions[0] * scaleX, object.dimensions[1] * scaleZ], snap) as [number, number],
        Math.max(0.002, Number((object.dimensions[2] * scaleY).toFixed(4))),
      ],
    };
  }
  if (object.kind === 'fossbot') {
    return { ...object, position: snapPosition([root.position.x, root.position.y, root.position.z], snap), rotationY: snapAngle(yawFromObject(root, object.rotationY), snap) };
  }
  if (object.kind === 'model') {
    const orientation: Vec3 = [snapAngle(root.rotation.x, snap), snapAngle(root.rotation.y, snap), snapAngle(root.rotation.z, snap)];
    const scaleFactor = baselineScale ? root.scale.x / (baselineScale.x || 1) : root.scale.x / Math.max(CUSTOM_OBJECT_MIN_SCALE, object.scale);
    return {
      ...object,
      position: snapPosition([root.position.x, root.position.y, root.position.z], snap),
      rotationY: orientation[1],
      orientation: Math.abs(orientation[0]) > 0.001 || Math.abs(orientation[2]) > 0.001 ? orientation : undefined,
      scale: Math.max(CUSTOM_OBJECT_MIN_SCALE, object.scale * scaleFactor),
    };
  }
  if (object.kind === 'text') {
    if (object.attachment?.parentId) return object;
    const scaleFactor = Math.max(scaleX, scaleY);
    return {
      ...object,
      position: snapPosition([root.position.x, root.position.y, root.position.z], snap),
      ...freeLabelRotation(object, [root.rotation.x, root.rotation.y, root.rotation.z]),
      scale: Math.max(0.05, object.scale * scaleFactor),
    };
  }
  if (object.kind === 'light') {
    return {
      ...object,
      position: snapPosition([root.position.x, root.position.y, root.position.z], snap),
      rotationY: snapAngle(yawFromObject(root, object.rotationY), snap),
    };
  }
  if (object.kind === 'camera') {
    robotSpawnForward.set(0, 0, -1).applyQuaternion(root.quaternion);
    const pitchFromForward = Math.asin(Math.max(-1, Math.min(1, -robotSpawnForward.y)));
    return {
      ...object,
      position: snapPosition([root.position.x, root.position.y, root.position.z], snap),
      rotationY: snapAngle(yawFromObject(root, object.rotationY), snap),
      pitch: snapAngle(pitchFromForward, snap),
    };
  }
  if (object.kind === 'audio') {
    return { ...object, position: snapPosition([root.position.x, root.position.y, root.position.z], snap) };
  }
  return null;
}

function transformLineObjectWithMatrix(object: EditorStageObject, matrix: THREE.Matrix4, snap: StageBuilderSnapSettings): EditorStageObject {
  if (object.kind !== 'line') return object;
  const transformed = object.points.map(([x, z]) => snapPosition(new THREE.Vector3(x, object.y ?? 0.001, z).applyMatrix4(matrix).toArray() as Vec3, snap));
  const matrixScale = new THREE.Vector3();
  matrix.decompose(new THREE.Vector3(), new THREE.Quaternion(), matrixScale);
  const widthScale = Math.max(scaleRatio(matrixScale.x), scaleRatio(matrixScale.z));
  const nextY = transformed.length ? transformed.reduce((sum, point) => sum + point[1], 0) / transformed.length : object.y;
  return {
    ...object,
    points: transformed.map((point) => [point[0], point[2]] as [number, number]),
    width: snapDimensions([object.width * widthScale], snap)[0],
    y: object.y !== undefined || (nextY !== undefined && Math.abs(nextY) > 0.001) ? nextY : undefined,
  };
}

function transformObjectWithMatrix(object: EditorStageObject, matrix: THREE.Matrix4, snap: StageBuilderSnapSettings): EditorStageObject {
  if (object.kind === 'line') return transformLineObjectWithMatrix(object, matrix, snap);
  const record = makeObjectRoot(object);
  const baselineScale = record.root.scale.clone();
  record.root.updateMatrixWorld(true);
  const nextMatrix = matrix.clone().multiply(record.root.matrixWorld);
  nextMatrix.decompose(record.root.position, record.root.quaternion, record.root.scale);
  record.root.updateMatrixWorld(true);
  const next = objectFromRootTransform(object, record.root, snap, baselineScale) || object;
  disposeObject(record.root);
  return next;
}

function supportsResize(object: EditorStageObject | undefined): boolean {
  return !!object && (object.kind === 'base' || object.kind === 'cube' || object.kind === 'cylinder' || object.kind === 'sphere' || object.kind === 'wedge' || object.kind === 'arrow' || object.kind === 'model' || (object.kind === 'text' && !object.attachment?.parentId));
}

function makeFriendlyHandles(styleVariant: StageBuilderStyleVariant): FriendlyHandleRecord {
  const group = new THREE.Group();
  const pickables: THREE.Object3D[] = [];
  const colors = getEditorColors(styleVariant);
  const accent = colors.accent;
  const moveMat = new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.82 });
  const rotateMat = new THREE.MeshBasicMaterial({ color: colors.friendlyHandleRotate, transparent: true, opacity: 0.72 });
  const resizeMat = new THREE.MeshBasicMaterial({ color: colors.friendlyHandleResize, transparent: true, opacity: 0.86 });

  const puck = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.035, 32), moveMat);
  puck.position.y = 0.035;
  puck.userData.friendlyHandle = 'move' as FriendlyHandleKind;
  group.add(puck);
  pickables.push(puck);

  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.014, 8, 64), rotateMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.07;
  ring.userData.friendlyHandle = 'rotate' as FriendlyHandleKind;
  group.add(ring);
  pickables.push(ring);

  for (const [x, z] of [[0.36, 0.36], [-0.36, 0.36], [0.36, -0.36], [-0.36, -0.36]]) {
    const cube = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.08), resizeMat);
    cube.position.set(x, 0.08, z);
    cube.userData.friendlyHandle = 'resize' as FriendlyHandleKind;
    group.add(cube);
    pickables.push(cube);
  }
  group.visible = false;
  return { root: group, pickables };
}

function tintGhost(root: THREE.Object3D, valid: boolean, colors: ReturnType<typeof getEditorColors>): void {
  if (root.userData.stageBuilderVisualKind === 'robotSpawn') {
    applyRobotSpawnTint(root, robotSpawnAccent({ ghostValid: valid }, colors), colors);
    return;
  }
  const next = new THREE.Color(valid ? colors.friendlyHandleValid : colors.friendlyHandleInvalid);
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    const materials = Array.isArray(material) ? material : material ? [material] : [];
    for (const mat of materials) {
      const maybe = mat as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial | THREE.LineBasicMaterial | THREE.SpriteMaterial;
      if ('color' in maybe && maybe.color) maybe.color.copy(next);
      maybe.needsUpdate = true;
    }
  });
}

const validationSeverityRank = { info: 1, warning: 2, error: 3 } as const;

/**
 * Flattens validation results into one severity per object so the object-map effect
 * does not rescan every result for every object (previously O(objects x results)).
 */
function validationSeverityMap(results: StageBuilderValidationResult[]): Map<string, 'error' | 'warning' | 'info'> {
  const severities = new Map<string, 'error' | 'warning' | 'info'>();
  for (const item of results) {
    if (item.overridable && item.overridden) continue;
    for (const objectId of item.objectIds) {
      const current = severities.get(objectId);
      if (!current || validationSeverityRank[item.severity] > validationSeverityRank[current]) {
        severities.set(objectId, item.severity);
      }
    }
  }
  return severities;
}

function cornerLengthForSpan(span: number): number {
  if (span <= 0) return 0;
  return Math.min(Math.max(span * 0.16, 0.06), 0.45, span * 0.5);
}

function makeCornerBoundsHelper(rimMaterial: LineMaterial, strokeMaterial: LineMaterial): LineSegments2 {
  const geometry = new LineSegmentsGeometry();
  geometry.setPositions(new Float32Array(24 * 6));
  const rim = new LineSegments2(geometry, rimMaterial);
  const stroke = new LineSegments2(geometry, strokeMaterial);
  rim.renderOrder = 998;
  stroke.renderOrder = 999;
  rim.frustumCulled = stroke.frustumCulled = false;
  rim.visible = false;
  rim.add(stroke);
  return rim;
}

function updateCornerBoundsHelper(helper: LineSegments2, box: THREE.Box3): void {
  const { instanceStart, instanceEnd } = helper.geometry.attributes;
  const min = box.min;
  const max = box.max;
  const lengths = [
    cornerLengthForSpan(max.x - min.x),
    cornerLengthForSpan(max.y - min.y),
    cornerLengthForSpan(max.z - min.z),
  ];

  let segment = 0;
  const emitCorner = (x: number, y: number, z: number, dx: number, dy: number, dz: number) => {
    for (let i = 0; i < 3; i++) instanceStart.setXYZ(segment + i, x, y, z);
    instanceEnd.setXYZ(segment++, x + dx * lengths[0], y, z);
    instanceEnd.setXYZ(segment++, x, y + dy * lengths[1], z);
    instanceEnd.setXYZ(segment++, x, y, z + dz * lengths[2]);
  };

  emitCorner(min.x, min.y, min.z, 1, 1, 1);
  emitCorner(max.x, min.y, min.z, -1, 1, 1);
  emitCorner(min.x, max.y, min.z, 1, -1, 1);
  emitCorner(max.x, max.y, min.z, -1, -1, 1);
  emitCorner(min.x, min.y, max.z, 1, 1, -1);
  emitCorner(max.x, min.y, max.z, -1, 1, -1);
  emitCorner(min.x, max.y, max.z, 1, -1, -1);
  emitCorner(max.x, max.y, max.z, -1, -1, -1);

  instanceStart.needsUpdate = true;
  instanceEnd.needsUpdate = true;
}

function applyStageBuilderCameraView(sceneHandle: SceneHandle, view: StageBuilderCameraView, dimensions: [number, number]): void {
  const [width, depth] = dimensions;
  const span = Math.max(width, depth, 4);
  const sideDistance = Math.max(3.2, span * 0.72);
  const homeDistance = Math.max(2.8, span * 0.52);
  const eyeHeight = Math.max(1.8, span * 0.32);
  const target = new THREE.Vector3(0, 0, 0);

  sceneHandle.controls.target.copy(target);
  sceneHandle.camera.up.set(0, 1, 0);

  if (view === 'top') {
    sceneHandle.camera.position.set(0, Math.max(5.5, span * 1.18), 0.001);
    sceneHandle.camera.up.set(0, 0, -1);
  } else if (view === 'bottom') {
    sceneHandle.camera.position.set(0, -Math.max(5.5, span * 1.18), 0.001);
    sceneHandle.camera.up.set(0, 0, 1);
  } else if (view === 'front') {
    sceneHandle.camera.position.set(0, eyeHeight, sideDistance);
  } else if (view === 'back') {
    sceneHandle.camera.position.set(0, eyeHeight, -sideDistance);
  } else if (view === 'left') {
    sceneHandle.camera.position.set(-sideDistance, eyeHeight, 0);
  } else if (view === 'right') {
    sceneHandle.camera.position.set(sideDistance, eyeHeight, 0);
  } else {
    sceneHandle.camera.position.set(homeDistance, eyeHeight + 0.55, homeDistance);
  }

  sceneHandle.camera.lookAt(target);
  sceneHandle.camera.updateProjectionMatrix();
  sceneHandle.controls.update();
}

export const StageBuilderScene = React.forwardRef<StageBuilderSceneHandle, StageBuilderSceneProps>(function StageBuilderScene({
  objects,
  groups = [],
  selectedId,
  selectedIds = selectedId ? [selectedId] : [],
  selectedGroupId = null,
  transformMode,
  builderMode = 'edit',
  placementObjects,
  stageDimensions = [10, 10],
  floorColor = '#f7f7f7',
  skybox,
  gridVisible = true,
  gridSize = 0.5,
  snapSettings,
  transformSpace = 'world',
  controlScheme = 'friendly',
  lockMode = 'ignore',
  styleVariant = 'fossbot',
  validationResults = [],
  focusRequestNonce = 0,
  cameraViewRequest = null,
  lookThroughCameraId = null,
  sensorHelpersVisible = false,
  collisionWireVisible = false,
  stageAssetBaseUrl = null,
  onSelect,
  onSelectionChange,
  onObjectChange,
  onObjectsChange,
  onPlaceObjects,
  onPlacementValidityChange,
  onLockedSelectionAttempt,
  keyboardEnabled = true,
  lineOperation = { mode: 'select' }, onLineOperationChange, onAppendLinePoint, onObjectPreview, onLinePreview = onObjectPreview,
}: StageBuilderSceneProps, ref) {
  const keyboardEnabledRef = useRef(keyboardEnabled);
  keyboardEnabledRef.current = keyboardEnabled;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<SceneHandle | null>(null);
  const resizeHandlesRef = useRef<ResizeControl>(null);
  const resizeHintRef = useRef<HTMLSpanElement>(null);
  const resizeMode = transformMode === 'scale' && builderMode === 'edit' && lineOperation.mode === 'select'
    && !selectedGroupId && selectedIds.length <= 1 && !lookThroughCameraId && !!onObjectPreview && keyboardEnabled;
  const pickFacesRef = useRef(false);
  pickFacesRef.current = resizeMode && controlScheme === 'legacyGizmo';
  const resizeObject = resizeMode && selectedIds.length === 1
    ? objects.find(object => object.id === selectedId && !object.hidden && !object.locked) : undefined;
  const requestRenderRef = useRef<() => void>(() => undefined);
  const transformRef = useRef<TransformControls | null>(null);
  const selectionHelperRef = useRef<THREE.Group | null>(null);
  const groupSelectionHelperRef = useRef<LineSegments2 | null>(null);
  const friendlyHandlesRef = useRef<FriendlyHandleRecord | null>(null);
  const groupPivotRef = useRef<THREE.Group | null>(null);
  const objectMapRef = useRef<Map<string, MeshRecord>>(new Map());
  const visualKeysRef = useRef<Map<string, string>>(new Map());
  const ghostRef = useRef<THREE.Group | null>(null);
  const floorMeshRef = useRef<THREE.Mesh | null>(null);
  const gridGroupRef = useRef<THREE.Group | null>(null);
  const gridMaterialsRef = useRef<LineMaterial[]>([]);
  const boundaryRef = useRef<THREE.Line | null>(null);
  const marqueeElementRef = useRef<HTMLDivElement | null>(null);
  const marqueeRef = useRef<{ startX: number; startY: number; currentX: number; currentY: number } | null>(null);
  // Tracks an empty-space pointerdown so the matching pointerup can deselect —
  // but only if the pointer didn't move (a click), not an orbit/pan drag.
  const emptyClickRef = useRef<{ x: number; y: number } | null>(null);
  const drawClickRef = useRef<{ x: number; y: number; point: [number, number] } | null>(null);
  const lineActionsRef = useRef({ lineOperation, onLineOperationChange, onAppendLinePoint, onLinePreview });
  const lineDragRef = useRef<{ start: EditorLineObject; next: EditorLineObject; index: number; kind: 'point' | 'corner' | 'keyboard' | 'move' | 'rotate'; rotation?: { pivot: [number, number]; lastAngle: number; startAngle: number; angle: number; applied: number; radius: number; handles: Map<string, THREE.Vector3> }; moveOrigin?: THREE.Vector3; closeOnClick?: boolean; pointerStart?: { x: number; y: number } } | null>(null);
  useEffect(() => { lineActionsRef.current = { lineOperation, onLineOperationChange, onAppendLinePoint, onLinePreview }; invalidateScene(); }, [lineOperation, onLineOperationChange, onAppendLinePoint, onLinePreview]);
  const transformModeRef = useRef(transformMode);
  const objectsRef = useRef(objects);
  const groupsRef = useRef(groups);
  const selectedRef = useRef(selectedId);
  const selectedIdsRef = useRef(selectedIds);
  const selectedGroupRef = useRef(selectedGroupId);
  const builderModeRef = useRef(builderMode);
  const placementObjectsRef = useRef(placementObjects);
  const stageDimensionsRef = useRef(stageDimensions);
  const resolveAssetUrl = useMemo(() => createStageAssetResolver({ stageAssetBaseUrl }), [stageAssetBaseUrl]);
  const floorColorRef = useRef(floorColor);
  const skyboxRef = useRef(skybox);
  const gridVisibleRef = useRef(gridVisible);
  const gridSizeRef = useRef(gridSize);
  const controlSchemeRef = useRef(controlScheme);
  const lockModeRef = useRef(lockMode);
  const styleVariantRef = useRef(styleVariant);
  const styleColorsRef = useRef(getEditorColors(styleVariant));
  const styleTonesRef = useRef(getEditorTones(styleVariant));
  const validationResultsRef = useRef(validationResults);
  const snapSettingsRef = useRef(snapSettings || getSnapSettings('medium', '15'));
  const transformSpaceRef = useRef(transformSpace);
  const onSelectRef = useRef(onSelect);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onObjectChangeRef = useRef(onObjectChange);
  const onObjectsChangeRef = useRef(onObjectsChange);
  const onPlaceObjectsRef = useRef(onPlaceObjects);
  const onPlacementValidityChangeRef = useRef(onPlacementValidityChange);
  const onLockedSelectionAttemptRef = useRef(onLockedSelectionAttempt);
  const wasDraggingRef = useRef(false);
  const spaceHeldRef = useRef(false);
  const axisLockRef = useRef<AxisLock>(null);
  const shiftHeldRef = useRef(false);
  const altHeldRef = useRef(false);
  const friendlyDragRef = useRef<FriendlyDragState | null>(null);
  const rememberedCameraRef = useRef<{ position: THREE.Vector3; up: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const groupTransformRef = useRef<GroupTransformState | null>(null);
  const transformStartRef = useRef<{ operation: TransformOperation; object: EditorStageObject | null; matrix: THREE.Matrix4 | null; scale: THREE.Vector3 | null } | null>(null);
  const lookThroughCameraIdRef = useRef<string | null>(lookThroughCameraId);
  const savedEditorCameraRef = useRef({
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    up: new THREE.Vector3(),
    target: new THREE.Vector3(),
    fov: 50,
    hasSnapshot: false,
  });

  const invalidateScene = React.useCallback((shadows = false) => {
    const handle = sceneRef.current;
    if (shadows && handle) handle.renderer.shadowMap.needsUpdate = true;
    requestRenderRef.current();
  }, []);

  useEffect(() => { transformModeRef.current = transformMode; }, [transformMode]);
  useEffect(() => { lookThroughCameraIdRef.current = lookThroughCameraId; }, [lookThroughCameraId]);
  useEffect(() => { objectsRef.current = objects; }, [objects]);
  useEffect(() => { groupsRef.current = groups; }, [groups]);
  useEffect(() => { selectedRef.current = selectedId; }, [selectedId]);
  useEffect(() => { selectedIdsRef.current = selectedIds; }, [selectedIds]);
  useEffect(() => { selectedGroupRef.current = selectedGroupId; }, [selectedGroupId]);
  useEffect(() => { builderModeRef.current = builderMode; }, [builderMode]);
  useEffect(() => { placementObjectsRef.current = placementObjects; }, [placementObjects]);
  useEffect(() => { stageDimensionsRef.current = stageDimensions; }, [stageDimensions]);
  useEffect(() => { floorColorRef.current = floorColor; }, [floorColor]);
  useEffect(() => { skyboxRef.current = skybox; }, [skybox]);
  useEffect(() => { gridVisibleRef.current = gridVisible; }, [gridVisible]);
  useEffect(() => { gridSizeRef.current = gridSize; }, [gridSize]);
  useEffect(() => { controlSchemeRef.current = controlScheme; }, [controlScheme]);
  useEffect(() => { lockModeRef.current = lockMode; }, [lockMode]);
  useEffect(() => { styleVariantRef.current = styleVariant; styleColorsRef.current = getEditorColors(styleVariant); styleTonesRef.current = getEditorTones(styleVariant); const handle = sceneRef.current; if (handle) { const c = getEditorColors(styleVariant); applySceneSkybox(handle, skyboxRef.current, c.viewport); } }, [styleVariant]);
  useEffect(() => { validationResultsRef.current = validationResults; }, [validationResults]);
  useEffect(() => { snapSettingsRef.current = snapSettings || getSnapSettings('medium', '15'); }, [snapSettings]);
  useEffect(() => { transformSpaceRef.current = transformSpace; }, [transformSpace]);
  useEffect(() => { onSelectRef.current = onSelect; }, [onSelect]);
  useEffect(() => { onSelectionChangeRef.current = onSelectionChange; }, [onSelectionChange]);
  useEffect(() => { onObjectChangeRef.current = onObjectChange; }, [onObjectChange]);
  useEffect(() => { onObjectsChangeRef.current = onObjectsChange; }, [onObjectsChange]);
  useEffect(() => { onPlaceObjectsRef.current = onPlaceObjects; }, [onPlaceObjects]);
  useEffect(() => { onPlacementValidityChangeRef.current = onPlacementValidityChange; }, [onPlacementValidityChange]);
  useEffect(() => { onLockedSelectionAttemptRef.current = onLockedSelectionAttempt; }, [onLockedSelectionAttempt]);

  const groupMemberObjects = (groupId: string): EditorStageObject[] => {
    const group = groupsRef.current.find((item) => item.id === groupId);
    if (!group) return [];
    const objectById = new Map(objectsRef.current.map((object) => [object.id, object]));
    return group.objectIds.map((id) => objectById.get(id)).filter((object): object is EditorStageObject => !!object);
  };

  const transformMembers = () => {
    if (selectedGroupRef.current) return groupMemberObjects(selectedGroupRef.current);
    if (transformModeRef.current !== 'translate' || selectedIdsRef.current.length < 2) return null;
    return movableSelectionMembers(objectsRef.current, selectedIdsRef.current);
  };

  const boundsForMembers = (members: EditorStageObject[]): THREE.Box3 | null => {
    const box = new THREE.Box3();
    for (const object of members) {
      const root = objectMapRef.current.get(object.id)?.root;
      if (!root) continue;
      root.updateMatrixWorld(true);
      box.union(editorSelectionBounds(root));
    }
    return box.isEmpty() ? null : box;
  };

  const updateAttachedLabelVisuals = (parentIds?: Set<string>) => {
    const objectById = new Map(objectsRef.current.map((object) => [object.id, object]));
    for (const object of objectsRef.current) {
      if (object.kind !== 'text' || !object.attachment?.parentId) continue;
      if (parentIds && !parentIds.has(object.attachment.parentId)) continue;
      const parent = objectById.get(object.attachment.parentId);
      const parentRoot = parent ? objectMapRef.current.get(parent.id)?.root : null;
      const labelRoot = objectMapRef.current.get(object.id)?.root;
      if (!parent || !parentRoot || !labelRoot) continue;
      applyAttachedLabelTransformFromRoot(labelRoot, object.attachment, parent, parentRoot);
    }
  };

  const selectionCanBypassLock = (currentId: string, nextId: string): boolean => {
    const next = objectsRef.current.find((item) => item.id === nextId);
    const current = objectsRef.current.find((item) => item.id === currentId);
    return (next?.kind === 'text' && !!next.attachment?.parentId) || next?.parentId === currentId || current?.parentId === nextId;
  };

  const configureTransformControls = () => {
    const transform = transformRef.current;
    if (!transform) return;
    if (transformModeRef.current === 'select') {
      transform.showX = false;
      transform.showY = false;
      transform.showZ = false;
      transform.enabled = false;
      return;
    }
    transform.enabled = true;
    const selected = objectsRef.current.find((item) => item.id === selectedRef.current);
    if (selected?.kind === 'text' && selected.attachment && !selectedGroupRef.current && selectedIdsRef.current.length <= 1) {
      // Local X and Y lie on the label. Its local Z is the surface normal.
      const move = transformModeRef.current === 'translate';
      transform.showX = move;
      transform.showY = move;
      transform.showZ = transformModeRef.current === 'rotate';
      transform.setSpace('local');
      return;
    }
    const cameraRotate = selected?.kind === 'camera' && transformModeRef.current === 'rotate';
    const yawOnly = (selected?.kind === 'fossbot' || selected?.kind === 'light') && transformModeRef.current === 'rotate';
    transform.showX = cameraRotate || !yawOnly;
    transform.showY = true;
    transform.showZ = !yawOnly && !cameraRotate;
    transform.setSpace(cameraRotate ? 'local' : transformSpaceRef.current);
  };

  const syncTransformAttachment = () => {
    const transform = transformRef.current;
    if (!transform) return;
    transform.setMode(transformModeRef.current === 'select' ? 'translate' : transformModeRef.current);
    configureTransformControls();
    transform.detach();
    if (lookThroughCameraIdRef.current || resizeHandlesRef.current) return;
    if (builderModeRef.current !== 'edit') return;
    const selected = objectsRef.current.find(item => item.id === selectedRef.current);
    if (controlSchemeRef.current !== 'legacyGizmo' && (selected?.kind !== 'text' || selectedGroupRef.current || selectedIdsRef.current.length > 1)) return;
    if (transformModeRef.current === 'select' || lineActionsRef.current.lineOperation.mode !== 'select') return;

    const members = transformMembers();
    if (members) {
      const pivot = groupPivotRef.current;
      const box = boundsForMembers(members);
      if (!pivot || !box) return;
      box.getCenter(pivot.position);
      pivot.rotation.set(0, 0, 0);
      pivot.scale.setScalar(1);
      pivot.updateMatrixWorld(true);
      if (!selectedGroupRef.current && members.some(object => object.kind === 'base')) transform.showY = false;
      transform.attach(pivot);
      return;
    }

    const root = selected ? objectMapRef.current.get(selected.id)?.root : null;
    if (root && canTransform(selected)) transform.attach(root);
  };

  const beginGroupTransform = () => {
    const pivot = groupPivotRef.current;
    if (!pivot || transformRef.current?.object !== pivot) return;
    const members = transformMembers();
    if (!members?.length) return;

    pivot.updateMatrixWorld(true);
    const rootStartMatrices = new Map<string, THREE.Matrix4>();
    const rootStartScales = new Map<string, THREE.Vector3>();
    const objectSnapshots = new Map<string, EditorStageObject>();
    for (const object of members) {
      objectSnapshots.set(object.id, cloneObjectForTransform(object));
      const root = objectMapRef.current.get(object.id)?.root;
      if (!root) continue;
      root.updateMatrixWorld(true);
      rootStartMatrices.set(object.id, root.matrixWorld.clone());
      rootStartScales.set(object.id, root.scale.clone());
    }
    groupTransformRef.current = {
      pivotStartInverse: pivot.matrixWorld.clone().invert(),
      rootStartMatrices,
      rootStartScales,
      objectSnapshots,
    };
  };

  const groupTransformDelta = (): THREE.Matrix4 | null => {
    const state = groupTransformRef.current;
    const pivot = groupPivotRef.current;
    if (!state || !pivot) return null;
    pivot.updateMatrixWorld(true);
    return pivot.matrixWorld.clone().multiply(state.pivotStartInverse);
  };

  const previewGroupTransform = () => {
    const state = groupTransformRef.current;
    const delta = groupTransformDelta();
    if (!state || !delta) return;
    for (const [id, startMatrix] of state.rootStartMatrices) {
      const root = objectMapRef.current.get(id)?.root;
      if (!root) continue;
      const nextMatrix = delta.clone().multiply(startMatrix);
      nextMatrix.decompose(root.position, root.quaternion, root.scale);
      root.updateMatrixWorld(true);
    }
  };

  const commitGroupTransform = () => {
    previewGroupTransform();
    const state = groupTransformRef.current;
    const delta = groupTransformDelta();
    groupTransformRef.current = null;
    if (!state || !delta) return;
    const snap = getSnapSettings('off', 'off');
    const operation = transformStartRef.current?.operation;
    if (!operation) return;
    const nextObjects = Array.from(state.objectSnapshots.values()).map((object) => {
      if (object.kind === 'line') return commitObjectTransform(object, transformLineObjectWithMatrix(object, delta, snap), operation, true);
      const root = objectMapRef.current.get(object.id)?.root;
      const baselineScale = state.rootStartScales.get(object.id);
      const proposed = root && baselineScale ? objectFromRootTransform(object, root, snap, baselineScale) || object : transformObjectWithMatrix(object, delta, snap);
      return commitObjectTransform(object, proposed, operation, true);
    });
    if (onObjectsChangeRef.current) onObjectsChangeRef.current(nextObjects);
    else nextObjects.forEach((object) => onObjectChangeRef.current(object));
  };

  const commitSelectedTransform = () => {
    const start = transformStartRef.current;
    const selected = start?.object;
    const root = selected ? objectMapRef.current.get(selected.id)?.root : null;
    if (!selected || !root || selected.kind === 'line') return;
    if (selected.kind === 'text' && selected.attachment && start && start.operation.mode !== 'scale') {
      const parent = objectsRef.current.find(object => object.id === selected.attachment!.parentId);
      if (parent) onObjectChangeRef.current(transformAttachedLabel(selected, parent, root, start.operation.mode));
      return;
    }
    const next = objectFromRootTransform(selected, root, getSnapSettings('off', 'off'), start?.scale || undefined);
    if (next && start) onObjectChangeRef.current(commitObjectTransform(selected, next, start.operation));
  };

  useEffect(() => {
    if (!containerRef.current) return;

    const sceneHandle = initScene(containerRef.current, {
      gizmo: false,
      maxPixelRatio: 1.5,
      powerPreference: 'low-power',
      onResize: () => requestRenderRef.current(),
    });
    sceneRef.current = sceneHandle;
    sceneHandle.renderer.shadowMap.autoUpdate = false;
    sceneHandle.renderer.shadowMap.needsUpdate = true;
    // Override the simulator's hardcoded dark scene background with the active
    // variant's viewport color so the editor's 3D viewport matches the chrome
    // (Studio keeps the dark bg; FossBot flips to a light grey).
    const variantColors = getEditorColors(styleVariantRef.current);
    applySceneSkybox(sceneHandle, skyboxRef.current, variantColors.viewport);
    sceneHandle.camera.position.set(2.4, 2.1, 2.4);
    sceneHandle.controls.target.set(0, 0, 0);

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(10, 10),
      new THREE.MeshStandardMaterial({ color: color(floorColorRef.current), side: THREE.DoubleSide, transparent: true, opacity: 0.96 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.002;
    floor.receiveShadow = true;
    sceneHandle.scene.add(floor);
    floorMeshRef.current = floor;

    const gridGroup = new THREE.Group();
    gridGroup.visible = gridVisibleRef.current;
    sceneHandle.scene.add(gridGroup);
    gridGroupRef.current = gridGroup;
    gridMaterialsRef.current = [];

    const boundaryGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-5, 0.01, -5), new THREE.Vector3(5, 0.01, -5), new THREE.Vector3(5, 0.01, 5), new THREE.Vector3(-5, 0.01, 5), new THREE.Vector3(-5, 0.01, -5),
    ]);
    const boundary = new THREE.Line(boundaryGeom, new THREE.LineBasicMaterial({ color: 0x2563eb, linewidth: 2 }));
    sceneHandle.scene.add(boundary);
    boundaryRef.current = boundary;

    const selectionHelper = new THREE.Group();
    const selectionOverlay = new THREE.Group();
    sceneHandle.renderer.localClippingEnabled = true;
    const faceHighlight = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
      clippingPlanes: [new THREE.Plane()],
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      side: THREE.DoubleSide, toneMapped: false,
    }));
    faceHighlight.renderOrder = 997;
    faceHighlight.visible = false;
    selectionOverlay.add(selectionHelper, faceHighlight);
    sceneHandle.scene.add(selectionOverlay);
    selectionHelperRef.current = selectionOverlay;

    // Draw in the transparent pass so the opaque brackets stay visible over the floor and glass.
    const selectionRim = new LineMaterial({ linewidth: 4, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
    const selectionStroke = selectionRim.clone();
    selectionStroke.linewidth = 2;
    const groupSelectionHelper = makeCornerBoundsHelper(selectionRim, selectionStroke);
    sceneHandle.scene.add(groupSelectionHelper);
    groupSelectionHelperRef.current = groupSelectionHelper;

    const groupPivot = new THREE.Group();
    groupPivot.name = 'Stage builder group pivot';
    sceneHandle.scene.add(groupPivot);
    groupPivotRef.current = groupPivot;

    const handles = makeFriendlyHandles(styleVariantRef.current);
    sceneHandle.scene.add(handles.root);
    friendlyHandlesRef.current = handles;

    const marqueeEl = document.createElement('div');
    marqueeEl.style.position = 'absolute';
    marqueeEl.style.border = `2px solid ${styleColorsRef.current.friendlyMarquee}`;
    marqueeEl.style.background = styleColorsRef.current.friendlyMarqueeFill;
    marqueeEl.style.pointerEvents = 'none';
    marqueeEl.style.display = 'none';
    marqueeEl.style.zIndex = '4';
    containerRef.current?.appendChild(marqueeEl);
    marqueeElementRef.current = marqueeEl;

    // Listen after OrbitControls to preserve pan, and before TransformControls to pick through its gizmo.
    const stopMultiSelect = listenForViewportMultiSelect(sceneHandle.renderer.domElement,
      () => builderModeRef.current === 'edit' && lineActionsRef.current.lineOperation.mode === 'select'
        && !spaceHeldRef.current && !lookThroughCameraIdRef.current,
      event => {
        updatePointer(event);
        const id = pickScene(event)[0]?.object.userData.stageObjectId;
        if (id) toggleObjectSelection(id);
      },
    );
    const transform = new TransformControls(sceneHandle.camera, sceneHandle.renderer.domElement);
    transform.setMode(transformMode === 'select' ? 'translate' : transformMode);
    transform.setSpace(transformSpaceRef.current);
    const initialSnap = snapSettingsRef.current;
    transform.setTranslationSnap(initialSnap.move || null);
    transform.setRotationSnap(initialSnap.rotate || null);
    transform.addEventListener('change', () => {
      applyTransformGuideColors(transform);
      invalidateScene();
    });
    applyTransformGuideColors(transform);
    transform.addEventListener('dragging-changed', (event) => {
      sceneHandle.controls.enabled = !event.value;
      if (event.value) {
        wasDraggingRef.current = true;
        const object = objectsRef.current.find((item) => item.id === selectedRef.current) || null;
        const root = object ? objectMapRef.current.get(object.id)?.root : null;
        root?.updateMatrix();
        transformStartRef.current = { operation: { mode: transform.getMode(), axes: transform.axis || 'XYZ', space: transform.space }, object, matrix: root?.matrix.clone() || null, scale: root?.scale.clone() || null };
        beginGroupTransform();
      } else if (wasDraggingRef.current) {
        wasDraggingRef.current = false;
        if (groupTransformRef.current) commitGroupTransform();
        else commitSelectedTransform();
        transformStartRef.current = null;
      }
    });
    transform.addEventListener('objectChange', () => {
      const selected = objectsRef.current.find((item) => item.id === selectedRef.current);
      const root = selected ? objectMapRef.current.get(selected.id)?.root : null;
      if (selected?.kind === 'fossbot' && root) constrainRobotSpawnTransform(root, selected.rotationY);
      previewGroupTransform();
      const parentIds = new Set<string>();
      if (selected) parentIds.add(selected.id);
      groupTransformRef.current?.rootStartMatrices.forEach((_, id) => parentIds.add(id));
      updateAttachedLabelVisuals(parentIds);
      invalidateScene(true);
    });
    sceneHandle.scene.add(transform as unknown as THREE.Object3D);
    transformRef.current = transform;

    const updatePointer = (event: Pick<MouseEvent, 'clientX' | 'clientY'>) => {
      const rect = sceneHandle.renderer.domElement.getBoundingClientRect();
      tmpPointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      tmpPointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(tmpPointer, sceneHandle.camera);
    };

    const cornerControls = new Map<number, { button: HTMLButtonElement; diamond: HTMLSpanElement; guide: THREE.Group }>();
    let cornerPathId: string | null = null;
    let cornerCache: { line: EditorLineObject; handles: ReturnType<typeof lineCornerHandles> } | null = null;
    const cornerOcclusionRay = new THREE.Raycaster();
    const activeCorners = () => {
      const operation = lineActionsRef.current.lineOperation;
      if (operation.mode === 'select') return null;
      const line = objectsRef.current.find(object => object.id === operation.pathId && object.kind === 'line') as EditorLineObject | undefined;
      if (!line || line.locked || !objectMapRef.current.get(line.id)?.root.visible) return null;
      if (cornerCache?.line !== line) cornerCache = { line, handles: lineCornerHandles(line) };
      return cornerCache;
    };
    const finishLineDrag = () => {
      const drag = lineDragRef.current;
      lineDragRef.current = null;
      lineActionsRef.current.onLinePreview?.(null);
      sceneHandle.controls.enabled = true;
      if (drag && JSON.stringify(drag.start) !== JSON.stringify(drag.next)) onObjectChangeRef.current(drag.next);
      invalidateScene();
    };
    const createCornerControl = (index: number) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-label', `Adjust rounding at point ${index + 1}`);
      button.style.cssText = 'position:absolute;display:none;width:28px;height:28px;border:0;background:transparent;z-index:3;cursor:ew-resize;padding:9px;touch-action:none;';
      const diamond = document.createElement('span');
      diamond.style.cssText = 'display:block;width:10px;height:10px;box-sizing:border-box;transform:rotate(45deg);border:2px solid;';
      button.appendChild(diamond);
      button.title = `Point ${index + 1} rounding. Drag or use arrow keys. Shift uses 0.001 m. Escape cancels.`;
      // Guides share the WebGL layer with points, so point fills always cover them.
      const guide = new THREE.Group();
      guide.visible = false;
      for (const [width, order] of [[3, 998], [1, 999]]) {
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions([0, 0, 0, 0, 0, 0]);
        const stroke = new LineSegments2(geometry, new LineMaterial({ linewidth: width, transparent: true, depthTest: false, depthWrite: false }));
        stroke.renderOrder = order;
        stroke.frustumCulled = false;
        guide.add(stroke);
      }
      sceneHandle.scene.add(guide);
      containerRef.current?.append(button);
      const selectCorner = () => {
        const operation = lineActionsRef.current.lineOperation;
        if (operation.mode === 'edit' && operation.pointIndex !== index) lineActionsRef.current.onLineOperationChange?.({ ...operation, pointIndex: index });
      };
      button.onfocus = selectCorner;
      button.onpointerdown = event => {
        const corners = activeCorners();
        if (!corners?.handles.some(handle => handle.index === index) || event.button !== 0) return;
        event.preventDefault(); event.stopPropagation();
        button.focus();
        lineDragRef.current = { start: corners.line, next: corners.line, index, kind: 'corner' };
        sceneHandle.controls.enabled = false;
      };
      button.onkeydown = event => {
        if (!['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].includes(event.key)) return;
        const corners = activeCorners();
        if (!corners?.handles.some(handle => handle.index === index)) return;
        event.preventDefault(); event.stopPropagation();
        const drag = lineDragRef.current || { start: corners.line, next: corners.line, index, kind: 'keyboard' as const };
        const direction = ['ArrowUp', 'ArrowRight'].includes(event.key) ? 1 : -1;
        drag.next = adjustLineCorner(drag.next, drag.index, direction * (event.shiftKey ? 0.001 : 0.01));
        lineDragRef.current = drag;
        lineActionsRef.current.onLinePreview?.(drag.next);
      };
      button.onkeyup = event => { if (lineDragRef.current?.kind === 'keyboard' && event.key.startsWith('Arrow')) finishLineDrag(); };
      button.onblur = () => { if (lineDragRef.current?.kind === 'keyboard') finishLineDrag(); };
      return { button, diamond, guide };
    };

    type LineTransformKind = 'move' | 'rotate';
    const lineTransformControls = new Map<string, { id: string; kind: LineTransformKind; button: HTMLButtonElement; mesh: THREE.Mesh; line?: EditorLineObject }>();
    const transformIcons = (['move', 'rotate'] as const).map(kind => {
      const markup = renderToStaticMarkup(kind === 'move' ? <OpenWithIcon /> : <RotateRightIcon />);
      const svg = new DOMParser().parseFromString(markup, 'image/svg+xml');
      const path = new Path2D(svg.querySelector('path')!.getAttribute('d')!);
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 128;
      const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
      return { kind, path, context: canvas.getContext('2d')!, texture, colors: '' };
    });
    const cancelLineTransform = () => {
      if (!['move', 'rotate'].includes(lineDragRef.current?.kind || '')) return;
      lineDragRef.current = null;
      lineActionsRef.current.onLinePreview?.(null);
      sceneHandle.controls.enabled = true;
      invalidateScene();
    };
    const movableLine = (id: string) => objectsRef.current.find((object): object is EditorLineObject =>
      object.id === id && object.kind === 'line' && !object.locked && !!objectMapRef.current.get(id)?.root.visible);
    const selectMovingLine = (id: string) => {
      if (selectedRef.current !== id || selectedGroupRef.current) onSelectRef.current(id);
    };
    const createLineTransformControl = (id: string, kind: LineTransformKind) => {
      const button = document.createElement('button');
      button.type = 'button';
      // Keep a keyboard target while the visible control is rendered on the floor.
      button.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);padding:0;border:0;';
      const mesh = createLineMoveHandle(transformIcons.find(icon => icon.kind === kind)!.texture);
      sceneHandle.scene.add(mesh);
      button.onfocus = () => invalidateScene();
      button.onblur = () => invalidateScene();
      button.title = kind === 'move' ? 'Move line along X/Z. Drag or use arrow keys. Escape cancels a drag.' : 'Rotate line around its centre. Drag or use arrow keys. Alt disables snapping. Escape cancels a drag.';
      button.onclick = () => selectMovingLine(id);
      button.onpointerdown = event => {
        const line = movableLine(id);
        if (!line || event.button !== 0 || lineDragRef.current) return;
        event.preventDefault(); event.stopPropagation();
        updatePointer(event);
        if (!raycaster.ray.intersectPlane(floorPlane, floorHit)) return;
        clearDrawingPreview(); clearCloseHint();
        drawClickRef.current = null; emptyClickRef.current = null;
        selectMovingLine(id);
        button.focus(); sceneHandle.renderer.domElement.setPointerCapture(event.pointerId);
        const pivot = lineRotationCenter(line);
        const angle = Math.atan2(floorHit.z - pivot[1], floorHit.x - pivot[0]);
        lineDragRef.current = { start: line, next: line, index: -1, kind, moveOrigin: floorHit.clone(), pointerStart: { x: event.clientX, y: event.clientY },
          ...(kind === 'rotate' ? { rotation: { pivot, lastAngle: angle, startAngle: angle, angle: 0, applied: 0,
            radius: Math.hypot(floorHit.x - pivot[0], floorHit.z - pivot[1]),
            handles: new Map(Array.from(lineTransformControls, ([key, control]) => [key, control.mesh.position.clone()])) } } : {}) };
        invalidateScene();
        sceneHandle.controls.enabled = false;
      };
      button.onpointercancel = cancelLineTransform;
      button.onkeydown = event => {
        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        const line = movableLine(id);
        if (!line || lineDragRef.current) return;
        event.preventDefault(); event.stopPropagation();
        selectMovingLine(id);
        const snap = getSnapSettings(snapSettingsRef.current.preset, snapSettingsRef.current.rotationPreset, event);
        if (kind === 'rotate') {
          const direction = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? 1 : -1;
          onObjectChangeRef.current(rotateLine(line, lineRotationCenter(line), direction * (!event.altKey && snap.rotate ? snap.rotate : Math.PI / 180)));
          return;
        }
        const step = snap.move || (event.shiftKey ? 0.001 : 0.01);
        onObjectChangeRef.current(translateLine(line, [event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0,
          event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0]));
      };
      containerRef.current?.append(button);
      return { id, kind, button, mesh };
    };

    const rotationGuide = new THREE.Group();
    rotationGuide.visible = false;
    for (const width of [3, 1]) {
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(new Float32Array(68 * 6));
      const stroke = new LineSegments2(geometry, new LineMaterial({ linewidth: width, transparent: true, depthWrite: false }));
      stroke.frustumCulled = false; stroke.renderOrder = width === 3 ? 5 : 6;
      rotationGuide.add(stroke);
    }
    sceneHandle.scene.add(rotationGuide);
    const rotationLabel = document.createElement('div');
    rotationLabel.style.cssText = 'position:absolute;display:none;pointer-events:none;padding:3px 6px;border-radius:4px;font-size:12px;font-weight:600;z-index:4;';
    rotationLabel.setAttribute('role', 'status');
    rotationLabel.setAttribute('aria-label', 'Line rotation angle');
    containerRef.current?.append(rotationLabel);
    const updateRotationGuide = () => {
      const rotation = lineDragRef.current?.rotation;
      rotationGuide.visible = !!rotation;
      rotationLabel.style.display = 'none';
      if (!rotation) return;
      const [x, z] = rotation.pivot;
      const radius = rotation.radius;
      const start = rotation.startAngle;
      const sweep = Math.sign(rotation.applied) * Math.min(Math.abs(rotation.applied), Math.PI * 2);
      const end = start - rotation.applied;
      for (const [index, child] of rotationGuide.children.entries()) {
        const stroke = child as LineSegments2;
        const attributes = stroke.geometry.attributes;
        const segment = (i: number, ax: number, az: number, bx: number, bz: number) => {
          attributes.instanceStart.setXYZ(i, ax, 0.014, az);
          attributes.instanceEnd.setXYZ(i, bx, 0.014, bz);
        };
        segment(0, x - 0.06, z, x + 0.06, z);
        segment(1, x, z - 0.06, x, z + 0.06);
        segment(2, x, z, x + Math.cos(start) * radius, z + Math.sin(start) * radius);
        segment(3, x, z, x + Math.cos(end) * radius, z + Math.sin(end) * radius);
        for (let i = 0; i < 64; i++) {
          const a = start - sweep * i / 64, b = start - sweep * (i + 1) / 64;
          segment(i + 4, x + Math.cos(a) * radius, z + Math.sin(a) * radius, x + Math.cos(b) * radius, z + Math.sin(b) * radius);
        }
        attributes.instanceStart.needsUpdate = true; attributes.instanceEnd.needsUpdate = true;
        stroke.material.color.set(index === 0 ? styleColorsRef.current.panel : styleColorsRef.current.accent);
        stroke.material.resolution.set(sceneHandle.renderer.domElement.clientWidth, sceneHandle.renderer.domElement.clientHeight);
      }
      const canvas = sceneHandle.renderer.domElement;
      const screen = new THREE.Vector3(x + Math.cos(end) * radius, 0.014, z + Math.sin(end) * radius).project(sceneHandle.camera);
      if (screen.z < -1 || screen.z > 1) return;
      rotationLabel.style.display = 'block';
      rotationLabel.style.left = `${Math.max(0, Math.min(canvas.clientWidth - 65, (screen.x + 1) * canvas.clientWidth / 2 + 14))}px`;
      rotationLabel.style.top = `${Math.max(0, Math.min(canvas.clientHeight - 24, (1 - screen.y) * canvas.clientHeight / 2 - 28))}px`;
      rotationLabel.style.background = styleColorsRef.current.panel;
      rotationLabel.style.color = styleColorsRef.current.textStrong;
      rotationLabel.textContent = `${Math.round(rotation.applied * 1800 / Math.PI) / 10}°`;
    };

    type PlacementPointer = { clientX: number; clientY: number; shiftKey: boolean; altKey: boolean };
    let placementPointer: PlacementPointer | null = null;
    let placementClick: PointerEvent | null = null;
    const clearPlacementPointer = () => {
      placementPointer = null;
      placementClick = null;
      if (ghostRef.current?.visible) invalidateScene();
    };

    const trackPlacementPointer = ({ clientX, clientY, shiftKey, altKey }: PointerEvent) => {
      placementPointer = { clientX, clientY, shiftKey, altKey };
      invalidateScene();
    };

    const updatePlacementPreview = (event: PlacementPointer | null, commit = false) => {
      const ghost = ghostRef.current;
      const templates = placementObjectsRef.current;
      if (!ghost || !templates) return;
      if (event) updatePointer(event);
      const inCanvas = !!event && Math.abs(tmpPointer.x) <= 1 && Math.abs(tmpPointer.y) <= 1;
      const floorPoint = inCanvas && raycaster.ray.intersectPlane(floorPlane, floorHit);
      const label = templates.length === 1 && templates[0].kind === 'text' && !templates[0].prefabSourceId ? templates[0] : null;
      let attached: typeof label = null;
      if (inCanvas && label) {
        const pickables = Array.from(objectMapRef.current.values()).filter(record => record.root.visible).flatMap(record => record.labelSurfaces ?? record.pickables);
        const hit = raycaster.intersectObjects(pickables, false)[0];
        const parent = hit && objectsRef.current.find(object => object.id === hit.object.userData.stageObjectId);
        if (hit?.face && (parent?.kind === 'model' || canAttachLabelTo(parent)) && (!floorPoint || hit.distance <= raycaster.ray.origin.distanceTo(floorPoint))) {
          const attachment = parent.kind === 'model'
            ? attachmentAtModelHit(parent, objectMapRef.current.get(parent.id)!.root, hit)
            : attachmentAtHit(parent, hit);
          applyAttachedLabelTransform(ghost.children[0], attachment, parent);
          attached = { ...label, name: `${parent.name} label`, position: ghost.children[0].position.toArray() as Vec3, onFloor: false, parentId: parent.id, attachment };
        }
      }
      ghost.visible = !!attached || !!floorPoint;
      if (!ghost.visible) {
        if (ghost.userData.valid !== undefined) {
          delete ghost.userData.valid;
          onPlacementValidityChangeRef.current?.(null);
        }
        return;
      }
      let valid: boolean;
      if (attached) {
        ghost.position.set(0, 0, 0);
        const bounds = new THREE.Box3().setFromObject(ghost);
        const [width, depth] = stageDimensionsRef.current;
        valid = bounds.min.x >= -width / 2 && bounds.max.x <= width / 2 && bounds.min.z >= -depth / 2 && bounds.max.z <= depth / 2;
      } else {
        if (label) applyObjectVisualTransform(ghost.children[0], label);
        const snap = getSnapSettings(snapSettingsRef.current.preset, snapSettingsRef.current.rotationPreset, event ?? {});
        const position = snapPosition([floorHit.x, 0, floorHit.z], snap);
        ghost.position.fromArray(position);
        valid = placementFitsStage(templates, position, stageDimensionsRef.current);
      }
      if (ghost.userData.valid !== valid) {
        ghost.userData.valid = valid;
        ghost.children.forEach(root => tintGhost(root, valid, styleColorsRef.current));
        onPlacementValidityChangeRef.current?.(valid);
      }
      if (commit && valid) {
        const position = ghost.position.toArray() as Vec3;
        onPlaceObjectsRef.current?.(attached ? [attached] : templates.map(object => translateObject(object, position)));
      }
    };

    const updateMarqueeElement = (event: PointerEvent) => {
      const marquee = marqueeRef.current;
      const element = marqueeElementRef.current;
      if (!marquee || !element) return;
      marquee.currentX = event.clientX;
      marquee.currentY = event.clientY;
      const rect = sceneHandle.renderer.domElement.getBoundingClientRect();
      const left = Math.min(marquee.startX, marquee.currentX) - rect.left;
      const top = Math.min(marquee.startY, marquee.currentY) - rect.top;
      const width = Math.abs(marquee.currentX - marquee.startX);
      const height = Math.abs(marquee.currentY - marquee.startY);
      element.style.display = 'block';
      element.style.left = `${left}px`;
      element.style.top = `${top}px`;
      element.style.width = `${width}px`;
      element.style.height = `${height}px`;
    };

    const changeMultiSelection = (ids: string[]) => {
      if (onSelectionChangeRef.current) onSelectionChangeRef.current(ids);
      else onSelectRef.current(ids[ids.length - 1] || null);
    };

    const toggleObjectSelection = (id: string) => {
      const current = selectedIdsRef.current;
      changeMultiSelection(current.includes(id) ? current.filter(selected => selected !== id) : [...current, id]);
    };

    const finishMarquee = () => {
      const marquee = marqueeRef.current;
      if (!marquee) return;
      marqueeRef.current = null;
      if (marqueeElementRef.current) marqueeElementRef.current.style.display = 'none';
      const minX = Math.min(marquee.startX, marquee.currentX);
      const maxX = Math.max(marquee.startX, marquee.currentX);
      const minY = Math.min(marquee.startY, marquee.currentY);
      const maxY = Math.max(marquee.startY, marquee.currentY);
      if (maxX - minX < 8 || maxY - minY < 8) return;
      const rect = sceneHandle.renderer.domElement.getBoundingClientRect();
      const selected: string[] = [];
      const pos = new THREE.Vector3();
      for (const record of objectMapRef.current.values()) {
        record.root.getWorldPosition(pos);
        const projected = pos.clone().project(sceneHandle.camera);
        const x = (projected.x * 0.5 + 0.5) * rect.width + rect.left;
        const y = (-projected.y * 0.5 + 0.5) * rect.height + rect.top;
        if (x >= minX && x <= maxX && y >= minY && y <= maxY) selected.push(record.objectId);
      }
      if (selected.length) {
        const next = Array.from(new Set([...selectedIdsRef.current, ...selected]));
        changeMultiSelection(next);
      }
    };

    const pickScene = (event: MouseEvent) => {
      const lines = objectsRef.current.filter((object): object is EditorLineObject => object.kind === 'line');
      const lineIds = new Set(lines.map(line => line.id));
      const pickables = Array.from(objectMapRef.current.values()).filter(record => !lineIds.has(record.objectId)).flatMap((record) => record.pickables);
      const candidates = raycaster.intersectObjects(pickables, true);
      // A model's selection box can sit in front of a visible label on a sloping face.
      const hits: (THREE.Intersection & { linePointIndex?: number })[] = candidates.some(hit => hit.object.userData.isStageLabel)
        ? candidates.flatMap(hit => {
          const modelSurfaces = objectMapRef.current.get(hit.object.userData.stageObjectId)?.labelSurfaces;
          return modelSurfaces?.length ? raycaster.intersectObjects(modelSurfaces, false) : [hit];
        }) : candidates;
      const rect = sceneHandle.renderer.domElement.getBoundingClientRect();
      for (const line of lines) {
        const root = objectMapRef.current.get(line.id)?.root;
        if (!root || !root.visible) continue;
        const hit = pickEditorLine(line, root, sceneHandle.camera, rect.width, rect.height, event.clientX - rect.left, event.clientY - rect.top, lineActionsRef.current.lineOperation.mode !== 'select' && lineActionsRef.current.lineOperation.pathId === line.id, 'pointerType' in event && event.pointerType === 'touch' ? 44 : 24);
        if (hit) hits.push(hit);
      }
      hits.sort((a, b) => a.distance - b.distance);
      return hits;
    };

    let facePointer: PointerEvent | null = null;
    const clearFacePointer = () => {
      if (facePointer) { facePointer = null; invalidateScene(); }
    };
    const pickResizeSurface = (event: PointerEvent) => {
      updatePointer(event);
      const hit = pickScene(event).find(item => !item.object.userData.stageBuilderHelper || item.object.userData.resizeBounds);
      const object = hit && objectsRef.current.find(item => item.id === hit.object.userData.stageObjectId);
      if (!hit || !isResizableShape(object) || object.locked) return;
      if (selectedRef.current && selectedRef.current !== object.id && lockModeRef.current === 'ignore') return;
      const floorHit = raycaster.intersectObject(floor)[0];
      if (floorHit && floorHit.distance + 0.001 < hit.distance) return;
      const target = pickResizeFace(object, hit, sceneHandle.camera, sceneHandle.renderer.domElement.clientHeight, event.pointerType === 'touch');
      if (target) return { object, hit, target };
    };
    const pressResizeFace = (event: PointerEvent) => {
      if (!pickFacesRef.current || !event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || spaceHeldRef.current) return;
      if (isTransformControlHandleActive(transformRef.current)) return;
      const surface = pickResizeSurface(event);
      if (!surface) return;
      if (surface.object.id !== selectedRef.current) {
        // Mount the picked object's controls before transferring this pointer to them.
        flushSync(() => onSelectRef.current(surface.object.id));
      }
      if (resizeHandlesRef.current?.pressFace(event, surface.target, surface.hit.point)) {
        event.stopImmediatePropagation();
        invalidateScene();
      }
    };

    const closeHint = document.createElement('div');
    closeHint.textContent = 'Close loop';
    closeHint.setAttribute('role', 'tooltip');
    closeHint.style.cssText = 'position:absolute;display:none;pointer-events:none;z-index:4;padding:4px 8px;border-radius:4px;font-size:12px;';
    containerRef.current?.append(closeHint);
    let closeTarget: { pathId: string; index: number } | null = null;
    const clearCloseHint = () => {
      if (!closeTarget) return;
      closeTarget = null;
      closeHint.style.display = 'none';
      invalidateScene();
    };
    const drawingPreview = new THREE.Group();
    drawingPreview.visible = false;
    sceneHandle.scene.add(drawingPreview);
    const previewPoint = createLinePointHandle(-1, styleColorsRef.current);
    drawingPreview.add(previewPoint);
    const previewStrokes = [4, 2].map((width, index) => {
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(new Float32Array(MAX_LINE_SEGMENTS * 6));
      geometry.instanceCount = 0;
      const stroke = new LineSegments2(geometry, new LineMaterial({ linewidth: width, dashed: true, dashSize: 0.08, gapSize: 0.05, transparent: true, depthWrite: false }));
      stroke.computeLineDistances();
      stroke.frustumCulled = false;
      stroke.renderOrder = 996 + index;
      drawingPreview.add(stroke);
      return stroke;
    });
    let drawingPointer: { clientX: number; clientY: number; shiftKey: boolean; altKey: boolean; blocked: boolean } | null = null;
    let previewCache: { line: EditorLineObject | undefined; from: number | undefined; x: number; z: number; valid: boolean } | null = null;
    const clearDrawingPreview = () => {
      drawingPointer = null;
      if (drawingPreview.visible) { drawingPreview.visible = false; invalidateScene(); }
    };
    const updateDrawingPreview = () => {
      const operation = lineActionsRef.current.lineOperation;
      drawingPreview.visible = false;
      if (!drawingPointer || drawingPointer.blocked || drawingPointer.altKey || spaceHeldRef.current || lineDragRef.current
        || operation.mode !== 'edit' || builderModeRef.current !== 'edit' || lookThroughCameraIdRef.current) return;
      const line = objectsRef.current.find(object => object.id === operation.pathId && object.kind === 'line') as EditorLineObject | undefined;
      if (operation.pathId && (!line || line.locked || !objectMapRef.current.get(line.id)?.root.visible)) return;
      const rect = sceneHandle.renderer.domElement.getBoundingClientRect();
      raycaster.setFromCamera(new THREE.Vector2((drawingPointer.clientX - rect.left) / rect.width * 2 - 1,
        1 - (drawingPointer.clientY - rect.top) / rect.height * 2), sceneHandle.camera);
      if (!raycaster.ray.intersectPlane(floorPlane, floorHit)) return;
      const snap = getSnapSettings(snapSettingsRef.current.preset, snapSettingsRef.current.rotationPreset, { shiftKey: drawingPointer.shiftKey });
      const [x, , z] = snapPosition([floorHit.x, 0, floorHit.z], snap);
      const from = operation.pointIndex;
      const y = (line?.y ?? 0.001) + 0.008;
      if (!previewCache || previewCache.line !== line || previewCache.from !== from || previewCache.x !== x || previewCache.z !== z) {
        const candidate = line ? previewLineInsertion(line, from, [x, z]) : null;
        previewCache = { line, from, x, z, valid: !line || !!candidate };
        const route = candidate?.evaluation.route || [];
        for (const stroke of previewStrokes) {
          const attributes = stroke.geometry.attributes;
          let distance = 0;
          for (let i = 1; i < route.length; i++) {
            const a = route[i - 1], b = route[i];
            attributes.instanceStart.setXYZ(i - 1, a[0], y, a[1]);
            attributes.instanceEnd.setXYZ(i - 1, b[0], y, b[1]);
            attributes.instanceDistanceStart.setX(i - 1, distance);
            distance += Math.hypot(b[0] - a[0], b[1] - a[1]);
            attributes.instanceDistanceEnd.setX(i - 1, distance);
          }
          stroke.geometry.instanceCount = Math.max(0, route.length - 1);
          for (const name of ['instanceStart', 'instanceEnd', 'instanceDistanceStart', 'instanceDistanceEnd']) attributes[name].needsUpdate = true;
        }
      }
      if (!previewCache.valid) return;
      drawingPreview.visible = true;
      previewPoint.position.set(x, y, z);
      drawingPreview.updateMatrixWorld(true);
      updateLinePointHandle(previewPoint, sceneHandle.camera, rect.height, true, true, styleColorsRef.current);
      previewStrokes.forEach((stroke, index) => {
        stroke.material.color.set(index === 0 ? styleColorsRef.current.panel : styleColorsRef.current.accent);
        stroke.material.resolution.set(rect.width, rect.height);
      });
    };
    let lastDrawingClick = -Infinity;
    const handlePointerDown = (event: PointerEvent) => {
      clearDrawingPreview();
      placementClick = null;
      if (event.button !== 0) return;
      if (lineActionsRef.current.lineOperation.mode === 'edit') lastDrawingClick = performance.now();
      updatePointer(event);
      if (lookThroughCameraIdRef.current) return;
      if (spaceHeldRef.current || builderModeRef.current === 'navigate' || builderModeRef.current === 'test') return;

      if (builderModeRef.current === 'place') {
        if (event.isPrimary) placementClick = event;
        trackPlacementPointer(event);
        return;
      }

      for (const control of lineTransformControls.values()) {
        const hit = control.mesh.visible ? raycaster.intersectObject(control.mesh)[0] : undefined;
        const front = hit ? pickScene(event)[0] : undefined;
        if (hit && (!front || front.distance >= hit.distance)) {
          control.button.onpointerdown?.call(control.button, event);
          return;
        }
      }

      // TransformControls receives this pointerdown first; if it claimed a gizmo
      // handle, scene picking must not select objects behind the active gizmo.
      if (isTransformControlHandleActive(transformRef.current)) {
        event.preventDefault();
        return;
      }

      const selected = objectsRef.current.find((item) => item.id === selectedRef.current);
      const selectedRoot = selected ? objectMapRef.current.get(selected.id)?.root : null;
      if (lineActionsRef.current.lineOperation.mode === 'select' && controlSchemeRef.current === 'friendly' && !resizeHandlesRef.current && selectedRoot && selected?.kind !== 'text' && canTransform(selected)) {
        const handleHit = raycaster.intersectObjects(friendlyHandlesRef.current?.pickables || [], true)[0];
        const kind = handleHit?.object.userData.friendlyHandle as FriendlyHandleKind | undefined;
        if (kind && raycaster.ray.intersectPlane(floorPlane, floorHit)) {
          event.preventDefault();
          sceneHandle.controls.enabled = false;
          dragStartHit.copy(floorHit);
          dragStartPosition.copy(selectedRoot.position);
          const angle = Math.atan2(floorHit.z - selectedRoot.position.z, floorHit.x - selectedRoot.position.x);
          const distance = Math.max(0.01, Math.hypot(floorHit.x - selectedRoot.position.x, floorHit.z - selectedRoot.position.z));
          const dims = 'dimensions' in selected ? [...selected.dimensions] as number[] : [];
          friendlyDragRef.current = { kind, startAngle: angle, lastAngle: angle, accumulatedAngle: 0, startRotation: 'rotationY' in selected ? selected.rotationY : 0, startDistance: distance, startDimensions: dims };
          selectedRoot.updateMatrix();
          transformStartRef.current = { operation: { mode: kind === 'move' ? 'translate' : kind === 'resize' ? 'scale' : 'rotate', axes: kind === 'move' ? (axisLockRef.current || 'XZ').toUpperCase() : 'XYZ', space: 'world' }, object: selected!, matrix: selectedRoot.matrix.clone(), scale: selectedRoot.scale.clone() };
          return;
        }
      }

      const hits = pickScene(event);
      const firstHit = hits[0];
      // Pressing inside a selected floor tile drags it across the floor in every tool.
      if (lineActionsRef.current.lineOperation.mode === 'select' && selected?.kind === 'base' && selectedRoot && canTransform(selected) && !event.shiftKey
        && firstHit?.object.userData.stageObjectId === selected.id && raycaster.ray.intersectPlane(floorPlane, floorHit)) {
        event.preventDefault();
        sceneHandle.controls.enabled = false;
        dragStartHit.copy(floorHit);
        dragStartPosition.copy(selectedRoot.position);
        friendlyDragRef.current = { kind: 'move' };
        selectedRoot.updateMatrix();
        transformStartRef.current = { operation: { mode: 'translate', axes: (axisLockRef.current || 'XZ').toUpperCase(), space: 'world' }, object: selected, matrix: selectedRoot.matrix.clone(), scale: selectedRoot.scale.clone() };
        return;
      }
      if (firstHit?.object.userData.stageObjectId) {
        const currentId = selectedRef.current;
        let nextId = firstHit.object.userData.stageObjectId as string;
        const operation = lineActionsRef.current.lineOperation;
        if (operation.mode === 'edit' && operation.pathId === nextId) {
          let hit: THREE.Object3D | null = firstHit.object;
          while (hit && hit.userData.linePointIndex === undefined) hit = hit.parent;
          const pointIndex = firstHit.linePointIndex ?? hit?.userData.linePointIndex;
          const line = objectsRef.current.find(object => object.id === nextId) as EditorLineObject;
          if (pointIndex !== undefined && !line.locked) {
            const closeOnClick = canCloseLine(line, operation.pointIndex, pointIndex);
            if (!closeOnClick) lineActionsRef.current.onLineOperationChange?.({ mode: 'edit', pathId: nextId, pointIndex });
            clearCloseHint();
            lineDragRef.current = { start: line, next: line, index: pointIndex, kind: 'point', closeOnClick, pointerStart: { x: event.clientX, y: event.clientY } };
            sceneHandle.controls.enabled = false;
            return;
          }
          return;
        }
        if (lockModeRef.current === 'selectThrough' && currentId && nextId === currentId) {
          const throughHit = hits.find((entry) => entry.object.userData.stageObjectId && entry.object.userData.stageObjectId !== currentId);
          if (throughHit?.object.userData.stageObjectId) nextId = throughHit.object.userData.stageObjectId as string;
        }
        if (currentId && nextId !== currentId && lockModeRef.current === 'ignore' && !event.shiftKey && !selectionCanBypassLock(currentId, nextId)) {
          onLockedSelectionAttemptRef.current?.();
          return;
        }
        if (event.shiftKey) {
          toggleObjectSelection(nextId);
        } else {
          onSelectRef.current(nextId);
        }
        return;
      }

      if (lineActionsRef.current.lineOperation.mode === 'edit' && !event.altKey && raycaster.ray.intersectPlane(floorPlane, floorHit)) {
        const snap = getSnapSettings(snapSettingsRef.current.preset, snapSettingsRef.current.rotationPreset, { shiftKey: event.shiftKey });
        const point = snapPosition([floorHit.x, 0, floorHit.z], snap);
        drawClickRef.current = { x: event.clientX, y: event.clientY, point: [point[0], point[2]] };
        return;
      }
      if (event.shiftKey) {
        marqueeRef.current = { startX: event.clientX, startY: event.clientY, currentX: event.clientX, currentY: event.clientY };
        updateMarqueeElement(event);
        return;
      }

      // Clicking empty space (no hit, no shift, no line edit) may deselect on release.
      // Only the primary (left) button — middle/right are used by OrbitControls for dolly/pan.
      if (event.button === 0) emptyClickRef.current = { x: event.clientX, y: event.clientY };
    };

    const handleDoubleClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || spaceHeldRef.current
        || lookThroughCameraIdRef.current || builderModeRef.current !== 'edit'
        || lineActionsRef.current.lineOperation.mode !== 'select' || performance.now() - lastDrawingClick < 500) return;
      updatePointer(event);
      const hit = pickScene(event)[0];
      const line = objectsRef.current.find(object => object.id === hit?.object.userData.stageObjectId);
      if (line?.kind !== 'line' || line.locked || line.id !== selectedRef.current) return;
      event.preventDefault();
      lineActionsRef.current.onLineOperationChange?.({ mode: 'edit', pathId: line.id, pointIndex: line.points.length - 1 });
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (pickFacesRef.current && !event.buttons && event.target === sceneHandle.renderer.domElement && !spaceHeldRef.current) {
        facePointer = event;
        invalidateScene();
      } else clearFacePointer();
      if (builderModeRef.current === 'place') {
        if (event.target !== sceneHandle.renderer.domElement) {
          clearPlacementPointer();
          return;
        }
        if (placementClick && (event.pointerId !== placementClick.pointerId
          || Math.hypot(event.clientX - placementClick.clientX, event.clientY - placementClick.clientY) >= 5)) {
          placementClick = null;
        }
        trackPlacementPointer(event);
        return;
      }
      updatePointer(event);
      const lineDrag = lineDragRef.current;
      if (lineDrag && lineDrag.kind !== 'keyboard') {
        if (lineDrag.pointerStart) {
          if (Math.hypot(event.clientX - lineDrag.pointerStart.x, event.clientY - lineDrag.pointerStart.y) < 4) return;
          lineDrag.pointerStart = undefined;
          if (lineDrag.closeOnClick) {
            lineDrag.closeOnClick = false;
            lineActionsRef.current.onLineOperationChange?.({ mode: 'edit', pathId: lineDrag.start.id, pointIndex: lineDrag.index });
          }
        }
        const plane = ['move', 'rotate'].includes(lineDrag.kind) ? floorPlane : new THREE.Plane(new THREE.Vector3(0, 1, 0), -(lineDrag.start.y ?? 0.001));
        if (!raycaster.ray.intersectPlane(plane, floorHit)) return;
        if (lineDrag.kind === 'move') {
          const snap = getSnapSettings(snapSettingsRef.current.preset, snapSettingsRef.current.rotationPreset, event);
          const origin = lineDrag.moveOrigin!;
          const [x, , z] = snapPosition([floorHit.x - origin.x, 0, floorHit.z - origin.z], snap);
          lineDrag.next = translateLine(lineDrag.start, [x, z]);
        } else if (lineDrag.kind === 'rotate') {
          const rotation = lineDrag.rotation!;
          const x = floorHit.x - rotation.pivot[0], z = floorHit.z - rotation.pivot[1];
          if (Math.hypot(x, z) < 0.001) return;
          const angle = Math.atan2(z, x);
          const delta = rotation.lastAngle - angle;
          rotation.angle += Math.atan2(Math.sin(delta), Math.cos(delta));
          rotation.lastAngle = angle;
          rotation.applied = event.altKey ? rotation.angle : snapAngle(rotation.angle, getSnapSettings(snapSettingsRef.current.preset, snapSettingsRef.current.rotationPreset, event));
          lineDrag.next = rotateLine(lineDrag.start, rotation.pivot, rotation.applied);
        } else if (lineDrag.kind === 'point') {
          const snap = getSnapSettings(snapSettingsRef.current.preset, snapSettingsRef.current.rotationPreset, { shiftKey: event.shiftKey, altKey: event.altKey });
          const point = snapPosition([floorHit.x, 0, floorHit.z], snap);
          lineDrag.next = moveLinePoint(lineDrag.start, lineDrag.index, [point[0], point[2]]);
        } else {
          const point = lineDrag.start.points[lineDrag.index];
          const outgoing = lineDrag.start.points[(lineDrag.index + 1) % lineDrag.start.points.length];
          const dx = outgoing[0] - point[0], dz = outgoing[1] - point[1];
          const distance = Math.hypot(dx, dz);
          const trim = Math.max(0.001, ((floorHit.x - point[0]) * dx + (floorHit.z - point[1]) * dz) / distance);
          lineDrag.next = setLineCorner(lineDrag.start, lineDrag.index, { mode: 'rounded', sizing: 'manual', trim });
        }
        lineActionsRef.current.onLinePreview?.(lineDrag.next);
        return;
      }
      const moveHit = Array.from(lineTransformControls.values()).find(control => control.mesh.visible && raycaster.intersectObject(control.mesh).length > 0);
      sceneHandle.renderer.domElement.style.cursor = moveHit ? (moveHit.kind === 'rotate' ? 'grab' : 'move') : '';
      if (moveHit && !event.buttons) { clearDrawingPreview(); clearCloseHint(); return; }
      const operation = lineActionsRef.current.lineOperation;
      const line = operation.mode === 'edit' ? objectsRef.current.find(object => object.id === operation.pathId && object.kind === 'line') as EditorLineObject | undefined : undefined;
      const hit = operation.mode === 'edit' && event.target === sceneHandle.renderer.domElement && !event.buttons && !spaceHeldRef.current ? pickScene(event)[0] : undefined;
      if (operation.mode === 'edit' && event.target === sceneHandle.renderer.domElement && !event.buttons) {
        drawingPointer = { clientX: event.clientX, clientY: event.clientY, shiftKey: event.shiftKey, altKey: event.altKey, blocked: !!hit };
        invalidateScene();
      } else clearDrawingPreview();
      if (line && operation.mode === 'edit' && hit?.object.userData.stageObjectId === line.id && hit.linePointIndex !== undefined && canCloseLine(line, operation.pointIndex, hit.linePointIndex)) {
        closeTarget = { pathId: line.id, index: hit.linePointIndex };
        const rect = containerRef.current!.getBoundingClientRect();
        closeHint.style.display = 'block';
        closeHint.style.left = `${Math.min(event.clientX - rect.left + 14, rect.width - 90)}px`;
        closeHint.style.top = `${Math.max(0, event.clientY - rect.top - 32)}px`;
        closeHint.style.background = styleColorsRef.current.panel;
        closeHint.style.color = styleColorsRef.current.textStrong;
        invalidateScene();
      } else clearCloseHint();

      if (marqueeRef.current) {
        updateMarqueeElement(event);
        return;
      }

      if (isTransformControlDragging(transformRef.current)) return;

      const drag = friendlyDragRef.current;
      const selected = objectsRef.current.find((item) => item.id === selectedRef.current);
      const selectedRoot = selected ? objectMapRef.current.get(selected.id)?.root : null;
      if (!drag || !selected || !selectedRoot || selected.kind === 'line' || selected.locked) return;
      if (!raycaster.ray.intersectPlane(floorPlane, floorHit)) return;
      const snap = getSnapSettings(snapSettingsRef.current.preset, snapSettingsRef.current.rotationPreset, { shiftKey: event.shiftKey });
      if (drag.kind === 'move') {
        const next = new THREE.Vector3(dragStartPosition.x + floorHit.x - dragStartHit.x, dragStartPosition.y, dragStartPosition.z + floorHit.z - dragStartHit.z);
        if (axisLockRef.current === 'x') next.z = dragStartPosition.z;
        if (axisLockRef.current === 'z') next.x = dragStartPosition.x;
        const axes = (axisLockRef.current || 'XZ').toUpperCase();
        if (transformStartRef.current) transformStartRef.current.operation.axes = axes;
        const snapped = snapConstrainedPosition(dragStartPosition.toArray() as Vec3, next.toArray() as Vec3, axes, snap.move);
        selectedRoot.position.set(snapped[0], snapped[1], snapped[2]);
      } else if (drag.kind === 'rotate' && 'rotationY' in selected) {
        const angle = Math.atan2(floorHit.z - selectedRoot.position.z, floorHit.x - selectedRoot.position.x);
        const previousAngle = drag.lastAngle ?? drag.startAngle ?? angle;
        let delta = angle - previousAngle;
        if (delta > Math.PI) delta -= Math.PI * 2;
        if (delta < -Math.PI) delta += Math.PI * 2;
        drag.lastAngle = angle;
        drag.accumulatedAngle = (drag.accumulatedAngle || 0) + delta;
        selectedRoot.rotation.y = snapAngle((drag.startRotation || 0) + drag.accumulatedAngle, snap);
        if (selected.kind === 'cube' && selected.semanticKind === 'ramp') selectedRoot.rotation.x = selected.rampAngle ?? selected.orientation?.[0] ?? 0;
      } else if (drag.kind === 'resize' && supportsResize(selected)) {
        const distance = Math.max(0.01, Math.hypot(floorHit.x - selectedRoot.position.x, floorHit.z - selectedRoot.position.z));
        const factor = Math.max(0.2, Math.min(5, distance / (drag.startDistance || distance)));
        selectedRoot.scale.set(factor, selected.kind === 'base' ? 1 : factor, factor);
      }
      updateAttachedLabelVisuals(new Set([selected.id]));
      invalidateScene(true);
    };

    const handlePointerUp = (event: PointerEvent) => {
      const down = placementClick;
      placementClick = null;
      if (builderModeRef.current === 'place') {
        if (down?.pointerId === event.pointerId && event.button === 0 && event.target === sceneHandle.renderer.domElement
          && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 5) {
          updatePlacementPreview(event, true);
        }
        return;
      }
      const lineDrag = lineDragRef.current;
      if (lineDrag && lineDrag.kind !== 'keyboard') {
        if (event.button !== 0) return;
        if (lineDrag.closeOnClick && lineDrag.pointerStart && Math.hypot(event.clientX - lineDrag.pointerStart.x, event.clientY - lineDrag.pointerStart.y) < 4) {
          lineDrag.next = closeLine(lineDrag.start);
          lineActionsRef.current.onLineOperationChange?.({ mode: 'edit', pathId: lineDrag.start.id, pointIndex: lineDrag.index });
        }
        finishLineDrag(); return;
      }
      const draw = drawClickRef.current;
      drawClickRef.current = null;
      if (draw && Math.hypot(event.clientX - draw.x, event.clientY - draw.y) < 5) lineActionsRef.current.onAppendLinePoint?.(draw.point);
      if (marqueeRef.current) finishMarquee();
      if (friendlyDragRef.current) {
        friendlyDragRef.current = null;
        sceneHandle.controls.enabled = true;
        commitSelectedTransform();
        transformStartRef.current = null;
      }
      const emptyDown = emptyClickRef.current;
      emptyClickRef.current = null;
      if (emptyDown && Math.hypot(event.clientX - emptyDown.x, event.clientY - emptyDown.y) < 5) {
        onSelectRef.current(null);
      }
    };

    const applyGizmoSnap = () => {
      const gizmo = transformRef.current;
      if (!gizmo) return;
      const snap = snapSettingsRef.current;
      if (altHeldRef.current) {
        gizmo.setTranslationSnap(null);
        gizmo.setRotationSnap(null);
      } else if (shiftHeldRef.current) {
        gizmo.setTranslationSnap(Math.min(snap.move || 0.1, 0.1));
        gizmo.setRotationSnap((15 * Math.PI) / 180);
      } else {
        gizmo.setTranslationSnap(snap.move || null);
        gizmo.setRotationSnap(snap.rotate || null);
      }
    };

    const updatePreviewModifiers = (event: KeyboardEvent) => {
      const pointer = builderModeRef.current === 'place' ? placementPointer : drawingPointer;
      if (!pointer) return;
      pointer.shiftKey = event.shiftKey;
      pointer.altKey = event.altKey;
      invalidateScene();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!keyboardEnabledRef.current) return;
      updatePreviewModifiers(event);
      if (event.key === 'Escape') clearDrawingPreview();
      if (event.key === 'Escape' && lineDragRef.current) {
        event.preventDefault(); event.stopImmediatePropagation();
        lineDragRef.current = null;
        lineActionsRef.current.onLinePreview?.(null);
        sceneHandle.controls.enabled = true;
        invalidateScene();
        return;
      }
      if (event.key === 'Escape' && transformStartRef.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
        wasDraggingRef.current = false;
        transform.reset();
        transform.dragging = false;
        const start = transformStartRef.current;
        const roots = groupTransformRef.current?.rootStartMatrices || new Map(start.object && start.matrix ? [[start.object.id, start.matrix]] : []);
        for (const [id, matrix] of roots) {
          const root = objectMapRef.current.get(id)?.root;
          if (root) { matrix.decompose(root.position, root.quaternion, root.scale); root.updateMatrixWorld(true); }
        }
        friendlyDragRef.current = null;
        groupTransformRef.current = null;
        transformStartRef.current = null;
        sceneHandle.controls.enabled = true;
        updateAttachedLabelVisuals(new Set(roots.keys()));
        invalidateScene(true);
        return;
      }
      if (event.code === 'Space') { spaceHeldRef.current = true; placementClick = null; }
      if (event.key === 'Shift' && !shiftHeldRef.current) {
        shiftHeldRef.current = true;
        applyGizmoSnap();
      }
      if (event.key === 'Alt' && !altHeldRef.current) {
        altHeldRef.current = true;
        applyGizmoSnap();
      }
      if (event.key.toLowerCase() === 'x') axisLockRef.current = 'x';
      if (event.key.toLowerCase() === 'y') axisLockRef.current = 'y';
      if (event.key.toLowerCase() === 'z') axisLockRef.current = 'z';
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (!keyboardEnabledRef.current) return;
      updatePreviewModifiers(event);
      if (event.code === 'Space') spaceHeldRef.current = false;
      if (event.key === 'Shift' && shiftHeldRef.current) {
        shiftHeldRef.current = false;
        applyGizmoSnap();
      }
      if (event.key === 'Alt' && altHeldRef.current) {
        altHeldRef.current = false;
        applyGizmoSnap();
      }
      if (['x', 'y', 'z'].includes(event.key.toLowerCase())) axisLockRef.current = null;
    };

    sceneHandle.renderer.domElement.addEventListener('pointerdown', pressResizeFace, true);
    sceneHandle.renderer.domElement.addEventListener('pointerleave', clearFacePointer);
    sceneHandle.renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    sceneHandle.renderer.domElement.addEventListener('pointercancel', cancelLineTransform);
    sceneHandle.renderer.domElement.addEventListener('dblclick', handleDoubleClick);
    sceneHandle.renderer.domElement.addEventListener('pointerleave', clearCloseHint);
    sceneHandle.renderer.domElement.addEventListener('pointerleave', clearDrawingPreview);
    sceneHandle.renderer.domElement.addEventListener('pointerleave', clearPlacementPointer);
    sceneHandle.renderer.domElement.addEventListener('pointercancel', clearPlacementPointer);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp);

    const frame = () => {
      updateDrawingPreview();
      updatePlacementPreview(placementPointer);
      const operation = lineActionsRef.current.lineOperation;
      if (operation.mode !== 'edit' || operation.pathId !== closeTarget?.pathId || lineDragRef.current) clearCloseHint();
      const selectedLine = selectedIdsRef.current.length > 1 ? undefined : objectsRef.current.find((line): line is EditorLineObject => line.kind === 'line' && line.id === selectedRef.current
        && !line.locked && !!objectMapRef.current.get(line.id)?.root.visible && builderModeRef.current === 'edit' && !lookThroughCameraIdRef.current);
      for (const [key, control] of lineTransformControls) {
        if (control.id !== selectedLine?.id) {
          control.button.remove(); control.mesh.removeFromParent(); disposeObject(control.mesh); lineTransformControls.delete(key);
        }
      }
      if (selectedLine) {
        for (const icon of transformIcons) {
          const key = `${selectedLine.id}:${icon.kind}`;
          let control = lineTransformControls.get(key);
          if (!control) { control = createLineTransformControl(selectedLine.id, icon.kind); lineTransformControls.set(key, control); }
          const colors = styleColorsRef.current;
          const focused = control.button === document.activeElement;
          const colorKey = `${colors.panel}:${colors.accent}:${focused}`;
          if (icon.colors !== colorKey) {
            icon.colors = colorKey;
            const context = icon.context;
            context.clearRect(0, 0, 128, 128);
            context.save(); context.translate(8, 8); context.scale(112 / 24, 112 / 24);
            context.strokeStyle = colors.panel; context.lineWidth = focused ? 3 : 2;
            context.lineJoin = 'round'; context.stroke(icon.path);
            context.fillStyle = colors.accent; context.fill(icon.path); context.restore();
            icon.texture.needsUpdate = true;
          }
          const rotation = lineDragRef.current?.rotation;
          if (rotation) {
            const origin = rotation.handles.get(key)!;
            const cos = Math.cos(rotation.applied), sin = Math.sin(rotation.applied);
            const x = origin.x - rotation.pivot[0], z = origin.z - rotation.pivot[1];
            control.mesh.position.set(rotation.pivot[0] + x * cos + z * sin, origin.y, rotation.pivot[1] - x * sin + z * cos);
            control.mesh.updateMatrixWorld(true);
            control.line = undefined;
          } else if (control.line !== selectedLine) {
            const outward = positionLineMoveHandle(control.mesh, selectedLine);
            if (icon.kind === 'rotate' && outward) { control.mesh.position.x -= outward.y * 0.28; control.mesh.position.z += outward.x * 0.28; }
            control.mesh.updateMatrixWorld(true);
            control.line = selectedLine;
          }
          control.button.setAttribute('aria-label', `${icon.kind === 'move' ? 'Move' : 'Rotate'} ${selectedLine.name || 'line'}`);
        }
      }
      updateRotationGuide();
      const pointOccluders = operation.mode === 'select' ? [] : Array.from(objectMapRef.current.values())
        .filter(record => record.objectId !== operation.pathId && record.root.visible).flatMap(record => record.pickables);
      for (const record of objectMapRef.current.values()) {
        const active = operation.mode !== 'select' && operation.pathId === record.objectId;
        for (const child of record.root.children) {
          if (child.userData.linePointIndex === undefined) continue;
          updateLinePointHandle(child as THREE.Mesh, sceneHandle.camera, sceneHandle.renderer.domElement.clientHeight,
            active, active && ((operation.mode === 'edit' ? operation.pointIndex ?? record.root.userData.lastLinePoint : null) === child.userData.linePointIndex || (closeTarget?.pathId === record.objectId && closeTarget.index === child.userData.linePointIndex)), styleColorsRef.current);
          if (child.visible && pointOccluders.length) {
            const world = child.getWorldPosition(new THREE.Vector3());
            const screen = world.clone().project(sceneHandle.camera);
            cornerOcclusionRay.setFromCamera(new THREE.Vector2(screen.x, screen.y), sceneHandle.camera);
            const front = cornerOcclusionRay.intersectObjects(pointOccluders, true)[0];
            const depth = world.sub(cornerOcclusionRay.ray.origin).dot(cornerOcclusionRay.ray.direction);
            child.visible = !front || front.distance >= depth;
          }
        }
      }
      const corners = activeCorners();
      if (cornerPathId !== (corners?.line.id ?? null)) {
        for (const control of cornerControls.values()) { control.button.remove(); control.guide.removeFromParent(); disposeObject(control.guide); }
        cornerControls.clear();
        cornerPathId = corners?.line.id ?? null;
      }
      const liveIndices = new Set(corners?.handles.map(handle => handle.index));
      for (const [index, control] of cornerControls) {
        if (!liveIndices.has(index)) { control.button.remove(); control.guide.removeFromParent(); disposeObject(control.guide); cornerControls.delete(index); }
      }
      for (const corner of corners?.handles || []) {
        let control = cornerControls.get(corner.index);
        if (!control) { control = createCornerControl(corner.index); cornerControls.set(corner.index, control); }
        const root = objectMapRef.current.get(corners!.line.id)!.root;
        const world = root.localToWorld(new THREE.Vector3(...corner.handle));
        const screen = world.clone().project(sceneHandle.camera);
        const pointWorld = root.localToWorld(new THREE.Vector3(...corner.point));
        const point = pointWorld.clone().project(sceneHandle.camera);
        const canvas = sceneHandle.renderer.domElement;
        const x = (screen.x + 1) * canvas.clientWidth / 2, y = (1 - screen.y) * canvas.clientHeight / 2;
        control.button.style.left = `${x - 14}px`;
        control.button.style.top = `${y - 14}px`;
        control.diamond.style.background = styleColorsRef.current.accent;
        control.diamond.style.borderColor = styleColorsRef.current.panel;
        for (const [index, child] of control.guide.children.entries()) {
          const stroke = child as LineSegments2;
          stroke.geometry.attributes.instanceStart.setXYZ(0, pointWorld.x, pointWorld.y, pointWorld.z);
          stroke.geometry.attributes.instanceEnd.setXYZ(0, world.x, world.y, world.z);
          stroke.geometry.attributes.instanceStart.needsUpdate = true;
          stroke.geometry.attributes.instanceEnd.needsUpdate = true;
          stroke.material.color.set(index === 0 ? styleColorsRef.current.panel : styleColorsRef.current.textStrong);
          stroke.material.resolution.set(canvas.clientWidth || 1, canvas.clientHeight || 1);
        }
        cornerOcclusionRay.setFromCamera(new THREE.Vector2(screen.x, screen.y), sceneHandle.camera);
        const front = cornerOcclusionRay.intersectObjects(pointOccluders, true)[0];
        const depth = world.sub(cornerOcclusionRay.ray.origin).dot(cornerOcclusionRay.ray.direction);
        const visible = screen.z >= -1 && screen.z <= 1 && point.z >= -1 && point.z <= 1 && (!front || front.distance >= depth);
        control.button.style.display = visible ? 'block' : 'none';
        control.guide.visible = visible;
      }
      // Fat-line widths are in pixels; keep their resolution uniform in sync with
      // the canvas so they stay crisp through resizes/dolly.
      const gridMaterials = gridMaterialsRef.current;
      if (gridMaterials.length) {
        const el = sceneHandle.renderer.domElement;
        gridMaterials[0].resolution.set(el.clientWidth || 1, el.clientHeight || 1);
        for (let i = 1; i < gridMaterials.length; i++) gridMaterials[i].resolution.copy(gridMaterials[0].resolution);
      }
      const animatedObjectIds = new Set(selectedIdsRef.current);
      if (selectedRef.current) animatedObjectIds.add(selectedRef.current);
      const animatedGroupId = selectedGroupRef.current;
      if (animatedGroupId) groupMemberObjects(animatedGroupId).forEach((object) => animatedObjectIds.add(object.id));
      for (const record of objectMapRef.current.values()) applyRobotSpawnSelectionState(record.root, animatedObjectIds.has(record.objectId));

      const selectedRoot = selectedRef.current ? objectMapRef.current.get(selectedRef.current)?.root : null;
      const canvas = sceneHandle.renderer.domElement;
      selectionRim.resolution.set(canvas.clientWidth || 1, canvas.clientHeight || 1);
      selectionStroke.resolution.copy(selectionRim.resolution);
      selectionRim.color.set(styleColorsRef.current.panel);
      selectionStroke.color.set(styleColorsRef.current.selectionHelper);
      const selectedObject = objectsRef.current.find(item => item.id === selectedRef.current);
      const selectionMesh = selectedIdsRef.current.length === 1 && isResizableShape(selectedObject)
        ? objectMapRef.current.get(selectedObject.id)?.pickables[0] as THREE.Mesh | undefined : undefined;
      if (selectionMesh) {
        if (!selectionMesh.geometry.boundingBox) selectionMesh.geometry.computeBoundingBox();
        selectionMesh.updateWorldMatrix(true, false);
      }
      let outlineCount = 0;
      for (const id of selectedIdsRef.current) {
        const root = objectMapRef.current.get(id)?.root;
        if (!root?.visible) continue;
        const box = selectionMesh?.geometry.boundingBox || editorSelectionBounds(root);
        if (box.isEmpty()) continue;
        let outline = selectionHelper.children[outlineCount] as LineSegments2;
        if (!outline) {
          outline = makeCornerBoundsHelper(selectionRim, selectionStroke);
          selectionHelper.add(outline);
        }
        outline.matrixAutoUpdate = false;
        if (selectionMesh) outline.matrix.copy(selectionMesh.matrixWorld);
        else outline.matrix.identity();
        outline.matrixWorldNeedsUpdate = true;
        updateCornerBoundsHelper(outline, box);
        outline.visible = true;
        outlineCount++;
      }
      while (selectionHelper.children.length > outlineCount) {
        const outline = selectionHelper.children[selectionHelper.children.length - 1] as LineSegments2;
        selectionHelper.remove(outline);
        outline.geometry.dispose();
      }
      const groupHelper = groupSelectionHelperRef.current;
      const selectedGroupId = selectedGroupRef.current;
      const groupBox = selectedGroupId ? boundsForMembers(groupMemberObjects(selectedGroupId)) : null;
      if (groupHelper && groupBox) {
        updateCornerBoundsHelper(groupHelper, groupBox);
        groupHelper.visible = true;
      } else if (groupHelper) {
        groupHelper.visible = false;
      }
      const handles = friendlyHandlesRef.current?.root;
      if (handles && selectedRoot && !resizeHandlesRef.current && builderModeRef.current === 'edit' && lineActionsRef.current.lineOperation.mode === 'select' && controlSchemeRef.current === 'friendly' && selectedObject?.kind !== 'text' && canTransform(selectedObject)) {
        handles.visible = true;
        handles.position.copy(selectedRoot.position);
        handles.position.y = 0.01;
      } else if (handles) {
        handles.visible = false;
      }
      sceneHandle.camera.updateMatrixWorld();
      faceHighlight.visible = false;
      const surface = pickFacesRef.current && facePointer ? pickResizeSurface(facePointer) : undefined;
      if (surface) canvas.dataset.resizeAxis = faceDragDirection(surface.object, surface.target, sceneHandle.camera, canvas.clientHeight).axis;
      else delete canvas.dataset.resizeAxis;
      if (resizeHandlesRef.current) {
        const occluders = selectedObject?.kind === 'text' ? Array.from(objectMapRef.current.values())
          .filter(record => record.objectId !== selectedRef.current && record.root.visible)
          .flatMap(record => record.labelSurfaces ?? record.pickables) : [];
        resizeHandlesRef.current.update(occluders, faceHighlight, surface?.object.id === selectedRef.current ? surface?.target : undefined);
      }
      const hint = resizeHintRef.current;
      if (hint) hint.hidden = true;
      if (surface && surface.object.id !== selectedRef.current) {
        if (hint && facePointer) {
          const { dimension, length } = faceGeometry(surface.object, surface.target);
          hint.textContent = (canvas.dataset.resizeAxis === 'x' ? '↔ ' : '↕ ') + dimension + ' ' + Number(length.toFixed(3)) + ' m';
          const rect = canvas.getBoundingClientRect();
          hint.style.left = Math.min(Math.max(75, facePointer.clientX - rect.left), rect.width - 75) + 'px';
          hint.style.top = Math.max(32, facePointer.clientY - rect.top) + 'px';
          hint.hidden = false;
        }
        highlightResizeFace(faceHighlight, surface.hit.object as THREE.Mesh, surface.object, surface.target);
        faceHighlight.material.color.set(styleColorsRef.current.accent);
        faceHighlight.material.opacity = 0.32;
      }
      renderScene(sceneHandle);
    };
    const scheduler = createStageBuilderRenderScheduler(frame);
    requestRenderRef.current = scheduler.request;
    const handleControlsChange = () => scheduler.request();
    sceneHandle.controls.addEventListener('change', handleControlsChange);
    scheduler.request();

    return () => {
      requestRenderRef.current = () => undefined;
      scheduler.cancel();
      sceneHandle.controls.removeEventListener('change', handleControlsChange);
      stopMultiSelect();
      sceneHandle.renderer.domElement.removeEventListener('pointerdown', pressResizeFace, true);
      sceneHandle.renderer.domElement.removeEventListener('pointerleave', clearFacePointer);
      sceneHandle.renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      sceneHandle.renderer.domElement.removeEventListener('pointercancel', cancelLineTransform);
      sceneHandle.renderer.domElement.removeEventListener('dblclick', handleDoubleClick);
      sceneHandle.renderer.domElement.removeEventListener('pointerleave', clearCloseHint);
      sceneHandle.renderer.domElement.removeEventListener('pointerleave', clearDrawingPreview);
      sceneHandle.renderer.domElement.removeEventListener('pointerleave', clearPlacementPointer);
      sceneHandle.renderer.domElement.removeEventListener('pointercancel', clearPlacementPointer);
      drawingPreview.removeFromParent();
      disposeObject(drawingPreview);
      closeHint.remove();
      for (const control of lineTransformControls.values()) { control.button.remove(); control.mesh.removeFromParent(); disposeObject(control.mesh); }
      for (const icon of transformIcons) icon.texture.dispose();
      rotationGuide.removeFromParent(); disposeObject(rotationGuide); rotationLabel.remove();
      lineTransformControls.clear();
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('keydown', handleKeyDown, true);
      for (const control of cornerControls.values()) { control.button.remove(); control.guide.removeFromParent(); disposeObject(control.guide); }
      cornerControls.clear();
      window.removeEventListener('keyup', handleKeyUp);
      transform.dispose();
      for (const record of objectMapRef.current.values()) disposeObject(record.root);
      objectMapRef.current.clear();
      if (marqueeElementRef.current) {
        marqueeElementRef.current.remove();
        marqueeElementRef.current = null;
      }
      faceHighlight.material.dispose(); // Its geometry belongs to the picked object.
      for (const outline of selectionHelper.children) (outline as LineSegments2).geometry.dispose();
      groupSelectionHelper.geometry.dispose();
      selectionRim.dispose();
      selectionStroke.dispose();
      if (friendlyHandlesRef.current) {
        sceneHandle.scene.remove(friendlyHandlesRef.current.root);
        disposeObject(friendlyHandlesRef.current.root);
      }
      floor.geometry.dispose();
      (floor.material as THREE.Material).dispose();
      const gridGroup = gridGroupRef.current;
      if (gridGroup) {
        for (const child of gridGroup.children) {
          const line = child as LineSegments2;
          line.geometry.dispose();
          (line.material as THREE.Material).dispose();
        }
        sceneHandle.scene.remove(gridGroup);
      }
      boundaryGeom.dispose();
      (boundary.material as THREE.Material).dispose();
      disposeSceneBackgroundTexture(sceneHandle.scene);
      disposeScene(sceneHandle);
      sceneRef.current = null;
      transformRef.current = null;
      selectionHelperRef.current = null;
      groupSelectionHelperRef.current = null;
      friendlyHandlesRef.current = null;
      groupPivotRef.current = null;
      ghostRef.current = null;
      floorMeshRef.current = null;
      gridGroupRef.current = null;
      gridMaterialsRef.current = [];
      boundaryRef.current = null;
      groupTransformRef.current = null;
    };
  }, [invalidateScene]);

  useEffect(() => {
    const sceneHandle = sceneRef.current;
    if (!sceneHandle) return;
    applySceneSkybox(sceneHandle, skybox, getEditorColors(styleVariant).viewport);
  }, [skybox, styleVariant]);

  useEffect(() => {
    const [width, depth] = stageDimensions;
    const floor = floorMeshRef.current;
    if (floor) {
      floor.geometry.dispose();
      floor.geometry = new THREE.PlaneGeometry(width, depth);
      const mat = floor.material as THREE.MeshStandardMaterial;
      mat.color = color(floorColor);
      mat.needsUpdate = true;
    }
    const gridGroup = gridGroupRef.current;
    if (gridGroup) {
      for (const child of gridGroup.children) {
        const line = child as LineSegments2;
        line.geometry.dispose();
        (line.material as THREE.Material).dispose();
      }
      gridGroup.clear();
      gridMaterialsRef.current = [];
      const baseCell = Math.max(0.1, gridSize || 0.5);
      const floorColor3 = color(floorColor);
      const lum = 0.2126 * floorColor3.r + 0.7152 * floorColor3.g + 0.0722 * floorColor3.b;
      for (const level of GRID_LEVELS) {
        const spacing = baseCell * level.cellStep;
        const line = buildGridLevel(width, depth, spacing, level, floorColor3, lum);
        gridGroup.add(line);
        gridMaterialsRef.current.push(line.material as LineMaterial);
      }
      gridGroup.visible = gridVisible;
    }
    const boundary = boundaryRef.current;
    if (boundary) {
      const halfX = width / 2;
      const halfZ = depth / 2;
      boundary.geometry.dispose();
      boundary.geometry = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-halfX, 0.01, -halfZ), new THREE.Vector3(halfX, 0.01, -halfZ), new THREE.Vector3(halfX, 0.01, halfZ), new THREE.Vector3(-halfX, 0.01, halfZ), new THREE.Vector3(-halfX, 0.01, -halfZ),
      ]);
    }
  }, [stageDimensions, floorColor, gridVisible, gridSize]);

  useEffect(() => {
    const scene = sceneRef.current?.scene;
    if (!scene) return;

    transformRef.current?.detach();
    const previous = objectMapRef.current;
    const previousKeys = visualKeysRef.current;
    const next = new Map<string, MeshRecord>();
    const nextKeys = new Map<string, string>();
    const severities = validationSeverityMap(validationResultsRef.current);
    const objectsById = new Map(objects.map((item) => [item.id, item]));

    for (const object of objects) {
      if (object.hidden) continue;
      if (object.kind === 'text' && object.attachment?.parentId && objectsById.get(object.attachment.parentId)?.hidden) continue;
      const severity = severities.get(object.id);
      // Attached labels follow their parent's transform, so they always rebuild. Everything
      // else (including unattached labels) can be reused when its visual key is stable.
      const reusableKind = !(object.kind === 'text' && object.attachment?.parentId);
      const resolvedAssetUrl = object.kind === 'model' ? resolveAssetUrl(object.filename) : object.kind === 'base' && object.texture ? resolveAssetUrl(object.texture) : undefined;
      const key = reusableKind
        ? objectVisualKey(object, { severity, sensorHelpersVisible, collisionWireVisible, styleVariant, resolvedAssetUrl })
        : null;
      const reusable = key && previousKeys.get(object.id) === key ? previous.get(object.id) : null;
      const record = reusable || makeObjectRoot(object, { validationSeverity: severity, sensorHelpersVisible, collisionWireVisible, resolvedAssetUrl }, { objects, colors: styleColorsRef.current, resolveAssetUrl, onVisualReady: () => invalidateScene(true) });
      if (reusable) {
        // The root may have been hidden by look-through mode on a previous pass.
        record.root.visible = true;
        applyObjectVisualTransform(record.root, object);
      }
      if (key) nextKeys.set(object.id, key);
      if (object.id === lookThroughCameraId) record.root.visible = false;
      next.set(object.id, record);
      if (!reusable) scene.add(record.root);
    }

    for (const [id, record] of previous) {
      if (next.get(id) === record) continue;
      scene.remove(record.root);
      disposeObject(record.root);
    }
    objectMapRef.current = next;
    visualKeysRef.current = nextKeys;

    syncTransformAttachment();
  }, [objects, validationResults, lookThroughCameraId, sensorHelpersVisible, collisionWireVisible, resolveAssetUrl, styleVariant, invalidateScene]);

  useEffect(() => {
    const scene = sceneRef.current?.scene;
    if (!scene || !placementObjects || builderMode !== 'place') return;
    const ghost = new THREE.Group();
    ghost.visible = false;
    for (const object of placementObjects) {
      const { root } = makeObjectRoot(object, { ghost: true }, {
        colors: styleColorsRef.current,
        resolveAssetUrl,
        onVisualReady: () => {
          if (ghost.visible) tintGhost(root, ghost.userData.valid, styleColorsRef.current);
          invalidateScene();
        },
      });
      ghost.add(root);
    }
    ghostRef.current = ghost;
    scene.add(ghost);
    return () => {
      ghost.removeFromParent();
      ghost.children.forEach(disposeObject);
      ghostRef.current = null;
    };
  }, [placementObjects, builderMode, resolveAssetUrl, styleVariant, invalidateScene]);

  useEffect(() => {
    syncTransformAttachment();
  }, [objects, groups, selectedId, selectedIds, selectedGroupId, controlScheme, builderMode, transformMode, lineOperation]);

  useEffect(() => {
    configureTransformControls();
  }, [transformSpace]);

  useEffect(() => {
    const gizmo = transformRef.current;
    if (!gizmo) return;
    const snap = snapSettings || getSnapSettings('medium', '15');
    if (!shiftHeldRef.current && !altHeldRef.current) {
      gizmo.setTranslationSnap(snap.move || null);
      gizmo.setRotationSnap(snap.rotate || null);
    }
  }, [snapSettings]);

  useEffect(() => {
    syncTransformAttachment();
  }, [controlScheme, builderMode]);

  useEffect(() => {
    const sceneHandle = sceneRef.current;
    if (!sceneHandle || !focusRequestNonce) return;
    const currentSelectedId = selectedRef.current;
    const currentGroupId = selectedGroupRef.current;
    const ids = selectedIdsRef.current.length ? selectedIdsRef.current : (currentSelectedId ? [currentSelectedId] : currentGroupId ? groupMemberObjects(currentGroupId).map((object) => object.id) : []);
    const box = new THREE.Box3();
    let hasBox = false;
    for (const id of ids) {
      const root = objectMapRef.current.get(id)?.root;
      if (!root) continue;
      const next = editorSelectionBounds(root);
      if (!hasBox) box.copy(next);
      else box.union(next);
      hasBox = true;
    }
    if (!hasBox) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    const offset = Math.max(1.2, size * 1.2);
    sceneHandle.controls.target.copy(center);
    sceneHandle.camera.up.set(0, 1, 0);
    sceneHandle.camera.position.set(center.x + offset, center.y + offset * 0.7 + 0.8, center.z + offset);
    sceneHandle.controls.update();
  }, [focusRequestNonce]);

  useEffect(() => {
    const sceneHandle = sceneRef.current;
    if (!sceneHandle || !cameraViewRequest?.nonce) return;
    const { camera, controls } = sceneHandle;
    const saved = rememberedCameraRef.current;
    if (cameraViewRequest.restore && saved) {
      rememberedCameraRef.current = null;
      camera.position.copy(saved.position);
      camera.up.copy(saved.up);
      controls.target.copy(saved.target);
      camera.lookAt(saved.target);
      controls.update();
      return;
    }
    if (cameraViewRequest.remember) rememberedCameraRef.current = { position: camera.position.clone(), up: camera.up.clone(), target: controls.target.clone() };
    applyStageBuilderCameraView(sceneHandle, cameraViewRequest.view, stageDimensionsRef.current);
  }, [cameraViewRequest]);

  useEffect(() => {
    const sceneHandle = sceneRef.current;
    if (!sceneHandle) return;
    const camera = lookThroughCameraId ? objects.find((item) => item.id === lookThroughCameraId && item.kind === 'camera') : null;
    const saved = savedEditorCameraRef.current;
    if (camera && camera.kind === 'camera') {
      if (!saved.hasSnapshot) {
        saved.position.copy(sceneHandle.camera.position);
        saved.quaternion.copy(sceneHandle.camera.quaternion);
        saved.up.copy(sceneHandle.camera.up);
        saved.target.copy(sceneHandle.controls.target);
        saved.fov = sceneHandle.camera.fov;
        saved.hasSnapshot = true;
      }
      const dir = cameraLookDirection(camera.rotationY, camera.pitch);
      const target = new THREE.Vector3(camera.position[0] + dir[0], camera.position[1] + dir[1], camera.position[2] + dir[2]);
      sceneHandle.camera.position.set(camera.position[0], camera.position[1], camera.position[2]);
      sceneHandle.camera.up.set(0, 1, 0);
      sceneHandle.controls.target.copy(target);
      sceneHandle.camera.lookAt(target);
      sceneHandle.camera.fov = camera.fov;
      sceneHandle.camera.updateProjectionMatrix();
      sceneHandle.controls.enabled = false;
      sceneHandle.controls.update();
    } else if (saved.hasSnapshot) {
      sceneHandle.camera.position.copy(saved.position);
      sceneHandle.camera.quaternion.copy(saved.quaternion);
      sceneHandle.camera.up.copy(saved.up);
      sceneHandle.camera.fov = saved.fov;
      sceneHandle.controls.target.copy(saved.target);
      sceneHandle.camera.updateProjectionMatrix();
      sceneHandle.controls.enabled = true;
      sceneHandle.controls.update();
      saved.hasSnapshot = false;
    }
    syncTransformAttachment();
  }, [lookThroughCameraId, objects]);

  useEffect(() => {
    invalidateScene(true);
  }, [objects, stageDimensions, invalidateScene]);

  useEffect(() => {
    invalidateScene();
  }, [
    groups,
    selectedId,
    selectedIds,
    selectedGroupId,
    transformMode,
    builderMode,
    placementObjects,
    floorColor,
    skybox,
    gridVisible,
    gridSize,
    transformSpace,
    controlScheme,
    styleVariant,
    validationResults,
    focusRequestNonce,
    cameraViewRequest,
    lookThroughCameraId,
    sensorHelpersVisible,
    collisionWireVisible,
    invalidateScene,
  ]);

  const captureStagePreview = React.useCallback((width = 480, height = 360): string | null => {
    const sceneHandle = sceneRef.current;
    if (!sceneHandle) return null;
    const source = sceneHandle.renderer.domElement;
    if (!source.clientWidth || !source.clientHeight) return null;

    // Hide the editor-only chrome for the capture, then put it back so the
    // viewport returns to exactly the state the user left it in.
    const gridGroup = gridGroupRef.current;
    const boundary = boundaryRef.current;
    const transform = transformRef.current;
    const selectionHelper = selectionHelperRef.current;
    const groupSelectionHelper = groupSelectionHelperRef.current;
    const friendlyHandles = friendlyHandlesRef.current;
    const ghost = ghostRef.current;
    const previousVisibility = {
      grid: gridGroup?.visible,
      boundary: boundary?.visible,
      transform: transform?.visible,
      selection: selectionHelper?.visible,
      groupSelection: groupSelectionHelper?.visible,
      friendly: friendlyHandles?.root.visible,
      ghost: ghost?.visible,
    };
    const camera = sceneHandle.camera;
    const previousCamera = {
      position: camera.position.clone(),
      quaternion: camera.quaternion.clone(),
      up: camera.up.clone(),
      fov: camera.fov,
      target: sceneHandle.controls.target.clone(),
    };

    if (gridGroup) gridGroup.visible = false;
    if (boundary) boundary.visible = false;
    if (transform) transform.visible = false;
    if (selectionHelper) selectionHelper.visible = false;
    if (groupSelectionHelper) groupSelectionHelper.visible = false;
    if (friendlyHandles) friendlyHandles.root.visible = false;
    if (ghost) ghost.visible = false;

    camera.up.set(0, 1, 0);
    applyStageBuilderCameraView(sceneHandle, 'perspective', stageDimensionsRef.current);
    // Pull back from the editor's tight perspective fit so the stage keeps a
    // margin; the panel shows the preview with `object-fit: cover`, which
    // crops that margin instead of the stage.
    const framingTarget = sceneHandle.controls.target.clone();
    const pullbackOffset = camera.position.clone().sub(framingTarget).multiplyScalar(1.4);
    camera.position.copy(framingTarget).add(pullbackOffset);
    camera.lookAt(framingTarget);
    camera.updateProjectionMatrix();
    sceneHandle.controls.enabled = false;

    // Render a true 4:3 frame at the requested resolution. Drawing the
    // near-square editor viewport straight into a 4:3 canvas stretched the
    // stage, which then read as "cropped" inside the narrow preview strip.
    const renderer = sceneHandle.renderer;
    const previousPixelRatio = renderer.getPixelRatio();
    const previousSize = renderer.getSize(new THREE.Vector2());
    const previousAspect = camera.aspect;
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.setViewport(0, 0, width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.clear();
    renderer.render(sceneHandle.scene, camera);
    let dataUrl: string | null = renderer.domElement.toDataURL('image/png');
    // Keep the stored preview clear of the backend's 512 KiB cap for noisy stages.
    if (dataUrl.length > 480 * 1024) {
      const smallerWidth = Math.round(width / 2);
      const smallerHeight = Math.round(height / 2);
      renderer.setSize(smallerWidth, smallerHeight, false);
      renderer.setViewport(0, 0, smallerWidth, smallerHeight);
      camera.aspect = smallerWidth / smallerHeight;
      camera.updateProjectionMatrix();
      renderer.clear();
      renderer.render(sceneHandle.scene, camera);
      dataUrl = renderer.domElement.toDataURL('image/png');
    }
    renderer.setPixelRatio(previousPixelRatio);
    renderer.setSize(previousSize.x, previousSize.y, false);
    camera.aspect = previousAspect;
    camera.updateProjectionMatrix();

    camera.position.copy(previousCamera.position);
    camera.quaternion.copy(previousCamera.quaternion);
    camera.up.copy(previousCamera.up);
    camera.fov = previousCamera.fov;
    camera.updateProjectionMatrix();
    sceneHandle.controls.target.copy(previousCamera.target);
    sceneHandle.controls.enabled = true;
    sceneHandle.controls.update();
    if (gridGroup) gridGroup.visible = previousVisibility.grid ?? true;
    if (boundary) boundary.visible = previousVisibility.boundary ?? true;
    if (transform) transform.visible = previousVisibility.transform ?? true;
    if (selectionHelper) selectionHelper.visible = previousVisibility.selection ?? true;
    if (groupSelectionHelper) groupSelectionHelper.visible = previousVisibility.groupSelection ?? true;
    if (friendlyHandles) friendlyHandles.root.visible = previousVisibility.friendly ?? true;
    if (ghost) ghost.visible = previousVisibility.ghost ?? true;
    renderScene(sceneHandle);

    return dataUrl;
  }, []);

  useImperativeHandle(ref, () => ({
    captureStagePreview,
    measureLowestPoint: async (object) => {
      const existing = objectMapRef.current.get(object.id)?.root;
      const root = existing || makeObjectRoot(object, {}, { resolveAssetUrl }).root;
      try {
        if (object.kind === 'model' && !(await root.userData.stageBuilderVisualReady)) {
          throw new Error('The model could not load. Floor placement has not changed the stage.');
        }
        if (root.userData.stageBuilderDisposed) throw new Error('The selection changed. Try Place on floor again.');
        return lowestGeometryPoint(root);
      } finally {
        if (!existing) disposeObject(root);
      }
    },
  }), [captureStagePreview, resolveAssetUrl]);

  return <div ref={containerRef} style={{ width: '100%', height: '100%', minHeight: 420, position: 'relative' }}>
    {resizeMode && <span hidden aria-hidden="true" ref={resizeHintRef} className="stage-resize-hint"
      style={{ backgroundColor: getEditorColors(styleVariant).panel, color: getEditorColors(styleVariant).textStrong }} />}
    {(resizeObject?.kind === 'text' || (controlScheme === 'legacyGizmo' && isResizableShape(resizeObject))) && onObjectPreview &&
      <StageResizeHandles key={resizeObject.id} ref={resizeHandlesRef} object={resizeObject} scene={sceneRef}
        getRecord={() => objectMapRef.current.get(resizeObject.id)}
        snap={snapSettings || getSnapSettings('medium', '15')} colors={getEditorColors(styleVariant)}
        onPreview={onObjectPreview} onChange={onObjectChange} requestFrame={invalidateScene} />}
  </div>;
});
