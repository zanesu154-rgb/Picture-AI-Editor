import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Box,
  Check,
  ClipboardPaste,
  Columns2,
  Copy,
  Crosshair,
  Download,
  Eraser,
  Grid2x2,
  Hand,
  Image as ImageIcon,
  Layers,
  Layers2,
  Loader2,
  Lock,
  Monitor,
  PaintBucket,
  Paintbrush,
  Pipette,
  Redo2,
  RotateCcw,
  Save,
  ScanText,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  SquareDashed,
  Sun,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { AnnotationBox, api, BedrockGeo3D, TextureItem, TextureVersion, UvSlice } from '../../api/client';
import {
  analyzeAutoExposure,
  applyExposureToImageData,
  applyExposureToSingleRgba,
  AutoExposureInfo,
  commitFloatingPasteToImageData,
  floodFillImageData,
  renderSourceWithExposure,
  smartEraseSelection,
  stampExactRgba,
} from '../../utils/pixelExposure';
import { BedrockModel3D } from '../Model3D/BedrockModel3D';

type ViewMode = 'side_by_side' | 'diff_overlay' | 'uv_cards' | 'model_3d';
type CanvasTool = 'pan' | 'annotate' | 'brush';
type BrushSubTool = 'pencil' | 'eraser' | 'eyedropper' | 'bucket' | 'select' | 'text';

interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface FloatingPaste {
  x: number;
  y: number;
  w: number;
  h: number;
  imageData: ImageData;
  kind?: 'paste' | 'text';
}

interface Props {
  projectId: string;
  texture: TextureItem | null;
  allTextures: TextureItem[];
  activeVersion: TextureVersion | null;
  annotations: AnnotationBox[];
  selectedProfileId?: string;
  onAddAnnotation: (ann: AnnotationBox) => void;
  onRemoveAnnotation: (id: string) => void;
  onSavePixelEdit: (pngBlob: Blob) => Promise<void>;
}

const MCBE_SWATCHES = [
  '#FFEB9F', // Standard Highlight
  '#E37840', // Default Prose
  '#639BFF', // Action Prompt
  '#3C1E2F', // Guidebook Shadow
  '#5DA83A', // Poison / Nature
  '#C7625A', // Hostile
  '#FFFFFF',
  '#000000',
];

function hexToRgba(hex: string): [number, number, number, number] {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return [r, g, b, 255];
}

function rgbaToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

/**
 * Renders a true 16:9 in-game composite preview from Bedrock `.geo.json` 2D plane coordinates,
 * layering `background.geo.json` frames underneath the current texture's quads.
 */
