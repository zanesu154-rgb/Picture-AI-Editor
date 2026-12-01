import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { BedrockGeo3D } from '../../api/client';

interface Props {
  geometry: BedrockGeo3D;
  textureUrl: string;
  /** Optional per-bone texture URL overrides (e.g. cover, page_left, page_left_ink, page_right, page_right_ink) */
  boneTextureUrls?: Record<string, string>;
  /** Incrementing trigger to play a 3D page-flip animation (dir: 1 = next, -1 = prev) */
  flipTrigger?: { dir: 1 | -1; seq: number } | null;
  height?: number;
  autoRotateDefault?: boolean;
  embedded?: boolean;
  onLeftClick?: () => void;
  onRightClick?: () => void;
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
  let u0 = u / tw;
  let u1 = (u + uw) / tw;
  let v0 = 1 - v / th;
  let v1 = 1 - (v + vh) / th;
  // Bedrock up (+Y) and down (-Y) face UVs are rotated 180° relative to Three.js BoxGeometry after X-negation.
  if (faceIdx === 2 || faceIdx === 3) {
    const tmpU = u0;
    u0 = u1;
    u1 = tmpU;
    const tmpV = v0;
    v0 = v1;
    v1 = tmpV;
  }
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
  frontSideMaterial: THREE.Material,
  bonePivot: [number, number, number]
): THREE.Object3D {
  const inf = cube.inflate || 0;
  const sx = Math.max(0.01, cube.size[0] + inf * 2);
  const sy = Math.max(0.01, cube.size[1] + inf * 2);
  const sz = Math.max(0.01, cube.size[2] + inf * 2);

  const geom = new THREE.BoxGeometry(sx, sy, sz);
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

  const mesh = new THREE.Mesh(geom, useFrontSide ? frontSideMaterial : material);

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
  boneTextureUrls,
  flipTrigger,
  height = 460,
  autoRotateDefault = true,
  embedded = false,
  onLeftClick,
  onRightClick,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [autoRotate, setAutoRotate] = useState(autoRotateDefault);
  const [unlitEmissive, setUnlitEmissive] = useState(true);
  const [alphaBoost, setAlphaBoost] = useState<number>(0); // 0 = auto-detect low-alpha UI PNGs
  const [detectedLowAlpha, setDetectedLowAlpha] = useState(false);
  const [isolatedBone, setIsolatedBone] = useState<string>('__all__');
  const autoRotateRef = useRef(autoRotateDefault);
  const orbitRef = useRef({ yaw: Math.PI + 0.22, pitch: 0.24, dist: 38 });
  const lastGeoIdRef = useRef<string>('');
  const dragRef = useRef<{ x: number; y: number; startX: number; startY: number; button: number } | null>(null);
  const flipAnimRef = useRef<{ start: number; dir: 1 | -1; duration: number } | null>(null);

  const visibleBoneNames = geometry.bones.filter((b) => b.cubes.length > 0).map((b) => b.name);
  const boneTexKey = boneTextureUrls ? JSON.stringify(boneTextureUrls) : '';

  useEffect(() => {
    autoRotateRef.current = autoRotate;
  }, [autoRotate]);

  useEffect(() => {
    setIsolatedBone('__all__');
  }, [geometry.identifier]);

  useEffect(() => {
    if (flipTrigger && flipTrigger.seq > 0) {
      flipAnimRef.current = { start: performance.now(), dir: flipTrigger.dir, duration: 340 };
    }
  }, [flipTrigger]);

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

    scene.add(new THREE.AmbientLight(0xffffff, 0.9));
    const dir1 = new THREE.DirectionalLight(0xffffff, 0.5);
    dir1.position.set(20, 40, 30);
    scene.add(dir1);

    let disposed = false;
    const createdTextures: THREE.Texture[] = [];
    const materialsByUrl = new Map<
      string,
      {
        doubleMat: THREE.MeshBasicMaterial | THREE.MeshLambertMaterial;
        frontMat: THREE.MeshBasicMaterial | THREE.MeshLambertMaterial;
      }
    >();

    const getMaterialsForUrl = (url: string) => {
      const existing = materialsByUrl.get(url);
      if (existing) return existing;
      const doubleMat = unlitEmissive
        ? new THREE.MeshBasicMaterial({ transparent: true, alphaTest: 0.01, side: THREE.DoubleSide })
        : new THREE.MeshLambertMaterial({ transparent: true, alphaTest: 0.01, side: THREE.DoubleSide });
      const frontMat = unlitEmissive
        ? new THREE.MeshBasicMaterial({ transparent: true, alphaTest: 0.01, side: THREE.FrontSide })
        : new THREE.MeshLambertMaterial({ transparent: true, alphaTest: 0.01, side: THREE.FrontSide });
      const pair = { doubleMat, frontMat };
      materialsByUrl.set(url, pair);

      const applyTex = (tex: THREE.Texture) => {
        if (disposed) {
          tex.dispose();
          return;
        }
        tex.magFilter = THREE.NearestFilter;
        tex.minFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        createdTextures.push(tex);
        doubleMat.map = tex;
        doubleMat.needsUpdate = true;
        frontMat.map = tex;
        frontMat.needsUpdate = true;
      };

      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (disposed) return;
        try {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth || 1;
          c.height = img.naturalHeight || 1;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          if (!ctx) return;
          ctx.drawImage(img, 0, 0);

          const idata = ctx.getImageData(0, 0, c.width, c.height);
          const d = idata.data;
          let nonZeroCount = 0;
          let alphaSum = 0;
          for (let i = 3; i < d.length; i += 4) {
            if (d[i] > 2) {
              nonZeroCount++;
              alphaSum += d[i];
            }
          }
          const avgAlpha = nonZeroCount > 0 ? alphaSum / nonZeroCount : 255;
          const isLowAlpha = avgAlpha < 135;
          if (isLowAlpha) setDetectedLowAlpha(true);

          const effectiveBoost =
            alphaBoost > 0 ? alphaBoost : isLowAlpha ? Math.min(8, 255 / Math.max(16, avgAlpha)) : 1;
          if (effectiveBoost > 1.05) {
            for (let i = 0; i < d.length; i += 4) {
              if (d[i + 3] > 2) {
                d[i + 3] = Math.min(255, Math.round(d[i + 3] * effectiveBoost));
              }
            }
            ctx.putImageData(idata, 0, 0);
          }

          applyTex(new THREE.CanvasTexture(c));
        } catch {
          const loader = new THREE.TextureLoader();
          applyTex(loader.load(url));
        }
      };
      img.onerror = () => {
        if (disposed) return;
        const loader = new THREE.TextureLoader();
        applyTex(loader.load(url));
      };
      img.src = url;
      return pair;
    };

    const rootGroup = new THREE.Group();
    const boneGroups = new Map<
      string,
      { group: THREE.Group; pivot: [number, number, number]; baseRot: [number, number, number] }
    >();

    for (const bone of geometry.bones) {
      const grp = new THREE.Group();
      grp.name = bone.name;
      grp.rotation.order = 'ZYX';
      grp.rotation.set(
        bone.rotation[0] * DEG2RAD,
        -bone.rotation[1] * DEG2RAD,
        -bone.rotation[2] * DEG2RAD
      );
      boneGroups.set(bone.name, { group: grp, pivot: bone.pivot, baseRot: [...bone.rotation] });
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

      if (isolatedBone === '__all__' || isolatedBone === bone.name) {
        const boneUrl = (boneTextureUrls && boneTextureUrls[bone.name]) || textureUrl;
        const { doubleMat, frontMat } = getMaterialsForUrl(boneUrl);
        const boneTw = bone.texture_width || geometry.texture_width;
        const boneTh = bone.texture_height || geometry.texture_height;
        for (const cube of bone.cubes) {
          entry.group.add(buildCubeMesh(cube, boneTw, boneTh, doubleMat, frontMat, bone.pivot));
        }
      }
    }

    // Hide dedicated flip-page bone while idle so it doesn't overlap the open spread
    const flipBone = boneGroups.get('flip');
    if (flipBone && isolatedBone === '__all__') {
      flipBone.group.visible = false;
    }

    // Pick secondary page bone for books without a dedicated 'flip' bone:
    // - Z-axis page bone (e.g. More Biomes `middle_loading`)
    // - Y-axis page bone (e.g. SoulCraft `page1` / `page2` / `page`)
    const zFlipBone = !flipBone ? boneGroups.get('middle_loading') || boneGroups.get('page_flip') : null;
    const swingPageBone =
      !flipBone && !zFlipBone ? boneGroups.get('page1') || boneGroups.get('page2') || boneGroups.get('page') : null;

    const box = new THREE.Box3().setFromObject(rootGroup);
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    rootGroup.position.sub(center);
    scene.add(rootGroup);

    const maxDim = Math.max(size.x, size.y, size.z, 8);
    if (lastGeoIdRef.current !== geometry.identifier) {
      lastGeoIdRef.current = geometry.identifier;
      orbitRef.current = { yaw: Math.PI + 0.22, pitch: 0.24, dist: maxDim * 2.0 };
    }

    let raf = 0;
    const animate = (now: number) => {
      if (autoRotateRef.current && !dragRef.current) {
        orbitRef.current.yaw += 0.008;
      }

      // Real-time 3D page-flip bone animation
      const fa = flipAnimRef.current;
      if (fa) {
        const t = Math.min(1, (now - fa.start) / fa.duration);
        // Cubic ease-in-out
        const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        if (flipBone) {
          flipBone.group.visible = t < 1;
          const startDeg = fa.dir === 1 ? -12 : 168;
          const endDeg = fa.dir === 1 ? 168 : -12;
          const deg = startDeg + (endDeg - startDeg) * ease;
          flipBone.group.rotation.y = -deg * DEG2RAD;
        } else if (zFlipBone) {
          // Z-hinged book flip (More Biomes middle_loading sweeps through the FRONT arc -1° <-> -159° toward the viewer)
          const startDeg = fa.dir === 1 ? -1 : -159;
          const endDeg = fa.dir === 1 ? -159 : -1;
          const deg = startDeg + (endDeg - startDeg) * ease;
          zFlipBone.group.rotation.z = -deg * DEG2RAD;
        } else if (swingPageBone) {
          const swingDeg = Math.sin(ease * Math.PI) * 140 * fa.dir;
          swingPageBone.group.rotation.y = -(swingPageBone.baseRot[1] + swingDeg) * DEG2RAD;
        }
        if (t >= 1) {
          flipAnimRef.current = null;
          if (flipBone && isolatedBone === '__all__') flipBone.group.visible = false;
          if (zFlipBone && fa.dir === -1) zFlipBone.group.rotation.z = -zFlipBone.baseRot[2] * DEG2RAD;
          if (swingPageBone) swingPageBone.group.rotation.y = -swingPageBone.baseRot[1] * DEG2RAD;
        }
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
      const w = host.clientWidth || 320;
      const h = embedded ? host.clientHeight || 240 : height;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      createdTextures.forEach((t) => t.dispose());
      materialsByUrl.forEach((pair) => {
        pair.doubleMat.dispose();
        pair.frontMat.dispose();
      });
      renderer.dispose();
    };
  }, [geometry, textureUrl, boneTexKey, height, embedded, unlitEmissive, alphaBoost, isolatedBone]);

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
        onContextMenu={(e) => {
          if (onRightClick) e.preventDefault();
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, button: e.button };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current || dragRef.current.button !== 0) return;
          const dx = e.clientX - dragRef.current.x;
          const dy = e.clientY - dragRef.current.y;
          dragRef.current.x = e.clientX;
          dragRef.current.y = e.clientY;
          orbitRef.current.yaw -= dx * 0.01;
          orbitRef.current.pitch = Math.max(-1.4, Math.min(1.4, orbitRef.current.pitch + dy * 0.01));
        }}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          const d = dragRef.current;
          dragRef.current = null;
          if (d) {
            const moved = Math.hypot(e.clientX - d.startX, e.clientY - d.startY);
            if (moved < 5) {
              if (d.button === 0 && onLeftClick) onLeftClick();
              else if (d.button === 2 && onRightClick) onRightClick();
            }
          }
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
          <div className="pointer-events-none absolute left-3 top-3 rounded bg-black/55 px-2.5 py-1 text-[11px] text-slate-300 backdrop-blur-xs">
            {geometry.identifier} · 拖拽旋转 · 滚轮缩放
            {onLeftClick && onRightClick && <span className="ml-1.5 text-emerald-300">· 左键上一页 / 右键下一页</span>}
            {detectedLowAlpha && <span className="ml-1.5 text-amber-300">（已自动提亮低 Alpha）</span>}
          </div>

          <div className="absolute right-3 top-3 flex flex-wrap items-center gap-1.5">
            {visibleBoneNames.length > 1 && (
              <select
                value={isolatedBone}
                onChange={(e) => setIsolatedBone(e.target.value)}
                title="单独查看某个骨骼图层（适合多面板悬浮菜单）"
                className="max-w-[140px] rounded bg-black/70 px-2 py-1 text-[11px] text-amber-200 outline-none"
              >
                <option value="__all__">全部骨骼 ({visibleBoneNames.length})</option>
                {visibleBoneNames.map((bn) => (
                  <option key={bn} value={bn}>
                    仅显示: {bn}
                  </option>
                ))}
              </select>
            )}
            <label className="flex items-center gap-1 rounded bg-black/65 px-2 py-1 text-[11px] text-slate-200">
              <span>曝光α</span>
              <input
                type="range"
                min={0}
                max={6}
                step={0.5}
                value={alphaBoost}
                onChange={(e) => setAlphaBoost(parseFloat(e.target.value))}
                className="w-14 accent-amber-400"
                title="0 = 自动检测低 Alpha 提亮；拖动可手动增强透明度/曝光"
              />
            </label>
            <button
              onClick={() => setUnlitEmissive((v) => !v)}
              className="rounded bg-black/65 px-2 py-1 text-[11px] text-slate-200 hover:bg-black/85"
              title="切换自发光(Unlit)与光照模式"
            >
              {unlitEmissive ? '自发光' : '光照'}
            </button>
            <button
              onClick={() => setAutoRotate((v) => !v)}
              className="flex items-center gap-1 rounded bg-black/65 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-black/85"
            >
              {autoRotate ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              {autoRotate ? '暂停' : '旋转'}
            </button>
            <button
              onClick={() => {
                orbitRef.current.yaw = Math.PI + 0.22;
                orbitRef.current.pitch = 0.24;
              }}
              className="rounded bg-black/65 p-1.5 text-slate-200 hover:bg-black/85"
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
