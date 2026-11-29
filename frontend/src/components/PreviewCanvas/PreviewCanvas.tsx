import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Columns2,
  Crosshair,
  Eraser,
  Grid2x2,
  Hand,
  Image as ImageIcon,
  Layers,
  Layers2,
  Loader2,
  Paintbrush,
  Pipette,
  Redo2,
  RotateCcw,
  Save,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { AnnotationBox, api, TextureItem, TextureVersion, UvSlice } from '../../api/client';

type ViewMode = 'side_by_side' | 'diff_overlay' | 'uv_cards';
type CanvasTool = 'pan' | 'annotate' | 'brush';
type BrushSubTool = 'pencil' | 'eraser' | 'eyedropper';

interface Props {
  projectId: string;
  texture: TextureItem | null;
  allTextures: TextureItem[];
  activeVersion: TextureVersion | null;
  annotations: AnnotationBox[];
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

function UvSliceCard({
  origImg,
  locImg,
  backdropImg,
  backdropColor,
  slice,
  index,
}: {
  origImg: HTMLImageElement | null;
  locImg: HTMLImageElement | null;
  backdropImg: HTMLImageElement | null;
  backdropColor: string | null;
  slice: UvSlice;
  index: number;
}) {
  const origCanvasRef = useRef<HTMLCanvasElement>(null);
  const locCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const drawSlice = (canvas: HTMLCanvasElement | null, img: HTMLImageElement | null) => {
      if (!canvas || !img) return;
      canvas.width = Math.max(1, slice.w);
      canvas.height = Math.max(1, slice.h);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // Draw optional backdrop under transparent text slice (matches in-game layered guidebook)
      if (backdropColor) {
        ctx.fillStyle = backdropColor;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      } else if (backdropImg) {
        ctx.drawImage(backdropImg, 0, 0, backdropImg.width, backdropImg.height, 0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(img, slice.x, slice.y, slice.w, slice.h, 0, 0, slice.w, slice.h);
    };
    drawSlice(origCanvasRef.current, origImg);
    drawSlice(locCanvasRef.current, locImg);
  }, [origImg, locImg, backdropImg, backdropColor, slice]);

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
  onAddAnnotation,
  onRemoveAnnotation,
  onSavePixelEdit,
}: Props) {
  const [viewMode, setViewMode] = useState<ViewMode>('side_by_side');
  const [tool, setTool] = useState<CanvasTool>('pan');

  // Pan & Zoom state
  const [zoom, setZoom] = useState(2);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{ mx: number; my: number; px: number; py: number } | null>(null);
  const spaceDownRef = useRef(false);

  // Side-by-side temporary overlap alignment toggle
  const [overlapAlign, setOverlapAlign] = useState(false);
  const [overlapOpacity, setOverlapOpacity] = useState(0.55);
  const [diffOpacity, setDiffOpacity] = useState(0.8);

  // Backdrop layering (for transparent guidebook/UI text textures)
  const [backdropChoice, setBackdropChoice] = useState<string>('auto');

  // Cursor coordinate readout
  const [cursorPx, setCursorPx] = useState<{ x: number; y: number } | null>(null);

  // Annotation box dragging
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurr, setDragCurr] = useState<{ x: number; y: number } | null>(null);
  const [pendingBox, setPendingBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [pendingComment, setPendingComment] = useState('');

  // Pixel Brush Mode state
  const [brushTool, setBrushTool] = useState<BrushSubTool>('pencil');
  const [brushColor, setBrushColor] = useState('#FFEB9F');
  const [brushSize, setBrushSize] = useState(1);
  const [brushDirty, setBrushDirty] = useState(false);
  const [savingBrush, setSavingBrush] = useState(false);
  const editCanvasRef = useRef<HTMLCanvasElement>(null);
  const isDrawingRef = useRef(false);
  const lastDrawPtRef = useRef<{ x: number; y: number } | null>(null);
  const undoStackRef = useRef<ImageData[]>([]);
  const redoStackRef = useRef<ImageData[]>([]);
  const [historyMeta, setHistoryMeta] = useState({ undo: 0, redo: 0 });

  // Loaded HTMLImageElements
  const [origImgEl, setOrigImgEl] = useState<HTMLImageElement | null>(null);
  const [locImgEl, setLocImgEl] = useState<HTMLImageElement | null>(null);
  const [backdropImgEl, setBackdropImgEl] = useState<HTMLImageElement | null>(null);

  const origUrl = texture ? api.originalImageUrl(projectId, texture.id) : '';
  const locUrl =
    texture && activeVersion
      ? `${api.versionImageUrl(projectId, texture.id, activeVersion.id)}?t=${activeVersion.created_at}`
      : '';
  const diffUrl =
    texture && activeVersion
      ? `${api.versionDiffUrl(projectId, texture.id, activeVersion.id)}?t=${activeVersion.created_at}`
      : '';

  // Candidate backdrop textures (background / bg / frame / panel textures first)
  const backdropCandidates = useMemo(() => {
    const bgLike = allTextures.filter((t) =>
      /(background|backdrop|bg|book|page|frame|panel)/i.test(t.pack_rel_path)
    );
    return bgLike.slice(0, 40);
  }, [allTextures]);

  const resolvedBackdrop = useMemo(() => {
    if (backdropChoice === 'none') return { texId: null as string | null, color: null as string | null };
    if (backdropChoice === 'color_dark') return { texId: null, color: '#2b1d17' };
    if (backdropChoice === 'color_parchment') return { texId: null, color: '#e3cfa7' };
    if (backdropChoice === 'auto') {
      return { texId: texture?.backdrop_texture_id || null, color: null };
    }
    return { texId: backdropChoice, color: null };
  }, [backdropChoice, texture?.backdrop_texture_id]);

  // Reset pan/brush when switching texture
  useEffect(() => {
    setPan({ x: 0, y: 0 });
    setBrushDirty(false);
    setOverlapAlign(false);
    setBackdropChoice('auto');
    undoStackRef.current = [];
    redoStackRef.current = [];
    setHistoryMeta({ undo: 0, redo: 0 });
  }, [texture?.id]);

  // Load orig, loc, and backdrop images
  useEffect(() => {
    if (!origUrl) {
      setOrigImgEl(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => setOrigImgEl(img);
    img.src = origUrl;
  }, [origUrl]);

  useEffect(() => {
    if (!locUrl) {
      setLocImgEl(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => setLocImgEl(img);
    img.src = locUrl;
  }, [locUrl]);

  useEffect(() => {
    if (!resolvedBackdrop.texId) {
      setBackdropImgEl(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => setBackdropImgEl(img);
    img.src = api.originalImageUrl(projectId, resolvedBackdrop.texId);
  }, [projectId, resolvedBackdrop.texId]);

  // Initialize pixel brush canvas when entering brush mode or when source image updates
  useEffect(() => {
    if (tool !== 'brush' || !texture) return;
    const canvas = editCanvasRef.current;
    const srcImg = locImgEl || origImgEl;
    if (!canvas || !srcImg) return;
    canvas.width = texture.width;
    canvas.height = texture.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(srcImg, 0, 0);
    undoStackRef.current = [];
    redoStackRef.current = [];
    setHistoryMeta({ undo: 0, redo: 0 });
    setBrushDirty(false);
  }, [tool, texture?.id, locImgEl, origImgEl]);

  const handleUndo = useCallback(() => {
    const canvas = editCanvasRef.current;
    const ctx = canvas?.getContext('2d', { willReadFrequently: true });
    if (!canvas || !ctx || undoStackRef.current.length === 0) return;
    redoStackRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    const prev = undoStackRef.current.pop()!;
    ctx.putImageData(prev, 0, 0);
    setHistoryMeta({ undo: undoStackRef.current.length, redo: redoStackRef.current.length });
    setBrushDirty(undoStackRef.current.length > 0);
  }, []);

  const handleRedo = useCallback(() => {
    const canvas = editCanvasRef.current;
    const ctx = canvas?.getContext('2d', { willReadFrequently: true });
    if (!canvas || !ctx || redoStackRef.current.length === 0) return;
    undoStackRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    const next = redoStackRef.current.pop()!;
    ctx.putImageData(next, 0, 0);
    setHistoryMeta({ undo: undoStackRef.current.length, redo: redoStackRef.current.length });
    setBrushDirty(true);
  }, []);

  // Keyboard shortcuts: Space for pan, Ctrl+Z / Ctrl+Y for pixel brush undo/redo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space') {
        spaceDownRef.current = true;
      }
      if (tool === 'brush' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      }
      if (tool === 'brush' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceDownRef.current = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [tool, handleUndo, handleRedo]);

  if (!texture) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center bg-[#0f1117] text-slate-500">
        <p className="text-sm">请在左侧选择一张图鉴或 UI 贴图开始汉化预览</p>
      </main>
    );
  }

  const effectiveSlices = texture.manual_uv.length > 0 ? texture.manual_uv : texture.uv_slices;

  const getPixelCoords = (e: React.MouseEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(texture.width - 1, Math.floor((e.clientX - rect.left) / zoom)));
    const y = Math.max(0, Math.min(texture.height - 1, Math.floor((e.clientY - rect.top) / zoom)));
    return { x, y };
  };

  // Sample pixel color from either Original image or active Edit canvas
  const samplePixelColor = (source: 'orig' | 'edit', x: number, y: number) => {
    if (source === 'edit' && editCanvasRef.current) {
      const ctx = editCanvasRef.current.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        const px = ctx.getImageData(x, y, 1, 1).data;
        if (px[3] > 0) {
          setBrushColor(rgbaToHex(px[0], px[1], px[2]));
          setBrushTool('pencil');
        }
      }
      return;
    }
    if (origImgEl) {
      const tmp = document.createElement('canvas');
      tmp.width = 1;
      tmp.height = 1;
      const ctx = tmp.getContext('2d');
      if (ctx) {
        ctx.drawImage(origImgEl, x, y, 1, 1, 0, 0, 1, 1);
        const px = ctx.getImageData(0, 0, 1, 1).data;
        if (px[3] > 0) {
          setBrushColor(rgbaToHex(px[0], px[1], px[2]));
          setBrushTool('pencil');
        }
      }
    }
  };

  const paintPixelAt = (x: number, y: number) => {
    const canvas = editCanvasRef.current;
    const ctx = canvas?.getContext('2d', { willReadFrequently: true });
    if (!canvas || !ctx) return;
    const half = Math.floor(brushSize / 2);
    const x0 = x - half;
    const y0 = y - half;
    if (brushTool === 'eraser') {
      ctx.clearRect(x0, y0, brushSize, brushSize);
    } else if (brushTool === 'pencil') {
      const [r, g, b] = hexToRgba(brushColor);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x0, y0, brushSize, brushSize);
    }
  };

  // Bresenham line interpolation so fast mouse drags never skip pixels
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

  const handleBrushMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button === 1 || spaceDownRef.current) return; // let viewport pan handle middle/Space
    e.stopPropagation();
    const pt = getPixelCoords(e);
    if (brushTool === 'eyedropper') {
      samplePixelColor('edit', pt.x, pt.y);
      return;
    }
    const canvas = editCanvasRef.current;
    const ctx = canvas?.getContext('2d', { willReadFrequently: true });
    if (canvas && ctx) {
      undoStackRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
      if (undoStackRef.current.length > 40) undoStackRef.current.shift();
      redoStackRef.current = [];
      setHistoryMeta({ undo: undoStackRef.current.length, redo: 0 });
    }
    isDrawingRef.current = true;
    lastDrawPtRef.current = pt;
    paintPixelAt(pt.x, pt.y);
    setBrushDirty(true);
  };

  const handleBrushMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = getPixelCoords(e);
    setCursorPx(pt);
    if (!isDrawingRef.current || !lastDrawPtRef.current) return;
    paintLine(lastDrawPtRef.current.x, lastDrawPtRef.current.y, pt.x, pt.y);
    lastDrawPtRef.current = pt;
  };

  const handleBrushMouseUp = () => {
    isDrawingRef.current = false;
    lastDrawPtRef.current = null;
  };

  const handleSaveBrush = async () => {
    const canvas = editCanvasRef.current;
    if (!canvas) return;
    setSavingBrush(true);
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (blob) {
        await onSavePixelEdit(blob);
        setBrushDirty(false);
      }
    } finally {
      setSavingBrush(false);
    }
  };

  // Viewport wheel zoom & drag-pan handlers
  const handleViewportWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (viewMode === 'uv_cards') return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setZoom((z) => Math.max(0.25, Math.min(12, Number((z * factor).toFixed(2)))));
  };

  const handleViewportMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (viewMode === 'uv_cards') return;
    const shouldPan = e.button === 1 || spaceDownRef.current || tool === 'pan';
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
    handleBrushMouseUp();
  };

  // Annotation surface handlers
  const handleSurfaceMouseDown = (e: React.MouseEvent<HTMLDivElement>, surfaceKind: 'orig' | 'loc') => {
    if (e.button === 1 || spaceDownRef.current) return;
    if (tool === 'brush' && brushTool === 'eyedropper' && surfaceKind === 'orig') {
      e.stopPropagation();
      const pt = getPixelCoords(e);
      samplePixelColor('orig', pt.x, pt.y);
      return;
    }
    if (tool !== 'annotate') return;
    e.stopPropagation();
    const pt = getPixelCoords(e);
    setDragStart(pt);
    setDragCurr(pt);
  };

  const handleSurfaceMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const pt = getPixelCoords(e);
    setCursorPx(pt);
    if (tool === 'annotate' && dragStart) {
      setDragCurr(pt);
    }
  };

  const handleSurfaceMouseUp = () => {
    if (tool !== 'annotate' || !dragStart || !dragCurr) return;
    const x = Math.min(dragStart.x, dragCurr.x);
    const y = Math.min(dragStart.y, dragCurr.y);
    const w = Math.max(16, Math.abs(dragCurr.x - dragStart.x));
    const h = Math.max(16, Math.abs(dragCurr.y - dragStart.y));
    setPendingBox({ x, y, w, h });
    setPendingComment('');
    setDragStart(null);
    setDragCurr(null);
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
      <img
        src={api.originalImageUrl(projectId, resolvedBackdrop.texId)}
        alt="backdrop"
        draggable={false}
        style={{ width: w, height: h }}
        className="pixelated pointer-events-none absolute inset-0 object-fill opacity-90"
      />
    );
  };

  const renderInteractiveSurface = (
    imgSrc: string,
    surfaceKind: 'orig' | 'loc',
    options?: { overlayDiff?: boolean; overlapTopSrc?: string; isEditableCanvas?: boolean }
  ) => {
    const scaledW = Math.round(texture.width * zoom);
    const scaledH = Math.round(texture.height * zoom);
    const cursorClass =
      tool === 'annotate'
        ? 'cursor-crosshair'
        : tool === 'brush'
          ? brushTool === 'eyedropper'
            ? 'cursor-copy'
            : 'cursor-crosshair'
          : isPanning
            ? 'cursor-grabbing'
            : 'cursor-grab';

    return (
      <div
        onMouseDown={(e) => handleSurfaceMouseDown(e, surfaceKind)}
        onMouseMove={handleSurfaceMouseMove}
        onMouseUp={handleSurfaceMouseUp}
        onMouseLeave={() => setCursorPx(null)}
        style={{ width: scaledW, height: scaledH, ...backdropStyle }}
        className={`checker-bg relative shrink-0 select-none overflow-hidden rounded border border-slate-700 ${cursorClass}`}
      >
        {renderBackdropLayer(scaledW, scaledH)}

        {options?.isEditableCanvas ? (
          <canvas
            ref={editCanvasRef}
            onMouseDown={handleBrushMouseDown}
            onMouseMove={handleBrushMouseMove}
            onMouseUp={handleBrushMouseUp}
            style={{ width: scaledW, height: scaledH }}
            className="pixelated relative z-10 block"
          />
        ) : (
          <img
            src={imgSrc}
            alt={texture.pack_rel_path}
            draggable={false}
            style={{ width: scaledW, height: scaledH }}
            className="pixelated relative z-10 block"
          />
        )}

        {/* Temporary overlap alignment top layer */}
        {options?.overlapTopSrc && (
          <img
            src={options.overlapTopSrc}
            alt="localized overlap"
            draggable={false}
            style={{ width: scaledW, height: scaledH, opacity: overlapOpacity }}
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

        {/* Active annotations */}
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

        {/* Dragging preview box */}
        {dragStart && dragCurr && (
          <div
            style={{
              left: Math.min(dragStart.x, dragCurr.x) * zoom,
              top: Math.min(dragStart.y, dragCurr.y) * zoom,
              width: Math.max(16, Math.abs(dragCurr.x - dragStart.x)) * zoom,
              height: Math.max(16, Math.abs(dragCurr.y - dragStart.y)) * zoom,
            }}
            className="pointer-events-none absolute z-30 border-2 border-dashed border-amber-400 bg-amber-400/15"
          />
        )}
      </div>
    );
  };

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-[#0e1017]">
      {/* Top View & Tool Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#141722] px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* View mode switcher */}
          <div className="flex items-center gap-0.5 rounded-lg bg-[#0d1017] p-0.5">
            <button
              onClick={() => setViewMode('side_by_side')}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                viewMode === 'side_by_side' ? 'bg-amber-500 font-semibold text-slate-950' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" /> 并排对比
            </button>
            <button
              onClick={() => setViewMode('diff_overlay')}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                viewMode === 'diff_overlay' ? 'bg-amber-500 font-semibold text-slate-950' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Layers className="h-3.5 w-3.5" /> 差异高亮
            </button>
            <button
              onClick={() => setViewMode('uv_cards')}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                viewMode === 'uv_cards' ? 'bg-amber-500 font-semibold text-slate-950' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Grid2x2 className="h-3.5 w-3.5" /> UV 切片 ({effectiveSlices.length})
            </button>
          </div>

          {/* Temporary Overlap Alignment button (Side-by-Side mode) */}
          {viewMode === 'side_by_side' && locUrl && (
            <button
              onClick={() => setOverlapAlign((v) => !v)}
              title="临时将原图与汉化图重叠，检查是否像素级对齐；再次点击恢复并排"
              className={`flex items-center gap-1 rounded-md border px-2.5 py-1 font-medium transition ${
                overlapAlign
                  ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                  : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <Layers2 className="h-3.5 w-3.5" />
              {overlapAlign ? '已重叠（点此恢复并排）' : '重叠对齐'}
            </button>
          )}

          {/* Backdrop selector (for transparent guidebook/UI text sheets) */}
          <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-[#0d1017] px-2 py-1 text-[11px] text-slate-400">
            <ImageIcon className="h-3.5 w-3.5 text-amber-400" />
            <span>底图:</span>
            <select
              value={backdropChoice}
              onChange={(e) => setBackdropChoice(e.target.value)}
              className="max-w-[140px] bg-transparent text-slate-200 outline-none"
            >
              <option value="auto" className="bg-[#141722]">
                {texture.backdrop_texture_id ? '自动关联底图' : '无（透明棋盘）'}
              </option>
              <option value="none" className="bg-[#141722]">
                无（透明棋盘）
              </option>
              <option value="color_dark" className="bg-[#141722]">
                深色书页底 (#2B1D17)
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
        </div>

        {/* Right tools: Pan / Annotate / Brush + Zoom */}
        <div className="flex flex-wrap items-center gap-1.5">
          {viewMode === 'side_by_side' && overlapAlign && (
            <label className="flex items-center gap-1 text-[11px] text-cyan-300">
              叠层
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={overlapOpacity}
                onChange={(e) => setOverlapOpacity(parseFloat(e.target.value))}
                className="w-16 accent-cyan-400"
              />
            </label>
          )}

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
                  title="拖动平移画布（滚轮可缩放）"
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
                <button
                  onClick={() => {
                    setTool('brush');
                    if (viewMode === 'diff_overlay') setViewMode('side_by_side');
                    setOverlapAlign(false);
                  }}
                  title="像素画笔模式：吸管取色、画笔、橡皮直接微调像素"
                  className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] ${
                    tool === 'brush' ? 'bg-emerald-500/30 font-medium text-emerald-200' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Paintbrush className="h-3.5 w-3.5" /> 画笔
                </button>
              </div>

              <div className="flex items-center gap-0.5 rounded-md bg-[#0d1017] px-1 py-0.5">
                <button
                  onClick={() => setZoom((z) => Math.max(0.25, Number((z / 1.25).toFixed(2))))}
                  className="p-1 text-slate-400 hover:text-white"
                  title="缩小"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="w-11 text-center font-mono text-[11px] text-slate-200">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  onClick={() => setZoom((z) => Math.min(12, Number((z * 1.25).toFixed(2))))}
                  className="p-1 text-slate-400 hover:text-white"
                  title="放大"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => {
                    setZoom(2);
                    setPan({ x: 0, y: 0 });
                  }}
                  className="p-1 text-slate-400 hover:text-amber-300"
                  title="重置缩放与位置"
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Pixel Brush Sub-Toolbar */}
      {tool === 'brush' && viewMode !== 'uv_cards' && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/30 bg-emerald-950/25 px-4 py-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded bg-[#0d1017] p-0.5">
              <button
                onClick={() => setBrushTool('pencil')}
                className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] ${
                  brushTool === 'pencil' ? 'bg-emerald-500 font-semibold text-slate-950' : 'text-slate-300 hover:text-white'
                }`}
              >
                <Paintbrush className="h-3 w-3" /> 画笔
              </button>
              <button
                onClick={() => setBrushTool('eraser')}
                className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] ${
                  brushTool === 'eraser' ? 'bg-rose-500 font-semibold text-white' : 'text-slate-300 hover:text-white'
                }`}
              >
                <Eraser className="h-3 w-3" /> 橡皮
              </button>
              <button
                onClick={() => setBrushTool('eyedropper')}
                title="点击原图或汉化图任意像素吸取颜色"
                className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] ${
                  brushTool === 'eyedropper' ? 'bg-amber-500 font-semibold text-slate-950' : 'text-slate-300 hover:text-white'
                }`}
              >
                <Pipette className="h-3 w-3" /> 吸管
              </button>
            </div>

            {/* Color picker & MCBE swatches */}
            <div className="flex items-center gap-1.5">
              <input
                type="color"
                value={brushColor}
                onChange={(e) => {
                  setBrushColor(e.target.value.toUpperCase());
                  if (brushTool === 'eraser') setBrushTool('pencil');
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
                      if (brushTool === 'eraser') setBrushTool('pencil');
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

            {/* Brush pixel size */}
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
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={handleUndo}
              disabled={historyMeta.undo === 0}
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
              className="flex items-center gap-1 rounded-md bg-emerald-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
            >
              {savingBrush ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              保存微调为新版本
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

      {/* Main viewport (supports Pan & Zoom for side_by_side & diff_overlay) */}
      {viewMode === 'uv_cards' ? (
        <div className="flex-1 overflow-auto p-5">
          {effectiveSlices.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-700 p-8 text-center text-xs text-slate-400">
              未从 <code className="text-amber-300">ui/*.json</code> 或 <code className="text-amber-300">models/**/*.geo.json</code> 解析到该贴图的 UV 切片。
              请在左侧「UV 切片」标签页中配置手动网格参数（例如 64px 切片高度、双栏宽度）。
            </div>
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
                />
              ))}
            </div>
          )}
        </div>
      ) : (
        <div
          onWheel={handleViewportWheel}
          onMouseDown={handleViewportMouseDown}
          onMouseMove={handleViewportMouseMove}
          onMouseUp={handleViewportMouseUp}
          onMouseLeave={handleViewportMouseUp}
          className={`relative flex-1 overflow-hidden p-5 ${
            isPanning ? 'cursor-grabbing' : tool === 'pan' ? 'cursor-grab' : ''
          }`}
        >
          <div
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px)`,
              transformOrigin: 'top left',
            }}
            className="inline-block"
          >
            {viewMode === 'side_by_side' && overlapAlign && locUrl ? (
              <div>
                <div className="mb-1.5 text-xs font-medium text-cyan-300">
                  重叠对齐模式：底层为原图，顶层为汉化结果（透明度 {Math.round(overlapOpacity * 100)}%），再次点击「重叠对齐」恢复并排
                </div>
                {renderInteractiveSurface(origUrl, 'orig', { overlapTopSrc: locUrl })}
              </div>
            ) : viewMode === 'side_by_side' ? (
              <div className="flex items-start gap-6">
                <div>
                  <div className="mb-1.5 text-xs font-medium text-slate-400">
                    原图 ({texture.width}×{texture.height}){tool === 'brush' && brushTool === 'eyedropper' ? ' · 点击可吸色' : ''}
                  </div>
                  {renderInteractiveSurface(origUrl, 'orig')}
                </div>
                <div>
                  <div className="mb-1.5 text-xs font-medium text-emerald-400">
                    {tool === 'brush'
                      ? `像素画笔编辑中 ${brushDirty ? '（有未保存修改）' : ''}`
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
        </div>
      )}

      {/* Bottom status strip */}
      <div className="flex items-center justify-between border-t border-slate-800 bg-[#12151f] px-4 py-1.5 font-mono text-[11px] text-slate-400">
        <span className="truncate">{texture.pack_rel_path}</span>
        <div className="flex items-center gap-4">
          <span className="hidden text-slate-500 sm:inline">滚轮缩放 · 空格/中键拖动</span>
          <span>尺寸: {texture.width}×{texture.height}</span>
          <span>坐标: {cursorPx ? `(${cursorPx.x}, ${cursorPx.y})` : '—'}</span>
        </div>
      </div>
    </main>
  );
}
