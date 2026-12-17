// The 3D view: draws the world's chunks, the grid and the editing overlays, and turns pointer
// input into camera moves or tool events.

import * as THREE from 'three';
import type { Volume } from '../core/volume';
import { CHUNK, chunkKeyToPos, type Box, type World } from '../core/world';
import { IconSheet } from './icons';
import { meshChunk, meshVolume, type MeshData } from './mesher';
import { DIR_VEC, type Bakery } from './models';
import { raycast, type RayHit, type RayOptions } from './raycast';

// Colours are multiplied the way the game does it (in display space), so colour management is off.
THREE.ColorManagement.enabled = false;

export interface PointerInfo {
  /** Client coordinates. */
  x: number;
  y: number;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
}

export interface ViewportEvents {
  toolDown?(e: PointerInfo): void;
  toolMove?(e: PointerInfo, dragging: boolean): void;
  toolUp?(e: PointerInfo): void;
  toolCancel?(): void;
  secondaryClick?(e: PointerInfo): void;
  middleClick?(e: PointerInfo): void;
  leave?(): void;
  /** Return true to keep the wheel from zooming. */
  wheel?(deltaY: number, e: PointerInfo): boolean;
  cameraChanged?(): void;
  frame?(): void;
}

interface ChunkObjects {
  opaque?: THREE.Mesh;
  translucent?: THREE.Mesh;
}

const GRID_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const GRID_FRAGMENT = /* glsl */ `
varying vec3 vWorld;
uniform vec3 uCamera;
uniform float uFade;
float lines(vec2 p, float scale) {
  vec2 c = p / scale;
  vec2 w = fwidth(c);
  vec2 g = abs(fract(c - 0.5) - 0.5) / w;
  // Where cells shrink to a pixel or less the lines would merge into a haze, so they fade out first.
  float thin = 1.0 - clamp(max(w.x, w.y) * 2.2 - 0.1, 0.0, 1.0);
  return (1.0 - min(min(g.x, g.y), 1.0)) * thin;
}
void main() {
  vec2 p = vWorld.xz;
  float d = distance(uCamera, vWorld);
  float fine = lines(p, 1.0) * 0.13 * (1.0 - smoothstep(uFade * 0.12, uFade * 0.45, d));
  float coarse = lines(p, 16.0) * 0.26;
  float a = max(fine, coarse);
  vec3 col = vec3(0.72, 0.78, 0.9);
  vec2 ax = abs(p) / fwidth(p);
  if (ax.y < 1.2) { col = vec3(0.96, 0.38, 0.4); a = 0.85; }
  if (ax.x < 1.2) { col = vec3(0.36, 0.58, 0.98); a = 0.85; }
  a *= 1.0 - smoothstep(uFade * 0.55, uFade, d);
  if (a < 0.003) discard;
  gl_FragColor = vec4(col, a);
}`;

function boxEdges(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const c = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 0, 1],
    [0, 0, 1],
    [0, 1, 0],
    [1, 1, 0],
    [1, 1, 1],
    [0, 1, 1],
  ];
  const e = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];
  const pos = new Float32Array(e.length * 3);
  e.forEach((v, i) => pos.set(c[v], i * 3));
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return g;
}

function unitBox(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1, 1, 1);
  g.translate(0.5, 0.5, 0.5);
  return g;
}

function toGeometry(data: MeshData, sx: number, sy: number, sz: number): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  g.setAttribute('color', new THREE.BufferAttribute(data.colors, 4, true));
  g.setIndex(new THREE.BufferAttribute(data.indices, 1));
  g.boundingBox = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(sx + 1, sy + 1, sz + 1));
  g.boundingSphere = new THREE.Sphere(
    new THREE.Vector3(sx / 2, sy / 2, sz / 2),
    Math.sqrt(sx * sx + sy * sy + sz * sz) / 2 + 1.5,
  );
  return g;
}

