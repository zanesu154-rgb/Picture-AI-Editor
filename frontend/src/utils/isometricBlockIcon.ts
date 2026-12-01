import * as THREE from 'three';
import { BedrockGeo3D } from '../api/client';

const DEG2RAD = Math.PI / 180;

let sharedRenderer: THREE.WebGLRenderer | null = null;
const ICON_RES = 64;

function getSharedRenderer(): THREE.WebGLRenderer | null {
  if (sharedRenderer) return sharedRenderer;
  try {
    const renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    renderer.setPixelRatio(1);
    renderer.setSize(ICON_RES, ICON_RES, false);
    renderer.setClearColor(0x000000, 0);
    sharedRenderer = renderer;
    return sharedRenderer;
  } catch {
    return null;
  }
}

function applyFaceUv(
  uvAttr: THREE.BufferAttribute,
  faceIdx: number,
  u: number,
  v: number,
  uw: number,
  vh: number,
  tw: number,
  th: number
) {
  let u0 = u / tw;
  let u1 = (u + uw) / tw;
  let v0 = 1 - v / th;
  let v1 = 1 - (v + vh) / th;
  if (faceIdx === 2 || faceIdx === 3) {
    const tmpU = u0;
    u0 = u1;
    u1 = tmpU;
    const tmpV = v0;
    v0 = v1;
    v1 = tmpV;
  }
  const base = faceIdx * 4;
  uvAttr.setXY(base + 0, u0, v0);
  uvAttr.setXY(base + 1, u1, v0);
  uvAttr.setXY(base + 2, u0, v1);
  uvAttr.setXY(base + 3, u1, v1);
}

function buildCube(
  cube: BedrockGeo3D['bones'][number]['cubes'][number],
  tw: number,
  th: number,
  doubleMat: THREE.Material,
  frontMat: THREE.Material,
  bonePivot: [number, number, number],
  disposables: THREE.BufferGeometry[]
): THREE.Object3D {
  const inf = cube.inflate || 0;
  const sx = Math.max(0.01, cube.size[0] + inf * 2);
  const sy = Math.max(0.01, cube.size[1] + inf * 2);
  const sz = Math.max(0.01, cube.size[2] + inf * 2);

  const geom = new THREE.BoxGeometry(sx, sy, sz);
  disposables.push(geom);
  const uvAttr = geom.attributes.uv as THREE.BufferAttribute;

  let useFrontSide = false;
  if (cube.uv_faces) {
    const f = cube.uv_faces;
    if ((f.up && f.down) || (f.north && f.south) || (f.east && f.west)) {
      useFrontSide = true;
    }
    const map: [number, keyof NonNullable<typeof cube.uv_faces>][] = [
      [0, 'east'],
      [1, 'west'],
      [2, 'up'],
      [3, 'down'],
      [4, 'south'],
      [5, 'north'],
    ];
    for (const [fIdx, key] of map) {
      const face = cube.uv_faces[key];
      if (face) {
        applyFaceUv(uvAttr, fIdx, face.uv[0], face.uv[1], face.uv_size[0], face.uv_size[1], tw, th);
      } else {
        applyFaceUv(uvAttr, fIdx, 0, 0, 0, 0, tw, th);
      }
    }
  } else if (cube.uv_box) {
    const [u, v] = cube.uv_box;
    const dx = cube.size[0];
    const dy = cube.size[1];
    const dz = cube.size[2];
    const m = Boolean(cube.mirror);
    if (!m) {
      applyFaceUv(uvAttr, 0, u, v + dz, dz, dy, tw, th);
      applyFaceUv(uvAttr, 5, u + dz, v + dz, dx, dy, tw, th);
      applyFaceUv(uvAttr, 1, u + dz + dx, v + dz, dz, dy, tw, th);
      applyFaceUv(uvAttr, 4, u + dz + dx + dz, v + dz, dx, dy, tw, th);
      applyFaceUv(uvAttr, 2, u + dz, v, dx, dz, tw, th);
      applyFaceUv(uvAttr, 3, u + dz + dx, v + dz, dx, -dz, tw, th);
    } else {
      applyFaceUv(uvAttr, 1, u + dz, v + dz, -dz, dy, tw, th);
      applyFaceUv(uvAttr, 5, u + dz + dx, v + dz, -dx, dy, tw, th);
      applyFaceUv(uvAttr, 0, u + dz + dx + dz, v + dz, -dz, dy, tw, th);
      applyFaceUv(uvAttr, 4, u + dz + dx + dz + dx, v + dz, -dx, dy, tw, th);
      applyFaceUv(uvAttr, 2, u + dz + dx, v, -dx, dz, tw, th);
      applyFaceUv(uvAttr, 3, u + dz + dx + dx, v + dz, -dx, -dz, tw, th);
    }
  }
  uvAttr.needsUpdate = true;

  const cx = -(cube.origin[0] + cube.size[0] / 2);
  const cy = cube.origin[1] + cube.size[1] / 2;
  const cz = cube.origin[2] + cube.size[2] / 2;

  const mesh = new THREE.Mesh(geom, useFrontSide ? frontMat : doubleMat);
  if (cube.rotation && (cube.rotation[0] || cube.rotation[1] || cube.rotation[2])) {
    const piv = cube.pivot || bonePivot;
    const grp = new THREE.Group();
    grp.position.set(-piv[0] - -bonePivot[0], piv[1] - bonePivot[1], piv[2] - bonePivot[2]);
    grp.rotation.order = 'ZYX';
    grp.rotation.set(cube.rotation[0] * DEG2RAD, -cube.rotation[1] * DEG2RAD, -cube.rotation[2] * DEG2RAD);
    mesh.position.set(cx - -piv[0], cy - piv[1], cz - piv[2]);
    grp.add(mesh);
    return grp;
  }

  mesh.position.set(cx - -bonePivot[0], cy - bonePivot[1], cz - bonePivot[2]);
  return mesh;
}

