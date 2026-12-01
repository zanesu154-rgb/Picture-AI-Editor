import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ExternalLink, Home, Layers, MousePointerClick } from 'lucide-react';
import { api, FloatingPanelButton, FloatingPanelTexRef, InteractiveGuidebookBundle } from '../../api/client';
import { renderIsometricBlockIcon } from '../../utils/isometricBlockIcon';
import { drawVanillaItemIcon } from '../../utils/vanillaItemIcon';

interface Props {
  projectId: string;
  bundle: InteractiveGuidebookBundle;
  useLocalized: boolean;
  onJumpToTexture: (textureId: string) => void;
}

/**
 * Load an image URL into an offscreen canvas with automatic low-alpha compensation
 * (e.g. QingSongJianZao panel language overlays have alpha ~30/255 in PNG and are boosted in-game).
 */
function loadBoostedCanvas(
  url: string,
  manualBoost: number,
  onReady: (canvas: HTMLCanvasElement, wasLowAlpha: boolean) => void
): () => void {
  let cancelled = false;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    if (cancelled) return;
    const c = document.createElement('canvas');
    c.width = img.naturalWidth || 1;
    c.height = img.naturalHeight || 1;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(img, 0, 0);
    let wasLowAlpha = false;
    try {
      const idata = ctx.getImageData(0, 0, c.width, c.height);
      const d = idata.data;
      let nz = 0;
      let aSum = 0;
      for (let i = 3; i < d.length; i += 4) {
        if (d[i] > 2) {
          nz++;
          aSum += d[i];
        }
      }
      const avgA = nz > 0 ? aSum / nz : 255;
      wasLowAlpha = avgA < 135;
      const boost = manualBoost > 0 ? manualBoost : wasLowAlpha ? Math.min(9, 255 / Math.max(12, avgA)) : 1;
      if (boost > 1.05) {
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] > 2) {
            d[i + 3] = Math.min(255, Math.round(d[i + 3] * boost));
          }
        }
        ctx.putImageData(idata, 0, 0);
      }
    } catch {
      // Ignore CORS/taint errors; draw unmodified image
    }
    onReady(c, wasLowAlpha);
  };
  img.src = url;
  return () => {
    cancelled = true;
  };
}

