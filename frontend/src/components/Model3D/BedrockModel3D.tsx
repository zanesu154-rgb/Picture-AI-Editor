import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { BedrockGeo3D } from '../../api/client';

interface Props {
  geometry: BedrockGeo3D;
  textureUrl: string;
  height?: number;
  autoRotateDefault?: boolean;
  embedded?: boolean;
}

const DEG2RAD = Math.PI / 180;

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
  // Three.js BoxGeometry face order: 0:+X(east), 1:-X(west), 2:+Y(up), 3:-Y(down), 4:+Z(south), 5:-Z(north)
  const u0 = u / tw;
  const u1 = (u + uw) / tw;
  const v0 = 1 - v / th;
  const v1 = 1 - (v + vh) / th;
  const base = faceIdx * 4;
  // Standard BoxGeometry quad vertex order: (top-left, top-right, bottom-left, bottom-right)
  uvAttr.setXY(base + 0, u0, v0);
  uvAttr.setXY(base + 1, u1, v0);
  uvAttr.setXY(base + 2, u0, v1);
  uvAttr.setXY(base + 3, u1, v1);
}

function buildCubeMesh(
  cube: BedrockGeo3D['bones'][number]['cubes'][number],
  tw: number,
  th: number,
  material: THREE.Material,
  bonePivot: [number, number, number]
): THREE.Object3D {
  const inf = cube.inflate || 0;
  const sx = Math.max(0.01, cube.size[0] + inf * 2);
  const sy = Math.max(0.01, cube.size[1] + inf * 2);
  const sz = Math.max(0.01, cube.size[2] + inf * 2);

  const geom = new THREE.BoxGeometry(sx, sy, sz);
  const uvAttr = geom.attributes.uv as THREE.BufferAttribute;

  if (cube.uv_faces) {
    const map: [number, keyof NonNullable<typeof cube.uv_faces>][] = [
      [0, 'east'],
      [1, 'west'],
      [2, 'up'],
      [3, 'down'],
      [4, 'south'],
      [5, 'north'],
    ];
    for (const [fIdx, key] of map) {
      const f = cube.uv_faces[key];
      if (f) {
        applyFaceUv(uvAttr, fIdx, f.uv[0], f.uv[1], f.uv_size[0], f.uv_size[1], tw, th);
      } else {
        // Hide unused face by mapping to 0x0
        applyFaceUv(uvAttr, fIdx, 0, 0, 0, 0, tw, th);
      }
    }
  } else if (cube.uv_box) {
    const [u, v] = cube.uv_box;
    const dx = cube.size[0];
    const dy = cube.size[1];
    const dz = cube.size[2];
    const m = Boolean(cube.mirror);
    // Standard Bedrock box UV unwrap
    if (!m) {
      applyFaceUv(uvAttr, 0, u, v + dz, dz, dy, tw, th); // east (+X)
      applyFaceUv(uvAttr, 5, u + dz, v + dz, dx, dy, tw, th); // north (-Z)
      applyFaceUv(uvAttr, 1, u + dz + dx, v + dz, dz, dy, tw, th); // west (-X)
      applyFaceUv(uvAttr, 4, u + dz + dx + dz, v + dz, dx, dy, tw, th); // south (+Z)
      applyFaceUv(uvAttr, 2, u + dz, v, dx, dz, tw, th); // up (+Y)
      applyFaceUv(uvAttr, 3, u + dz + dx, v + dz, dx, -dz, tw, th); // down (-Y)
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

  // Bedrock origin is min corner in Bedrock coords; negate X to map to Three.js right-handed space
  const cx = -(cube.origin[0] + cube.size[0] / 2);
  const cy = cube.origin[1] + cube.size[1] / 2;
  const cz = cube.origin[2] + cube.size[2] / 2;

  const mesh = new THREE.Mesh(geom, material);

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

export function BedrockModel3D({
  geometry,
  textureUrl,
  height = 460,
  autoRotateDefault = true,
  embedded = false,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [autoRotate, setAutoRotate] = useState(autoRotateDefault);
  const autoRotateRef = useRef(autoRotateDefault);
  const orbitRef = useRef({ yaw: 0.55, pitch: 0.25, dist: 38 });
  const dragRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    autoRotateRef.current = autoRotate;
  }, [autoRotate]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const width = host.clientWidth || 320;
    const effH = embedded ? host.clientHeight || 240 : height;
    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(38, width / effH, 0.1, 1000);
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, effH);
    host.innerHTML = '';
    host.appendChild(renderer.domElement);

    // Minecraft-style clean lighting
    scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    const dir1 = new THREE.DirectionalLight(0xffffff, 0.55);
    dir1.position.set(20, 40, 30);
    scene.add(dir1);
    const dir2 = new THREE.DirectionalLight(0xd8c8ff, 0.3);
    dir2.position.set(-25, -10, -20);
    scene.add(dir2);

    // Load crisp pixel-art texture
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    const tex = loader.load(textureUrl);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.SRGBColorSpace;

    const material = new THREE.MeshLambertMaterial({
      map: tex,
      transparent: true,
      alphaTest: 0.08,
      side: THREE.DoubleSide,
    });

    // Build nested Bedrock bone hierarchy
    const rootGroup = new THREE.Group();
    const boneGroups = new Map<string, { group: THREE.Group; pivot: [number, number, number] }>();

    for (const bone of geometry.bones) {
      const grp = new THREE.Group();
      grp.name = bone.name;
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

      for (const cube of bone.cubes) {
        entry.group.add(buildCubeMesh(cube, geometry.texture_width, geometry.texture_height, material, bone.pivot));
      }
    }

    // Center model and auto-fit camera distance
    const box = new THREE.Box3().setFromObject(rootGroup);
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    rootGroup.position.sub(center);
    scene.add(rootGroup);

    const maxDim = Math.max(size.x, size.y, size.z, 8);
    orbitRef.current = { yaw: 0.55, pitch: 0.28, dist: maxDim * 2.1 };

    let raf = 0;
    const animate = () => {
      if (autoRotateRef.current && !dragRef.current) {
        orbitRef.current.yaw += 0.008;
      }
      const { yaw, pitch, dist } = orbitRef.current;
      const clampedPitch = Math.max(-1.4, Math.min(1.4, pitch));
      camera.position.set(
        dist * Math.cos(clampedPitch) * Math.sin(yaw),
        dist * Math.sin(clampedPitch),
        dist * Math.cos(clampedPitch) * Math.cos(yaw)
      );
      camera.lookAt(0, 0, 0);
      renderer.render(scene, camera);
      raf = requestAnimationFrame(animate);
    };
    raf = requestAnimationFrame(animate);

    const onResize = () => {
      if (!host) return;
      const w = host.clientWidth || 640;
      camera.aspect = w / height;
      camera.updateProjectionMatrix();
      renderer.setSize(w, height);
    };
    window.addEventListener('resize', onResize);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      tex.dispose();
      material.dispose();
      renderer.dispose();
    };
  }, [geometry, textureUrl, height]);

  return (
    <div
      className={
        embedded
          ? 'relative h-full w-full overflow-hidden'
          : 'relative overflow-hidden rounded-xl border border-slate-800 bg-gradient-to-b from-[#1f1330] to-[#11131d]'
      }
    >
      <div
        ref={hostRef}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          const dx = e.clientX - dragRef.current.x;
          const dy = e.clientY - dragRef.current.y;
          dragRef.current = { x: e.clientX, y: e.clientY };
          orbitRef.current.yaw -= dx * 0.01;
          orbitRef.current.pitch = Math.max(-1.4, Math.min(1.4, orbitRef.current.pitch + dy * 0.01));
        }}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          dragRef.current = null;
        }}
        onWheel={(e) => {
          if (embedded) return;
          e.preventDefault();
          const factor = e.deltaY > 0 ? 1.12 : 1 / 1.12;
          orbitRef.current.dist = Math.max(4, Math.min(250, orbitRef.current.dist * factor));
        }}
        style={{ height: embedded ? '100%' : height, touchAction: 'none' }}
        className="w-full cursor-grab active:cursor-grabbing"
      />

      {!embedded && (
        <>
          <div className="pointer-events-none absolute left-3 top-3 rounded bg-black/50 px-2.5 py-1 text-[11px] text-slate-300 backdrop-blur-xs">
            {geometry.identifier} · 拖拽旋转 3D 视角 · 滚轮缩放
          </div>

          <div className="absolute right-3 top-3 flex items-center gap-1.5">
            <button
              onClick={() => setAutoRotate((v) => !v)}
              className="flex items-center gap-1 rounded bg-black/60 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-black/80"
            >
              {autoRotate ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              {autoRotate ? '暂停旋转' : '自动旋转'}
            </button>
            <button
              onClick={() => {
                orbitRef.current.yaw = 0.55;
                orbitRef.current.pitch = 0.28;
              }}
              className="rounded bg-black/60 p-1.5 text-slate-200 hover:bg-black/80"
              title="重置 3D 视角"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
