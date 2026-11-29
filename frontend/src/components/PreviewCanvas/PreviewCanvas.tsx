import { useEffect, useRef, useState } from 'react';
import { Columns2, Crosshair, Grid2x2, Layers, Trash2, ZoomIn, ZoomOut } from 'lucide-react';
import { AnnotationBox, api, TextureItem, TextureVersion, UvSlice } from '../../api/client';

type ViewMode = 'side_by_side' | 'diff_overlay' | 'uv_cards';

interface Props {
  projectId: string;
  texture: TextureItem | null;
  activeVersion: TextureVersion | null;
  annotations: AnnotationBox[];
  onAddAnnotation: (ann: AnnotationBox) => void;
  onRemoveAnnotation: (id: string) => void;
}

function UvSliceCard({
  origImg,
  locImg,
  slice,
  index,
}: {
  origImg: HTMLImageElement | null;
  locImg: HTMLImageElement | null;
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
      ctx.drawImage(img, slice.x, slice.y, slice.w, slice.h, 0, 0, slice.w, slice.h);
    };
    drawSlice(origCanvasRef.current, origImg);
    drawSlice(locCanvasRef.current, locImg);
  }, [origImg, locImg, slice]);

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
  activeVersion,
  annotations,
  onAddAnnotation,
  onRemoveAnnotation,
}: Props) {
  const [viewMode, setViewMode] = useState<ViewMode>('side_by_side');
  const [zoom, setZoom] = useState(2);
  const [diffOpacity, setDiffOpacity] = useState(0.8);
  const [annotateMode, setAnnotateMode] = useState(false);
  const [cursorPx, setCursorPx] = useState<{ x: number; y: number } | null>(null);

  // Dragging new annotation box
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurr, setDragCurr] = useState<{ x: number; y: number } | null>(null);
  const [pendingBox, setPendingBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [pendingComment, setPendingComment] = useState('');

  // Loaded HTMLImageElement for UV slicing
  const [origImgEl, setOrigImgEl] = useState<HTMLImageElement | null>(null);
  const [locImgEl, setLocImgEl] = useState<HTMLImageElement | null>(null);

  const origUrl = texture ? api.originalImageUrl(projectId, texture.id) : '';
  const locUrl =
    texture && activeVersion
      ? `${api.versionImageUrl(projectId, texture.id, activeVersion.id)}?t=${activeVersion.created_at}`
      : '';
  const diffUrl =
    texture && activeVersion
      ? `${api.versionDiffUrl(projectId, texture.id, activeVersion.id)}?t=${activeVersion.created_at}`
      : '';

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

  if (!texture) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center bg-[#0f1117] text-slate-500">
        <p className="text-sm">请在左侧选择一张图鉴或 UI 贴图开始汉化预览</p>
      </main>
    );
  }

  const effectiveSlices = texture.manual_uv.length > 0 ? texture.manual_uv : texture.uv_slices;

  const getPixelCoords = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(texture.width - 1, Math.floor((e.clientX - rect.left) / zoom)));
    const y = Math.max(0, Math.min(texture.height - 1, Math.floor((e.clientY - rect.top) / zoom)));
    return { x, y };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!annotateMode) return;
    const pt = getPixelCoords(e);
    setDragStart(pt);
    setDragCurr(pt);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const pt = getPixelCoords(e);
    setCursorPx(pt);
    if (annotateMode && dragStart) {
      setDragCurr(pt);
    }
  };

  const handleMouseUp = () => {
    if (!annotateMode || !dragStart || !dragCurr) return;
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

  const renderInteractiveSurface = (imgSrc: string, overlayDiff?: boolean) => {
    const scaledW = Math.round(texture.width * zoom);
    const scaledH = Math.round(texture.height * zoom);
    return (
      <div
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => setCursorPx(null)}
        style={{ width: scaledW, height: scaledH }}
        className={`checker-bg relative shrink-0 select-none overflow-hidden rounded border border-slate-700 ${
          annotateMode ? 'cursor-crosshair' : 'cursor-default'
        }`}
      >
        <img
          src={imgSrc}
          alt={texture.pack_rel_path}
          draggable={false}
          style={{ width: scaledW, height: scaledH }}
          className="pixelated block"
        />
        {overlayDiff && diffUrl && (
          <img
            src={diffUrl}
            alt="diff"
            draggable={false}
            style={{ width: scaledW, height: scaledH, opacity: diffOpacity }}
            className="pixelated pointer-events-none absolute inset-0"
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
            className="group absolute border-2 border-rose-500 bg-rose-500/15"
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
            className="pointer-events-none absolute border-2 border-dashed border-amber-400 bg-amber-400/15"
          />
        )}
      </div>
    );
  };

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-[#0e1017]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#141722] px-4 py-2 text-xs">
        <div className="flex items-center gap-1 rounded-lg bg-[#0d1017] p-0.5">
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
            <Layers className="h-3.5 w-3.5" /> 叠层差异高亮
          </button>
          <button
            onClick={() => setViewMode('uv_cards')}
            className={`flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
              viewMode === 'uv_cards' ? 'bg-amber-500 font-semibold text-slate-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Grid2x2 className="h-3.5 w-3.5" /> UV 切片预览 ({effectiveSlices.length})
          </button>
        </div>

        <div className="flex items-center gap-2">
          {viewMode === 'diff_overlay' && (
            <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
              差异透明度
              <input
                type="range"
                min={0.1}
                max={1}
                step={0.1}
                value={diffOpacity}
                onChange={(e) => setDiffOpacity(parseFloat(e.target.value))}
                className="w-20 accent-amber-500"
              />
            </label>
          )}

          {viewMode !== 'uv_cards' && (
            <>
              <button
                onClick={() => setAnnotateMode((v) => !v)}
                className={`flex items-center gap-1 rounded-md border px-2.5 py-1 font-medium transition ${
                  annotateMode
                    ? 'border-rose-500 bg-rose-500/20 text-rose-200'
                    : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5" />
                {annotateMode ? '正在批注（点击/拉框）' : '可视化批注'}
              </button>

              <div className="flex items-center gap-1 rounded-md bg-[#0d1017] px-1.5 py-0.5">
                <button
                  onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.5).toFixed(1))))}
                  className="p-1 text-slate-400 hover:text-white"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="w-10 text-center font-mono text-[11px] text-slate-200">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  onClick={() => setZoom((z) => Math.min(8, Number((z + 0.5).toFixed(1))))}
                  className="p-1 text-slate-400 hover:text-white"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
              </div>
            </>
          )}
        </div>
      </div>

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
      <div className="flex-1 overflow-auto p-5">
        {viewMode === 'side_by_side' && (
          <div className="flex items-start gap-6">
            <div>
              <div className="mb-1.5 text-xs font-medium text-slate-400">原图 ({texture.width}×{texture.height})</div>
              {renderInteractiveSurface(origUrl)}
            </div>
            <div>
              <div className="mb-1.5 text-xs font-medium text-emerald-400">
                汉化结果 {activeVersion ? `(v${activeVersion.version_num})` : '（尚未生成）'}
              </div>
              {locUrl ? (
                renderInteractiveSurface(locUrl)
              ) : (
                <div
                  style={{ width: Math.round(texture.width * zoom), height: Math.round(texture.height * zoom) }}
                  className="checker-bg flex items-center justify-center rounded border border-dashed border-slate-700 text-xs text-slate-500"
                >
                  点击右侧「AI 生成汉化脚本并渲染」开始
                </div>
              )}
            </div>
          </div>
        )}

        {viewMode === 'diff_overlay' && (
          <div>
            <div className="mb-2 text-xs text-slate-400">
              叠层差异高亮：品红色像素代表与原图发生变化的区域，可快速检查图标列与边框是否被误擦除
            </div>
            {renderInteractiveSurface(locUrl || origUrl, true)}
          </div>
        )}

        {viewMode === 'uv_cards' && (
          <div>
            {effectiveSlices.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-700 p-8 text-center text-xs text-slate-400">
                未从 <code className="text-amber-300">ui/*.json</code> 解析到该贴图的 UV 切片。
                请在左侧「UV 切片」标签页中配置手动网格参数（例如 64px 切片高度、双栏宽度）。
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {effectiveSlices.map((s, idx) => (
                  <UvSliceCard key={idx} origImg={origImgEl} locImg={locImgEl} slice={s} index={idx} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom status strip */}
      <div className="flex items-center justify-between border-t border-slate-800 bg-[#12151f] px-4 py-1.5 font-mono text-[11px] text-slate-400">
        <span className="truncate">{texture.pack_rel_path}</span>
        <div className="flex items-center gap-4">
          <span>尺寸: {texture.width}×{texture.height}</span>
          <span>坐标: {cursorPx ? `(${cursorPx.x}, ${cursorPx.y})` : '—'}</span>
        </div>
      </div>
    </main>
  );
}