export function FloatingPanelView({ projectId, bundle, useLocalized, onJumpToTexture }: Props) {
  const panels = bundle.panels || {};
  const panelKeys = useMemo(() => Object.keys(panels), [panels]);
  const homeKey = bundle.home_panel && panels[bundle.home_panel] ? bundle.home_panel : panelKeys[0] || 'menu';

  const [currentKey, setCurrentKey] = useState(homeKey);
  const [history, setHistory] = useState<string[]>([]);
  const [locale, setLocale] = useState(bundle.default_locale || 'en');
  const [hoveredBtn, setHoveredBtn] = useState<FloatingPanelButton | null>(null);
  const [activeBtns, setActiveBtns] = useState<Record<string, boolean>>({ 'mode:wall': true });
  const [activeTab, setActiveTab] = useState<number>(0);
  const [gridOffset, setGridOffset] = useState<number>(0);
  const [slotIdxMap, setSlotIdxMap] = useState<Record<string, number>>({});
  const [alphaBoost, setAlphaBoost] = useState<number>(0); // 0 = auto
  const [lowAlphaDetected, setLowAlphaDetected] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [baseCanvas, setBaseCanvas] = useState<HTMLCanvasElement | null>(null);
  const [langCanvas, setLangCanvas] = useState<HTMLCanvasElement | null>(null);
  const slotCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const [slotTick, setSlotTick] = useState(0);

  useEffect(() => {
    setCurrentKey(homeKey);
    setHistory([]);
    setLocale(bundle.default_locale || 'en');
    setActiveTab(0);
    setGridOffset(0);
  }, [homeKey, bundle.default_locale]);

  const panel = panels[currentKey] || panels[homeKey];

  const isButtonVisible = useCallback(
    (btn: FloatingPanelButton) => {
      if (btn.hidden_default) return false;
      if (btn.id.startsWith('source:')) return activeTab === 0;
      if (btn.id.startsWith('pattern:')) return activeTab === 1;
      if (btn.id.startsWith('weight:')) return activeTab === 2;
      return true;
    },
    [activeTab]
  );

  const texUrl = useCallback(
    (ref: FloatingPanelTexRef | null | undefined) => {
      if (!ref) return null;
      return useLocalized && ref.active_version_id
        ? api.versionImageUrl(projectId, ref.id, ref.active_version_id)
        : api.originalImageUrl(projectId, ref.id);
    },
    [projectId, useLocalized]
  );

  const baseUrl = texUrl(panel?.base_texture);
  const langRef = panel?.lang_textures?.[locale] || Object.values(panel?.lang_textures || {})[0] || null;
  const langUrl = texUrl(langRef);

  useEffect(() => {
    setBaseCanvas(null);
    if (!baseUrl) return;
    return loadBoostedCanvas(baseUrl, alphaBoost, (c, low) => {
      setBaseCanvas(c);
      if (low) setLowAlphaDetected(true);
    });
  }, [baseUrl, alphaBoost]);

  useEffect(() => {
    setLangCanvas(null);
    if (!langUrl) return;
    return loadBoostedCanvas(langUrl, alphaBoost, (c, low) => {
      setLangCanvas(c);
      if (low) setLowAlphaDetected(true);
    });
  }, [langUrl, alphaBoost]);

  // Resolve active texture ref for each dynamic slot on the current panel
  const resolvedDynamicSlots = useMemo(() => {
    if (!panel?.dynamic_slots?.length) return [];
    return panel.dynamic_slots.map((slot) => {
      const len = slot.options.length;
      if (len === 0) return { slot, ref: null as FloatingPanelTexRef | null, idx: 0 };
      const key = `${currentKey}:${slot.id}`;
      let idx: number;
      if (slot.id === 'tb' && slotIdxMap['__detail_tb__'] !== undefined) {
        idx = ((slotIdxMap['__detail_tb__'] % len) + len) % len;
      } else if (slot.kind === 'thumb' && slot.id !== 'tb') {
        idx = (((slot.default_idx + gridOffset) % len) + len) % len;
      } else {
        const stored = slotIdxMap[key];
        idx = (((stored !== undefined ? stored : slot.default_idx) % len) + len) % len;
      }
      return { slot, ref: slot.options[idx] || null, idx };
    });
  }, [panel, currentKey, gridOffset, slotIdxMap]);

  // Clear dynamic slot cache when alphaBoost changes
  useEffect(() => {
    slotCacheRef.current.clear();
    setSlotTick((t) => t + 1);
  }, [alphaBoost]);

  // Load any uncached dynamic slot textures
  useEffect(() => {
    const cleanups: (() => void)[] = [];
    for (const { ref } of resolvedDynamicSlots) {
      const url = texUrl(ref);
      if (!url || slotCacheRef.current.has(url)) continue;
      const stop = loadBoostedCanvas(url, alphaBoost, (c, low) => {
        slotCacheRef.current.set(url, c);
        if (low) setLowAlphaDetected(true);
        setSlotTick((t) => t + 1);
      });
      cleanups.push(stop);
    }
    return () => cleanups.forEach((fn) => fn());
  }, [resolvedDynamicSlots, texUrl, alphaBoost]);

  const navigateTo = useCallback(
    (targetKey: string) => {
      if (!panels[targetKey] || targetKey === currentKey) return;
      setHistory((prev) => [...prev, currentKey]);
      setCurrentKey(targetKey);
      setActiveTab(0);
      setGridOffset(0);
      setHoveredBtn(null);
    },
    [panels, currentKey]
  );

  const goBack = useCallback(() => {
    setHistory((prev) => {
      if (prev.length === 0) {
        if (currentKey !== homeKey) {
          setCurrentKey(homeKey);
          setActiveTab(0);
          setGridOffset(0);
        }
        return prev;
      }
      const next = prev.slice(0, -1);
      setCurrentKey(prev[prev.length - 1]);
      setActiveTab(0);
      setGridOffset(0);
      setHoveredBtn(null);
      return next;
    });
  }, [currentKey, homeKey]);

  const handleButtonActivate = useCallback(
    (btn: FloatingPanelButton) => {
      // Handle in-panel numeric tabs (e.g. palette tab:0 / tab:1 / tab:2)
      if (/^tab:\d+$/.test(btn.id)) {
        setActiveTab(Number(btn.id.split(':')[1]));
        return;
      }
      // Handle grid paging & subtabs (e.g. BaDiErQi 上页/下页 & 4 subtabs)
      if (btn.id === 'grid:prev') {
        setGridOffset((o) => o - 8);
        return;
      }
      if (btn.id === 'grid:next') {
        setGridOffset((o) => o + 8);
        return;
      }
      if (btn.id.startsWith('subtab:')) {
        const subIdx = Number(btn.id.split(':')[1]) || 0;
        setGridOffset(subIdx * 8);
        return;
      }
      // Handle dynamic option value - / + / click cycling (e.g. BaDiErQi settings v0..v6)
      if (btn.id.startsWith('dec:') || btn.id.startsWith('inc:') || btn.id.startsWith('val:')) {
        const [op, slotId] = btn.id.split(':');
        const delta = op === 'dec' ? -1 : 1;
        const slot = panel?.dynamic_slots?.find((s) => s.id === slotId);
        if (slot && slot.options.length > 0) {
          const mapKey = `${currentKey}:${slotId}`;
          setSlotIdxMap((prev) => {
            const cur = prev[mapKey] !== undefined ? prev[mapKey] : slot.default_idx;
            return { ...prev, [mapKey]: (cur + delta + slot.options.length) % slot.options.length };
          });
        }
        return;
      }
      // When clicking a structure card into detail view, pass its thumbnail index to detail's `tb` slot
      if (btn.id.startsWith('card:')) {
        const slotIdx = Number(btn.id.split(':')[1]) || 0;
        const match = resolvedDynamicSlots.find((r) => r.slot.id === `t${slotIdx}`);
        if (match) {
          setSlotIdxMap((prev) => ({ ...prev, __detail_tb__: match.idx }));
        }
      }
      if (btn.target_panel && panels[btn.target_panel]) {
        if (btn.id === 'back' && history.length > 0) {
          goBack();
        } else {
          navigateTo(btn.target_panel);
        }
        return;
      }
      // Toggle visual active state (radio behavior for mode:*/source:*/pattern:*/weight:*, toggle for others)
      setActiveBtns((prev) => {
        const next = { ...prev };
        const radioPrefix = ['mode:', 'source:', 'pattern:', 'weight:'].find((p) => btn.id.startsWith(p));
        if (radioPrefix) {
          for (const k of Object.keys(next)) {
            if (k.startsWith(radioPrefix)) delete next[k];
          }
          next[btn.id] = true;
        } else {
          next[btn.id] = !next[btn.id];
        }
        return next;
      });
    },
    [panel, currentKey, panels, history.length, goBack, navigateTo, resolvedDynamicSlots]
  );

  // Render floating panel onto 2D canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !panel) return;
    const scale = 2;
    canvas.width = panel.width * scale;
    canvas.height = panel.height * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const drawSprite = (
      src: HTMLCanvasElement | null,
      uv: [number, number, number, number] | null | undefined,
      dx: number,
      dy: number,
      dw: number,
      dh: number
    ) => {
      if (!src || !uv) return;
      const sxRatio = src.width / Math.max(1, panel.tex_w);
      const syRatio = src.height / Math.max(1, panel.tex_h);
      const sx = uv[0] * sxRatio;
      const sy = uv[1] * syRatio;
      const sw = uv[2] * sxRatio;
      const sh = uv[3] * syRatio;
      if (sw <= 0 || sh <= 0) return;
      ctx.drawImage(src, sx, sy, sw, sh, dx * scale, dy * scale, dw * scale, dh * scale);
    };

    // 1. Panel board background
    if (panel.board_uv) {
      drawSprite(baseCanvas, panel.board_uv, 0, 0, panel.width, panel.height);
    }

    // 2. Dynamic overlay slots (e.g. BaDiErQi thumbnails, ZaiJuGongFang pages + 3D block icons + vanilla recipe icons)
    for (const { slot, ref } of resolvedDynamicSlots) {
      if (slot.kind === 'vanilla' && slot.vanilla_item) {
        drawVanillaItemIcon(ctx, slot.vanilla_item, slot.x * scale, slot.y * scale, slot.w * scale, slot.h * scale);
        continue;
      }
      const url = texUrl(ref);
      const imgCanvas = url ? slotCacheRef.current.get(url) : null;
      if (!imgCanvas) continue;
      if (slot.kind === 'block3d' && slot.model_3d_key && bundle.block_models_3d?.[slot.model_3d_key]) {
        const isoKey = `iso::${slot.model_3d_key}::${url}`;
        let isoCanvas = slotCacheRef.current.get(isoKey);
        if (!isoCanvas) {
          const rendered = renderIsometricBlockIcon(bundle.block_models_3d[slot.model_3d_key], imgCanvas);
          if (rendered) {
            slotCacheRef.current.set(isoKey, rendered);
            isoCanvas = rendered;
          }
        }
        if (isoCanvas) {
          ctx.drawImage(
            isoCanvas,
            0,
            0,
            isoCanvas.width,
            isoCanvas.height,
            slot.x * scale,
            slot.y * scale,
            slot.w * scale,
            slot.h * scale
          );
          continue;
        }
      }
      ctx.drawImage(
        imgCanvas,
        0,
        0,
        imgCanvas.width,
        imgCanvas.height,
        slot.x * scale,
        slot.y * scale,
        slot.w * scale,
        slot.h * scale
      );
    }

    // 3. Buttons (tiles + hover highlights)
    for (const btn of panel.buttons) {
      if (!isButtonVisible(btn)) continue;
      const isHover = hoveredBtn?.id === btn.id;
      const isTabActive = /^tab:\d+$/.test(btn.id) && Number(btn.id.split(':')[1]) === activeTab;
      const isOn = isTabActive || Boolean(activeBtns[btn.id]);
      drawSprite(baseCanvas, btn.uv_normal, btn.x, btn.y, btn.w, btn.h);
      if (isOn && btn.uv_on) {
        drawSprite(baseCanvas, btn.uv_on, btn.x, btn.y, btn.w, btn.h);
      }
      if (isHover && btn.uv_hover) {
        drawSprite(baseCanvas, btn.uv_hover, btn.x, btn.y, btn.w, btn.h);
      }
      if (btn.uv_content) {
        drawSprite(baseCanvas, btn.uv_content, btn.x, btn.y, btn.w, btn.h);
      }
      if (isHover) {
        ctx.save();
        ctx.strokeStyle = btn.target_panel ? '#34d399' : '#fbbf24';
        ctx.lineWidth = 2;
        ctx.strokeRect(btn.x * scale + 1, btn.y * scale + 1, btn.w * scale - 2, btn.h * scale - 2);
        ctx.restore();
      }
    }

    // 4. Static on-board decors & localized text overlays
    for (const dec of panel.decors) {
      const src = dec.is_text_pass ? langCanvas : baseCanvas;
      drawSprite(src, dec.uv, dec.x, dec.y, dec.w, dec.h);
    }
  }, [panel, baseCanvas, langCanvas, hoveredBtn, activeBtns, activeTab, isButtonVisible, resolvedDynamicSlots, slotTick, texUrl, bundle.block_models_3d]);

  const hitTestButton = (e: React.MouseEvent<HTMLCanvasElement>): FloatingPanelButton | null => {
    if (!panel || !canvasRef.current) return null;
    const rect = canvasRef.current.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / Math.max(1, rect.width)) * panel.width;
    const py = ((e.clientY - rect.top) / Math.max(1, rect.height)) * panel.height;
    for (let i = panel.buttons.length - 1; i >= 0; i--) {
      const b = panel.buttons[i];
      if (!isButtonVisible(b)) continue;
      if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) {
        return b;
      }
    }
    return null;
  };

  if (!panel) {
    return <div className="py-20 text-center text-sm text-slate-400">未找到可用的悬浮菜单定义</div>;
  }

  const navButtons = panel.buttons.filter((b) => !b.hidden_default && b.target_panel && panels[b.target_panel]);
  const referencedTexs: { label: string; ref: FloatingPanelTexRef }[] = [];
  if (panel.base_texture) referencedTexs.push({ label: '面板底图/图标', ref: panel.base_texture });
  if (langRef) referencedTexs.push({ label: `语言文字层 (${locale})`, ref: langRef });

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_280px]">
      <div className="flex flex-col items-center gap-3">
        {/* Top bar: panel switcher, history, locale, exposure */}
        <div className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs">
          <div className="flex items-center gap-1.5">
            <button
              onClick={goBack}
              disabled={history.length === 0 && currentKey === homeKey}
              className="flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              title="返回上一级菜单"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> 返回
            </button>
            <button
              onClick={() => {
                setCurrentKey(homeKey);
                setHistory([]);
              }}
              disabled={currentKey === homeKey}
              className="flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              title="回到主菜单"
            >
              <Home className="h-3.5 w-3.5" /> 主菜单
            </button>
            <select
              value={currentKey}
              onChange={(e) => navigateTo(e.target.value)}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-amber-200 outline-none"
            >
              {panelKeys.map((k, idx) => (
                <option key={k} value={k}>
                  [{idx + 1}/{panelKeys.length}] {k}
                </option>
              ))}
            </select>
            {panelKeys.length > 1 && (
              <div className="flex items-center gap-1">
                <button
                  onClick={() => {
                    const idx = panelKeys.indexOf(currentKey);
                    if (idx > 0) navigateTo(panelKeys[idx - 1]);
                  }}
                  disabled={panelKeys.indexOf(currentKey) <= 0}
                  className="rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                  title="上一页/上一个面板"
                >
                  ‹ 上页
                </button>
                <button
                  onClick={() => {
                    const idx = panelKeys.indexOf(currentKey);
                    if (idx >= 0 && idx < panelKeys.length - 1) navigateTo(panelKeys[idx + 1]);
                  }}
                  disabled={panelKeys.indexOf(currentKey) >= panelKeys.length - 1}
                  className="rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                  title="下一页/下一个面板"
                >
                  下页 ›
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {(bundle.locales?.length || 0) > 0 && (
              <select
                value={locale}
                onChange={(e) => setLocale(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 outline-none"
              >
                {bundle.locales!.map((loc) => (
                  <option key={loc} value={loc}>
                    语言: {loc}
                  </option>
                ))}
              </select>
            )}
            <label className="flex items-center gap-1.5 text-[11px] text-slate-300">
              <span>曝光α</span>
              <input
                type="range"
                min={0}
                max={8}
                step={0.5}
                value={alphaBoost}
                onChange={(e) => setAlphaBoost(parseFloat(e.target.value))}
                className="w-16 accent-amber-400"
                title="0 = 自动检测低 Alpha 提亮；拖动可手动调整透明度增强"
              />
            </label>
          </div>
        </div>

        {/* Interactive Floating Panel Canvas */}
        <div className="relative flex w-full items-center justify-center rounded-xl border border-slate-800 bg-gradient-to-b from-[#1a1625] to-[#0f111a] p-4">
          <canvas
            ref={canvasRef}
            onMouseMove={(e) => setHoveredBtn(hitTestButton(e))}
            onMouseLeave={() => setHoveredBtn(null)}
            onClick={(e) => {
              const btn = hitTestButton(e);
              if (btn) handleButtonActivate(btn);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              const btn = hitTestButton(e);
              if (btn) handleButtonActivate(btn);
              else goBack();
            }}
            style={{
              maxWidth: '100%',
              maxHeight: '520px',
              width: 'auto',
              height: 'auto',
              imageRendering: 'pixelated',
              cursor: hoveredBtn ? 'pointer' : 'default',
            }}
            className="rounded shadow-2xl"
          />
          {lowAlphaDetected && (
            <div className="pointer-events-none absolute right-3 top-3 rounded bg-black/60 px-2 py-0.5 text-[10px] text-amber-300">
              已自动提亮低 Alpha 贴图
            </div>
          )}
        </div>

        {/* Status / Interaction Hint Bar */}
        <div className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
          <div className="flex items-center gap-2">
            <MousePointerClick className="h-3.5 w-3.5 text-emerald-400" />
            {hoveredBtn ? (
              <span>
                当前指向：<span className="font-mono text-amber-300">{hoveredBtn.id}</span>
                {hoveredBtn.target_panel && (
                  <span className="ml-2 text-emerald-300">→ 点击进入 [{hoveredBtn.target_panel}]</span>
                )}
              </span>
            ) : (
              <span className="text-slate-400">将鼠标移到菜单按键上，左键/右键点击进入对应子菜单；右键空白处返回</span>
            )}
          </div>
          <span className="font-mono text-[11px] text-slate-500">
            {panel.width}×{panel.height}
          </span>
        </div>
      </div>

      {/* Right sidebar: quick jump buttons & referenced textures */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
        <div>
          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-200">
            <Layers className="h-3.5 w-3.5 text-amber-400" />
            当前面板引用的贴图
          </div>
          <div className="space-y-1.5">
            {referencedTexs.map(({ label, ref }) => (
              <button
                key={ref.id}
                onClick={() => onJumpToTexture(ref.id)}
                className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-2 text-left text-xs hover:border-amber-500/50 hover:bg-slate-800/80"
              >
                <div className="min-w-0 pr-2">
                  <div className="font-medium text-slate-200">{label}</div>
                  <div className="truncate font-mono text-[10px] text-slate-400">
                    {ref.pack_rel_path || ref.path}
                  </div>
                </div>
                <ExternalLink className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              </button>
            ))}
          </div>
        </div>

        {resolvedDynamicSlots.some((r) => r.slot.kind !== 'vanilla') && (
          <div>
            <div className="mb-1.5 text-xs font-medium text-slate-300">
              动态槽位贴图 ({resolvedDynamicSlots.filter((r) => r.slot.kind !== 'vanilla').length})
            </div>
            <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
              {resolvedDynamicSlots
                .filter((r) => r.slot.kind !== 'vanilla')
                .map(({ slot, ref, idx }) => (
                <div
                  key={slot.id}
                  className="flex items-center justify-between gap-1 rounded border border-slate-800 bg-slate-950/70 px-2 py-1 text-[11px]"
                >
                  <span className="font-mono text-amber-300">{slot.id}</span>
                  <div className="flex items-center gap-1">
                    {slot.options.length > 1 && (
                      <>
                        <button
                          onClick={() => {
                            const mapKey = slot.id === 'tb' ? '__detail_tb__' : `${currentKey}:${slot.id}`;
                            setSlotIdxMap((prev) => ({
                              ...prev,
                              [mapKey]: (idx - 1 + slot.options.length) % slot.options.length,
                            }));
                          }}
                          className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300 hover:bg-slate-700"
                          title="上一个贴图"
                        >
                          ‹
                        </button>
                        <span className="min-w-[36px] text-center font-mono text-[10px] text-slate-400">
                          {idx + 1}/{slot.options.length}
                        </span>
                        <button
                          onClick={() => {
                            const mapKey = slot.id === 'tb' ? '__detail_tb__' : `${currentKey}:${slot.id}`;
                            setSlotIdxMap((prev) => ({
                              ...prev,
                              [mapKey]: (idx + 1) % slot.options.length,
                            }));
                          }}
                          className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300 hover:bg-slate-700"
                          title="下一个贴图"
                        >
                          ›
                        </button>
                      </>
                    )}
                    {ref && (
                      <button
                        onClick={() => onJumpToTexture(ref.id)}
                        className="rounded p-0.5 text-amber-400 hover:bg-slate-800"
                        title={`跳转汉化: ${ref.pack_rel_path || ref.path || ref.id}`}
                      >
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {navButtons.length > 0 && (
          <div>
            <div className="mb-1.5 text-xs font-medium text-slate-300">可跳转的子菜单按键</div>
            <div className="flex flex-wrap gap-1.5">
              {navButtons.map((b) => (
                <button
                  key={b.id}
                  onClick={() => handleButtonActivate(b)}
                  className="rounded border border-slate-700 bg-slate-800/70 px-2 py-1 text-[11px] text-emerald-300 hover:border-emerald-500/60 hover:bg-slate-800"
                >
                  {b.id} → {b.target_panel}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
