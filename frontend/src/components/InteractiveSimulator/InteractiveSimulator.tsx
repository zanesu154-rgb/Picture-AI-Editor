import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Box,
  CornerDownLeft,
  ExternalLink,
  Gamepad2,
  Image as ImageIcon,
  Loader2,
  Undo2,
  X,
} from 'lucide-react';
import { api, BedrockGeo3D, InteractiveGuidebookBundle } from '../../api/client';
import { evalMolang, evalPartVisibility, MolangVars } from '../../utils/molang';
import { BedrockModel3D } from '../Model3D/BedrockModel3D';
import { FloatingPanelView } from './FloatingPanelView';

interface Props {
  open: boolean;
  projectId: string;
  identifier?: string | null;
  displayName?: string;
  onClose: () => void;
  onJumpToTexture: (textureId: string) => void;
}

const ARRAY_ACCESS_RE = /^(Array\.[\w]+)\[(.+)\]$/;

export function InteractiveSimulator({ open, projectId, identifier, displayName, onClose, onJumpToTexture }: Props) {
  const [bundle, setBundle] = useState<InteractiveGuidebookBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Shared toggle
  const [useLocalized, setUseLocalized] = useState(true);

  // Mode A (ui_layers) state
  const [pageIdx, setPageIdx] = useState(1);
  const [categoryIdx, setCategoryIdx] = useState(0);
  const [entryIdx, setEntryIdx] = useState(0);
  const [focusState, setFocusState] = useState(2);
  const [lifeTime, setLifeTime] = useState(0);

  // Mode B (flipbook_3d) state
  const [flipLocale, setFlipLocale] = useState('default');
  const [flipPageIdx, setFlipPageIdx] = useState(0);
  const [flipView, setFlipView] = useState<'3d' | '2d'>('3d');
  const [flipTrigger, setFlipTrigger] = useState<{ dir: 1 | -1; seq: number } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const [imgTick, setImgTick] = useState(0);
  const [activeTexIds, setActiveTexIds] = useState<{ id: string; path: string; localized: boolean }[]>([]);

  useEffect(() => {
    if (!open || !projectId) return;
    setLoading(true);
    setError('');
    imgCacheRef.current.clear();
    api
      .getInteractiveGuidebook(projectId, identifier)
      .then((res) => {
        if (!res.supported || !res.bundle) {
          setError('当前附加包未检测到可交互的图鉴模型。');
          setBundle(null);
        } else {
          setBundle(res.bundle);
          if (res.bundle.mode === 'flipbook_3d') {
            setFlipLocale(res.bundle.default_locale || 'default');
            setFlipPageIdx(0);
            setFlipView(res.bundle.geometry_3d ? '3d' : '2d');
          } else {
            const pc = res.bundle.nav?.page_count || 1;
            setPageIdx(pc > 1 ? 1 : 0);
            setCategoryIdx(0);
            setEntryIdx(0);
            setFocusState(2);
          }
        }
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [open, projectId, identifier]);

  // --- Flipbook 3D derived pages ---
  const flipPages = useMemo(() => {
    if (!bundle || bundle.mode !== 'flipbook_3d' || !bundle.pages) return [];
    const byLoc = bundle.pages.filter((p) => p.locale === flipLocale);
    return byLoc.length > 0 ? byLoc : bundle.pages;
  }, [bundle, flipLocale]);

  useEffect(() => {
    if (flipPageIdx >= flipPages.length) setFlipPageIdx(0);
  }, [flipPages.length, flipPageIdx]);

  const currentFlipPage = flipPages[flipPageIdx] || null;

  // --- Mode A (ui_layers) derived nav ---
  const pageCount = bundle?.nav?.page_count || 1;
  const catCount = bundle?.nav?.category_counts[String(pageIdx)] ?? 0;
  const entryCount = bundle?.nav?.entry_counts[`${pageIdx}:${categoryIdx}`] ?? 0;

  useEffect(() => {
    if (bundle?.mode !== 'ui_layers') return;
    if (catCount === 0) {
      setCategoryIdx(0);
      if (focusState > 0) setFocusState(0);
    } else if (categoryIdx >= catCount) {
      setCategoryIdx(0);
    }
  }, [bundle?.mode, pageIdx, catCount, categoryIdx, focusState]);

  useEffect(() => {
    if (bundle?.mode !== 'ui_layers') return;
    if (entryCount === 0) {
      setEntryIdx(0);
      if (focusState === 2) setFocusState(catCount > 0 ? 1 : 0);
    } else if (entryIdx >= entryCount) {
      setEntryIdx(0);
    }
  }, [bundle?.mode, pageIdx, categoryIdx, entryCount, entryIdx, focusState, catCount]);

  const pendingFlipTimerRef = useRef<number | null>(null);
  const hasDualSpreadFlipBone = Boolean(
    bundle?.mode === 'flipbook_3d' && bundle.geometry_3d?.bones.some((b) => b.name === 'middle_loading')
  );

  // Mode A directional controls
  const moveLeft = useCallback(() => {
    if (bundle?.mode === 'flipbook_3d') {
      if (pendingFlipTimerRef.current) {
        window.clearTimeout(pendingFlipTimerRef.current);
        pendingFlipTimerRef.current = null;
      }
      const step = bundle.is_spread ? 2 : 1;
      setFlipPageIdx((i) => {
        const next = Math.max(0, i - step);
        if (next !== i) setFlipTrigger({ dir: -1, seq: Date.now() });
        return next;
      });
      return;
    }
    if (focusState === 0) {
      setPageIdx((p) => (p - 1 + pageCount) % pageCount);
      setCategoryIdx(0);
      setEntryIdx(0);
    } else {
      setFocusState((f) => Math.max(0, f - 1));
    }
  }, [bundle?.mode, bundle?.is_spread, focusState, pageCount]);

  const moveRight = useCallback(() => {
    if (bundle?.mode === 'flipbook_3d') {
      const step = bundle.is_spread ? 2 : 1;
      const maxIdx = bundle.is_spread ? Math.max(0, flipPages.length - 2) : Math.max(0, flipPages.length - 1);
      if (hasDualSpreadFlipBone && flipView === '3d') {
        if (flipPageIdx >= maxIdx || pendingFlipTimerRef.current) return;
        setFlipTrigger({ dir: 1, seq: Date.now() });
        pendingFlipTimerRef.current = window.setTimeout(() => {
          pendingFlipTimerRef.current = null;
          setFlipPageIdx((i) => Math.min(maxIdx, i + step));
        }, 345);
        return;
      }
      setFlipPageIdx((i) => {
        const next = Math.min(maxIdx, i + step);
        if (next !== i) setFlipTrigger({ dir: 1, seq: Date.now() });
        return next;
      });
      return;
    }
    if (focusState === 0) {
      setPageIdx((p) => (p + 1) % pageCount);
      setCategoryIdx(0);
      setEntryIdx(0);
    } else if (focusState === 1 && entryCount > 0) {
      setFocusState(2);
    }
  }, [bundle?.mode, bundle?.is_spread, flipPages.length, flipPageIdx, flipView, hasDualSpreadFlipBone, focusState, pageCount, entryCount]);

  const moveUp = useCallback(() => {
    if (focusState === 1) {
      if (categoryIdx <= 0) {
        setFocusState(0);
      } else {
        setCategoryIdx((c) => c - 1);
        setEntryIdx(0);
      }
    } else if (focusState === 2 && entryCount > 0) {
      setEntryIdx((e) => Math.max(0, e - 1));
    }
  }, [focusState, categoryIdx, entryCount]);

  const moveDown = useCallback(() => {
    if (focusState === 0) {
      if (catCount > 0) setFocusState(1);
    } else if (focusState === 1) {
      setCategoryIdx((c) => Math.min(Math.max(0, catCount - 1), c + 1));
      setEntryIdx(0);
    } else if (focusState === 2 && entryCount > 0) {
      setEntryIdx((e) => Math.min(entryCount - 1, e + 1));
    }
  }, [focusState, catCount, entryCount]);

  const actionEnter = useCallback(() => {
    if (focusState === 0 && catCount > 0) setFocusState(1);
    else if (focusState === 1 && entryCount > 0) setFocusState(2);
  }, [focusState, catCount, entryCount]);

  const actionBack = useCallback(() => {
    setFocusState((f) => Math.max(0, f - 1));
  }, []);

  // Keyboard listener
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) {
        e.preventDefault();
      }
      const k = e.key.toLowerCase();
      if (k === 'arrowleft' || k === 'a' || (bundle?.mode === 'flipbook_3d' && k === 'q')) moveLeft();
      else if (k === 'arrowright' || k === 'd' || (bundle?.mode === 'flipbook_3d' && k === 'e')) moveRight();
      else if (k === 'arrowup' || k === 'w') moveUp();
      else if (k === 'arrowdown' || k === 's') moveDown();
      else if (k === 'enter' || k === 'e') actionEnter();
      else if (k === ' ' || k === 'backspace') actionBack();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, bundle?.mode, moveLeft, moveRight, moveUp, moveDown, actionEnter, actionBack, onClose]);

  // Animate q.life_time for Mode A scrolling background
  useEffect(() => {
    if (!open || !bundle || bundle.mode !== 'ui_layers') return;
    let raf = 0;
    let last = 0;
    const start = performance.now();
    const tick = (now: number) => {
      if (now - last >= 50) {
        last = now;
        setLifeTime((now - start) / 1000);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open, bundle]);

  const vars: MolangVars = useMemo(
    () => ({
      'v.show_guidebook': 1,
      'v.show_item': 0,
      'c.is_first_person': 1,
      'v.page_idx': pageIdx,
      'v.category_idx': categoryIdx,
      'v.entry_idx': entryIdx,
      'v.focus_state': focusState,
      'v.category_list_size': catCount,
      'v.entries_list_size': entryCount,
      'v.list_title_scale_selected': focusState >= 2 ? 0.25 : 0,
      'v.list_title_offset_selected': focusState >= 2 ? 0.5 : 0,
      'v.offset_x': 0,
      'v.offset_y': 0,
      'v.scale': 100,
      'q.life_time': lifeTime,
    }),
    [pageIdx, categoryIdx, entryIdx, focusState, catCount, entryCount, lifeTime]
  );

  const loadTextureImage = useCallback(
    (texKey: string): { img: HTMLImageElement | null; meta: { id: string; path: string; localized: boolean } | null } => {
      if (!bundle?.textures) return { img: null, meta: null };
      const tInfo = bundle.textures[texKey];
      if (!tInfo) return { img: null, meta: null };
      const isLoc = Boolean(useLocalized && tInfo.active_version_id);
      const url = isLoc
        ? api.versionImageUrl(projectId, tInfo.id, tInfo.active_version_id!)
        : api.originalImageUrl(projectId, tInfo.id);
      const cached = imgCacheRef.current.get(url);
      if (cached) {
        return {
          img: cached.complete && cached.naturalWidth > 0 ? cached : null,
          meta: { id: tInfo.id, path: tInfo.pack_rel_path, localized: isLoc },
        };
      }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => setImgTick((t) => t + 1);
      img.src = url;
      imgCacheRef.current.set(url, img);
      return {
        img: img.complete && img.naturalWidth > 0 ? img : null,
        meta: { id: tInfo.id, path: tInfo.pack_rel_path, localized: isLoc },
      };
    },
    [bundle, projectId, useLocalized]
  );

  // Mode A 2D composite canvas renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !bundle || bundle.mode !== 'ui_layers' || !bundle.render_controllers || !bundle.geometries) return;
    const W = 960;
    const H = 540;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;

    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#3a1650');
    grad.addColorStop(1, '#29103b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    const scale = 16;
    const cx = W / 2;
    const cy = H / 2;
    const usedTexMap = new Map<string, { id: string; path: string; localized: boolean }>();
    const boneAnims = bundle.bone_animations || {};

    const resolveGeoExpr = (expr: string, arrays: Record<string, string[]>): string => {
      const m = ARRAY_ACCESS_RE.exec(expr.trim());
      if (m) {
        const arr = arrays[m[1]];
        if (!arr || arr.length === 0) return '';
        const idx = Math.max(0, Math.min(arr.length - 1, Math.floor(evalMolang(m[2], vars))));
        return arr[idx] || '';
      }
      return expr.trim();
    };

    const resolveTexExpr = (expr: string, arrays: Record<string, string[]>): string => {
      const m = ARRAY_ACCESS_RE.exec(expr.trim());
      if (m) {
        const arr = arrays[m[1]];
        if (!arr || arr.length === 0) return '';
        const idx = Math.max(0, Math.min(arr.length - 1, Math.floor(evalMolang(m[2], vars))));
        return arr[idx] || '';
      }
      if (expr.toLowerCase().startsWith('texture.')) {
        return expr.slice('texture.'.length);
      }
      return expr.trim();
    };

    const evalBoneTransform = (
      geoBones: Record<string, { parent: string | null; px: number; py: number; rz: number }>,
      boneName: string,
      visRules: Record<string, unknown>[]
    ): { visible: boolean; dx: number; dy: number; sc: number; spx: number; spy: number } => {
      if (!evalPartVisibility(boneName, visRules, vars)) {
        return { visible: false, dx: 0, dy: 0, sc: 0, spx: 0, spy: 0 };
      }
      let cur: string | null = boneName;
      let dx = 0;
      let dy = 0;
      let sc = 1;
      let spx = geoBones[boneName]?.px ?? 0;
      let spy = geoBones[boneName]?.py ?? 0;
      const visited = new Set<string>();
      while (cur && !visited.has(cur)) {
        visited.add(cur);
        const anim = boneAnims[cur];
        if (anim) {
          if (anim.scale !== undefined) {
            const sVal = Array.isArray(anim.scale)
              ? evalMolang(anim.scale[0], vars)
              : evalMolang(anim.scale, vars);
            if (sVal <= 0.001) return { visible: false, dx: 0, dy: 0, sc: 0, spx: 0, spy: 0 };
            if (Math.abs(sVal - 1) > 0.001) {
              sc *= sVal;
              spx = geoBones[cur]?.px ?? spx;
              spy = geoBones[cur]?.py ?? spy;
            }
          }
          if (Array.isArray(anim.position)) {
            dx += evalMolang(anim.position[0], vars);
            dy += evalMolang(anim.position[1], vars);
          }
        }
        cur = geoBones[cur]?.parent || null;
      }
      return { visible: true, dx, dy, sc, spx, spy };
    };

    type QuadDraw = {
      img: HTMLImageElement;
      u: number;
      v: number;
      uw: number;
      vh: number;
      ox: number;
      oy: number;
      oz: number;
      sx: number;
      sy: number;
      px: number;
      py: number;
      rz: number;
      sc: number;
      spx: number;
      spy: number;
      fx: boolean;
      fy: boolean;
      layer: number;
    };

    const quads: QuadDraw[] = [];

    bundle.render_controllers.forEach((rc, rcIdx) => {
      if (!evalMolang(rc.condition, vars)) return;

      const geoId = resolveGeoExpr(rc.geometry, rc.geo_arrays);
      const geo = bundle.geometries?.[geoId];
      if (!geo) return;

      const texExpr = rc.textures[0] || '';
      const texKey = resolveTexExpr(texExpr, rc.tex_arrays);
      const { img, meta } = loadTextureImage(texKey);
      if (meta) usedTexMap.set(meta.id, meta);
      if (!img) return;

      const uvScaleX = img.naturalWidth / geo.tw;
      const uvScaleY = img.naturalHeight / geo.th;

      for (const [bname, bone] of Object.entries(geo.bones)) {
        if (bname === 'background_far' || bname === 'single_page') continue;
        if (!bone.cubes || bone.cubes.length === 0) continue;

        const tr = evalBoneTransform(geo.bones, bname, rc.part_visibility);
        if (!tr.visible) continue;

        for (const c of bone.cubes) {
          quads.push({
            img,
            u: c.u * uvScaleX,
            v: c.v * uvScaleY,
            uw: c.uw * uvScaleX,
            vh: c.vh * uvScaleY,
            ox: c.ox + tr.dx,
            oy: c.oy + tr.dy,
            oz: c.oz,
            sx: c.sx,
            sy: c.sy,
            px: c.px + tr.dx,
            py: c.py + tr.dy,
            rz: c.rz + bone.rz,
            sc: tr.sc,
            spx: tr.spx + tr.dx,
            spy: tr.spy + tr.dy,
            fx: c.fx,
            fy: c.fy,
            layer: rcIdx,
          });
        }
      }
    });

    quads.sort((a, b) => b.oz - a.oz || a.layer - b.layer);
    for (const q of quads) {
      const x = cx + q.ox * scale;
      const y = cy - (q.oy + q.sy) * scale;
      const w = q.sx * scale;
      const h = q.sy * scale;

      ctx.save();
      if (Math.abs(q.sc - 1) > 0.001) {
        const spxScreen = cx + q.spx * scale;
        const spyScreen = cy - q.spy * scale;
        ctx.translate(spxScreen, spyScreen);
        ctx.scale(q.sc, q.sc);
        ctx.translate(-spxScreen, -spyScreen);
      }
      if (Math.abs(q.rz) > 0.01) {
        const pivotX = cx + q.px * scale;
        const pivotY = cy - q.py * scale;
        ctx.translate(pivotX, pivotY);
        ctx.rotate((q.rz * Math.PI) / 180);
        ctx.translate(-pivotX, -pivotY);
      }
      if (q.fx || q.fy) {
        ctx.translate(q.fx ? x + w : x, q.fy ? y + h : y);
        ctx.scale(q.fx ? -1 : 1, q.fy ? -1 : 1);
        ctx.drawImage(q.img, q.u, q.v, q.uw, q.vh, 0, 0, w, h);
      } else {
        ctx.drawImage(q.img, q.u, q.v, q.uw, q.vh, x, y, w, h);
      }
      ctx.restore();
    }

    setActiveTexIds(Array.from(usedTexMap.values()));
  }, [bundle, vars, imgTick, loadTextureImage]);

  // Mode A active 3D mob overlay
  const active3d = useMemo<{ geo: BedrockGeo3D; texUrl: string } | null>(() => {
    if (!bundle || bundle.mode !== 'ui_layers' || !bundle.geometries_3d || !bundle.render_controllers || !bundle.textures) {
      return null;
    }
    const baseVars: MolangVars = {
      'v.show_guidebook': 1,
      'v.show_item': 0,
      'c.is_first_person': 1,
      'v.page_idx': pageIdx,
      'v.category_idx': categoryIdx,
      'v.entry_idx': entryIdx,
      'v.focus_state': focusState,
      'v.category_list_size': catCount,
      'v.entries_list_size': entryCount,
    };
    for (const rc of bundle.render_controllers) {
      if (!evalMolang(rc.condition, baseVars)) continue;
      const mGeo = ARRAY_ACCESS_RE.exec(rc.geometry.trim());
      const geoId = mGeo
        ? (rc.geo_arrays[mGeo[1]]?.[Math.max(0, Math.floor(evalMolang(mGeo[2], baseVars)))] || '')
        : rc.geometry.trim();
      const geo3d = bundle.geometries_3d[geoId];
      if (!geo3d) continue;

      const texExpr = rc.textures[0] || '';
      const mTex = ARRAY_ACCESS_RE.exec(texExpr.trim());
      const texKey = mTex
        ? (rc.tex_arrays[mTex[1]]?.[Math.max(0, Math.floor(evalMolang(mTex[2], baseVars)))] || '')
        : texExpr.toLowerCase().startsWith('texture.')
          ? texExpr.slice('texture.'.length)
          : texExpr.trim();
      const tInfo = bundle.textures[texKey];
      if (!tInfo) continue;
      const isLoc = Boolean(useLocalized && tInfo.active_version_id);
      const texUrl = isLoc
        ? api.versionImageUrl(projectId, tInfo.id, tInfo.active_version_id!)
        : api.originalImageUrl(projectId, tInfo.id);
      return { geo: geo3d, texUrl };
    }
    return null;
  }, [bundle, pageIdx, categoryIdx, entryIdx, focusState, catCount, entryCount, useLocalized, projectId]);

  if (!open) return null;

  const curFlipTexUrl = currentFlipPage
    ? useLocalized && currentFlipPage.active_version_id
      ? api.versionImageUrl(projectId, currentFlipPage.texture_id, currentFlipPage.active_version_id)
      : api.originalImageUrl(projectId, currentFlipPage.texture_id)
    : '';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs">
      <div className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-purple-500/40 bg-[#12141e] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
          <div className="flex items-center gap-2.5">
            {bundle?.mode === 'flipbook_3d' ? (
              <BookOpen className="h-5 w-5 text-amber-400" />
            ) : (
              <Gamepad2 className="h-5 w-5 text-purple-400" />
            )}
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                游戏内交互模拟 {displayName ? `— 使用「${displayName}」` : bundle ? `— ${bundle.identifier}` : ''}
              </h2>
              <p className="text-[11px] text-slate-400">
                {bundle?.mode === 'flipbook_3d'
                  ? '3D 实体/翻页书模拟器：支持 ← / → 或 A / D 翻页、拖拽旋转 3D 书本视角、一键跳转汉化当前页'
                  : '支持键盘方向键 / WASD 导航、Enter 进入、空格返回，实时执行 render_controllers 与 Molang 显隐动画'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 rounded-md bg-[#0b0d14] p-0.5 text-xs">
              <button
                onClick={() => setUseLocalized(true)}
                className={`rounded px-2.5 py-1 ${
                  useLocalized ? 'bg-emerald-500 font-semibold text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                汉化实时效果
              </button>
              <button
                onClick={() => setUseLocalized(false)}
                className={`rounded px-2.5 py-1 ${
                  !useLocalized ? 'bg-slate-700 font-medium text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                英文原版
              </button>
            </div>
            <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4 lg:flex-row">
          {loading ? (
            <div className="flex flex-1 items-center justify-center py-24 text-sm text-slate-400">
              <Loader2 className="mr-2 h-5 w-5 animate-spin text-purple-400" />
              正在解析图鉴模型、翻页贴图与渲染规则...
            </div>
          ) : error ? (
            <div className="flex flex-1 items-center justify-center py-24 text-sm text-rose-400">{error}</div>
          ) : bundle?.mode === 'floating_panel' ? (
            /* ==================== MODE C: INTERACTIVE FLOATING PANEL MENU ==================== */
            <div className="flex-1">
              <FloatingPanelView
                projectId={projectId}
                bundle={bundle}
                useLocalized={useLocalized}
                onJumpToTexture={(tid) => {
                  onJumpToTexture(tid);
                  onClose();
                }}
              />
            </div>
          ) : bundle?.mode === 'flipbook_3d' ? (
            /* ==================== MODE B: 3D FLIPBOOK SIMULATOR ==================== */
            <div className="flex flex-1 flex-col gap-3">
              {/* Flipbook top controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#161926] px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <button
                    onClick={moveLeft}
                    disabled={flipPageIdx <= 0}
                    className="flex items-center gap-1 rounded bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                    title="左键(攻击) / A / Q / ←"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" /> 上一页
                  </button>
                  <span className="font-mono text-amber-300">
                    第 {flipPageIdx + 1} / {flipPages.length} 页
                  </span>
                  <button
                    onClick={moveRight}
                    disabled={flipPageIdx >= flipPages.length - 1}
                    className="flex items-center gap-1 rounded bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                    title="右键(交互) / D / E / →"
                  >
                    下一页 <ArrowRight className="h-3.5 w-3.5" />
                  </button>

                  {bundle.locales && bundle.locales.length > 1 && (
                    <div className="ml-2 flex items-center gap-1 text-[11px] text-slate-400">
                      <span>语言目录:</span>
                      <select
                        value={flipLocale}
                        onChange={(e) => {
                          setFlipLocale(e.target.value);
                          setFlipPageIdx(0);
                        }}
                        className="rounded border border-slate-700 bg-[#0d1017] px-2 py-0.5 text-slate-200 outline-none"
                      >
                        {bundle.locales.map((loc) => (
                          <option key={loc} value={loc}>
                            {loc}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {bundle.geometry_3d && (
                    <div className="flex items-center gap-0.5 rounded bg-[#0d1017] p-0.5 text-[11px]">
                      <button
                        onClick={() => setFlipView('3d')}
                        className={`flex items-center gap-1 rounded px-2 py-1 ${
                          flipView === '3d' ? 'bg-amber-500 font-semibold text-slate-950' : 'text-slate-400'
                        }`}
                      >
                        <Box className="h-3 w-3" /> 3D 翻页书
                      </button>
                      <button
                        onClick={() => setFlipView('2d')}
                        className={`flex items-center gap-1 rounded px-2 py-1 ${
                          flipView === '2d' ? 'bg-amber-500 font-semibold text-slate-950' : 'text-slate-400'
                        }`}
                      >
                        <ImageIcon className="h-3 w-3" /> 2D 整页
                      </button>
                    </div>
                  )}

                  {currentFlipPage && (
                    <button
                      onClick={() => {
                        onJumpToTexture(currentFlipPage.texture_id);
                        onClose();
                      }}
                      className="flex items-center gap-1 rounded-md bg-amber-500 px-3 py-1 font-semibold text-slate-950 hover:bg-amber-400"
                    >
                      编辑当前页 ({currentFlipPage.label}) <ExternalLink className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Flipbook stage */}
              {currentFlipPage && (
                <div className="flex-1">
                  {flipView === '3d' && bundle.geometry_3d ? (
                    <BedrockModel3D
                      key={bundle.geometry_3d.identifier}
                      geometry={bundle.geometry_3d}
                      textureUrl={curFlipTexUrl}
                      boneTextureUrls={(() => {
                        if (bundle.cover_bone_names?.length && bundle.cover_texture) {
                          const cov =
                            useLocalized && bundle.cover_texture.active_version_id
                              ? api.versionImageUrl(
                                  projectId,
                                  bundle.cover_texture.id,
                                  bundle.cover_texture.active_version_id
                                )
                              : api.originalImageUrl(projectId, bundle.cover_texture.id);
                          const map: Record<string, string> = {};
                          for (const bn of bundle.cover_bone_names) {
                            map[bn] = cov;
                          }
                          for (const bn of bundle.page_bone_names || []) {
                            map[bn] = curFlipTexUrl;
                          }
                          return map;
                        }
                        if (!bundle.is_spread) return undefined;
                        const pageUrl = (p: typeof currentFlipPage | undefined) =>
                          p
                            ? useLocalized && p.active_version_id
                              ? api.versionImageUrl(projectId, p.texture_id, p.active_version_id)
                              : api.originalImageUrl(projectId, p.texture_id)
                            : curFlipTexUrl;
                        const leftIdx = flipPageIdx;
                        const rightIdx = Math.min(flipPages.length - 1, flipPageIdx + 1);
                        const leftInk = pageUrl(flipPages[leftIdx]);
                        const rightInk = pageUrl(flipPages[rightIdx]);
                        const baseList = bundle.base_pages || [];
                        const leftBase = baseList[leftIdx] ? pageUrl(baseList[leftIdx]) : leftInk;
                        const rightBase = baseList[rightIdx] ? pageUrl(baseList[rightIdx]) : rightInk;
                        const cov = bundle.cover_texture
                          ? useLocalized && bundle.cover_texture.active_version_id
                            ? api.versionImageUrl(projectId, bundle.cover_texture.id, bundle.cover_texture.active_version_id)
                            : api.originalImageUrl(projectId, bundle.cover_texture.id)
                          : leftBase;
                        return {
                          left_half: cov,
                          right_half: cov,
                          spine: cov,
                          page_left: leftBase,
                          page_left_ink: leftInk,
                          page_right: rightBase,
                          page_right_ink: rightInk,
                          flip_front: rightBase,
                          flip_front_ink: rightInk,
                          flip_back: leftBase,
                          flip_back_ink: leftInk,
                        };
                      })()}
                      flipTrigger={flipTrigger}
                      height={470}
                      autoRotateDefault={false}
                      onLeftClick={moveLeft}
                      onRightClick={moveRight}
                    />
                  ) : (
                    <div
                      onClick={moveLeft}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        moveRight();
                      }}
                      title="左键(攻击) 上一页 · 右键(交互) 下一页"
                      className="checker-bg flex h-[470px] cursor-pointer items-center justify-center overflow-auto rounded-xl border border-slate-800 p-4 select-none"
                    >
                      <img
                        src={curFlipTexUrl}
                        alt={currentFlipPage.label}
                        className="pixelated max-h-full max-w-full object-contain"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Quick page slider + controls hint */}
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-[#161926] px-3 py-2">
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, flipPages.length - 1)}
                  value={flipPageIdx}
                  onChange={(e) => setFlipPageIdx(parseInt(e.target.value, 10))}
                  className="min-w-[160px] flex-1 accent-amber-500"
                />
                <span className="text-[11px] text-emerald-300">
                  操作：左键(攻击)/A/Q/← 上一页 · 右键(交互)/D/E/→ 下一页 · 拖拽旋转
                </span>
                {currentFlipPage && (
                  <span className="font-mono text-[11px] text-slate-400">
                    {currentFlipPage.pack_rel_path} ({currentFlipPage.width}×{currentFlipPage.height})
                  </span>
                )}
              </div>
            </div>
          ) : (
            /* ==================== MODE A: MULTI-LAYER UI ATTACHABLE ==================== */
            <>
              <div className="flex flex-1 flex-col items-center">
                <div className="relative w-full max-w-[820px]" style={{ aspectRatio: '16 / 9' }}>
                  <canvas
                    ref={canvasRef}
                    className="pixelated h-full w-full rounded-xl border border-purple-500/40 shadow-2xl"
                  />
                  {active3d && (
                    <div
                      className="absolute z-20"
                      style={{ left: '34%', top: '21%', width: '32%', height: '44%' }}
                      title="3D 生物实体（可拖拽旋转）"
                    >
                      <BedrockModel3D
                        key={active3d.geo.identifier + active3d.texUrl}
                        geometry={active3d.geo}
                        textureUrl={active3d.texUrl}
                        embedded
                        autoRotateDefault
                      />
                    </div>
                  )}
                </div>

                <div className="mt-3 w-full max-w-[820px] rounded-lg border border-slate-800 bg-[#161926] p-2.5">
                  <div className="mb-1.5 text-[11px] font-medium text-slate-400">
                    当前画面正在显示的贴图（点击可直接跳转汉化/微调）：
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {activeTexIds.map((t) => (
                      <button
                        key={t.id}
                        onClick={() => {
                          onJumpToTexture(t.id);
                          onClose();
                        }}
                        className={`flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[11px] transition hover:border-amber-400 ${
                          t.localized
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                            : 'border-slate-700 bg-[#0e1018] text-slate-300'
                        }`}
                      >
                        <span>{t.path.split('/').pop()}</span>
                        <ExternalLink className="h-3 w-3 opacity-60" />
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Touch / Gamepad & State Inspector */}
              <div className="flex w-full shrink-0 flex-col gap-3 lg:w-64">
                <div className="rounded-xl border border-slate-800 bg-[#161926] p-3">
                  <div className="mb-2 text-center text-xs font-medium text-slate-300">触屏 / 方向键模拟</div>
                  <div className="mx-auto grid w-36 grid-cols-3 gap-1.5">
                    <div />
                    <button
                      onClick={moveUp}
                      className="flex h-10 items-center justify-center rounded-lg bg-slate-800 text-slate-100 active:scale-95 hover:bg-purple-600"
                      title="上 (W / ↑)"
                    >
                      <ArrowUp className="h-4 w-4" />
                    </button>
                    <div />
                    <button
                      onClick={moveLeft}
                      className="flex h-10 items-center justify-center rounded-lg bg-slate-800 text-slate-100 active:scale-95 hover:bg-purple-600"
                      title="左 (A / ←)"
                    >
                      <ArrowLeft className="h-4 w-4" />
                    </button>
                    <button
                      onClick={actionEnter}
                      className="flex h-10 items-center justify-center rounded-lg bg-amber-500 text-slate-950 active:scale-95 hover:bg-amber-400"
                      title="进入/确认 (Enter)"
                    >
                      <CornerDownLeft className="h-4 w-4" />
                    </button>
                    <button
                      onClick={moveRight}
                      className="flex h-10 items-center justify-center rounded-lg bg-slate-800 text-slate-100 active:scale-95 hover:bg-purple-600"
                      title="右 (D / →)"
                    >
                      <ArrowRight className="h-4 w-4" />
                    </button>
                    <div />
                    <button
                      onClick={moveDown}
                      className="flex h-10 items-center justify-center rounded-lg bg-slate-800 text-slate-100 active:scale-95 hover:bg-purple-600"
                      title="下 (S / ↓)"
                    >
                      <ArrowDown className="h-4 w-4" />
                    </button>
                    <button
                      onClick={actionBack}
                      className="flex h-10 items-center justify-center rounded-lg bg-slate-700 text-slate-200 active:scale-95 hover:bg-slate-600"
                      title="返回上级 (Space)"
                    >
                      <Undo2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#161926] p-3 text-xs">
                  <div className="font-medium text-amber-300">实时 Molang 状态</div>

                  <div>
                    <div className="mb-1 flex justify-between text-[11px] text-slate-400">
                      <span>焦点层级 (v.focus_state)</span>
                      <span className="font-mono text-purple-300">{focusState}</span>
                    </div>
                    <div className="grid grid-cols-3 gap-1 text-[10px]">
                      {[
                        [0, '顶部标签'],
                        [1, '左侧分类'],
                        [2, '条目列表'],
                      ].map(([val, label]) => (
                        <button
                          key={val as number}
                          onClick={() => setFocusState(val as number)}
                          className={`rounded py-1 ${
                            focusState === val ? 'bg-purple-500 font-semibold text-white' : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1 flex justify-between text-[11px] text-slate-400">
                      <span>标签页 (v.page_idx)</span>
                      <span className="font-mono text-amber-300">
                        {pageIdx} / {pageCount - 1}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, pageCount - 1)}
                      value={pageIdx}
                      onChange={(e) => {
                        setPageIdx(parseInt(e.target.value, 10));
                        setCategoryIdx(0);
                        setEntryIdx(0);
                      }}
                      className="w-full accent-amber-500"
                    />
                  </div>

                  <div>
                    <div className="mb-1 flex justify-between text-[11px] text-slate-400">
                      <span>分类 (v.category_idx)</span>
                      <span className="font-mono text-amber-300">
                        {catCount > 0 ? `${categoryIdx} / ${catCount - 1}` : '无分类'}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, catCount - 1)}
                      disabled={catCount <= 1}
                      value={categoryIdx}
                      onChange={(e) => {
                        setCategoryIdx(parseInt(e.target.value, 10));
                        setEntryIdx(0);
                      }}
                      className="w-full accent-amber-500 disabled:opacity-30"
                    />
                  </div>

                  <div>
                    <div className="mb-1 flex justify-between text-[11px] text-slate-400">
                      <span>条目 (v.entry_idx)</span>
                      <span className="font-mono text-amber-300">
                        {entryCount > 0 ? `${entryIdx} / ${entryCount - 1}` : '当前页无子条目'}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, entryCount - 1)}
                      disabled={entryCount <= 1}
                      value={entryIdx}
                      onChange={(e) => setEntryIdx(parseInt(e.target.value, 10))}
                      className="w-full accent-amber-500 disabled:opacity-30"
                    />
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