/**
 * Render a Bedrock 3D block geometry + texture canvas into a crisp 64x64 isometric thumbnail canvas.
 */
export function renderIsometricBlockIcon(
  geometry: BedrockGeo3D,
  textureCanvas: HTMLCanvasElement
): HTMLCanvasElement | null {
  const renderer = getSharedRenderer();
  if (!renderer) return null;

  const scene = new THREE.Scene();
  // Minecraft-like isometric directional lighting (bright top, medium front, slightly shaded side)
  scene.add(new THREE.AmbientLight(0xffffff, 0.72));
  const keyLight = new THREE.DirectionalLight(0xffffff, 0.6);
  keyLight.position.set(18, 36, -24);
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0xffffff, 0.25);
  fillLight.position.set(-22, 12, 16);
  scene.add(fillLight);

  const tex = new THREE.CanvasTexture(textureCanvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;

  const doubleMat = new THREE.MeshLambertMaterial({
    map: tex,
    transparent: true,
    alphaTest: 0.05,
    side: THREE.DoubleSide,
  });
  const frontMat = new THREE.MeshLambertMaterial({
    map: tex,
    transparent: true,
    alphaTest: 0.05,
    side: THREE.FrontSide,
  });

  const disposables: THREE.BufferGeometry[] = [];
  const rootGroup = new THREE.Group();
  const boneGroups = new Map<string, { group: THREE.Group; pivot: [number, number, number] }>();

  for (const bone of geometry.bones) {
    const grp = new THREE.Group();
    grp.rotation.order = 'ZYX';
    grp.rotation.set(
      bone.rotation[0] * DEG2RAD,
      -bone.rotation[1] * DEG2RAD,
      -bone.rotation[2] * DEG2RAD
    );
    boneGroups.set(bone.name, { group: grp, pivot: bone.pivot });
  }

  for (const bone of geometry.bones) {
    const entry = boneGroups.get(bone.name)!;
    if (bone.parent && boneGroups.has(bone.parent)) {
      const parent = boneGroups.get(bone.parent)!;
      entry.group.position.set(
        -bone.pivot[0] - -parent.pivot[0],
        bone.pivot[1] - parent.pivot[1],
        bone.pivot[2] - parent.pivot[2]
      );
      parent.group.add(entry.group);
    } else {
      entry.group.position.set(-bone.pivot[0], bone.pivot[1], bone.pivot[2]);
      rootGroup.add(entry.group);
    }

    const tw = bone.texture_width || geometry.texture_width || 16;
    const th = bone.texture_height || geometry.texture_height || 16;
    for (const cube of bone.cubes) {
      entry.group.add(buildCube(cube, tw, th, doubleMat, frontMat, bone.pivot, disposables));
    }
  }

  const box = new THREE.Box3().setFromObject(rootGroup);
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  rootGroup.position.sub(center);
  scene.add(rootGroup);

  // Project bounding box into isometric view to frame tightly with ~10% margin
  const radius = Math.max(4, Math.hypot(size.x, size.y, size.z) * 0.56);
  const cam = new THREE.OrthographicCamera(-radius, radius, radius, -radius, 0.1, 500);
  // Standard Minecraft inventory isometric angle: front (-Z), left-front (+X), and top (+Y)
  const dist = radius * 4;
  cam.position.set(dist * 0.72, dist * 0.62, -dist * 0.72);
  cam.lookAt(0, 0, 0);
  cam.updateProjectionMatrix();

  renderer.clear();
  renderer.render(scene, cam);

  const out = document.createElement('canvas');
  out.width = ICON_RES;
  out.height = ICON_RES;
  const ctx = out.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(renderer.domElement, 0, 0);
  }

  // Clean up GPU resources immediately
  for (const g of disposables) g.dispose();
  doubleMat.dispose();
  frontMat.dispose();
  tex.dispose();

  return out;
}