export class Viewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.1, 8000);
  readonly canvas: HTMLCanvasElement;
  events: ViewportEvents = {};

  // Orbit camera: a target point, two angles and a distance.
  readonly target = new THREE.Vector3(0, 0, 0);
  yaw = Math.PI * 0.25;
  pitch = 0.55;
  distance = 48;

  /** Height of the ground grid. */
  gridY = 0;
  /** Visible layers (inclusive). */
  yMin = -Infinity;
  yMax = Infinity;

  private atlas: THREE.Texture;
  private atlasVersion = -1;
  private opaqueMat: THREE.MeshBasicMaterial;
  private translucentMat: THREE.MeshBasicMaterial;
  private ghostMat: THREE.MeshBasicMaterial;
  private ghostTranslucentMat: THREE.MeshBasicMaterial;
  private chunkGroup = new THREE.Group();
  private overlay = new THREE.Group();
  private chunks = new Map<number, ChunkObjects>();
  private grid: THREE.Mesh;
  private gridMat: THREE.ShaderMaterial;

  private hoverBox: THREE.LineSegments;
  private hoverFace: THREE.Mesh;
  private selectionLines: THREE.LineSegments;
  private selectionXray: THREE.LineSegments;
  private selectionFill: THREE.Mesh;
  private ghost = new THREE.Group();
  private previewBox: THREE.LineSegments;
  private mirrorPlanes = new THREE.Group();

  private needsRender = true;
  private raf = 0;
  private disposed = false;
  private resizeObserver: ResizeObserver;
  private raycaster = new THREE.Raycaster();
  private pendingChunks = 0;
  /** Triangles drawn in the last frame. */
  triangles = 0;

  constructor(
    private container: HTMLElement,
    private world: World,
    readonly bakery: Bakery,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'viewport-canvas';
    this.canvas.tabIndex = 0;
    container.appendChild(this.canvas);

    const assets = bakery.assets;
    this.atlas = new THREE.CanvasTexture(assets.canvas as HTMLCanvasElement);
    this.atlas.magFilter = THREE.NearestFilter;
    this.atlas.minFilter = THREE.NearestFilter;
    this.atlas.generateMipmaps = false;
    this.atlas.flipY = false;
    this.atlas.colorSpace = THREE.NoColorSpace;
    this.atlasVersion = assets.textureVersion;

    this.opaqueMat = new THREE.MeshBasicMaterial({ map: this.atlas, vertexColors: true, alphaTest: 0.5 });
    this.translucentMat = new THREE.MeshBasicMaterial({
      map: this.atlas,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      alphaTest: 0.02,
    });
    this.ghostMat = new THREE.MeshBasicMaterial({
      map: this.atlas,
      vertexColors: true,
      alphaTest: 0.5,
      transparent: true,
      opacity: 0.72,
      color: 0xd8ecff,
    });
    this.ghostTranslucentMat = new THREE.MeshBasicMaterial({
      map: this.atlas,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      opacity: 0.6,
      alphaTest: 0.02,
    });

    this.scene.add(this.chunkGroup);
    this.scene.add(this.overlay);

    this.gridMat = new THREE.ShaderMaterial({
      vertexShader: GRID_VERTEX,
      fragmentShader: GRID_FRAGMENT,
      uniforms: { uCamera: { value: new THREE.Vector3() }, uFade: { value: 600 } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const plane = new THREE.PlaneGeometry(1, 1);
    plane.rotateX(-Math.PI / 2);
    this.grid = new THREE.Mesh(plane, this.gridMat);
    this.grid.renderOrder = -1;
    this.grid.frustumCulled = false;
    this.overlay.add(this.grid);

    const edges = boxEdges();
    this.hoverBox = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }));
    this.hoverBox.visible = false;
    this.hoverBox.renderOrder = 5;
    this.overlay.add(this.hoverBox);

    const facePlane = new THREE.PlaneGeometry(1, 1);
    this.hoverFace = new THREE.Mesh(
      facePlane,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.hoverFace.visible = false;
    this.hoverFace.renderOrder = 5;
    this.overlay.add(this.hoverFace);

    this.selectionLines = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x7ee0a8 }));
    this.selectionXray = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: 0x7ee0a8, transparent: true, opacity: 0.28, depthTest: false }),
    );
    this.selectionFill = new THREE.Mesh(
      unitBox(),
      new THREE.MeshBasicMaterial({ color: 0x5fd89a, transparent: true, opacity: 0.09, depthWrite: false, side: THREE.DoubleSide }),
    );
    for (const o of [this.selectionLines, this.selectionXray, this.selectionFill]) {
      o.visible = false;
      o.renderOrder = 4;
      o.frustumCulled = false;
      this.overlay.add(o);
    }

    this.previewBox = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.95, depthTest: false }),
    );
    this.previewBox.visible = false;
    this.previewBox.renderOrder = 6;
    this.previewBox.frustumCulled = false;
    this.overlay.add(this.previewBox);

    this.ghost.visible = false;
    this.overlay.add(this.ghost);
    this.overlay.add(this.mirrorPlanes);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.bindInput();
    this.world.markAllDirty();
    const loop = () => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(loop);
      this.frame();
    };
    this.raf = requestAnimationFrame(loop);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    this.unbindInput?.();
    for (const key of [...this.chunks.keys()]) this.removeChunk(key);
    this.clearGhost();
    this.renderer.dispose();
    this.canvas.remove();
  }

  invalidate() {
    this.needsRender = true;
  }

  private resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  // ------------------------------------------------------------------ camera

  private updateCamera() {
    const cp = Math.cos(this.pitch);
    this.camera.position.set(
      this.target.x + this.distance * cp * Math.sin(this.yaw),
      this.target.y + this.distance * Math.sin(this.pitch),
      this.target.z + this.distance * cp * Math.cos(this.yaw),
    );
    this.camera.lookAt(this.target);
    this.camera.near = Math.max(0.05, this.distance / 2000);
    this.camera.far = Math.max(2000, this.distance * 8);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  orbit(dYaw: number, dPitch: number) {
    this.yaw += dYaw;
    this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch + dPitch));
    this.cameraMoved();
  }

  /** Moves the target in the view plane by a pixel distance. */
  pan(dxPixels: number, dyPixels: number) {
    const scale = (2 * this.distance * Math.tan((this.camera.fov * Math.PI) / 360)) / Math.max(1, this.canvas.clientHeight);
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
    this.target.addScaledVector(right, -dxPixels * scale).addScaledVector(up, dyPixels * scale);
    this.cameraMoved();
  }

  /** Moves the target along the ground relative to the view direction (for keyboard movement). */
  walk(forward: number, right: number, up: number) {
    const speed = Math.max(0.2, this.distance * 0.02);
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    this.target.x += (-sin * forward + cos * right) * speed;
    this.target.z += (-cos * forward - sin * right) * speed;
    this.target.y += up * speed;
    this.cameraMoved();
  }

  zoom(factor: number, toward?: THREE.Vector3) {
    const next = Math.max(1.5, Math.min(6000, this.distance * factor));
    const f = next / this.distance;
    if (toward) this.target.lerp(toward, 1 - f);
    this.distance = next;
    this.cameraMoved();
  }

  setView(yaw: number, pitch: number) {
    this.yaw = yaw;
    this.pitch = Math.max(-1.55, Math.min(1.55, pitch));
    this.cameraMoved();
  }

  /** Frames a box of blocks. */
  focus(box: Box | null) {
    if (!box) {
      this.target.set(0, this.gridY, 0);
      this.distance = 48;
    } else {
      const sx = box.max[0] - box.min[0] + 1;
      const sy = box.max[1] - box.min[1] + 1;
      const sz = box.max[2] - box.min[2] + 1;
      this.target.set(box.min[0] + sx / 2, box.min[1] + sy / 2, box.min[2] + sz / 2);
      const radius = Math.sqrt(sx * sx + sy * sy + sz * sz) / 2;
      this.distance = Math.max(6, (radius / Math.sin((this.camera.fov * Math.PI) / 360)) * 1.05);
    }
    this.cameraMoved();
  }

  private cameraMoved() {
    this.updateCamera();
    this.invalidate();
    this.events.cameraChanged?.();
  }

  // ------------------------------------------------------------------ picking

  ray(clientX: number, clientY: number): { origin: [number, number, number]; dir: [number, number, number] } {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const o = this.raycaster.ray.origin;
    const d = this.raycaster.ray.direction;
    return { origin: [o.x, o.y, o.z], dir: [d.x, d.y, d.z] };
  }

  pick(clientX: number, clientY: number, options: RayOptions = {}): RayHit | null {
    const { origin, dir } = this.ray(clientX, clientY);
    return raycast(this.world, this.bakery, origin, dir, {
      yMin: this.yMin,
      yMax: this.yMax,
      groundY: this.gridY,
      ...options,
    });
  }

  // ------------------------------------------------------------------ layers and grid

  setLayerRange(yMin: number, yMax: number) {
    if (yMin === this.yMin && yMax === this.yMax) return;
    const changed = (a: number, b: number) => {
      if (a === b) return;
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      for (const [key] of this.world.chunks) {
        const cy = chunkKeyToPos(key)[1];
        const y0 = cy * CHUNK - 1;
        const y1 = y0 + CHUNK + 1;
        if (y1 >= lo && y0 <= hi) this.world.dirty.add(key);
      }
    };
    changed(this.yMin, yMin);
    changed(this.yMax, yMax);
    this.yMin = yMin;
    this.yMax = yMax;
    this.invalidate();
  }

  setGridY(y: number) {
    this.gridY = y;
    this.invalidate();
  }

  setGridVisible(visible: boolean) {
    this.grid.visible = visible;
    this.invalidate();
  }

  // ------------------------------------------------------------------ overlays

  /** Outlines a block and highlights one of its sides. Pass null to hide. */
  setHover(hit: { x: number; y: number; z: number; face: number } | null, showFace = true) {
    if (!hit) {
      if (this.hoverBox.visible || this.hoverFace.visible) this.invalidate();
      this.hoverBox.visible = false;
      this.hoverFace.visible = false;
      return;
    }
    const box = hit.y < this.yMin || hit.y > this.yMax ? [0, 0, 0, 1, 1, 1] : this.bakery.model(this.world.get(hit.x, hit.y, hit.z)).box;
    const e = 0.004;
    this.hoverBox.position.set(hit.x + box[0] - e, hit.y + box[1] - e, hit.z + box[2] - e);
    this.hoverBox.scale.set(box[3] - box[0] + 2 * e, box[4] - box[1] + 2 * e, box[5] - box[2] + 2 * e);
    this.hoverBox.visible = true;
    this.hoverFace.visible = showFace;
    if (showFace) {
      const d = DIR_VEC[hit.face];
      const cx = hit.x + (box[0] + box[3]) / 2;
      const cy = hit.y + (box[1] + box[4]) / 2;
      const cz = hit.z + (box[2] + box[5]) / 2;
      const hx = (box[3] - box[0]) / 2;
      const hy = (box[4] - box[1]) / 2;
      const hz = (box[5] - box[2]) / 2;
      this.hoverFace.position.set(cx + d[0] * (hx + 0.006), cy + d[1] * (hy + 0.006), cz + d[2] * (hz + 0.006));
      this.hoverFace.rotation.set(0, 0, 0);
      if (d[1] !== 0) {
        this.hoverFace.rotation.x = Math.PI / 2;
        this.hoverFace.scale.set(hx * 2, hz * 2, 1);
      } else if (d[0] !== 0) {
        this.hoverFace.rotation.y = Math.PI / 2;
        this.hoverFace.scale.set(hz * 2, hy * 2, 1);
      } else {
        this.hoverFace.scale.set(hx * 2, hy * 2, 1);
      }
    }
    this.invalidate();
  }

  setSelection(box: Box | null) {
    const show = !!box;
    for (const o of [this.selectionLines, this.selectionXray, this.selectionFill]) {
      o.visible = show;
      if (box) {
        const e = 0.01;
        o.position.set(box.min[0] - e, box.min[1] - e, box.min[2] - e);
        o.scale.set(box.max[0] - box.min[0] + 1 + 2 * e, box.max[1] - box.min[1] + 1 + 2 * e, box.max[2] - box.min[2] + 1 + 2 * e);
      }
    }
    this.invalidate();
  }

  /** A plain outline, used while dragging out a shape or a selection. */
  setPreviewBox(box: Box | null) {
    this.previewBox.visible = !!box;
    if (box) {
      this.previewBox.position.set(box.min[0], box.min[1], box.min[2]);
      this.previewBox.scale.set(box.max[0] - box.min[0] + 1, box.max[1] - box.min[1] + 1, box.max[2] - box.min[2] + 1);
    }
    this.invalidate();
  }

  private clearGhost() {
    for (const child of [...this.ghost.children]) {
      this.ghost.remove(child);
      (child as THREE.Mesh).geometry.dispose();
    }
  }

  /** Shows blocks that are not in the world yet (a paste, a shape being dragged, the block about to be placed). */
  setGhost(volume: Volume | null, x = 0, y = 0, z = 0) {
    this.clearGhost();
    if (!volume) {
      if (this.ghost.visible) this.invalidate();
      this.ghost.visible = false;
      return;
    }
    const mesh = meshVolume(volume, this.bakery);
    if (mesh.opaque) this.ghost.add(new THREE.Mesh(toGeometry(mesh.opaque, volume.sx, volume.sy, volume.sz), this.ghostMat));
    if (mesh.translucent) {
      this.ghost.add(new THREE.Mesh(toGeometry(mesh.translucent, volume.sx, volume.sy, volume.sz), this.ghostTranslucentMat));
    }
    this.ghost.position.set(x, y, z);
    this.ghost.visible = true;
    this.syncAtlas();
    this.invalidate();
  }

  moveGhost(x: number, y: number, z: number) {
    this.ghost.position.set(x, y, z);
    this.invalidate();
  }

  /** Mirror planes: `x` is a plane of constant x, `z` of constant z; values are block coordinates (may be halves). */
  setMirrorPlanes(planes: { x?: number; z?: number }, around: Box | null) {
    for (const child of [...this.mirrorPlanes.children]) {
      this.mirrorPlanes.remove(child);
      (child as THREE.Mesh).geometry.dispose();
      ((child as THREE.Mesh).material as THREE.Material).dispose();
    }
    const size = around ? Math.max(16, ...[0, 1, 2].map((a) => around.max[a] - around.min[a] + 9)) : 32;
    const cy = around ? (around.min[1] + around.max[1] + 1) / 2 : this.gridY + size / 4;
    const make = (color: number) =>
      new THREE.Mesh(
        new THREE.PlaneGeometry(size, size),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.08, depthWrite: false, side: THREE.DoubleSide }),
      );
    if (planes.x !== undefined) {
      const m = make(0xff6b6b);
      m.rotation.y = Math.PI / 2;
      m.position.set(planes.x, cy, around ? (around.min[2] + around.max[2] + 1) / 2 : 0);
      this.mirrorPlanes.add(m);
    }
    if (planes.z !== undefined) {
      const m = make(0x5b8cff);
      m.position.set(around ? (around.min[0] + around.max[0] + 1) / 2 : 0, cy, planes.z);
      this.mirrorPlanes.add(m);
    }
    this.invalidate();
  }

  // ------------------------------------------------------------------ chunks

  private removeChunk(key: number) {
    const objs = this.chunks.get(key);
    if (!objs) return;
    for (const m of [objs.opaque, objs.translucent]) {
      if (m) {
        this.chunkGroup.remove(m);
        m.geometry.dispose();
      }
    }
    this.chunks.delete(key);
  }

  private syncAtlas() {
    const v = this.bakery.assets.textureVersion;
    if (v !== this.atlasVersion) {
      this.atlasVersion = v;
      this.atlas.needsUpdate = true;
    }
  }

  private processDirty(budgetMs: number) {
    const dirty = this.world.dirty;
    if (dirty.size === 0) {
      this.pendingChunks = 0;
      return;
    }
    const start = performance.now();
    let done = 0;
    for (const key of dirty) {
      dirty.delete(key);
      const [cx, cy, cz] = chunkKeyToPos(key);
      const chunk = this.world.getChunk(cx, cy, cz);
      if (!chunk) {
        this.removeChunk(key);
      } else {
        const mesh = meshChunk(this.world, this.bakery, cx, cy, cz, this.yMin, this.yMax);
        let objs = this.chunks.get(key);
        if (!objs) {
          objs = {};
          this.chunks.set(key, objs);
        }
        objs.opaque = this.updateMesh(objs.opaque, mesh.opaque, this.opaqueMat, cx, cy, cz, 0);
        objs.translucent = this.updateMesh(objs.translucent, mesh.translucent, this.translucentMat, cx, cy, cz, 1);
        if (!objs.opaque && !objs.translucent) this.chunks.delete(key);
      }
      done++;
      if ((done & 3) === 0 && performance.now() - start > budgetMs) break;
    }
    this.pendingChunks = dirty.size;
    this.syncAtlas();
    this.needsRender = true;
  }

  private updateMesh(
    existing: THREE.Mesh | undefined,
    data: MeshData | null,
    material: THREE.Material,
    cx: number,
    cy: number,
    cz: number,
    order: number,
  ): THREE.Mesh | undefined {
    if (!data) {
      if (existing) {
        this.chunkGroup.remove(existing);
        existing.geometry.dispose();
      }
      return undefined;
    }
    const geometry = toGeometry(data, CHUNK, CHUNK, CHUNK);
    if (existing) {
      existing.geometry.dispose();
      existing.geometry = geometry;
      return existing;
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(cx * CHUNK, cy * CHUNK, cz * CHUNK);
    mesh.renderOrder = order;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.chunkGroup.add(mesh);
    return mesh;
  }

  /** A sheet of palette icons drawn with this view's renderer and textures. */
  createIconSheet(blocks: string[]): IconSheet {
    return new IconSheet(this.renderer, this.bakery, this.opaqueMat, this.translucentMat, () => this.syncAtlas(), blocks);
  }

  /** Chunks still waiting to be rebuilt. */
  get pending(): number {
    return this.pendingChunks;
  }

  /** Rebuilds everything that is out of date right now (used before taking a picture). */
  flush() {
    this.processDirty(Infinity);
  }

  // ------------------------------------------------------------------ frame

  private frame() {
    this.events.frame?.();
    if (this.world.dirty.size > 0) this.processDirty(7);
    if (!this.needsRender) return;
    this.needsRender = this.world.dirty.size > 0;
    this.updateCamera();
    const fade = Math.max(260, this.distance * 5);
    this.gridMat.uniforms.uCamera.value.copy(this.camera.position);
    this.gridMat.uniforms.uFade.value = fade;
    this.grid.position.set(Math.round(this.target.x), this.gridY - 0.012, Math.round(this.target.z));
    this.grid.scale.set(fade * 2.4, 1, fade * 2.4);
    this.renderer.render(this.scene, this.camera);
    this.triangles = this.renderer.info.render.triangles;
  }

  /** Renders the build alone to a PNG, framed from the given angles (in degrees, as Axiom stores them). */
  async capture(size: number, box: Box | null, yawDeg = 135, pitchDeg = 30): Promise<Uint8Array> {
    this.flush();
    const target = new THREE.WebGLRenderTarget(size, size, { samples: 4 });
    const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 20000);
    const b = box ?? { min: [0, 0, 0], max: [0, 0, 0] };
    const sx = b.max[0] - b.min[0] + 1;
    const sy = b.max[1] - b.min[1] + 1;
    const sz = b.max[2] - b.min[2] + 1;
    const center = new THREE.Vector3(b.min[0] + sx / 2, b.min[1] + sy / 2, b.min[2] + sz / 2);
    const radius = Math.sqrt(sx * sx + sy * sy + sz * sz) / 2;
    const dist = (radius / Math.sin((cam.fov * Math.PI) / 360)) * 1.02;
    const yaw = (yawDeg * Math.PI) / 180;
    const pitch = (pitchDeg * Math.PI) / 180;
    cam.position.set(
      center.x + dist * Math.cos(pitch) * Math.sin(yaw),
      center.y + dist * Math.sin(pitch),
      center.z + dist * Math.cos(pitch) * Math.cos(yaw),
    );
    cam.lookAt(center);
    cam.near = Math.max(0.1, dist - radius * 1.5);
    cam.far = dist + radius * 1.5;
    cam.updateProjectionMatrix();

    const overlayWas = this.overlay.visible;
    this.overlay.visible = false;
    this.renderer.setRenderTarget(target);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear();
    this.renderer.render(this.scene, cam);
    const pixels = new Uint8Array(size * size * 4);
    this.renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
    this.renderer.setRenderTarget(null);
    this.overlay.visible = overlayWas;
    target.dispose();
    this.invalidate();

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      const src = (size - 1 - y) * size * 4;
      img.data.set(pixels.subarray(src, src + size * 4), y * size * 4);
    }
    ctx.putImageData(img, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('The preview picture could not be made');
    return new Uint8Array(await blob.arrayBuffer());
  }

  // ------------------------------------------------------------------ input

  private unbindInput?: () => void;

  private bindInput() {
    const canvas = this.canvas;
    type Mode = 'none' | 'tool' | 'orbit' | 'pan';
    let mode: Mode = 'none';
    let button = -1;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;
    let moved = false;
    const touches = new Map<number, { x: number; y: number }>();
    let pinch = 0;

    const info = (e: PointerEvent | WheelEvent): PointerInfo => ({
      x: e.clientX,
      y: e.clientY,
      shift: e.shiftKey,
      ctrl: e.ctrlKey || e.metaKey,
      alt: e.altKey,
    });

    const down = (e: PointerEvent) => {
      canvas.focus({ preventScroll: true });
      if (e.pointerType === 'touch') {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.size === 2) {
          if (mode === 'tool') this.events.toolCancel?.();
          mode = 'orbit';
          const [a, b] = [...touches.values()];
          pinch = Math.hypot(a.x - b.x, a.y - b.y);
          lastX = (a.x + b.x) / 2;
          lastY = (a.y + b.y) / 2;
          return;
        }
        if (touches.size > 2) return;
      }
      if (mode !== 'none') return;
      canvas.setPointerCapture(e.pointerId);
      button = e.button;
      startX = lastX = e.clientX;
      startY = lastY = e.clientY;
      moved = false;
      if (e.button === 0) {
        mode = 'tool';
        this.events.toolDown?.(info(e));
      } else if (e.button === 2) {
        mode = e.shiftKey ? 'pan' : 'orbit';
      } else if (e.button === 1) {
        mode = 'pan';
        e.preventDefault();
      }
    };

    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.size >= 2) {
          const [a, b] = [...touches.values()];
          const cx = (a.x + b.x) / 2;
          const cy = (a.y + b.y) / 2;
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          this.orbit(-(cx - lastX) * 0.006, (cy - lastY) * 0.006);
          if (pinch > 0 && dist > 0) this.zoom(pinch / dist);
          pinch = dist;
          lastX = cx;
          lastY = cy;
          return;
        }
      }
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      if (mode === 'none') {
        this.events.toolMove?.(info(e), false);
        return;
      }
      if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) > 4) moved = true;
      if (mode === 'tool') {
        this.events.toolMove?.(info(e), true);
      } else if (mode === 'orbit') {
        if (moved) this.orbit(-dx * 0.0055, dy * 0.0055);
      } else if (mode === 'pan') {
        if (moved) this.pan(dx, dy);
      }
    };

    const up = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        touches.delete(e.pointerId);
        if (touches.size > 0) return;
        if (mode === 'orbit' && button !== 2) {
          mode = 'none';
          pinch = 0;
          return;
        }
      }
      if (mode === 'none') return;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      const was = mode;
      mode = 'none';
      if (was === 'tool') {
        this.events.toolUp?.(info(e));
      } else if (!moved) {
        if (button === 2) this.events.secondaryClick?.(info(e));
        else if (button === 1) this.events.middleClick?.(info(e));
      }
      button = -1;
    };

    const cancel = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      if (mode === 'tool') this.events.toolCancel?.();
      mode = 'none';
      button = -1;
    };

    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY;
      if (this.events.wheel?.(delta, info(e))) return;
      const hit = this.pick(e.clientX, e.clientY);
      const toward = hit ? new THREE.Vector3(hit.point[0], hit.point[1], hit.point[2]) : undefined;
      this.zoom(Math.exp(Math.max(-240, Math.min(240, delta)) * 0.0016), toward);
    };

    const leave = () => {
      if (mode === 'none') this.events.leave?.();
    };
    const menu = (e: Event) => e.preventDefault();

    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', cancel);
    canvas.addEventListener('pointerleave', leave);
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('contextmenu', menu);
    this.unbindInput = () => {
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', cancel);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('contextmenu', menu);
    };
  }
}