function InGameGeoStage({
  texturePath,
  origImg,
  locImg,
  backdropImg,
  backdropSlices,
  slices,
}: {
  texturePath: string;
  origImg: HTMLImageElement | null;
  locImg: HTMLImageElement | null;
  backdropImg: HTMLImageElement | null;
  backdropSlices: UvSlice[];
  slices: UvSlice[];
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [showLocalized, setShowLocalized] = useState(true);
  const [showBackdropFrames, setShowBackdropFrames] = useState(true);

  const isContentSheet = /_contents_/i.test(texturePath) && !/common/i.test(texturePath);

  // Group slices by ui_file (geometry identifier) so user can switch layouts if shared
  const geoGroups = useMemo(() => {
    const map = new Map<string, UvSlice[]>();
    for (const s of slices) {
      if (!s.scene) continue;
      const key = s.ui_file || 'default';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(s);
    }
    return Array.from(map.entries());
  }, [slices]);

  const [selectedGeoIdx, setSelectedGeoIdx] = useState(0);
  useEffect(() => {
    setSelectedGeoIdx(0);
  }, [slices]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const W = 960;
    const H = 540;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;

    // 1. In-game purple guidebook backdrop
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#3a1650');
    grad.addColorStop(1, '#29103b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Bedrock guidebook XY coordinates span roughly x in [-30, +30], y in [-16, +16]
    const scale = 16;
    const cx = W / 2;
    const cy = H / 2;

    const drawQuad = (img: HTMLImageElement, s: UvSlice) => {
      if (!s.scene) return;
      const { ox, oy, sx, sy, px, py, rz, flip_x, flip_y } = s.scene;
      // Skip fullscreen far-plane & alignment corner markers
      if (
        s.control_name === 'background_far' ||
        s.control_name === 'single_page' ||
        s.control_name === 'menu_centering'
      ) {
        return;
      }

      const x = cx + ox * scale;
      const y = cy - (oy + sy) * scale;
      const w = sx * scale;
      const h = sy * scale;

      ctx.save();
      if (Math.abs(rz) > 0.01) {
        const pivotX = cx + px * scale;
        const pivotY = cy - py * scale;
        ctx.translate(pivotX, pivotY);
        ctx.rotate((rz * Math.PI) / 180);
        ctx.translate(-pivotX, -pivotY);
      }

      if (flip_x || flip_y) {
        ctx.translate(flip_x ? x + w : x, flip_y ? y + h : y);
        ctx.scale(flip_x ? -1 : 1, flip_y ? -1 : 1);
        ctx.drawImage(img, s.x, s.y, s.w, s.h, 0, 0, w, h);
      } else {
        ctx.drawImage(img, s.x, s.y, s.w, s.h, x, y, w, h);
      }
      ctx.restore();
    };

    // 2. Collect all quads and sort by z descending (furthest first, closest on top)
    type DrawItem = { img: HTMLImageElement; slice: UvSlice; z: number; layer: number };
    const items: DrawItem[] = [];

    if (showBackdropFrames && backdropImg) {
      for (const bs of backdropSlices) {
        if (bs.scene) {
          items.push({ img: backdropImg, slice: bs, z: bs.scene.oz, layer: 0 });
        }
      }
    }

    const activeImg = showLocalized && locImg ? locImg : origImg;
    const activeGroup = geoGroups[selectedGeoIdx]?.[1] || [];
    if (activeImg) {
      for (const s of activeGroup) {
        if (!s.scene) continue;
        // For content sheets, Bedrock's part_visibility only draws *_idx* bones (non-idx bones use *_common.png)
        if (isContentSheet && !(s.control_name || '').includes('_idx')) continue;
        items.push({ img: activeImg, slice: s, z: s.scene.oz, layer: 1 });
      }
    }

    items.sort((a, b) => a.layer - b.layer || b.z - a.z);
    for (const item of items) {
      drawQuad(item.img, item.slice);
    }
  }, [origImg, locImg, backdropImg, backdropSlices, geoGroups, selectedGeoIdx, showLocalized, showBackdropFrames, isContentSheet]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#151822] px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-amber-300">游戏内 16:9 真实布局合成</span>
          {geoGroups.length > 1 && (
            <select
              value={selectedGeoIdx}
              onChange={(e) => setSelectedGeoIdx(parseInt(e.target.value, 10) || 0)}
              className="rounded border border-slate-700 bg-[#0d1017] px-2 py-0.5 text-[11px] text-slate-200 outline-none"
            >
              {geoGroups.map(([gid], idx) => (
                <option key={gid} value={idx}>
                  布局: {gid.split('.').slice(-2).join('.')}
                </option>
              ))}
            </select>
          )}
          <label className="flex items-center gap-1 text-[11px] text-slate-300">
            <input
              type="checkbox"
              checked={showBackdropFrames}
              onChange={(e) => setShowBackdropFrames(e.target.checked)}
              className="accent-amber-500"
            />
            叠加底图框架 (background.geo.json)
          </label>
        </div>

        <div className="flex items-center gap-1 rounded bg-[#0d1017] p-0.5 text-[11px]">
          <button
            onClick={() => setShowLocalized(false)}
            className={`rounded px-2.5 py-0.5 ${!showLocalized ? 'bg-slate-700 font-medium text-white' : 'text-slate-400'}`}
          >
            原图效果
          </button>
          <button
            onClick={() => setShowLocalized(true)}
            disabled={!locImg}
            className={`rounded px-2.5 py-0.5 ${
              showLocalized && locImg ? 'bg-emerald-500 font-semibold text-slate-950' : 'text-slate-400 disabled:opacity-40'
            }`}
          >
            汉化效果
          </button>
        </div>
      </div>

      <div className="flex justify-center overflow-auto rounded-xl border border-slate-800 bg-[#0b0d13] p-3">
        <canvas
          ref={canvasRef}
          className="pixelated max-w-full rounded-lg border border-purple-900/60 shadow-2xl"
          style={{ width: 960, height: 'auto' }}
        />
      </div>
    </div>
  );
}

/**
 * Non-destructive exposure-adjusted image renderer for non-in-game previews.
 * Falls back to a plain <img> when gain === 1 for zero overhead.
 */
function ExposureCanvasImage({
  imgEl,
  fallbackSrc,
  alt,
  width,
  height,
  exposureGain,
  className,
  style,
}: {
  imgEl: HTMLImageElement | null;
  fallbackSrc: string;
  alt: string;
  width: number;
  height: number;
  exposureGain: number;
  className?: string;
  style?: React.CSSProperties;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const needsBoost = Math.abs(exposureGain - 1) >= 0.01 && Boolean(imgEl);

  useEffect(() => {
    if (!needsBoost || !canvasRef.current || !imgEl) return;
    renderSourceWithExposure(canvasRef.current, imgEl, exposureGain);
  }, [needsBoost, imgEl, exposureGain]);

  if (!needsBoost) {
    return (
      <img
        src={fallbackSrc}
        alt={alt}
        draggable={false}
        style={{ width, height, ...style }}
        className={className}
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      style={{ width, height, ...style }}
      className={className}
    />
  );
}

function UvSliceCard({
  origImg,
  locImg,
  backdropImg,
  backdropColor,
  slice,
  index,
  exposureGain,
}: {
  origImg: HTMLImageElement | null;
  locImg: HTMLImageElement | null;
  backdropImg: HTMLImageElement | null;
  backdropColor: string | null;
  slice: UvSlice;
  index: number;
  exposureGain: number;
}) {
  const origCanvasRef = useRef<HTMLCanvasElement>(null);
  const locCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const drawSlice = (canvas: HTMLCanvasElement | null, img: HTMLImageElement | null) => {
      if (!canvas || !img) return;
      const sw = Math.max(1, slice.w);
      const sh = Math.max(1, slice.h);
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, sw, sh);

      if (backdropColor) {
        ctx.fillStyle = backdropColor;
        ctx.fillRect(0, 0, sw, sh);
      } else if (backdropImg) {
        ctx.fillStyle = '#331546';
        ctx.fillRect(0, 0, sw, sh);
      }

      if (Math.abs(exposureGain - 1) >= 0.01) {
        const tmp = document.createElement('canvas');
        tmp.width = sw;
        tmp.height = sh;
        const tctx = tmp.getContext('2d', { willReadFrequently: true });
        if (tctx) {
          tctx.imageSmoothingEnabled = false;
          tctx.drawImage(img, slice.x, slice.y, slice.w, slice.h, 0, 0, sw, sh);
          const raw = tctx.getImageData(0, 0, sw, sh);
          tctx.putImageData(applyExposureToImageData(raw, exposureGain), 0, 0);
          ctx.drawImage(tmp, 0, 0);
          return;
        }
      }
      ctx.drawImage(img, slice.x, slice.y, slice.w, slice.h, 0, 0, sw, sh);
    };
    drawSlice(origCanvasRef.current, origImg);
    drawSlice(locCanvasRef.current, locImg);
  }, [origImg, locImg, backdropImg, backdropColor, slice, exposureGain]);

  return (
    <div className="rounded-lg border border-slate-800 bg-[#151822] p-2.5">
      <div className="mb-2 flex items-center justify-between text-[11px]">
        <span className="truncate font-medium text-slate-200">
          #{index + 1} {slice.control_name || 'UV Slice'}
        </span>
        <span className="font-mono text-amber-300">
          ({slice.x},{slice.y}) {slice.w}×{slice.h}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
        <div>
          <div className="mb-1 text-[10px] text-slate-500">原图切片</div>
          <div className="checker-bg flex items-center justify-center overflow-auto rounded border border-slate-800 p-1">
            <canvas ref={origCanvasRef} className="pixelated max-w-full" style={{ height: 'auto' }} />
          </div>
        </div>
        <div>
          <div className="mb-1 text-[10px] text-emerald-400">汉化切片</div>
          <div className="checker-bg flex items-center justify-center overflow-auto rounded border border-slate-800 p-1">
            {locImg ? (
              <canvas ref={locCanvasRef} className="pixelated max-w-full" style={{ height: 'auto' }} />
            ) : (
              <span className="py-4 text-[10px] text-slate-500">尚未汉化</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function PreviewCanvas({
  projectId,
  texture,
  allTextures,
  activeVersion,
  annotations,
  selectedProfileId,
  onAddAnnotation,
  onRemoveAnnotation,
  onSavePixelEdit,
}: Props) {
  const [viewMode, setViewMode] = useState<ViewMode>('side_by_side');
  const [uvSubMode, setUvSubMode] = useState<'ingame' | 'cards'>('ingame');
  const [tool, setTool] = useState<CanvasTool>('pan');

  // Cursor-centered Pan & Zoom state
  const viewportRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(2);
  const [pan, setPan] = useState({ x: 24, y: 24 });
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{ mx: number; my: number; px: number; py: number } | null>(null);
  const pinchRef = useRef<{
    dist: number;
    zoom: number;
    cx: number;
    cy: number;
    px: number;
    py: number;
  } | null>(null);
  const activeTouchCountRef = useRef(0);
  const spaceDownRef = useRef(false);
  const [panModDown, setPanModDown] = useState(false);

  // Mobile collapsible toolbar drawers (keep canvas viewport maximal on <lg screens)
  const [mobileViewOpen, setMobileViewOpen] = useState(false);
  const [mobileBrushOptsOpen, setMobileBrushOptsOpen] = useState(false);
  const [mobileTextOptsOpen, setMobileTextOptsOpen] = useState(false);

  // Side-by-side overlap alignment: momentary hold-to-peek + lockable editable onion-skin
  const [overlapAlign, setOverlapAlign] = useState(false);
  const [peekOverlap, setPeekOverlap] = useState(false);
  const [overlapOpacity, setOverlapOpacity] = useState(0.45);
  const [diffOpacity, setDiffOpacity] = useState(0.8);

  // Backdrop layering (for transparent guidebook/UI text textures)
  const [backdropChoice, setBackdropChoice] = useState<string>('auto');

  // Cursor coordinate readout & pixel-art editing helpers
  const [cursorPx, setCursorPx] = useState<{ x: number; y: number } | null>(null);
  const [hoverSurface, setHoverSurface] = useState<'orig' | 'edit' | null>(null);
  const [showPixelGrid, setShowPixelGrid] = useState(true);
  // 0 = off, -1 = auto by texture size, or explicit step (8/16/32/64/128)
  const [tileGridStep, setTileGridStep] = useState<0 | -1 | 8 | 16 | 32 | 64 | 128>(0);
  const [shiftDown, setShiftDown] = useState(false);

  // Annotation box dragging (supports 1px start + zooming while dragging)
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurr, setDragCurr] = useState<{ x: number; y: number } | null>(null);
  const annotateSurfaceElRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const dragCurrRef = useRef<{ x: number; y: number } | null>(null);
  const lastAnnotateClientRef = useRef<{ x: number; y: number } | null>(null);
  const [pendingBox, setPendingBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [pendingComment, setPendingComment] = useState('');
  const [exportingSingle, setExportingSingle] = useState(false);

  // Non-in-game Auto-Exposure / Alpha Boost state (display-only, never baked into saved PNG)
  const [autoExposureInfo, setAutoExposureInfo] = useState<AutoExposureInfo>({
    autoGain: 1,
    isLowAlpha: false,
    medianAlpha: 255,
  });
  const [exposureMode, setExposureMode] = useState<'auto' | 'manual'>('auto');
  const [manualExposure, setManualExposure] = useState<number>(1);
  const effectiveExposure = exposureMode === 'auto' ? autoExposureInfo.autoGain : manualExposure;

  // Pixel Brush Mode state
  const [brushTool, setBrushTool] = useState<BrushSubTool>('pencil');
  const [brushColor, setBrushColor] = useState('#FFEB9F');
  const [brushAlpha, setBrushAlpha] = useState(255);
  const [brushSize, setBrushSize] = useState(1);
  const [brushSoloCanvas, setBrushSoloCanvas] = useState(false);
  const [brushHint, setBrushHint] = useState('');
  const [brushDirty, setBrushDirty] = useState(false);
  const [savingBrush, setSavingBrush] = useState(false);
  const rawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rawCanvasSourceKeyRef = useRef<string>('');
  const editCanvasRef = useRef<HTMLCanvasElement>(null);
  const isDrawingRef = useRef(false);
  const lastDrawPtRef = useRef<{ x: number; y: number } | null>(null);
  const lastCommittedPtRef = useRef<{ x: number; y: number } | null>(null);
  const undoStackRef = useRef<ImageData[]>([]);
  const redoStackRef = useRef<ImageData[]>([]);
  const [historyMeta, setHistoryMeta] = useState({ undo: 0, redo: 0 });

  // Selection (supports multiple regions), Clipboard & Floating Paste state
  const [selections, setSelections] = useState<PixelRect[]>([]);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectionSource, setSelectionSource] = useState<'edit' | 'orig'>('edit');
  const [scanningText, setScanningText] = useState(false);
  const [scanMode, setScanMode] = useState<'ai' | 'local'>('ai');
  const [scanStatusMsg, setScanStatusMsg] = useState<string | null>(null);
  const scanReqIdRef = useRef(0);
  const selectDragStartRef = useRef<{
    x: number;
    y: number;
    source: 'edit' | 'orig';
    baseRects: PixelRect[];
  } | null>(null);
  const clipboardRef = useRef<ImageData | null>(null);
  const [hasClipboard, setHasClipboard] = useState(false);
  const [floatingPaste, setFloatingPaste] = useState<FloatingPaste | null>(null);
  const floatingPasteRef = useRef<FloatingPaste | null>(null);
  floatingPasteRef.current = floatingPaste;
  const pasteDragOffsetRef = useRef<{ dx: number; dy: number } | null>(null);

  // 1-Bit Pixel Text Tool state
  const [installedFonts, setInstalledFonts] = useState<string[]>([]);
  const [textDraft, setTextDraft] = useState('');
  const [textFont, setTextFont] = useState('');
  const [textSize, setTextSize] = useState(10);
  const [textLineHeight, setTextLineHeight] = useState(11);
  const [textAlign, setTextAlign] = useState<'left' | 'center' | 'right'>('left');
  const [textShadow, setTextShadow] = useState(false);
  const [textShadowColor, setTextShadowColor] = useState('#3C1E2F');
  const [textShadowDir, setTextShadowDir] = useState<'bl' | 'br'>('bl');
  const [renderingText, setRenderingText] = useState(false);
  const textInputRef = useRef<HTMLTextAreaElement>(null);
  const pendingTextPosRef = useRef<{ x: number; y: number } | null>(null);
  const textReqSeqRef = useRef(0);
  const prevBrushToolRef = useRef<BrushSubTool>('pencil');

  useEffect(() => {
    if (tool !== 'brush') return;
    api
      .listFonts()
      .then((res) => setInstalledFonts(res.installed.map((f) => f.filename)))
      .catch(() => {});
  }, [tool]);

  // Loaded HTMLImageElements
  const [origImgEl, setOrigImgEl] = useState<HTMLImageElement | null>(null);
  const [locImgEl, setLocImgEl] = useState<HTMLImageElement | null>(null);
  const [backdropImgEl, setBackdropImgEl] = useState<HTMLImageElement | null>(null);

  // Lazy-loaded 3D skeletal model for entity / floating book textures
  const [model3d, setModel3d] = useState<{ entity_id: string; geometry: BedrockGeo3D } | null>(null);
  const [model3dLoading, setModel3dLoading] = useState(false);
  const [model3dUseLoc, setModel3dUseLoc] = useState(true);

  useEffect(() => {
    if (viewMode !== 'model_3d' || !texture) return;
    setModel3dLoading(true);
    api
      .getTextureModel3D(projectId, texture.id)
      .then((res) => setModel3d(res.supported && res.model ? res.model : null))
      .catch(() => setModel3d(null))
      .finally(() => setModel3dLoading(false));
  }, [viewMode, projectId, texture?.id]);

  const origUrl = texture ? api.originalImageUrl(projectId, texture.id) : '';
  const locUrl =
    texture && activeVersion
      ? `${api.versionImageUrl(projectId, texture.id, activeVersion.id)}?t=${activeVersion.created_at}`
      : '';
  const diffUrl =
    texture && activeVersion
      ? `${api.versionDiffUrl(projectId, texture.id, activeVersion.id)}?t=${activeVersion.created_at}`
      : '';

  const backdropCandidates = useMemo(() => {
    const bgLike = allTextures.filter((t) =>
      /(background|backdrop|bg|book|page|frame|panel)/i.test(t.pack_rel_path)
    );
    return bgLike.slice(0, 40);
  }, [allTextures]);

  const resolvedBackdrop = useMemo(() => {
    if (backdropChoice === 'none') return { texId: null as string | null, color: null as string | null };
    if (backdropChoice === 'color_dark') return { texId: null, color: '#331546' };
    if (backdropChoice === 'color_parchment') return { texId: null, color: '#e3cfa7' };
    if (backdropChoice === 'auto') {
      return { texId: texture?.backdrop_texture_id || null, color: null };
    }
    return { texId: backdropChoice, color: null };
  }, [backdropChoice, texture?.backdrop_texture_id]);

  const backdropTexObj = useMemo(
    () => (resolvedBackdrop.texId ? allTextures.find((t) => t.id === resolvedBackdrop.texId) || null : null),
    [allTextures, resolvedBackdrop.texId]
  );

  const fitCanvasToViewport = useCallback(
    (texW?: number, texH?: number) => {
      const w = texW ?? texture?.width;
      const h = texH ?? texture?.height;
      const vp = viewportRef.current;
      if (!w || !h || !vp) {
        const maxD = Math.max(w || 0, h || 0);
        setZoom(maxD >= 1536 ? 0.35 : maxD >= 1024 ? 0.5 : typeof window !== 'undefined' && window.innerWidth < 1024 ? 1 : 2);
        setPan({ x: 12, y: 12 });
        return;
      }
      const availW = Math.max(120, vp.clientWidth - 24);
      const availH = Math.max(120, vp.clientHeight - 40);
      const fit = Math.min(availW / w, availH / h, 4);
      const clamped = Math.max(0.1, Number(fit.toFixed(2)));
      setZoom(clamped);
      setPan({ x: 12, y: 10 });
    },
    [texture?.width, texture?.height]
  );

  // Reset pan/brush/exposure when switching texture
  useEffect(() => {
    if (texture) {
      const maxDim = Math.max(texture.width, texture.height);
      const isMobile = typeof window !== 'undefined' && window.innerWidth < 1024;
      if (isMobile || maxDim >= 1024) {
        fitCanvasToViewport(texture.width, texture.height);
      } else {
        setZoom(maxDim <= 128 ? 3 : 2);
        setPan({ x: 24, y: 24 });
      }
    } else {
      setPan({ x: 24, y: 24 });
    }
    setBrushDirty(false);
    setBrushHint('');
    scanReqIdRef.current += 1;
    setScanningText(false);
    setScanStatusMsg(null);
    setOverlapAlign(false);
    setPeekOverlap(false);
    rawCanvasSourceKeyRef.current = '';
    setBackdropChoice('auto');
    setExposureMode('auto');
    setSelections([]);
    setFloatingPaste(null);
    lastCommittedPtRef.current = null;
    undoStackRef.current = [];
    redoStackRef.current = [];
    setHistoryMeta({ undo: 0, redo: 0 });
  }, [texture?.id, fitCanvasToViewport]);

  // Load orig, loc, and backdrop images (handles cached images cleanly)
  useEffect(() => {
    if (!origUrl) {
      setOrigImgEl(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!cancelled) setOrigImgEl(img);
    };
    img.src = origUrl;
    if (img.complete && img.naturalWidth > 0) setOrigImgEl(img);
    return () => {
      cancelled = true;
    };
  }, [origUrl]);

  // Analyze original texture to auto-adjust non-in-game exposure for low-alpha sheets
  useEffect(() => {
    if (!origImgEl) {
      setAutoExposureInfo({ autoGain: 1, isLowAlpha: false, medianAlpha: 255 });
      return;
    }
    const info = analyzeAutoExposure(origImgEl);
    setAutoExposureInfo(info);
    // Also default brushAlpha to the texture's median alpha if it's a low-alpha texture
    setBrushAlpha(info.isLowAlpha ? info.medianAlpha : 255);
  }, [origImgEl]);

  useEffect(() => {
    if (!locUrl) {
      setLocImgEl(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!cancelled) setLocImgEl(img);
    };
    img.src = locUrl;
    if (img.complete && img.naturalWidth > 0) setLocImgEl(img);
    return () => {
      cancelled = true;
    };
  }, [locUrl]);

  useEffect(() => {
    if (!resolvedBackdrop.texId) {
      setBackdropImgEl(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!cancelled) setBackdropImgEl(img);
    };
    img.src = api.originalImageUrl(projectId, resolvedBackdrop.texId);
    if (img.complete && img.naturalWidth > 0) setBackdropImgEl(img);
    return () => {
      cancelled = true;
    };
  }, [projectId, resolvedBackdrop.texId]);

  // Render visible editCanvasRef from offscreen rawCanvasRef (+ floatingPaste) with exposure gain
  const syncDisplayCanvas = useCallback(
    (overridePaste?: FloatingPaste | null) => {
      const raw = rawCanvasRef.current;
      const display = editCanvasRef.current;
      if (!raw || !display) return;
      const rawCtx = raw.getContext('2d', { willReadFrequently: true });
      const dispCtx = display.getContext('2d', { willReadFrequently: true });
      if (!rawCtx || !dispCtx) return;

      if (display.width !== raw.width) display.width = raw.width;
      if (display.height !== raw.height) display.height = raw.height;

      const composed = rawCtx.getImageData(0, 0, raw.width, raw.height);
      const paste = overridePaste !== undefined ? overridePaste : floatingPasteRef.current;
      if (paste) {
        commitFloatingPasteToImageData(composed, paste.imageData, paste.x, paste.y);
      }
      dispCtx.putImageData(applyExposureToImageData(composed, effectiveExposure), 0, 0);
    },
    [effectiveExposure]
  );

  // Initialize offscreen rawCanvas only when texture or saved version changes (preserve unsaved strokes across tool/view switches)
  useEffect(() => {
    if (tool !== 'brush' || !texture) return;
    const srcImg = locImgEl || origImgEl;
    if (!srcImg) return;
    const sourceKey = `${texture.id}:${activeVersion?.id || 'orig'}:${srcImg.src}`;
    if (rawCanvasRef.current && rawCanvasSourceKeyRef.current === sourceKey) {
      syncDisplayCanvas();
      return;
    }
    if (!rawCanvasRef.current) {
      rawCanvasRef.current = document.createElement('canvas');
    }
    const raw = rawCanvasRef.current;
    raw.width = texture.width;
    raw.height = texture.height;
    const ctx = raw.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, raw.width, raw.height);
    ctx.drawImage(srcImg, 0, 0);
    rawCanvasSourceKeyRef.current = sourceKey;
    undoStackRef.current = [];
    redoStackRef.current = [];
    setHistoryMeta({ undo: 0, redo: 0 });
    setBrushDirty(false);
    setSelections([]);
    setFloatingPaste(null);
    syncDisplayCanvas(null);
  }, [tool, texture?.id, activeVersion?.id, locImgEl, origImgEl, syncDisplayCanvas]);

  // Re-sync visible canvas whenever exposure, floatingPaste, solo layout, viewMode, or overlap remounts <canvas>
  useEffect(() => {
    if (tool !== 'brush') return;
    syncDisplayCanvas();
  }, [tool, viewMode, overlapAlign, peekOverlap, effectiveExposure, floatingPaste, brushSoloCanvas, syncDisplayCanvas]);

  const pushUndoSnapshot = useCallback(() => {
    const raw = rawCanvasRef.current;
    const ctx = raw?.getContext('2d', { willReadFrequently: true });
    if (!raw || !ctx) return;
    undoStackRef.current.push(ctx.getImageData(0, 0, raw.width, raw.height));
    if (undoStackRef.current.length > 40) undoStackRef.current.shift();
    redoStackRef.current = [];
    setHistoryMeta({ undo: undoStackRef.current.length, redo: 0 });
  }, []);

  const commitFloatingPaste = useCallback(() => {
    const paste = floatingPasteRef.current;
    const raw = rawCanvasRef.current;
    const ctx = raw?.getContext('2d', { willReadFrequently: true });
    if (!paste || !raw || !ctx) return;
    pushUndoSnapshot();
    const base = ctx.getImageData(0, 0, raw.width, raw.height);
    commitFloatingPasteToImageData(base, paste.imageData, paste.x, paste.y);
    ctx.putImageData(base, 0, 0);
    setFloatingPaste(null);
    if (paste.kind === 'text') {
      setTextDraft('');
      pendingTextPosRef.current = null;
      setSelections([]);
      setBrushHint('文字已落定写入画布（Ctrl+Z 可撤销）；输入新文字可继续添加');
    } else {
      setSelections([{ x: paste.x, y: paste.y, w: paste.w, h: paste.h }]);
      setSelectionSource('edit');
    }
    setBrushDirty(true);
    syncDisplayCanvas(null);
  }, [pushUndoSnapshot, syncDisplayCanvas]);

  const handleUndo = useCallback(() => {
    if (floatingPasteRef.current) {
      setFloatingPaste(null);
      syncDisplayCanvas(null);
      return;
    }
    const raw = rawCanvasRef.current;
    const ctx = raw?.getContext('2d', { willReadFrequently: true });
    if (!raw || !ctx || undoStackRef.current.length === 0) return;
    redoStackRef.current.push(ctx.getImageData(0, 0, raw.width, raw.height));
    const prev = undoStackRef.current.pop()!;
    ctx.putImageData(prev, 0, 0);
    setHistoryMeta({ undo: undoStackRef.current.length, redo: redoStackRef.current.length });
    setBrushDirty(undoStackRef.current.length > 0);
    syncDisplayCanvas();
  }, [syncDisplayCanvas]);

  const handleRedo = useCallback(() => {
    const raw = rawCanvasRef.current;
    const ctx = raw?.getContext('2d', { willReadFrequently: true });
    if (!raw || !ctx || redoStackRef.current.length === 0) return;
    undoStackRef.current.push(ctx.getImageData(0, 0, raw.width, raw.height));
    const next = redoStackRef.current.pop()!;
    ctx.putImageData(next, 0, 0);
    setHistoryMeta({ undo: undoStackRef.current.length, redo: redoStackRef.current.length });
    setBrushDirty(true);
    syncDisplayCanvas();
  }, [syncDisplayCanvas]);

  const extractRectsFromSource = useCallback(
    (
      rects: PixelRect[],
      srcCtx: CanvasRenderingContext2D,
      srcW: number,
      srcH: number
    ): { x: number; y: number; w: number; h: number; imageData: ImageData } | null => {
      if (rects.length === 0) return null;
      const ux0 = Math.max(0, Math.min(...rects.map((r) => r.x)));
      const uy0 = Math.max(0, Math.min(...rects.map((r) => r.y)));
      const ux1 = Math.min(srcW, Math.max(...rects.map((r) => r.x + r.w)));
      const uy1 = Math.min(srcH, Math.max(...rects.map((r) => r.y + r.h)));
      const uw = ux1 - ux0;
      const uh = uy1 - uy0;
      if (uw <= 0 || uh <= 0) return null;
      const full = srcCtx.getImageData(ux0, uy0, uw, uh);
      if (rects.length === 1) {
        return { x: ux0, y: uy0, w: uw, h: uh, imageData: full };
      }
      const out = new ImageData(uw, uh);
      const sd = full.data;
      const dd = out.data;
      for (const r of rects) {
        const rx0 = Math.max(0, r.x - ux0);
        const ry0 = Math.max(0, r.y - uy0);
        const rx1 = Math.min(uw, r.x + r.w - ux0);
        const ry1 = Math.min(uh, r.y + r.h - uy0);
        for (let y = ry0; y < ry1; y++) {
          for (let x = rx0; x < rx1; x++) {
            const idx = (y * uw + x) * 4;
            dd[idx] = sd[idx];
            dd[idx + 1] = sd[idx + 1];
            dd[idx + 2] = sd[idx + 2];
            dd[idx + 3] = sd[idx + 3];
          }
        }
      }
      return { x: ux0, y: uy0, w: uw, h: uh, imageData: out };
    },
    []
  );

  const handleCopySelection = useCallback(() => {
    if (floatingPasteRef.current) {
      const fp = floatingPasteRef.current;
      clipboardRef.current = new ImageData(new Uint8ClampedArray(fp.imageData.data), fp.w, fp.h);
      setHasClipboard(true);
      setBrushHint(`已复制浮动图层 ${fp.w}×${fp.h}（Ctrl+V 可再次粘贴）`);
      return;
    }
    if (selections.length === 0) {
      setBrushTool('select');
      setBrushHint('请先用「选区」在画布或左侧原图上框选要复制的区域（按住 Shift 或开「+多选」可框多个）');
      return;
    }
    let extracted: { x: number; y: number; w: number; h: number; imageData: ImageData } | null = null;
    if (selectionSource === 'orig' && origImgEl) {
      const tmp = document.createElement('canvas');
      tmp.width = origImgEl.naturalWidth || origImgEl.width;
      tmp.height = origImgEl.naturalHeight || origImgEl.height;
      const tctx = tmp.getContext('2d', { willReadFrequently: true });
      if (!tctx) return;
      tctx.drawImage(origImgEl, 0, 0);
      extracted = extractRectsFromSource(selections, tctx, tmp.width, tmp.height);
    } else {
      const raw = rawCanvasRef.current;
      const ctx = raw?.getContext('2d', { willReadFrequently: true });
      if (!raw || !ctx) return;
      extracted = extractRectsFromSource(selections, ctx, raw.width, raw.height);
    }
    if (!extracted) return;

    clipboardRef.current = new ImageData(new Uint8ClampedArray(extracted.imageData.data), extracted.w, extracted.h);
    setHasClipboard(true);

    // Immediately spawn a visible movable floating copy right in place!
    const nextPaste: FloatingPaste = {
      x: extracted.x,
      y: extracted.y,
      w: extracted.w,
      h: extracted.h,
      imageData: extracted.imageData,
    };
    setBrushTool('select');
    setSelections([]);
    setFloatingPaste(nextPaste);
    syncDisplayCanvas(nextPaste);
    setBrushHint(`已在原处复制出浮动图层 (${extracted.w}×${extracted.h})，直接拖动移动 / 方向键微调 / Enter 落定`);
  }, [selections, selectionSource, origImgEl, extractRectsFromSource, syncDisplayCanvas]);

  const handleCutSelection = useCallback(() => {
    if (floatingPasteRef.current) {
      const fp = floatingPasteRef.current;
      clipboardRef.current = new ImageData(new Uint8ClampedArray(fp.imageData.data), fp.w, fp.h);
      setHasClipboard(true);
      setFloatingPaste(null);
      syncDisplayCanvas(null);
      setBrushHint(`已剪切浮动图层 ${fp.w}×${fp.h}`);
      return;
    }
    if (selections.length === 0) {
      setBrushTool('select');
      setBrushHint('请先用「选区」在右侧画布上框选要剪切的区域（按住 Shift 或开「+多选」可框多个）');
      return;
    }
    if (selectionSource === 'orig') {
      setBrushHint('左侧原图只读，无法剪切（请点「复制」后再拖动/落定到右侧画布）');
      return;
    }
    const raw = rawCanvasRef.current;
    const ctx = raw?.getContext('2d', { willReadFrequently: true });
    if (!raw || !ctx) return;
    const extracted = extractRectsFromSource(selections, ctx, raw.width, raw.height);
    if (!extracted) return;

    pushUndoSnapshot();
    for (const r of selections) {
      ctx.clearRect(r.x, r.y, r.w, r.h);
    }
    clipboardRef.current = new ImageData(new Uint8ClampedArray(extracted.imageData.data), extracted.w, extracted.h);
    setHasClipboard(true);
    setBrushDirty(true);

    // Immediately lift cut pixels into a visible movable floating layer right in place!
    const nextPaste: FloatingPaste = {
      x: extracted.x,
      y: extracted.y,
      w: extracted.w,
      h: extracted.h,
      imageData: extracted.imageData,
    };
    setBrushTool('select');
    setSelections([]);
    setFloatingPaste(nextPaste);
    syncDisplayCanvas(nextPaste);
    setBrushHint(`已在原处剪切出浮动图层 (${extracted.w}×${extracted.h})，拖动到新位置 / Enter 落定 / Delete 丢弃`);
  }, [selections, selectionSource, extractRectsFromSource, pushUndoSnapshot, syncDisplayCanvas]);

  const handlePasteClipboard = useCallback(() => {
    const clip = clipboardRef.current;
    if (!clip || !texture) {
      setBrushHint('剪贴板为空，请先框选并复制或剪切');
      return;
    }
    if (floatingPasteRef.current) {
      commitFloatingPaste();
    }
    const anchor = selections[0];
    const startX = anchor ? Math.max(0, Math.min(texture.width - clip.width, anchor.x)) : 4;
    const startY = anchor ? Math.max(0, Math.min(texture.height - clip.height, anchor.y)) : 4;
    const copy = new ImageData(new Uint8ClampedArray(clip.data), clip.width, clip.height);
    const nextPaste: FloatingPaste = { x: startX, y: startY, w: clip.width, h: clip.height, imageData: copy };
    setBrushTool('select');
    setSelections([]);
    setFloatingPaste(nextPaste);
    syncDisplayCanvas(nextPaste);
    setBrushHint('拖动浮动框调整位置（方向键 1px 微调），回车或点外部落定，Esc 取消');
  }, [selections, texture, commitFloatingPaste, syncDisplayCanvas]);

  const handleDeleteSelection = useCallback(() => {
    if (floatingPasteRef.current) {
      setFloatingPaste(null);
      syncDisplayCanvas(null);
      setBrushHint('已取消/丢弃浮动图层');
      return;
    }
    if (selections.length === 0 || selectionSource !== 'edit') return;
    const raw = rawCanvasRef.current;
    const ctx = raw?.getContext('2d', { willReadFrequently: true });
    if (!raw || !ctx) return;
    pushUndoSnapshot();
    for (const r of selections) {
      ctx.clearRect(r.x, r.y, r.w, r.h);
    }
    setBrushDirty(true);
    syncDisplayCanvas();
  }, [selections, selectionSource, pushUndoSnapshot, syncDisplayCanvas]);

  const handleSmartEraseSelection = useCallback(() => {
    if (floatingPasteRef.current) {
      commitFloatingPaste();
    }
    if (selections.length === 0) {
      setBrushTool('select');
      setBrushHint('请先用「选区」框住要擦除的英文（按住 Shift 或开「+多选」可一次框多个），再点「智能擦除」');
      return;
    }
    if (selectionSource === 'orig') {
      setBrushHint('请在右侧绿色边框的「可绘制画布」上框选要擦除的英文');
      return;
    }
    const raw = rawCanvasRef.current;
    const ctx = raw?.getContext('2d', { willReadFrequently: true });
    if (!raw || !ctx) return;
    pushUndoSnapshot();
    const imgData = ctx.getImageData(0, 0, raw.width, raw.height);
    let lastMode: 'transparent' | 'inpaint' = 'inpaint';
    for (const r of selections) {
      lastMode = smartEraseSelection(imgData, r);
    }
    ctx.putImageData(imgData, 0, 0);
    setBrushDirty(true);
    syncDisplayCanvas();
    const countLabel = selections.length > 1 ? `${selections.length} 处选区` : `${selections[0].w}×${selections[0].h}`;
    setBrushHint(
      lastMode === 'transparent'
        ? `已清空 ${countLabel} 透明区域（Ctrl+Z 可撤销）`
        : `已邻近智能擦除 ${countLabel}（Ctrl+Z 可撤销）`
    );
  }, [selections, selectionSource, commitFloatingPaste, pushUndoSnapshot, syncDisplayCanvas]);

  const handleAutoScanText = useCallback(
    async (targetKind: 'selections' | 'annotations', modeOverride?: 'ai' | 'local') => {
      if (!texture || scanningText) return;
      const reqId = ++scanReqIdRef.current;
      setScanningText(true);
      const useMode = modeOverride ?? scanMode;
      const statusText = useMode === 'local' ? '正在本地像素扫描文本…' : '正在 AI 视觉扫描全图文本…';
      if (targetKind === 'selections') {
        setBrushHint(statusText);
      } else {
        setScanStatusMsg(statusText);
      }
      try {
        const res = await api.scanTextureText(projectId, texture.id, {
          mode: useMode,
          target: 'current',
          profile_id: selectedProfileId || null,
        });
        if (scanReqIdRef.current !== reqId) return;
        const boxes = res.boxes || [];
        if (boxes.length === 0) {
          const emptyMsg =
            res.note ||
            (res.engine === 'ai+pixel' ? 'AI 未检测到可见文本区域' : '本地像素扫描未检测到明显文本，可切换 AI 扫描');
          if (targetKind === 'selections') setBrushHint(emptyMsg);
          else setScanStatusMsg(emptyMsg);
          return;
        }
        if (targetKind === 'selections') {
          if (floatingPasteRef.current) commitFloatingPaste();
          setSelectionSource('edit');
          setMultiSelectMode(true);
          setSelections(boxes.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h })));
          setBrushHint(
            `${res.engine === 'ai+pixel' ? 'AI+像素贴边' : '本地扫描'}：已框选 ${boxes.length} 处文本，可点「智能擦除」或点各框 × 剔除`
          );
        } else {
          const ts = Date.now();
          boxes.forEach((b, i) => {
            const comment =
              b.text && b.zh
                ? `将文本 "${b.text}" 汉化为 "${b.zh}"`
                : b.text
                  ? `将文本 "${b.text}" 汉化为中文`
                  : '汉化此处文本';
            onAddAnnotation({
              id: `scan-${ts}-${i}`,
              x: b.x,
              y: b.y,
              w: b.w,
              h: b.h,
              comment,
            });
          });
          setScanStatusMsg(`已自动标注 ${boxes.length} 处文本（${res.engine === 'ai+pixel' ? 'AI+像素贴边' : '本地扫描'}）`);
        }
      } catch (e) {
        if (scanReqIdRef.current !== reqId) return;
        const errMsg = `自动扫描失败：${e instanceof Error ? e.message : '未知错误'}`;
        if (targetKind === 'selections') setBrushHint(errMsg);
        else setScanStatusMsg(errMsg);
      } finally {
        if (scanReqIdRef.current === reqId) setScanningText(false);
      }
    },
    [texture, scanningText, scanMode, projectId, selectedProfileId, commitFloatingPaste, onAddAnnotation]
  );

  const startSelectionHandleDrag = useCallback(
    (
      e: React.PointerEvent,
      idx: number,
      mode: 'move' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'
    ) => {
      if (!texture) return;
      const orig = selections[idx];
      if (!orig) return;
      e.stopPropagation();
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const texW = texture.width;
      const texH = texture.height;
      const curZoom = zoom;
      const origX1 = orig.x + orig.w;
      const origY1 = orig.y + orig.h;

      const onMove = (ev: PointerEvent) => {
        const dx = Math.round((ev.clientX - startX) / curZoom);
        const dy = Math.round((ev.clientY - startY) / curZoom);
        let nx0 = orig.x;
        let ny0 = orig.y;
        let nx1 = origX1;
        let ny1 = origY1;

        if (mode === 'move') {
          nx0 = Math.max(0, Math.min(texW - orig.w, orig.x + dx));
          ny0 = Math.max(0, Math.min(texH - orig.h, orig.y + dy));
          nx1 = nx0 + orig.w;
          ny1 = ny0 + orig.h;
        } else {
          if (mode.includes('w')) {
            nx0 = Math.max(0, Math.min(origX1 - 1, orig.x + dx));
          }
          if (mode.includes('e')) {
            nx1 = Math.max(orig.x + 1, Math.min(texW, origX1 + dx));
          }
          if (mode.includes('n')) {
            ny0 = Math.max(0, Math.min(origY1 - 1, orig.y + dy));
          }
          if (mode.includes('s')) {
            ny1 = Math.max(orig.y + 1, Math.min(texH, origY1 + dy));
          }
        }

        setSelections((prev) =>
          prev.map((r, i) => (i === idx ? { x: nx0, y: ny0, w: nx1 - nx0, h: ny1 - ny0 } : r))
        );
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [texture, selections, zoom]
  );

  // Keyboard shortcuts (Aseprite-style pixel-art bindings)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
        return;
      }
      if (e.code === 'Space') {
        spaceDownRef.current = true;
        setPanModDown(true);
      }
      if (e.key === 'Control' || e.key === 'Meta') {
        setPanModDown(true);
      }
      if (e.key === 'Shift') {
        setShiftDown(true);
      }
      if (e.code === 'Backquote' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        setPeekOverlap(true);
        return;
      }
      if (e.key === '#' || (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'h')) {
        if (e.shiftKey && e.key.toLowerCase() === 'h') {
          setTileGridStep((prev) => (prev === 0 ? -1 : prev === -1 ? 16 : prev === 16 ? 64 : 0));
        } else {
          setShowPixelGrid((v) => !v);
        }
        return;
      }
      if (tool !== 'brush') return;

      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === 'c') {
        e.preventDefault();
        handleCopySelection();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === 'x') {
        e.preventDefault();
        handleCutSelection();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === 'v') {
        e.preventDefault();
        handlePasteClipboard();
        return;
      }
      if (e.key === 'Enter' && floatingPasteRef.current) {
        e.preventDefault();
        commitFloatingPaste();
        return;
      }
      if (e.key === 'Escape') {
        if (floatingPasteRef.current) {
          e.preventDefault();
          setFloatingPaste(null);
          syncDisplayCanvas(null);
        } else if (selections.length > 0) {
          e.preventDefault();
          setSelections([]);
        }
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && (floatingPasteRef.current || selections.length > 0)) {
        e.preventDefault();
        handleDeleteSelection();
        return;
      }
      if (floatingPasteRef.current && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        setFloatingPaste((prev) => (prev ? { ...prev, x: prev.x + dx, y: prev.y + dy } : null));
        return;
      }

      // Single-key tool & brush-size shortcuts (without Ctrl/Meta/Alt)
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (key === 'b') {
          setBrushTool('pencil');
        } else if (key === 'e') {
          setBrushTool('eraser');
        } else if (key === 'g') {
          setBrushTool('bucket');
        } else if (key === 'i') {
          setBrushTool('eyedropper');
        } else if (key === 'm') {
          setBrushTool('select');
        } else if (key === 't') {
          setBrushTool('text');
        } else if (e.key === '[') {
          setBrushSize((s) => Math.max(1, s - 1));
        } else if (e.key === ']') {
          setBrushSize((s) => Math.min(8, s + 1));
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceDownRef.current = false;
        setPanModDown(e.ctrlKey || e.metaKey);
      }
      if (e.key === 'Control' || e.key === 'Meta') {
        setPanModDown(spaceDownRef.current);
      }
      if (e.key === 'Shift') {
        setShiftDown(false);
      }
      if (e.code === 'Backquote') {
        setPeekOverlap(false);
      }
    };
    const onBlur = () => {
      spaceDownRef.current = false;
      setPanModDown(false);
      setShiftDown(false);
      setPeekOverlap(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    tool,
    selections,
    handleUndo,
    handleRedo,
    handleCopySelection,
    handleCutSelection,
    handlePasteClipboard,
    handleDeleteSelection,
    commitFloatingPaste,
    syncDisplayCanvas,
  ]);

  // Live-update floating text layer whenever color, alpha, font, size, shadow, or text changes
  useEffect(() => {
    if (tool !== 'brush') return;
    const fp = floatingPasteRef.current;
    if (!fp || fp.kind !== 'text' || !textDraft.trim()) return;
    const timer = window.setTimeout(() => {
      void placeTextOnCanvas(fp.x, fp.y, true);
    }, 120);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tool,
    brushColor,
    brushAlpha,
    textDraft,
    textFont,
    textSize,
    textLineHeight,
    textAlign,
    textShadow,
    textShadowColor,
    textShadowDir,
  ]);

  // Attach non-passive wheel listener on viewportRef to avoid passive preventDefault console errors
  const zoomWheelHandlerRef = useRef<(e: WheelEvent) => void>(() => {});
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const listener = (e: WheelEvent) => zoomWheelHandlerRef.current(e);
    vp.addEventListener('wheel', listener, { passive: false });
    return () => vp.removeEventListener('wheel', listener);
  }, [texture?.id, viewMode]);

  // Recompute annotation drag end point when zooming or panning mid-drag
  useEffect(() => {
    if (!dragStartRef.current || !annotateSurfaceElRef.current || !lastAnnotateClientRef.current || !texture) return;
    const rect = annotateSurfaceElRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const { x: cx, y: cy } = lastAnnotateClientRef.current;
    const px = Math.max(0, Math.min(texture.width - 1, Math.floor(((cx - rect.left) / rect.width) * texture.width)));
    const py = Math.max(0, Math.min(texture.height - 1, Math.floor(((cy - rect.top) / rect.height) * texture.height)));
    dragCurrRef.current = { x: px, y: py };
    setDragCurr({ x: px, y: py });
  }, [zoom, pan.x, pan.y, texture]);

  // Global mousemove/mouseup while dragging an annotation box (allows zooming out or dragging past edge)
  useEffect(() => {
    if (!dragStart || !texture) return;
    const onWinMove = (e: MouseEvent) => {
      const el = annotateSurfaceElRef.current;
      if (!el || !dragStartRef.current) return;
      lastAnnotateClientRef.current = { x: e.clientX, y: e.clientY };
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const px = Math.max(0, Math.min(texture.width - 1, Math.floor(((e.clientX - rect.left) / rect.width) * texture.width)));
      const py = Math.max(0, Math.min(texture.height - 1, Math.floor(((e.clientY - rect.top) / rect.height) * texture.height)));
      const pt = { x: px, y: py };
      dragCurrRef.current = pt;
      setDragCurr(pt);
      setCursorPx(pt);
    };
    const onWinUp = () => {
      const start = dragStartRef.current;
      const curr = dragCurrRef.current;
      if (start && curr) {
        const x = Math.min(start.x, curr.x);
        const y = Math.min(start.y, curr.y);
        const w = Math.max(1, Math.abs(curr.x - start.x) + 1);
        const h = Math.max(1, Math.abs(curr.y - start.y) + 1);
        setPendingBox({ x, y, w, h });
        setPendingComment('');
      }
      dragStartRef.current = null;
      dragCurrRef.current = null;
      annotateSurfaceElRef.current = null;
      lastAnnotateClientRef.current = null;
      setDragStart(null);
      setDragCurr(null);
    };
    window.addEventListener('mousemove', onWinMove);
    window.addEventListener('mouseup', onWinUp);
    return () => {
      window.removeEventListener('mousemove', onWinMove);
      window.removeEventListener('mouseup', onWinUp);
    };
  }, [dragStart, texture]);

  if (!texture) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center bg-[#0f1117] text-slate-500">
        <p className="text-sm">请在左侧选择一张图鉴或 UI 贴图开始汉化预览</p>
      </main>
    );
  }

  const effectiveSlices = texture.manual_uv.length > 0 ? texture.manual_uv : texture.uv_slices;
  const hasGeoScene = effectiveSlices.some((s) => Boolean(s.scene));

  const getPixelCoords = (e: { clientX: number; clientY: number; currentTarget: HTMLElement }) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(texture.width - 1, Math.floor(((e.clientX - rect.left) / rect.width) * texture.width)));
    const y = Math.max(0, Math.min(texture.height - 1, Math.floor(((e.clientY - rect.top) / rect.height) * texture.height)));
    return { x, y };
  };

  const restoreToolAfterEyedropper = () => {
    const prev = prevBrushToolRef.current;
    if (prev === 'text' || prev === 'bucket' || prev === 'pencil') {
      setBrushTool(prev);
    } else {
      setBrushTool('pencil');
    }
  };

  const samplePixelColor = (source: 'orig' | 'edit', x: number, y: number) => {
    if (source === 'edit' && rawCanvasRef.current) {
      const ctx = rawCanvasRef.current.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        const px = ctx.getImageData(x, y, 1, 1).data;
        if (px[3] > 0) {
          const hex = rgbaToHex(px[0], px[1], px[2]);
          setBrushColor(hex);
          setBrushAlpha(px[3]);
          restoreToolAfterEyedropper();
          setBrushHint(`已吸取真实像素 ${hex} (α=${px[3]}, ${Math.round((px[3] / 255) * 100)}%)`);
        } else {
          setBrushHint('该像素为全透明 (α=0)');
        }
      }
      return;
    }
    if (origImgEl) {
      const tmp = document.createElement('canvas');
      tmp.width = 1;
      tmp.height = 1;
      const ctx = tmp.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(origImgEl, x, y, 1, 1, 0, 0, 1, 1);
        const px = ctx.getImageData(0, 0, 1, 1).data;
        if (px[3] > 0) {
          const hex = rgbaToHex(px[0], px[1], px[2]);
          setBrushColor(hex);
          setBrushAlpha(px[3]);
          restoreToolAfterEyedropper();
          setBrushHint(`已从原图吸取 ${hex} (α=${px[3]}, ${Math.round((px[3] / 255) * 100)}%)`);
        } else {
          setBrushHint('原图该像素为全透明 (α=0)');
        }
      }
    }
  };

  const paintPixelAt = (x: number, y: number) => {
    const raw = rawCanvasRef.current;
    const disp = editCanvasRef.current;
    const rawCtx = raw?.getContext('2d', { willReadFrequently: true });
    const dispCtx = disp?.getContext('2d', { willReadFrequently: true });
    if (!raw || !disp || !rawCtx || !dispCtx) return;

    if (brushTool === 'eraser') {
      stampExactRgba(rawCtx, raw.width, raw.height, x, y, brushSize, [0, 0, 0, 0]);
      stampExactRgba(dispCtx, disp.width, disp.height, x, y, brushSize, [0, 0, 0, 0]);
    } else if (brushTool === 'pencil') {
      const [r, g, b] = hexToRgba(brushColor);
      const rawRgba: [number, number, number, number] = [r, g, b, brushAlpha];
      const dispRgba = applyExposureToSingleRgba(rawRgba, effectiveExposure);
      stampExactRgba(rawCtx, raw.width, raw.height, x, y, brushSize, rawRgba);
      stampExactRgba(dispCtx, disp.width, disp.height, x, y, brushSize, dispRgba);
    }
  };

  const paintLine = (x0: number, y0: number, x1: number, y1: number) => {
    let cx = x0;
    let cy = y0;
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;
    while (true) {
      paintPixelAt(cx, cy);
      if (cx === x1 && cy === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        cx += sx;
      }
      if (e2 < dx) {
        err += dx;
        cy += sy;
      }
    }
  };

  const selectSubTool = (next: BrushSubTool) => {
    if (next === 'eyedropper' && brushTool !== 'eyedropper') {
      prevBrushToolRef.current = brushTool;
    }
    // Keep floating text/paste alive while temporarily picking a color with eyedropper
    if (floatingPasteRef.current && next !== 'select' && next !== 'text' && next !== 'eyedropper') {
      commitFloatingPaste();
    }
    setBrushTool(next);
  };

  const placeTextOnCanvas = async (targetX?: number, targetY?: number, silent = false) => {
    if (!texture) return;
    if (!textDraft.trim()) {
      if (!silent) setBrushHint('请先在下方文字输入框中输入要添加的中文');
      return;
    }
    const seq = ++textReqSeqRef.current;
    setRenderingText(true);
    if (!silent) setBrushHint('');
    try {
      const blob = await api.renderText1Bit({
        text: textDraft,
        font_filename: textFont || undefined,
        size: textSize,
        color: brushColor,
        alpha: brushAlpha,
        shadow: textShadow,
        shadow_color: textShadowColor,
        shadow_alpha: brushAlpha,
        shadow_dx: textShadowDir === 'bl' ? -1 : 1,
        shadow_dy: 1,
        line_height: textLineHeight,
        align: textAlign,
      });
      if (seq !== textReqSeqRef.current) return;
      const url = URL.createObjectURL(blob);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('无法解码渲染的文字图片'));
          el.src = url;
        });
        if (seq !== textReqSeqRef.current) return;
        const tmp = document.createElement('canvas');
        tmp.width = img.naturalWidth;
        tmp.height = img.naturalHeight;
        const tctx = tmp.getContext('2d', { willReadFrequently: true });
        if (!tctx) return;
        tctx.drawImage(img, 0, 0);
        const imgData = tctx.getImageData(0, 0, tmp.width, tmp.height);

        const prev = floatingPasteRef.current;
        const pendingPos = pendingTextPosRef.current;
        const rawX =
          targetX !== undefined
            ? targetX
            : prev
              ? prev.x
              : pendingPos
                ? pendingPos.x
                : Math.max(4, Math.floor((texture.width - imgData.width) / 2));
        const rawY =
          targetY !== undefined
            ? targetY
            : prev
              ? prev.y
              : pendingPos
                ? pendingPos.y
                : Math.max(4, Math.floor((texture.height - imgData.height) / 2));
        const clampedX = Math.max(0, Math.min(Math.max(0, texture.width - imgData.width), rawX));
        const clampedY = Math.max(0, Math.min(Math.max(0, texture.height - imgData.height), rawY));

        setFloatingPaste({
          x: clampedX,
          y: clampedY,
          w: imgData.width,
          h: imgData.height,
          imageData: imgData,
          kind: 'text',
        });
        if (!silent) {
          setBrushHint('拖动文字定位（方向键 1px 微调），改色/字号实时预览，回车或点外部落定');
        }
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      if (!silent) setBrushHint(`文字渲染失败：${(err as Error).message}`);
    } finally {
      if (seq === textReqSeqRef.current) setRenderingText(false);
    }
  };

  // Pointer Events on editable canvas for reliable cross-browser drawing
  const handleBrushPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 1 || spaceDownRef.current || e.ctrlKey || e.metaKey) return;
    if (e.pointerType === 'touch' && activeTouchCountRef.current >= 2) return;

    const pt = getPixelCoords(e);
    setCursorPx(pt);
    setHoverSurface('edit');

    // Right-click or Alt+click: instant pixel-art eyedropper without leaving current tool
    if (e.button === 2 || (e.button === 0 && e.altKey)) {
      e.stopPropagation();
      e.preventDefault();
      prevBrushToolRef.current = brushTool;
      samplePixelColor('edit', pt.x, pt.y);
      return;
    }

    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setBrushHint('');

    // If eyedropper is active, sample color without disturbing any floating text/paste
    if (brushTool === 'eyedropper') {
      samplePixelColor('edit', pt.x, pt.y);
      return;
    }

    // If a floating paste/text is active, drag inside it or click outside to commit
    const fp = floatingPasteRef.current;
    if (fp) {
      if (pt.x >= fp.x && pt.x < fp.x + fp.w && pt.y >= fp.y && pt.y < fp.y + fp.h) {
        pasteDragOffsetRef.current = { dx: pt.x - fp.x, dy: pt.y - fp.y };
        return;
      }
      commitFloatingPaste();
      if (brushTool === 'select' || brushTool === 'text') return;
    }

    if (brushTool === 'text') {
      if (!textDraft.trim()) {
        pendingTextPosRef.current = pt;
        textInputRef.current?.focus();
        setBrushHint(`已标记落字点 (${pt.x}, ${pt.y})，请在上方输入文字后按 Enter`);
        return;
      }
      void placeTextOnCanvas(pt.x, pt.y);
      return;
    }

    if (brushTool === 'select') {
      const append = (e.shiftKey || multiSelectMode) && selectionSource === 'edit';
      const baseRects = append ? selections : [];
      selectDragStartRef.current = { x: pt.x, y: pt.y, source: 'edit', baseRects };
      setSelectionSource('edit');
      setSelections([...baseRects, { x: pt.x, y: pt.y, w: 1, h: 1 }]);
      return;
    }

    if (brushTool === 'bucket') {
      const raw = rawCanvasRef.current;
      const ctx = raw?.getContext('2d', { willReadFrequently: true });
      if (!raw || !ctx) return;
      const imgData = ctx.getImageData(0, 0, raw.width, raw.height);
      const [r, g, b] = hexToRgba(brushColor);
      // Save snapshot before mutation
      const before = new ImageData(new Uint8ClampedArray(imgData.data), imgData.width, imgData.height);
      const changed = floodFillImageData(imgData, pt.x, pt.y, [r, g, b, brushAlpha]);
      if (changed) {
        undoStackRef.current.push(before);
        if (undoStackRef.current.length > 40) undoStackRef.current.shift();
        redoStackRef.current = [];
        setHistoryMeta({ undo: undoStackRef.current.length, redo: 0 });
        ctx.putImageData(imgData, 0, 0);
        syncDisplayCanvas();
        setBrushDirty(true);
      }
      return;
    }

    pushUndoSnapshot();
    isDrawingRef.current = true;
    if (e.shiftKey && lastCommittedPtRef.current) {
      paintLine(lastCommittedPtRef.current.x, lastCommittedPtRef.current.y, pt.x, pt.y);
    } else {
      paintPixelAt(pt.x, pt.y);
    }
    lastDrawPtRef.current = pt;
    lastCommittedPtRef.current = pt;
    setBrushDirty(true);
  };

  const handleBrushPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getPixelCoords(e);
    setCursorPx(pt);
    setHoverSurface('edit');

    if (pasteDragOffsetRef.current && floatingPasteRef.current) {
      e.stopPropagation();
      const { dx, dy } = pasteDragOffsetRef.current;
      setFloatingPaste((prev) => (prev ? { ...prev, x: pt.x - dx, y: pt.y - dy } : null));
      return;
    }

    if (selectDragStartRef.current && selectDragStartRef.current.source === 'edit') {
      e.stopPropagation();
      const s = selectDragStartRef.current;
      const x0 = Math.min(s.x, pt.x);
      const y0 = Math.min(s.y, pt.y);
      const w = Math.abs(pt.x - s.x) + 1;
      const h = Math.abs(pt.y - s.y) + 1;
      setSelections([...s.baseRects, { x: x0, y: y0, w, h }]);
      return;
    }

    if (!isDrawingRef.current || !lastDrawPtRef.current) return;
    e.stopPropagation();
    paintLine(lastDrawPtRef.current.x, lastDrawPtRef.current.y, pt.x, pt.y);
    lastDrawPtRef.current = pt;
    lastCommittedPtRef.current = pt;
  };

  const handleBrushPointerUp = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (e && e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    pasteDragOffsetRef.current = null;
    if (selectDragStartRef.current?.source === 'edit') {
      selectDragStartRef.current = null;
    }
    isDrawingRef.current = false;
    lastDrawPtRef.current = null;
  };

  const handleSaveBrush = async () => {
    if (floatingPasteRef.current) {
      commitFloatingPaste();
    }
    const raw = rawCanvasRef.current;
    if (!raw) return;
    setSavingBrush(true);
    try {
      const blob = await new Promise<Blob | null>((resolve) => raw.toBlob(resolve, 'image/png'));
      if (blob) {
        await onSavePixelEdit(blob);
        setBrushDirty(false);
      }
    } finally {
      setSavingBrush(false);
    }
  };

  // Cursor-centered zoom! Keeps the exact pixel under the mouse locked in place.
  const zoomAroundPoint = (newZoomRaw: number, clientX?: number, clientY?: number) => {
    const clamped = Math.max(0.1, Math.min(24, Number(newZoomRaw.toFixed(3))));
    const vp = viewportRef.current;
    if (!vp) {
      setZoom(clamped);
      return;
    }
    const rect = vp.getBoundingClientRect();
    const mx = clientX !== undefined ? clientX - rect.left : rect.width / 2;
    const my = clientY !== undefined ? clientY - rect.top : rect.height / 2;
    const ratio = clamped / zoom;
    setPan((p) => ({
      x: mx - (mx - p.x) * ratio,
      y: my - (my - p.y) * ratio,
    }));
    setZoom(clamped);
  };

  zoomWheelHandlerRef.current = (e: WheelEvent) => {
    if (viewMode === 'uv_cards') return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    zoomAroundPoint(zoom * factor, e.clientX, e.clientY);
  };

  const handleViewportMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (viewMode === 'uv_cards') return;
    const shouldPan = e.button === 1 || spaceDownRef.current || e.ctrlKey || e.metaKey || tool === 'pan';
    if (!shouldPan) return;
    e.preventDefault();
    setIsPanning(true);
    panStartRef.current = { mx: e.clientX, my: e.clientY, px: pan.x, py: pan.y };
  };

  const handleViewportMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isPanning || !panStartRef.current) return;
    setPan({
      x: panStartRef.current.px + (e.clientX - panStartRef.current.mx),
      y: panStartRef.current.py + (e.clientY - panStartRef.current.my),
    });
  };

  const handleViewportMouseUp = () => {
    setIsPanning(false);
    panStartRef.current = null;
  };

  const handleViewportTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    activeTouchCountRef.current = e.touches.length;
    if (viewMode === 'uv_cards') return;
    if (e.touches.length === 2) {
      // Abort any accidental 1-finger stroke/selection when 2nd finger lands
      isDrawingRef.current = false;
      lastDrawPtRef.current = null;
      selectDragStartRef.current = null;
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      pinchRef.current = { dist: Math.hypot(dx, dy) || 1, zoom, cx, cy, px: pan.x, py: pan.y };
      panStartRef.current = null;
      return;
    }
    if (e.touches.length === 1 && tool === 'pan') {
      const t = e.touches[0];
      setIsPanning(true);
      panStartRef.current = { mx: t.clientX, my: t.clientY, px: pan.x, py: pan.y };
    }
  };

  const handleViewportTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    activeTouchCountRef.current = e.touches.length;
    if (viewMode === 'uv_cards') return;
    if (e.touches.length === 2 && pinchRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy) || 1;
      const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      const start = pinchRef.current;
      const nextZoom = Math.max(0.1, Math.min(24, Number((start.zoom * (dist / start.dist)).toFixed(3))));
      const vp = viewportRef.current;
      if (vp) {
        const rect = vp.getBoundingClientRect();
        const sx = start.cx - rect.left;
        const sy = start.cy - rect.top;
        const nx = cx - rect.left;
        const ny = cy - rect.top;
        const ratio = nextZoom / start.zoom;
        setPan({
          x: nx - (sx - start.px) * ratio,
          y: ny - (sy - start.py) * ratio,
        });
      }
      setZoom(nextZoom);
      return;
    }
    if (e.touches.length === 1 && isPanning && panStartRef.current) {
      const t = e.touches[0];
      setPan({
        x: panStartRef.current.px + (t.clientX - panStartRef.current.mx),
        y: panStartRef.current.py + (t.clientY - panStartRef.current.my),
      });
    }
  };

  const handleViewportTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    activeTouchCountRef.current = e.touches.length;
    if (e.touches.length < 2) {
      pinchRef.current = null;
    }
    if (e.touches.length === 0) {
      setIsPanning(false);
      panStartRef.current = null;
    }
  };

  // Export only the currently active texture PNG (includes unsaved brush edits if dirty)
  const handleExportCurrentImage = async () => {
    if (!texture || exportingSingle) return;
    setExportingSingle(true);
    try {
      const baseName = texture.pack_rel_path.split('/').pop() || 'texture.png';
      const filename = baseName.toLowerCase().endsWith('.png') ? baseName : `${baseName}.png`;
      let blob: Blob | null = null;

      if (rawCanvasRef.current && rawCanvasSourceKeyRef.current && brushDirty) {
        if (floatingPasteRef.current) {
          commitFloatingPaste();
        }
        blob = await new Promise<Blob | null>((resolve) => rawCanvasRef.current!.toBlob(resolve, 'image/png'));
      } else {
        const targetUrl = locUrl || origUrl;
        const resp = await fetch(targetUrl);
        if (!resp.ok) throw new Error(`下载失败 (HTTP ${resp.status})`);
        blob = await resp.blob();
      }
      if (!blob) return;

      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = dlUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(dlUrl), 1000);
    } catch (e) {
      setBrushHint(`导出失败：${(e as Error).message}`);
    } finally {
      setExportingSingle(false);
    }
  };

  // Annotation / read-only surface handlers
  const handleSurfaceMouseDown = (e: React.MouseEvent<HTMLDivElement>, surfaceKind: 'orig' | 'loc') => {
    if (e.button === 1 || spaceDownRef.current || e.ctrlKey || e.metaKey) return;
    if (tool === 'brush' && surfaceKind === 'orig') {
      e.stopPropagation();
      const pt = getPixelCoords(e);
      if (brushTool === 'eyedropper') {
        samplePixelColor('orig', pt.x, pt.y);
      } else if (brushTool === 'select') {
        const append = (e.shiftKey || multiSelectMode) && selectionSource === 'orig';
        const baseRects = append ? selections : [];
        selectDragStartRef.current = { x: pt.x, y: pt.y, source: 'orig', baseRects };
        setSelectionSource('orig');
        setSelections([...baseRects, { x: pt.x, y: pt.y, w: 1, h: 1 }]);
        setBrushHint('已框选原图区域（Shift 或「+多选」可框多个），按 Ctrl+C 或点「复制」直接生成浮动层');
      } else {
        setBrushHint('左侧为只读原图（可用吸管取色或选区复制），请在右侧绿色边框的「可绘制画布」上绘制');
      }
      return;
    }
    if (tool !== 'annotate' || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const pt = getPixelCoords(e);
    annotateSurfaceElRef.current = e.currentTarget;
    dragStartRef.current = pt;
    dragCurrRef.current = pt;
    lastAnnotateClientRef.current = { x: e.clientX, y: e.clientY };
    setDragStart(pt);
    setDragCurr(pt);
    setPendingBox(null);
  };

  const handleSurfaceMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const pt = getPixelCoords(e);
    setCursorPx(pt);
    if (tool === 'brush' && selectDragStartRef.current?.source === 'orig') {
      const s = selectDragStartRef.current;
      setSelections([
        ...s.baseRects,
        {
          x: Math.min(s.x, pt.x),
          y: Math.min(s.y, pt.y),
          w: Math.abs(pt.x - s.x) + 1,
          h: Math.abs(pt.y - s.y) + 1,
        },
      ]);
      return;
    }
    if (tool === 'annotate' && dragStartRef.current) {
      lastAnnotateClientRef.current = { x: e.clientX, y: e.clientY };
      dragCurrRef.current = pt;
      setDragCurr(pt);
    }
  };

  const handleSurfaceMouseUp = () => {
    if (selectDragStartRef.current?.source === 'orig') {
      selectDragStartRef.current = null;
      return;
    }
    // Annotation drag completion is handled reliably by window mouseup listener
  };

  const confirmPendingAnnotation = () => {
    if (!pendingBox || !pendingComment.trim()) return;
    onAddAnnotation({
      id: Math.random().toString(36).slice(2, 9),
      ...pendingBox,
      comment: pendingComment.trim(),
    });
    setPendingBox(null);
    setPendingComment('');
  };

  const backdropStyle: React.CSSProperties = resolvedBackdrop.color
    ? { backgroundColor: resolvedBackdrop.color, backgroundImage: 'none' }
    : {};

  const renderBackdropLayer = (w: number, h: number) => {
    if (!resolvedBackdrop.texId) return null;
    return (
      <div
        style={{ width: w, height: h, backgroundColor: '#331546' }}
        className="pointer-events-none absolute inset-0"
      />
    );
  };

  const renderInteractiveSurface = (
    imgSrc: string,
    surfaceKind: 'orig' | 'loc',
    options?: {
      overlayDiff?: boolean;
      overlapTopSrc?: string;
      overlapOrigOverlay?: boolean;
      isEditableCanvas?: boolean;
    }
  ) => {
    const scaledW = Math.round(texture.width * zoom);
    const scaledH = Math.round(texture.height * zoom);
    const usePixelCursorOverlay =
      Boolean(options?.isEditableCanvas) &&
      tool === 'brush' &&
      !floatingPaste &&
      !isPanning &&
      !panModDown &&
      hoverSurface === 'edit' &&
      cursorPx !== null;

    const hideSystemCursor =
      usePixelCursorOverlay && zoom >= 4 && (brushTool === 'pencil' || brushTool === 'eraser');

    const cursorClass = isPanning
      ? 'cursor-grabbing'
      : panModDown
        ? 'cursor-grab'
        : hideSystemCursor
          ? 'cursor-none'
          : tool === 'annotate'
            ? 'cursor-crosshair'
            : tool === 'brush'
              ? brushTool === 'eyedropper'
                ? 'cursor-copy'
                : brushTool === 'select'
                  ? 'cursor-crosshair'
                  : options?.isEditableCanvas
                    ? 'cursor-crosshair'
                    : 'cursor-not-allowed'
              : 'cursor-grab';

    const surfaceImgEl = surfaceKind === 'orig' ? origImgEl : locImgEl || origImgEl;
    const showSelectionHere =
      tool === 'brush' &&
      selections.length > 0 &&
      !floatingPaste &&
      ((options?.isEditableCanvas && selectionSource === 'edit') ||
        (!options?.isEditableCanvas && surfaceKind === 'orig' && selectionSource === 'orig'));

    // Pixel-exact brush/eraser footprint matching stampExactRgba()
    const brushPreviewRect = (() => {
      if (!usePixelCursorOverlay || !cursorPx) return null;
      if (brushTool === 'pencil' || brushTool === 'eraser') {
        const half = Math.floor(brushSize / 2);
        const x0 = Math.max(0, cursorPx.x - half);
        const y0 = Math.max(0, cursorPx.y - half);
        const x1 = Math.min(texture.width, cursorPx.x - half + brushSize);
        const y1 = Math.min(texture.height, cursorPx.y - half + brushSize);
        return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
      }
      if (brushTool === 'bucket' || brushTool === 'eyedropper') {
        return { x: cursorPx.x, y: cursorPx.y, w: 1, h: 1 };
      }
      return null;
    })();

    const [prevR, prevG, prevB] = hexToRgba(brushColor);
    const texMaxDim = Math.max(texture.width, texture.height);
    // Size-adaptive 1x1 pixel grid thresholds:
    // <=512px: 400%~800%; 513~1024px: 500%~900%; >1024px (e.g. 2048x2048): 600%~1000%
    const fineGridStart = texMaxDim > 1024 ? 6 : texMaxDim > 512 ? 5 : 4;
    const fineGridFull = fineGridStart + 4;
    const gridAlpha =
      zoom < fineGridStart ? 0 : zoom >= fineGridFull ? 0.2 : ((zoom - fineGridStart) / 4) * 0.2;
    const showFineGrid = showPixelGrid && gridAlpha > 0.002;

    // Tile/block auxiliary grid: auto-picks step by initial image dimensions,
    // and enforces >=12px screen cell spacing (12px~24px linear fade -> 32%) to prevent moire on 2048x2048
    const autoTileStep =
      texMaxDim <= 256 ? 8 : texMaxDim <= 512 ? 16 : texMaxDim <= 1024 ? 32 : texMaxDim <= 1536 ? 64 : 128;
    const resolvedTileStep = tileGridStep === -1 ? autoTileStep : tileGridStep;
    const tileGridPx = resolvedTileStep * zoom;
    const tileGridAlpha =
      resolvedTileStep <= 0 || tileGridPx < 12
        ? 0
        : tileGridPx >= 24
          ? 0.32
          : ((tileGridPx - 12) / 12) * 0.32;
    const showTileGrid = tileGridAlpha > 0.004;

    return (
      <div
        onMouseDown={(e) => handleSurfaceMouseDown(e, surfaceKind)}
        onMouseMove={(e) => {
          setHoverSurface(options?.isEditableCanvas ? 'edit' : 'orig');
          handleSurfaceMouseMove(e);
        }}
        onMouseUp={handleSurfaceMouseUp}
        onMouseLeave={() => {
          setCursorPx(null);
          setHoverSurface(null);
        }}
        onContextMenu={(e) => {
          if (options?.isEditableCanvas && tool === 'brush') e.preventDefault();
        }}
        style={{ width: scaledW, height: scaledH, ...backdropStyle }}
        className={`checker-bg relative shrink-0 select-none overflow-hidden rounded ring-2 ${
          options?.isEditableCanvas
            ? 'ring-emerald-400 shadow-[0_0_20px_rgba(16,185,129,0.2)]'
            : 'ring-slate-700'
        } ${cursorClass}`}
      >
        {renderBackdropLayer(scaledW, scaledH)}

        {options?.isEditableCanvas ? (
          <canvas
            ref={editCanvasRef}
            onPointerDown={handleBrushPointerDown}
            onPointerMove={handleBrushPointerMove}
            onPointerUp={handleBrushPointerUp}
            onPointerCancel={handleBrushPointerUp}
            onPointerLeave={() => {
              setCursorPx(null);
              setHoverSurface(null);
            }}
            style={{ width: scaledW, height: scaledH, touchAction: 'none' }}
            className="pixelated relative z-10 block"
          />
        ) : (
          <ExposureCanvasImage
            imgEl={surfaceImgEl}
            fallbackSrc={imgSrc}
            alt={texture.pack_rel_path}
            width={scaledW}
            height={scaledH}
            exposureGain={effectiveExposure}
            className="pixelated relative z-10 block"
          />
        )}

        {options?.overlapTopSrc && (
          <ExposureCanvasImage
            imgEl={locImgEl}
            fallbackSrc={options.overlapTopSrc}
            alt="localized overlap"
            width={scaledW}
            height={scaledH}
            exposureGain={effectiveExposure}
            style={{ opacity: overlapOpacity }}
            className="pixelated pointer-events-none absolute inset-0 z-20"
          />
        )}

        {options?.overlapOrigOverlay && (
          <ExposureCanvasImage
            imgEl={origImgEl}
            fallbackSrc={origUrl}
            alt="original onion-skin overlay"
            width={scaledW}
            height={scaledH}
            exposureGain={effectiveExposure}
            style={{ opacity: overlapOpacity }}
            className="pixelated pointer-events-none absolute inset-0 z-20"
          />
        )}

        {options?.overlayDiff && diffUrl && (
          <img
            src={diffUrl}
            alt="diff"
            draggable={false}
            style={{ width: scaledW, height: scaledH, opacity: diffOpacity }}
            className="pixelated pointer-events-none absolute inset-0 z-20"
          />
        )}

        {/* 1x1 Pixel Grid Overlay — SVG viewBox locked 1:1 to texture pixels (zero subpixel drift at fractional zoom) */}
        {showFineGrid && (
          <svg
            viewBox={`0 0 ${texture.width} ${texture.height}`}
            width={scaledW}
            height={scaledH}
            shapeRendering="crispEdges"
            className="pointer-events-none absolute top-0 left-0 z-20"
            style={{ mixBlendMode: 'difference' }}
          >
            <defs>
              <pattern
                id={`pae-fine-grid-${surfaceKind}`}
                width={1}
                height={1}
                patternUnits="userSpaceOnUse"
              >
                <path
                  d="M 1 0 L 0 0 0 1"
                  fill="none"
                  stroke={`rgba(255,255,255,${gridAlpha.toFixed(3)})`}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                />
              </pattern>
            </defs>
            <rect width={texture.width} height={texture.height} fill={`url(#pae-fine-grid-${surfaceKind})`} />
          </svg>
        )}

        {/* Independent Tile/Block Auxiliary Grid — SVG viewBox locked to texture coordinates */}
        {showTileGrid && (
          <svg
            viewBox={`0 0 ${texture.width} ${texture.height}`}
            width={scaledW}
            height={scaledH}
            shapeRendering="crispEdges"
            className="pointer-events-none absolute top-0 left-0 z-20"
          >
            <defs>
              <pattern
                id={`pae-tile-grid-${surfaceKind}`}
                width={resolvedTileStep}
                height={resolvedTileStep}
                patternUnits="userSpaceOnUse"
              >
                <path
                  d={`M ${resolvedTileStep} 0 L 0 0 0 ${resolvedTileStep}`}
                  fill="none"
                  stroke={`rgba(56, 189, 248, ${tileGridAlpha.toFixed(3)})`}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                />
              </pattern>
            </defs>
            <rect width={texture.width} height={texture.height} fill={`url(#pae-tile-grid-${surfaceKind})`} />
          </svg>
        )}

        {/* Shift+Click straight line guide (Aseprite-style) */}
        {usePixelCursorOverlay &&
          shiftDown &&
          cursorPx &&
          lastCommittedPtRef.current &&
          (brushTool === 'pencil' || brushTool === 'eraser') && (
            <svg
              width={scaledW}
              height={scaledH}
              className="pointer-events-none absolute inset-0 z-25"
            >
              <line
                x1={(lastCommittedPtRef.current.x + 0.5) * zoom}
                y1={(lastCommittedPtRef.current.y + 0.5) * zoom}
                x2={(cursorPx.x + 0.5) * zoom}
                y2={(cursorPx.y + 0.5) * zoom}
                stroke={brushTool === 'eraser' ? '#fb7185' : '#fbbf24'}
                strokeWidth={1.5}
                strokeDasharray="4 3"
              />
            </svg>
          )}

        {/* Pixel-Exact Brush / Eraser / Bucket / Eyedropper Hover Preview */}
        {brushPreviewRect && (
          <div
            style={{
              left: brushPreviewRect.x * zoom,
              top: brushPreviewRect.y * zoom,
              width: brushPreviewRect.w * zoom,
              height: brushPreviewRect.h * zoom,
              backgroundColor:
                brushTool === 'pencil'
                  ? `rgba(${prevR}, ${prevG}, ${prevB}, ${Math.max(0.25, (brushAlpha / 255) * 0.85)})`
                  : brushTool === 'eraser'
                    ? 'rgba(244, 63, 94, 0.24)'
                    : 'transparent',
              boxShadow:
                brushTool === 'eraser'
                  ? 'inset 0 0 0 1px rgba(251,113,133,0.95), 0 0 0 1px rgba(0,0,0,0.85)'
                  : brushTool === 'eyedropper'
                    ? 'inset 0 0 0 1px rgba(251,191,36,0.95), 0 0 0 1px rgba(0,0,0,0.85)'
                    : brushTool === 'bucket'
                      ? 'inset 0 0 0 1px rgba(34,211,238,0.95), 0 0 0 1px rgba(0,0,0,0.85)'
                      : 'inset 0 0 0 1px rgba(0,0,0,0.85), 0 0 0 1px rgba(255,255,255,0.95)',
            }}
            className="pointer-events-none absolute z-30"
          />
        )}

        {showSelectionHere &&
          selections.map((rect, idx) => (
            <div
              key={idx}
              style={{
                left: rect.x * zoom,
                top: rect.y * zoom,
                width: rect.w * zoom,
                height: rect.h * zoom,
                boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.75), 0 0 0 1px rgba(0,0,0,0.75)',
              }}
              className="pointer-events-none absolute z-30 border-2 border-dashed border-sky-400 bg-sky-400/12"
            >
              {/* Draggable top label (move box) + × button (remove box) */}
              <span
                onPointerDown={(e) => startSelectionHandleDrag(e, idx, 'move')}
                onMouseDown={(e) => e.stopPropagation()}
                title="拖动移动此选区，或拖动边框/四角微调大小"
                className="pointer-events-auto absolute -top-5 left-0 flex cursor-move items-center gap-1 whitespace-nowrap rounded bg-sky-600/95 px-1 py-0.5 font-mono text-[10px] font-medium text-white shadow select-none"
              >
                <span>
                  {selections.length > 1 ? `#${idx + 1} ` : ''}
                  {rect.w}×{rect.h}
                </span>
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelections((prev) => prev.filter((_, i) => i !== idx));
                  }}
                  title="移除此选区"
                  className="ml-0.5 cursor-pointer rounded hover:bg-sky-800/90"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>

              {/* 4 edge resize hit-strips */}
              <div
                onPointerDown={(e) => startSelectionHandleDrag(e, idx, 'n')}
                onMouseDown={(e) => e.stopPropagation()}
                className="pointer-events-auto absolute -top-1 right-1 left-1 h-2 cursor-ns-resize"
              />
              <div
                onPointerDown={(e) => startSelectionHandleDrag(e, idx, 's')}
                onMouseDown={(e) => e.stopPropagation()}
                className="pointer-events-auto absolute right-1 -bottom-1 left-1 h-2 cursor-ns-resize"
              />
              <div
                onPointerDown={(e) => startSelectionHandleDrag(e, idx, 'w')}
                onMouseDown={(e) => e.stopPropagation()}
                className="pointer-events-auto absolute top-1 bottom-1 -left-1 w-2 cursor-ew-resize"
              />
              <div
                onPointerDown={(e) => startSelectionHandleDrag(e, idx, 'e')}
                onMouseDown={(e) => e.stopPropagation()}
                className="pointer-events-auto absolute top-1 -right-1 bottom-1 w-2 cursor-ew-resize"
              />

              {/* 4 corner resize handles */}
              <div
                onPointerDown={(e) => startSelectionHandleDrag(e, idx, 'nw')}
                onMouseDown={(e) => e.stopPropagation()}
                className="pointer-events-auto absolute -top-1 -left-1 h-2 w-2 cursor-nwse-resize rounded-xs border border-slate-950 bg-sky-300 shadow"
              />
              <div
                onPointerDown={(e) => startSelectionHandleDrag(e, idx, 'ne')}
                onMouseDown={(e) => e.stopPropagation()}
                className="pointer-events-auto absolute -top-1 -right-1 h-2 w-2 cursor-nesw-resize rounded-xs border border-slate-950 bg-sky-300 shadow"
              />
              <div
                onPointerDown={(e) => startSelectionHandleDrag(e, idx, 'sw')}
                onMouseDown={(e) => e.stopPropagation()}
                className="pointer-events-auto absolute -bottom-1 -left-1 h-2 w-2 cursor-nesw-resize rounded-xs border border-slate-950 bg-sky-300 shadow"
              />
              <div
                onPointerDown={(e) => startSelectionHandleDrag(e, idx, 'se')}
                onMouseDown={(e) => e.stopPropagation()}
                className="pointer-events-auto absolute -right-1 -bottom-1 h-2 w-2 cursor-nwse-resize rounded-xs border border-slate-950 bg-sky-300 shadow"
              />
            </div>
          ))}

        {options?.isEditableCanvas && floatingPaste && (
          <div
            style={{
              left: floatingPaste.x * zoom,
              top: floatingPaste.y * zoom,
              width: floatingPaste.w * zoom,
              height: floatingPaste.h * zoom,
              boxShadow:
                'inset 0 0 0 1px rgba(0,0,0,0.9), 0 0 0 2px rgba(0,0,0,0.9), 0 0 14px rgba(251,191,36,0.75)',
            }}
            className="pointer-events-none absolute z-30 border-2 border-amber-300 bg-amber-300/10"
          >
            {/* 4 high-contrast corner handles so the floating copy/cut layer is unmistakable on any background */}
            <span className="absolute -top-1.5 -left-1.5 h-2.5 w-2.5 rounded-xs border border-slate-950 bg-amber-300 shadow" />
            <span className="absolute -top-1.5 -right-1.5 h-2.5 w-2.5 rounded-xs border border-slate-950 bg-amber-300 shadow" />
            <span className="absolute -bottom-1.5 -left-1.5 h-2.5 w-2.5 rounded-xs border border-slate-950 bg-amber-300 shadow" />
            <span className="absolute -right-1.5 -bottom-1.5 h-2.5 w-2.5 rounded-xs border border-slate-950 bg-amber-300 shadow" />
            <span className="absolute -top-6 left-0 whitespace-nowrap rounded border border-slate-950/70 bg-amber-400 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950 shadow-md">
              浮动图层 ({floatingPaste.x},{floatingPaste.y}) {floatingPaste.w}×{floatingPaste.h} · 拖动移动 / Enter落定
            </span>
          </div>
        )}

        {annotations.map((ann, idx) => (
          <div
            key={ann.id}
            style={{
              left: ann.x * zoom,
              top: ann.y * zoom,
              width: ann.w * zoom,
              height: ann.h * zoom,
            }}
            className="group absolute z-30 border-2 border-rose-500 bg-rose-500/15"
          >
            <span className="absolute -top-5 left-0 flex items-center gap-1 whitespace-nowrap rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white shadow">
              #{idx + 1} {ann.comment.slice(0, 14)}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onRemoveAnnotation(ann.id);
                }}
                className="ml-0.5 hover:text-amber-200"
              >
                <Trash2 className="h-2.5 w-2.5" />
              </button>
            </span>
          </div>
        ))}

        {dragStart && dragCurr && (() => {
          const dx = Math.min(dragStart.x, dragCurr.x);
          const dy = Math.min(dragStart.y, dragCurr.y);
          const dw = Math.abs(dragCurr.x - dragStart.x) + 1;
          const dh = Math.abs(dragCurr.y - dragStart.y) + 1;
          return (
            <div
              style={{
                left: dx * zoom,
                top: dy * zoom,
                width: dw * zoom,
                height: dh * zoom,
              }}
              className="pointer-events-none absolute z-30 border-2 border-dashed border-amber-400 bg-amber-400/15"
            >
              <span className="absolute -top-5 left-0 whitespace-nowrap rounded bg-amber-500 px-1 py-0.5 font-mono text-[10px] font-semibold text-slate-950 shadow">
                {dw}×{dh}
              </span>
            </div>
          );
        })()}

        {pendingBox && (
          <div
            style={{
              left: pendingBox.x * zoom,
              top: pendingBox.y * zoom,
              width: pendingBox.w * zoom,
              height: pendingBox.h * zoom,
            }}
            className="pointer-events-none absolute z-30 border-2 border-rose-400 bg-rose-500/15"
          />
        )}
      </div>
    );
  };

  const showNonInGameExposure =
    viewMode !== 'model_3d' && !(viewMode === 'uv_cards' && hasGeoScene && uvSubMode === 'ingame');

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-[#0e1017]">
      {/* Top View & Tool Bar */}
      <div className="border-b border-slate-800 bg-[#141722] px-2 py-1.5 text-xs lg:px-3 lg:py-2">
        {/* Mobile compact 1-row bar: tools + zoom + collapsible view settings toggle */}
        <div className="flex items-center justify-between gap-1.5 overflow-x-auto lg:hidden">
          {viewMode !== 'uv_cards' && (
            <div className="flex shrink-0 items-center gap-0.5 rounded-md bg-[#0d1017] p-0.5">
              <button
                onClick={() => setTool('pan')}
                className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] ${
                  tool === 'pan' ? 'bg-slate-700 font-medium text-white' : 'text-slate-400'
                }`}
              >
                <Hand className="h-3.5 w-3.5" /> 拖动
              </button>
              <button
                onClick={() => setTool('annotate')}
                className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] ${
                  tool === 'annotate' ? 'bg-rose-500/30 font-medium text-rose-200' : 'text-slate-400'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5" /> 批注
              </button>
              <button
                onClick={() => {
                  setTool('brush');
                  if (viewMode === 'diff_overlay') setViewMode('side_by_side');
                  setBrushSoloCanvas(true);
                  setMobileViewOpen(false);
                  fitCanvasToViewport();
                }}
                className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] ${
                  tool === 'brush' ? 'bg-emerald-500/30 font-medium text-emerald-200' : 'text-slate-400'
                }`}
              >
                <Paintbrush className="h-3.5 w-3.5" /> 画笔
              </button>
            </div>
          )}

          <div className="flex shrink-0 items-center gap-1">
            {viewMode !== 'uv_cards' && (
              <div className="flex items-center gap-0.5 rounded-md bg-[#0d1017] px-1 py-0.5">
                <button
                  onClick={() => zoomAroundPoint(zoom / 1.25)}
                  className="p-1 text-slate-400 active:text-white"
                  title="缩小"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="w-9 text-center font-mono text-[10px] text-slate-200">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  onClick={() => zoomAroundPoint(zoom * 1.25)}
                  className="p-1 text-slate-400 active:text-white"
                  title="放大"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => fitCanvasToViewport()}
                  className="p-1 text-slate-400 active:text-amber-300"
                  title="适配屏幕"
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
              </div>
            )}

            <button
              onClick={() => void handleExportCurrentImage()}
              disabled={exportingSingle}
              title="仅导出当前这张 PNG 贴图"
              className="flex shrink-0 items-center rounded-md border border-emerald-500/40 bg-emerald-500/15 p-1.5 text-emerald-200 active:bg-emerald-500/30 disabled:opacity-40"
            >
              {exportingSingle ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            </button>

            <button
              onClick={() => {
                setMobileViewOpen((v) => !v);
                setMobileBrushOptsOpen(false);
              }}
              className={`flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium ${
                mobileViewOpen || viewMode !== 'side_by_side'
                  ? 'border-amber-500/60 bg-amber-500/20 text-amber-200'
                  : 'border-slate-700 bg-[#0d1017] text-slate-300'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              视图
            </button>
          </div>
        </div>

        {/* Full bar on desktop; collapsible view/backdrop/exposure drawer on mobile */}
        <div
          className={`${
            mobileViewOpen ? 'mt-2 flex border-t border-slate-800/80 pt-2' : 'hidden'
          } flex-wrap items-center justify-between gap-2 lg:mt-0 lg:flex lg:border-t-0 lg:pt-0`}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex flex-wrap items-center gap-0.5 rounded-lg bg-[#0d1017] p-0.5">
              <button
                onClick={() => {
                  setViewMode('side_by_side');
                  setMobileViewOpen(false);
                }}
                className={`flex items-center gap-1 rounded-md px-2 py-1 transition sm:px-2.5 ${
                  viewMode === 'side_by_side' ? 'bg-amber-500 font-semibold text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" /> 并排对比
              </button>
              <button
                onClick={() => {
                  setViewMode('diff_overlay');
                  setMobileViewOpen(false);
                }}
                className={`flex items-center gap-1 rounded-md px-2 py-1 transition sm:px-2.5 ${
                  viewMode === 'diff_overlay' ? 'bg-amber-500 font-semibold text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Layers className="h-3.5 w-3.5" /> 差异高亮
              </button>
              <button
                onClick={() => {
                  setViewMode('uv_cards');
                  setMobileViewOpen(false);
                }}
                className={`flex items-center gap-1 rounded-md px-2 py-1 transition sm:px-2.5 ${
                  viewMode === 'uv_cards' ? 'bg-amber-500 font-semibold text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Monitor className="h-3.5 w-3.5" /> 游戏内 / UV ({effectiveSlices.length})
              </button>
              <button
                onClick={() => {
                  setViewMode('model_3d');
                  setMobileViewOpen(false);
                }}
                className={`flex items-center gap-1 rounded-md px-2 py-1 transition sm:px-2.5 ${
                  viewMode === 'model_3d' ? 'bg-amber-500 font-semibold text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Box className="h-3.5 w-3.5" /> 3D 模型
              </button>
            </div>

            {viewMode === 'side_by_side' && (locUrl || tool === 'brush') && (
              <div className="flex items-center gap-0.5 rounded-md border border-slate-700/90 bg-[#0d1017] p-0.5">
                <button
                  onPointerDown={(e) => {
                    e.preventDefault();
                    setPeekOverlap(true);
                  }}
                  onPointerUp={() => setPeekOverlap(false)}
                  onPointerLeave={() => setPeekOverlap(false)}
                  onPointerCancel={() => setPeekOverlap(false)}
                  title="按住瞬间叠图对比，松手恢复并排（键盘也可按住反引号 ` 键）"
                  className={`flex select-none items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                    peekOverlap
                      ? 'bg-cyan-500 font-semibold text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  <Layers2 className="h-3.5 w-3.5" />
                  按住叠图
                </button>
                <button
                  onClick={() => setOverlapAlign((v) => !v)}
                  title="锁定透写叠图模式：在画笔模式下可直接垫着半透明原图对正确图层绘制/对齐文字"
                  className={`flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                    overlapAlign
                      ? 'bg-cyan-500/25 text-cyan-200 ring-1 ring-cyan-400/60'
                      : 'text-slate-400 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  <Lock className="h-3 w-3" />
                  {overlapAlign ? '已锁定透写' : '透写'}
                </button>
                {(overlapAlign || peekOverlap) && (
                  <label className="ml-1 flex items-center gap-1 pr-1.5 text-[10px] text-cyan-300">
                    <span>{Math.round(overlapOpacity * 100)}%</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={overlapOpacity}
                      onChange={(e) => setOverlapOpacity(parseFloat(e.target.value))}
                      className="w-14 accent-cyan-400"
                    />
                  </label>
                )}
              </div>
            )}

            {viewMode !== 'uv_cards' && viewMode !== 'model_3d' && (() => {
              const texMax = Math.max(texture.width, texture.height);
              const fineStart = texMax > 1024 ? 6 : texMax > 512 ? 5 : 4;
              const autoStep =
                texMax <= 256 ? 8 : texMax <= 512 ? 16 : texMax <= 1024 ? 32 : texMax <= 1536 ? 64 : 128;
              return (
                <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-[#0d1017] p-0.5 text-[11px]">
                  <button
                    onClick={() => setShowPixelGrid((v) => !v)}
                    title={`单格像素网格（按当前尺寸 ${texture.width}×${texture.height} 自动判定：<${fineStart * 100}% 隐藏，${fineStart * 100}%~${(fineStart + 4) * 100}% 线性渐显，≥${(fineStart + 4) * 100}% 稳定 20%；快捷键 H）`}
                    className={`flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition ${
                      showPixelGrid
                        ? 'bg-amber-500/20 text-amber-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Grid2x2 className="h-3.5 w-3.5" />
                    1×1{showPixelGrid && zoom < fineStart ? ` (≥${fineStart * 100}%)` : ''}
                  </button>
                  <span className="h-3 w-px bg-slate-700/80" />
                  <select
                    value={tileGridStep}
                    onChange={(e) => setTileGridStep(Number(e.target.value) as 0 | -1 | 8 | 16 | 32 | 64 | 128)}
                    title="区块辅助网格（支持按画布尺寸自动匹配步长，且单格屏幕间距 <12px 自动隐藏防摩尔纹；快捷键 Shift+H）"
                    className={`cursor-pointer bg-transparent px-1 py-0.5 outline-none ${
                      tileGridStep !== 0 ? 'font-medium text-sky-300' : 'text-slate-400'
                    }`}
                  >
                    <option value={0} className="bg-[#141722] text-slate-300">
                      区块: 关
                    </option>
                    <option value={-1} className="bg-[#141722] text-sky-300">
                      区块: 自动 ({autoStep}×{autoStep})
                    </option>
                    <option value={8} className="bg-[#141722] text-sky-300">
                      区块: 8×8
                    </option>
                    <option value={16} className="bg-[#141722] text-sky-300">
                      区块: 16×16
                    </option>
                    <option value={32} className="bg-[#141722] text-sky-300">
                      区块: 32×32
                    </option>
                    <option value={64} className="bg-[#141722] text-sky-300">
                      区块: 64×64
                    </option>
                    <option value={128} className="bg-[#141722] text-sky-300">
                      区块: 128×128
                    </option>
                  </select>
                </div>
              );
            })()}

            <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-[#0d1017] px-2 py-1 text-[11px] text-slate-400">
              <ImageIcon className="h-3.5 w-3.5 text-amber-400" />
              <span>底色/底图:</span>
              <select
                value={backdropChoice}
                onChange={(e) => setBackdropChoice(e.target.value)}
                className="max-w-[140px] bg-transparent text-slate-200 outline-none"
              >
                <option value="auto" className="bg-[#141722]">
                  {texture.backdrop_texture_id ? '自动关联底图' : '透明棋盘格'}
                </option>
                <option value="none" className="bg-[#141722]">
                  透明棋盘格
                </option>
                <option value="color_dark" className="bg-[#141722]">
                  深紫图鉴底 (#331546)
                </option>
                <option value="color_parchment" className="bg-[#141722]">
                  羊皮纸底 (#E3CFA7)
                </option>
                {backdropCandidates.map((t) => (
                  <option key={t.id} value={t.id} className="bg-[#141722]">
                    {t.pack_rel_path.split('/').slice(-2).join('/')}
                  </option>
                ))}
              </select>
            </div>

            {showNonInGameExposure && (
              <div
                title={
                  autoExposureInfo.isLowAlpha
                    ? `检测到低透明度贴图（中位 α=${autoExposureInfo.medianAlpha}），仅调整预览曝光，画笔与保存始终写入真实透明度`
                    : '非游戏内预览曝光补偿（不影响原图与保存的真实像素/透明度）'
                }
                className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] ${
                  Math.abs(effectiveExposure - 1) >= 0.01
                    ? 'border-amber-500/50 bg-amber-950/30 text-amber-200'
                    : 'border-slate-800 bg-[#0d1017] text-slate-400'
                }`}
              >
                <Sun className="h-3.5 w-3.5 text-amber-400" />
                <span>曝光:</span>
                <button
                  onClick={() => setExposureMode('auto')}
                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                    exposureMode === 'auto'
                      ? 'bg-amber-500 font-semibold text-slate-950'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  自动{autoExposureInfo.isLowAlpha ? ` ${autoExposureInfo.autoGain.toFixed(1)}×` : ''}
                </button>
                <button
                  onClick={() => {
                    setExposureMode('manual');
                    setManualExposure(1);
                  }}
                  title="恢复原始透明度与亮度 (1.0×)，同步查看画笔真实透明度效果"
                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                    Math.abs(effectiveExposure - 1) < 0.01 && exposureMode === 'manual'
                      ? 'bg-emerald-500 font-semibold text-slate-950'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  原透明度
                </button>
                <input
                  type="range"
                  min={0.5}
                  max={8}
                  step={0.1}
                  value={effectiveExposure}
                  onChange={(e) => {
                    setExposureMode('manual');
                    setManualExposure(parseFloat(e.target.value));
                  }}
                  className="w-16 accent-amber-400"
                />
                <span className="w-8 text-right font-mono text-[10px] text-amber-300">
                  {effectiveExposure.toFixed(1)}×
                </span>
              </div>
            )}
          </div>

          {/* Right tools (desktop; mobile uses compact bar above) */}
          <div className="hidden flex-wrap items-center gap-1.5 lg:flex">
            {viewMode === 'diff_overlay' && (
              <label className="flex items-center gap-1 text-[11px] text-slate-400">
                差异
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.1}
                  value={diffOpacity}
                  onChange={(e) => setDiffOpacity(parseFloat(e.target.value))}
                  className="w-16 accent-amber-500"
                />
              </label>
            )}

            {viewMode !== 'uv_cards' && (
              <>
                <div className="flex items-center gap-0.5 rounded-md bg-[#0d1017] p-0.5">
                  <button
                    onClick={() => setTool('pan')}
                    title="拖动平移画布（滚轮以鼠标为中心缩放）"
                    className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] ${
                      tool === 'pan' ? 'bg-slate-700 font-medium text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Hand className="h-3.5 w-3.5" /> 拖动
                  </button>
                  <button
                    onClick={() => setTool('annotate')}
                    title="点击或拉框添加批注发给 AI 返修"
                    className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] ${
                      tool === 'annotate' ? 'bg-rose-500/30 font-medium text-rose-200' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Crosshair className="h-3.5 w-3.5" /> 批注
                  </button>
                  {tool === 'annotate' && (
                    <>
                      <button
                        onClick={() => handleAutoScanText('annotations')}
                        disabled={scanningText}
                        title="自动扫描全图所有文字并生成编号批注框（已配置 AI 时使用视觉识别+像素贴边，否则本地像素扫描）"
                        className="flex items-center gap-1 rounded bg-rose-500/20 px-2 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/35 disabled:opacity-50"
                      >
                        {scanningText ? <Loader2 className="h-3 w-3 animate-spin" /> : <ScanText className="h-3 w-3" />}
                        自动框选文本
                      </button>
                      {scanStatusMsg && (
                        <span className="max-w-[200px] truncate px-1 text-[10px] text-rose-300" title={scanStatusMsg}>
                          {scanStatusMsg}
                        </span>
                      )}
                    </>
                  )}
                  <button
                    onClick={() => {
                      setTool('brush');
                      if (viewMode === 'diff_overlay') setViewMode('side_by_side');
                    }}
                    title="像素画笔模式：画笔、油漆桶、选区剪切复制、透明度微调"
                    className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] ${
                      tool === 'brush' ? 'bg-emerald-500/30 font-medium text-emerald-200' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Paintbrush className="h-3.5 w-3.5" /> 画笔
                  </button>
                </div>

                <div className="flex items-center gap-0.5 rounded-md bg-[#0d1017] px-1 py-0.5">
                  <button
                    onClick={() => zoomAroundPoint(zoom / 1.25)}
                    className="p-1 text-slate-400 hover:text-white"
                    title="缩小"
                  >
                    <ZoomOut className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-11 text-center font-mono text-[11px] text-slate-200">
                    {Math.round(zoom * 100)}%
                  </span>
                  <button
                    onClick={() => zoomAroundPoint(zoom * 1.25)}
                    className="p-1 text-slate-400 hover:text-white"
                    title="放大"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => fitCanvasToViewport()}
                    className="p-1 text-slate-400 hover:text-amber-300"
                    title="适配缩放与位置"
                  >
                    <RotateCcw className="h-3 w-3" />
                  </button>
                </div>

                <button
                  onClick={() => void handleExportCurrentImage()}
                  disabled={exportingSingle}
                  title="仅导出当前正在编辑/查看的这张 PNG 贴图（包含未保存的画笔修改）"
                  className="flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
                >
                  {exportingSingle ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  导出此图
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Pixel Brush Sub-Toolbar */}
      {tool === 'brush' && viewMode !== 'uv_cards' && (
        <div className="border-b border-emerald-500/30 bg-emerald-950/25 px-2 py-1.5 text-xs lg:px-4">
          {/* Primary row: sub-tools + mobile params toggle + undo/redo/save */}
          <div className="flex items-center justify-between gap-1.5 overflow-x-auto lg:flex-wrap lg:overflow-visible">
            <div className="flex shrink-0 items-center gap-1 lg:flex-wrap lg:gap-2">
              <div className="flex shrink-0 items-center gap-0.5 rounded bg-[#0d1017] p-0.5 sm:gap-1">
                <button
                  onClick={() => selectSubTool('pencil')}
                  className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[11px] ${
                    brushTool === 'pencil' ? 'bg-emerald-500 font-semibold text-slate-950' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Paintbrush className="h-3 w-3" /> 画笔
                </button>
                <button
                  onClick={() => selectSubTool('bucket')}
                  title="油漆桶：按当前颜色与透明度填充连续同色区域"
                  className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[11px] ${
                    brushTool === 'bucket' ? 'bg-cyan-500 font-semibold text-slate-950' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <PaintBucket className="h-3 w-3" /> <span className="hidden sm:inline">油漆</span>桶
                </button>
                <button
                  onClick={() => selectSubTool('eraser')}
                  className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[11px] ${
                    brushTool === 'eraser' ? 'bg-rose-500 font-semibold text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Eraser className="h-3 w-3" /> 橡皮
                </button>
                <button
                  onClick={() => selectSubTool('eyedropper')}
                  title="点击原图或画布任意像素吸取真实颜色与透明度"
                  className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[11px] ${
                    brushTool === 'eyedropper' ? 'bg-amber-500 font-semibold text-slate-950' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Pipette className="h-3 w-3" /> 吸管
                </button>
                <button
                  onClick={() => selectSubTool('select')}
                  title="框选区域（支持在右侧画布剪切/复制，或在左侧原图框选复制）"
                  className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[11px] ${
                    brushTool === 'select' ? 'bg-sky-500 font-semibold text-slate-950' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <SquareDashed className="h-3 w-3" /> 选区
                </button>
                <button
                  onClick={() => selectSubTool('text')}
                  title="1-bit 像素文字工具：用本地像素字体添加清晰中文，可拖动与微调位置"
                  className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[11px] ${
                    brushTool === 'text' ? 'bg-violet-500 font-semibold text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Type className="h-3 w-3" /> 文字
                </button>
              </div>

              {/* Multi-select toggle + Auto-Scan Text (both desktop & mobile when select tool is active) */}
              {brushTool === 'select' && (
                <>
                  <button
                    onClick={() => setMultiSelectMode((v) => !v)}
                    title="开启后可连续框选多个区域（也可以按住 Shift 框选）；支持一次性智能擦除/复制/剪切多个区域"
                    className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-[11px] font-medium transition ${
                      multiSelectMode
                        ? 'border-sky-400 bg-sky-500/25 text-sky-200'
                        : 'border-slate-700 bg-[#0d1017] text-slate-300 hover:text-white'
                    }`}
                  >
                    +多选{selections.length > 1 ? ` (${selections.length})` : ''}
                  </button>
                  <div className="flex shrink-0 items-center overflow-hidden rounded border border-cyan-500/40 bg-[#0d1017]">
                    <button
                      onClick={() => handleAutoScanText('selections')}
                      disabled={scanningText}
                      title="自动扫描并框选当前贴图中的所有文本区域（框选后可一键智能擦除或点各框 × 单独剔除）"
                      className="flex items-center gap-1 whitespace-nowrap bg-cyan-500/20 px-2 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-50"
                    >
                      {scanningText ? <Loader2 className="h-3 w-3 animate-spin" /> : <ScanText className="h-3 w-3" />}
                      自动框选文本
                    </button>
                    <button
                      onClick={() => setScanMode((m) => (m === 'ai' ? 'local' : 'ai'))}
                      title={
                        scanMode === 'ai'
                          ? '当前：AI 视觉 + 像素贴边（使用右侧当前选中的模型）。点击切换纯本地像素快扫'
                          : '当前：纯本地像素快扫（免 Token、毫秒级）。点击切回 AI 视觉 + 像素贴边'
                      }
                      className="border-l border-cyan-500/30 px-1.5 py-1 text-[10px] text-cyan-300 hover:bg-cyan-500/20"
                    >
                      {scanMode === 'ai' ? 'AI' : '本地'}
                    </button>
                  </div>
                  <button
                    onClick={handleSmartEraseSelection}
                    className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded bg-amber-500/25 px-2 py-1 text-[11px] font-medium text-amber-200 lg:hidden"
                  >
                    <Sparkles className="h-3 w-3" /> 擦除
                  </button>
                </>
              )}

              {/* Mobile color-dot + params toggle */}
              <button
                onClick={() => {
                  setMobileBrushOptsOpen((v) => !v);
                  setMobileViewOpen(false);
                }}
                className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-[11px] font-medium lg:hidden ${
                  mobileBrushOptsOpen
                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                    : 'border-slate-700 bg-[#0d1017] text-slate-200'
                }`}
              >
                <span
                  className="h-3 w-3 rounded-xs border border-white/60"
                  style={{ backgroundColor: brushColor }}
                />
                {brushSize}px
              </button>
            </div>

            <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
              {brushHint && <span className="hidden text-[11px] text-amber-300 lg:inline">{brushHint}</span>}
              <button
                onClick={handleUndo}
                disabled={historyMeta.undo === 0 && !floatingPaste}
                title="撤销 (Ctrl+Z)"
                className="rounded bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 disabled:opacity-30"
              >
                <Undo2 className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={handleRedo}
                disabled={historyMeta.redo === 0}
                title="重做 (Ctrl+Y)"
                className="rounded bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 disabled:opacity-30"
              >
                <Redo2 className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={handleSaveBrush}
                disabled={!brushDirty || savingBrush}
                className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-40 lg:px-3"
              >
                {savingBrush ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                <span className="lg:hidden">保存</span>
                <span className="hidden lg:inline">保存微调为新版本</span>
              </button>
            </div>
          </div>

          {/* Secondary brush options: always visible on desktop, collapsible drawer on mobile */}
          <div
            className={`${
              mobileBrushOptsOpen ? 'mt-2 flex border-t border-emerald-500/20 pt-2' : 'hidden'
            } flex-wrap items-center gap-2 lg:mt-1.5 lg:flex lg:border-t-0 lg:pt-0`}
          >
            {/* Cut / Copy / Paste / Smart Erase actions */}
            <div className="flex flex-wrap items-center gap-1 rounded bg-[#0d1017] p-0.5">
              <button
                onClick={handleCutSelection}
                title="剪切选区 (Ctrl+X)"
                className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                <Scissors className="h-3 w-3" /> 剪切
              </button>
              <button
                onClick={handleCopySelection}
                title="复制选区 (Ctrl+C)"
                className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                <Copy className="h-3 w-3" /> 复制
              </button>
              <button
                onClick={handlePasteClipboard}
                disabled={!hasClipboard}
                title="粘贴剪贴板内容 (Ctrl+V)"
                className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-35"
              >
                <ClipboardPaste className="h-3 w-3" /> 粘贴
              </button>
              <button
                onClick={handleSmartEraseSelection}
                title="智能擦除选区：自动识别透明底/纯色/羊皮纸纹理，无缝擦除英文并补齐底纹（无需调用 AI）"
                className="flex items-center gap-1 rounded bg-amber-500/20 px-2 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/35"
              >
                <Sparkles className="h-3 w-3" /> 智能擦除
              </button>
              {floatingPaste && (
                <>
                  <button
                    onClick={commitFloatingPaste}
                    title="落定粘贴 (Enter)"
                    className="flex items-center gap-0.5 rounded bg-amber-500 px-2 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    <Check className="h-3 w-3" /> 落定
                  </button>
                  <button
                    onClick={() => {
                      setFloatingPaste(null);
                      syncDisplayCanvas(null);
                    }}
                    title="取消粘贴 (Esc)"
                    className="flex items-center gap-0.5 rounded bg-slate-700 px-1.5 py-1 text-[11px] text-slate-200 hover:bg-slate-600"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <input
                type="color"
                value={brushColor}
                onChange={(e) => {
                  setBrushColor(e.target.value.toUpperCase());
                  if (brushTool === 'eraser') selectSubTool('pencil');
                }}
                className="h-6 w-7 cursor-pointer rounded border border-slate-600 bg-transparent"
              />
              <span className="font-mono text-[11px] text-slate-300">{brushColor}</span>
              <div className="flex items-center gap-1 pl-1">
                {MCBE_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    onClick={() => {
                      setBrushColor(hex);
                      if (brushTool === 'eraser') selectSubTool('pencil');
                    }}
                    style={{ backgroundColor: hex }}
                    title={hex}
                    className={`h-4 w-4 rounded-xs border ${
                      brushColor === hex ? 'scale-110 border-white ring-1 ring-amber-400' : 'border-slate-600'
                    }`}
                  />
                ))}
              </div>
            </div>

            {/* Brush Alpha (0-255) */}
            <div
              title="画笔/油漆桶写入的真实透明度 (α: 1–255)；在自动曝光提亮预览时仍按此真实透明度写入"
              className="flex items-center gap-1.5 rounded bg-[#0d1017] px-2 py-0.5 text-[11px] text-slate-300"
            >
              <span className="text-slate-400">透明度:</span>
              <input
                type="range"
                min={1}
                max={255}
                step={1}
                value={brushAlpha}
                onChange={(e) => setBrushAlpha(parseInt(e.target.value, 10))}
                className="w-16 accent-emerald-400"
              />
              <button
                onClick={() => setBrushAlpha(255)}
                title="点击重置为不透明 (255)"
                className="font-mono text-[11px] text-emerald-300 hover:underline"
              >
                α{brushAlpha} ({Math.round((brushAlpha / 255) * 100)}%)
              </button>
            </div>

            <div className="flex items-center gap-1 text-[11px] text-slate-400">
              <span>粗细:</span>
              {[1, 2, 3, 4].map((sz) => (
                <button
                  key={sz}
                  onClick={() => setBrushSize(sz)}
                  className={`rounded px-1.5 py-0.5 font-mono ${
                    brushSize === sz ? 'bg-slate-700 font-bold text-amber-300' : 'bg-[#0d1017] text-slate-400'
                  }`}
                >
                  {sz}px
                </button>
              ))}
            </div>

            <button
              onClick={() => setBrushSoloCanvas((v) => !v)}
              className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-slate-700"
            >
              {brushSoloCanvas ? '显示左侧原图参照' : '仅看画布'}
            </button>
          </div>
        </div>
      )}

      {/* 1-Bit Pixel Text Tool Bar */}
      {tool === 'brush' && brushTool === 'text' && viewMode !== 'uv_cards' && (
        <div className="border-b border-violet-500/35 bg-violet-950/25 px-2 py-1.5 text-xs lg:px-4">
          <div className="flex flex-wrap items-center gap-1.5 lg:gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <Type className="h-3.5 w-3.5 shrink-0 text-violet-300" />
              <textarea
                ref={textInputRef}
                rows={1}
                value={textDraft}
                onChange={(e) => setTextDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void placeTextOnCanvas();
                  }
                }}
                placeholder="输入中文，点「放到画布」或直接点画布位置"
                className="min-w-0 flex-1 resize-none rounded border border-violet-500/40 bg-[#0d1017] px-2 py-1 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-violet-400"
              />
            </div>

            <button
              onClick={() => setMobileTextOptsOpen((v) => !v)}
              className={`shrink-0 rounded border px-2 py-1 text-[11px] lg:hidden ${
                mobileTextOptsOpen
                  ? 'border-violet-400 bg-violet-500/20 text-violet-200'
                  : 'border-slate-700 bg-[#0d1017] text-slate-300'
              }`}
            >
              {textSize}px ▾
            </button>

            <div
              className={`${
                mobileTextOptsOpen ? 'flex w-full pt-1' : 'hidden'
              } flex-wrap items-center gap-1.5 lg:flex lg:w-auto lg:gap-2 lg:pt-0`}
            >
              <select
                value={textFont}
                onChange={(e) => setTextFont(e.target.value)}
                title="选择本地安装的 1-bit 像素字体"
                className="max-w-[160px] rounded border border-slate-700 bg-[#0d1017] px-2 py-1 text-[11px] text-slate-200 outline-none"
              >
                <option value="">自动匹配字体</option>
                {installedFonts.map((fn) => (
                  <option key={fn} value={fn}>
                    {fn}
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-1 text-[11px] text-slate-300">
                <span className="text-slate-400">字号:</span>
                <select
                  value={textSize}
                  onChange={(e) => {
                    const sz = parseInt(e.target.value, 10) || 10;
                    setTextSize(sz);
                    setTextLineHeight(sz + 1);
                  }}
                  className="rounded border border-slate-700 bg-[#0d1017] px-1.5 py-0.5 font-mono text-[11px] text-amber-300 outline-none"
                >
                  {[8, 10, 12, 14, 16, 20, 24, 32].map((sz) => (
                    <option key={sz} value={sz}>
                      {sz}px
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-1 text-[11px] text-slate-300">
                <span className="text-slate-400">行距:</span>
                <input
                  type="number"
                  min={6}
                  max={64}
                  value={textLineHeight}
                  onChange={(e) => setTextLineHeight(Math.max(6, parseInt(e.target.value, 10) || textSize + 1))}
                  className="w-12 rounded border border-slate-700 bg-[#0d1017] px-1.5 py-0.5 font-mono text-[11px] text-slate-200 outline-none"
                />
              </div>

              <div className="flex items-center gap-0.5 rounded bg-[#0d1017] p-0.5 text-[10px]">
                {(['left', 'center', 'right'] as const).map((al) => (
                  <button
                    key={al}
                    onClick={() => setTextAlign(al)}
                    className={`rounded px-1.5 py-0.5 ${
                      textAlign === al ? 'bg-violet-500 font-semibold text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {al === 'left' ? '左' : al === 'center' ? '中' : '右'}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5 rounded bg-[#0d1017] px-2 py-0.5 text-[11px] text-slate-300">
                <label className="flex cursor-pointer items-center gap-1">
                  <input
                    type="checkbox"
                    checked={textShadow}
                    onChange={(e) => setTextShadow(e.target.checked)}
                    className="accent-violet-400"
                  />
                  阴影
                </label>
                {textShadow && (
                  <>
                    <input
                      type="color"
                      value={textShadowColor}
                      onChange={(e) => setTextShadowColor(e.target.value.toUpperCase())}
                      className="h-4 w-5 cursor-pointer rounded border border-slate-600 bg-transparent"
                    />
                    <button
                      onClick={() => setTextShadowDir((d) => (d === 'bl' ? 'br' : 'bl'))}
                      title="切换阴影偏移方向：左下 (-1,+1) / 右下 (+1,+1)"
                      className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-200 hover:bg-slate-700"
                    >
                      {textShadowDir === 'bl' ? '左下' : '右下'}
                    </button>
                  </>
                )}
              </div>
            </div>

            <button
              onClick={() => void placeTextOnCanvas()}
              disabled={renderingText || !textDraft.trim()}
              className="flex shrink-0 items-center gap-1 rounded-md bg-violet-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-violet-400 disabled:opacity-40"
            >
              {renderingText ? <Loader2 className="h-3 w-3 animate-spin" /> : <Type className="h-3 w-3" />}
              {floatingPaste ? '更新' : '放到画布'}
            </button>
          </div>
        </div>
      )}

      {/* Pending annotation comment bar */}
      {pendingBox && (
        <div className="flex items-center gap-2 border-b border-rose-500/40 bg-rose-950/30 px-4 py-2 text-xs">
          <span className="shrink-0 font-mono text-rose-300">
            新批注 ({pendingBox.x}, {pendingBox.y}, {pendingBox.w}×{pendingBox.h})
          </span>
          <input
            autoFocus
            value={pendingComment}
            onChange={(e) => setPendingComment(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') confirmPendingAnnotation();
              if (e.key === 'Escape') setPendingBox(null);
            }}
            placeholder="输入修改意见，例如：此处上移 3px / 保留这里的小图标 / 改为亮黄色"
            className="flex-1 rounded border border-rose-500/50 bg-[#0d1017] px-2.5 py-1 text-xs text-slate-100 outline-none"
          />
          <button
            onClick={confirmPendingAnnotation}
            disabled={!pendingComment.trim()}
            className="rounded bg-rose-500 px-3 py-1 font-semibold text-white hover:bg-rose-400 disabled:opacity-40"
          >
            添加批注
          </button>
          <button
            onClick={() => setPendingBox(null)}
            className="rounded bg-slate-800 px-2.5 py-1 text-slate-300 hover:bg-slate-700"
          >
            取消
          </button>
        </div>
      )}

      {/* Main viewport */}
      {viewMode === 'model_3d' ? (
        <div className="flex-1 space-y-3 overflow-auto p-5">
          {model3dLoading ? (
            <div className="flex items-center justify-center py-24 text-xs text-slate-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-amber-400" />
              正在解析 3D Bedrock 骨骼模型 (.geo.json)...
            </div>
          ) : !model3d ? (
            <div className="rounded-lg border border-dashed border-slate-700 p-8 text-center text-xs text-slate-400">
              该贴图未关联到 <code className="text-amber-300">entity/*.json</code> 或{' '}
              <code className="text-amber-300">attachables/*.json</code> 的 3D 骨骼模型（适合悬浮生物书、生物实体、3D 道具贴图）。
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#151822] px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-amber-300">3D 实体骨骼预览</span>
                  <span className="font-mono text-[11px] text-slate-400">{model3d.entity_id}</span>
                </div>
                <div className="flex items-center gap-1 rounded bg-[#0d1017] p-0.5 text-[11px]">
                  <button
                    onClick={() => setModel3dUseLoc(false)}
                    className={`rounded px-2.5 py-0.5 ${!model3dUseLoc ? 'bg-slate-700 font-medium text-white' : 'text-slate-400'}`}
                  >
                    原图贴图
                  </button>
                  <button
                    onClick={() => setModel3dUseLoc(true)}
                    disabled={!locUrl}
                    className={`rounded px-2.5 py-0.5 ${
                      model3dUseLoc && locUrl ? 'bg-emerald-500 font-semibold text-slate-950' : 'text-slate-400 disabled:opacity-40'
                    }`}
                  >
                    汉化贴图
                  </button>
                </div>
              </div>
              <BedrockModel3D
                geometry={model3d.geometry}
                textureUrl={model3dUseLoc && locUrl ? locUrl : origUrl}
                height={520}
              />
            </>
          )}
        </div>
      ) : viewMode === 'uv_cards' ? (
        <div className="flex-1 space-y-4 overflow-auto p-5">
          {effectiveSlices.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-700 p-8 text-center text-xs text-slate-400">
              未从 <code className="text-amber-300">ui/*.json</code> 或 <code className="text-amber-300">models/**/*.geo.json</code> 解析到该贴图的 UV 切片。
              请在左侧「UV 切片」标签页中配置手动网格参数（例如 64px 切片高度、双栏宽度）。
            </div>
          ) : (
            <>
              {hasGeoScene && (
                <div className="flex items-center gap-1 text-xs">
                  <button
                    onClick={() => setUvSubMode('ingame')}
                    className={`flex items-center gap-1 rounded-md px-3 py-1.5 font-medium ${
                      uvSubMode === 'ingame'
                        ? 'bg-amber-500 text-slate-950'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    <Monitor className="h-3.5 w-3.5" /> 游戏内真实布局合成
                  </button>
                  <button
                    onClick={() => setUvSubMode('cards')}
                    className={`flex items-center gap-1 rounded-md px-3 py-1.5 font-medium ${
                      uvSubMode === 'cards'
                        ? 'bg-amber-500 text-slate-950'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    <Grid2x2 className="h-3.5 w-3.5" /> 单条 UV 切片卡片 ({effectiveSlices.length})
                  </button>
                </div>
              )}

              {hasGeoScene && uvSubMode === 'ingame' ? (
                <InGameGeoStage
                  texturePath={texture.pack_rel_path}
                  origImg={origImgEl}
                  locImg={locImgEl}
                  backdropImg={backdropImgEl}
                  backdropSlices={backdropTexObj?.uv_slices || []}
                  slices={effectiveSlices}
                />
              ) : (
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {effectiveSlices.map((s, idx) => (
                    <UvSliceCard
                      key={idx}
                      origImg={origImgEl}
                      locImg={locImgEl}
                      backdropImg={backdropImgEl}
                      backdropColor={resolvedBackdrop.color}
                      slice={s}
                      index={idx}
                      exposureGain={effectiveExposure}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <div
          ref={viewportRef}
          onMouseDown={handleViewportMouseDown}
          onMouseMove={handleViewportMouseMove}
          onMouseUp={handleViewportMouseUp}
          onMouseLeave={handleViewportMouseUp}
          onTouchStart={handleViewportTouchStart}
          onTouchMove={handleViewportTouchMove}
          onTouchEnd={handleViewportTouchEnd}
          onTouchCancel={handleViewportTouchEnd}
          style={{ touchAction: 'none' }}
          className={`relative flex-1 overflow-hidden ${
            isPanning ? 'cursor-grabbing' : panModDown || tool === 'pan' ? 'cursor-grab' : ''
          }`}
        >
          <div
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px)`,
              transformOrigin: 'top left',
            }}
            className="inline-block"
          >
            {viewMode === 'side_by_side' && (overlapAlign || peekOverlap) && (locUrl || tool === 'brush') ? (
              <div>
                <div className="mb-1.5 text-xs font-medium text-cyan-300">
                  {tool === 'brush'
                    ? `透写叠图编辑模式：底层为可绘制画布（直接涂画/放字），顶层半透明原图参照 (${Math.round(overlapOpacity * 100)}%)${brushDirty ? ' · 有未保存修改' : ''}`
                    : `重叠对齐模式：底层为原图，顶层为汉化结果（透明度 ${Math.round(overlapOpacity * 100)}%）`}
                </div>
                {tool === 'brush'
                  ? renderInteractiveSurface(locUrl || origUrl, 'loc', {
                      isEditableCanvas: true,
                      overlapOrigOverlay: true,
                    })
                  : renderInteractiveSurface(origUrl, 'orig', { overlapTopSrc: locUrl || undefined })}
              </div>
            ) : viewMode === 'side_by_side' ? (
              <div className="flex items-start gap-6">
                {!(tool === 'brush' && brushSoloCanvas) && (
                  <div>
                    <div className="mb-1.5 text-xs font-medium text-slate-400">
                      原图 ({texture.width}×{texture.height})
                      {tool === 'brush'
                        ? brushTool === 'eyedropper'
                          ? ' · 点击吸取真实颜色与透明度'
                          : brushTool === 'select'
                            ? ' · 可框选复制区域'
                            : ' · 只读参照'
                        : ''}
                    </div>
                    {renderInteractiveSurface(origUrl, 'orig')}
                  </div>
                )}
                <div>
                  <div className="mb-1.5 text-xs font-medium text-emerald-400">
                    {tool === 'brush'
                      ? `可绘制画布（直接左键涂画）${brushDirty ? ' · 有未保存修改' : ''}`
                      : `汉化结果 ${activeVersion ? `(v${activeVersion.version_num})` : '（尚未生成）'}`}
                  </div>
                  {tool === 'brush' ? (
                    renderInteractiveSurface(locUrl || origUrl, 'loc', { isEditableCanvas: true })
                  ) : locUrl ? (
                    renderInteractiveSurface(locUrl, 'loc')
                  ) : (
                    <div
                      style={{ width: Math.round(texture.width * zoom), height: Math.round(texture.height * zoom) }}
                      className="checker-bg flex items-center justify-center rounded border border-dashed border-slate-700 text-xs text-slate-500"
                    >
                      点击右侧「AI 生成汉化脚本并渲染」开始，或切换到「画笔」直接手动微调
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div>
                <div className="mb-2 text-xs text-slate-400">
                  叠层差异高亮：品红色像素代表与原图发生变化的区域，可快速检查图标列与边框是否被误擦除
                </div>
                {renderInteractiveSurface(locUrl || origUrl, 'loc', { overlayDiff: true })}
              </div>
            )}
          </div>

          {/* Mobile floating hint toast (doesn't push canvas down) */}
          {tool === 'brush' && brushHint && (
            <div className="pointer-events-none absolute top-2 left-1/2 z-40 max-w-[92%] -translate-x-1/2 truncate rounded-full border border-amber-500/40 bg-[#141722]/95 px-3 py-1 text-[11px] text-amber-200 shadow-lg lg:hidden">
              {brushHint}
            </div>
          )}

          {/* Floating 1px nudge + commit bar for floating paste/text (great for mobile without arrow keys) */}
          {tool === 'brush' && floatingPaste && (
            <div
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              className="absolute bottom-2 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1 rounded-full border border-amber-500/50 bg-[#141722]/95 px-2.5 py-1.5 text-xs shadow-2xl backdrop-blur-xs"
            >
              <button
                onClick={() => setFloatingPaste((p) => (p ? { ...p, x: p.x - 1 } : null))}
                className="rounded-full bg-slate-800 p-1.5 text-slate-200 active:bg-slate-600"
                title="左移 1px"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setFloatingPaste((p) => (p ? { ...p, y: p.y - 1 } : null))}
                className="rounded-full bg-slate-800 p-1.5 text-slate-200 active:bg-slate-600"
                title="上移 1px"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setFloatingPaste((p) => (p ? { ...p, y: p.y + 1 } : null))}
                className="rounded-full bg-slate-800 p-1.5 text-slate-200 active:bg-slate-600"
                title="下移 1px"
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setFloatingPaste((p) => (p ? { ...p, x: p.x + 1 } : null))}
                className="rounded-full bg-slate-800 p-1.5 text-slate-200 active:bg-slate-600"
                title="右移 1px"
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <div className="mx-0.5 h-4 w-px bg-slate-700" />
              <button
                onClick={commitFloatingPaste}
                className="flex items-center gap-1 whitespace-nowrap rounded-full bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 active:bg-amber-400"
              >
                <Check className="h-3.5 w-3.5" /> 落定
              </button>
              <button
                onClick={() => {
                  setFloatingPaste(null);
                  syncDisplayCanvas(null);
                }}
                className="rounded-full bg-slate-700 p-1.5 text-slate-200 active:bg-slate-600"
                title="取消"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Bottom status strip (desktop only; hidden on mobile to maximize canvas height) */}
      <div className="hidden items-center justify-between border-t border-slate-800 bg-[#12151f] px-4 py-1.5 font-mono text-[11px] text-slate-400 lg:flex">
        <span className="truncate">{texture.pack_rel_path}</span>
        <div className="flex items-center gap-4">
          <span className="text-slate-500">
            {tool === 'brush'
              ? 'B画笔 E橡皮 G桶 I吸管 M选区 T文字 · [/]粗细 · 右键/Alt吸色 · Shift连线 · H网格'
              : '滚轮以鼠标为中心缩放 · Ctrl+左键 / 空格 / 中键拖动 · H网格'}
          </span>
          <span>尺寸: {texture.width}×{texture.height}</span>
          <span>坐标: {cursorPx ? `(${cursorPx.x}, ${cursorPx.y})` : '—'}</span>
        </div>
      </div>
    </main>
  );
}
