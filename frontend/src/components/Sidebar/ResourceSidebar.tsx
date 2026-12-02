import { useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  EyeOff,
  Grid,
  Languages,
  Layers,
  Loader2,
  Search,
  Sparkles,
} from 'lucide-react';
import { api, LangEntry, ProjectDetail, TextureItem, UvSlice } from '../../api/client';

interface Props {
  project: ProjectDetail;
  selectedTexture: TextureItem | null;
  onSelectTexture: (tex: TextureItem) => void;
  onProjectRefresh: () => Promise<void>;
  onVisionTriage: () => Promise<void>;
  visionTriageBusy: boolean;
}

type TriageFilter = 'all' | 'must_localize' | 'review_needed' | 'skip_suggested' | 'localized';
type SideTab = 'textures' | 'lang' | 'uv';

const SOURCE_LABELS: Record<string, string> = {
  ui_json: 'JSON UI',
  entity_model: '实体图鉴',
  textures_ui: 'UI目录',
  other: '其他',
};

export function ResourceSidebar({
  project,
  selectedTexture,
  onSelectTexture,
  onProjectRefresh,
  onVisionTriage,
  visionTriageBusy,
}: Props) {
  const [tab, setTab] = useState<SideTab>('textures');
  const [filter, setFilter] = useState<TriageFilter>(() =>
    project.textures.some((t) => t.triage_level === 'must_localize') ? 'must_localize' : 'all'
  );
  const [query, setQuery] = useState('');
  const [langQuery, setLangQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(60);

  // Manual UV grid state
  const [sliceH, setSliceH] = useState(64);
  const [cols, setCols] = useState(2);
  const [colW, setColW] = useState(256);
  const [uvSaving, setUvSaving] = useState(false);

  const counts = useMemo(() => {
    const c = { all: project.textures.length, must_localize: 0, review_needed: 0, skip_suggested: 0, localized: 0 };
    for (const t of project.textures) {
      if (t.user_decision === 'include') c.must_localize++;
      else if (t.user_decision === 'skip') c.skip_suggested++;
      else c[t.triage_level]++;
      if (t.active_version_id) c.localized++;
    }
    return c;
  }, [project.textures]);

  const effectiveLevel = (t: TextureItem) => {
    if (t.user_decision === 'include') return 'must_localize';
    if (t.user_decision === 'skip') return 'skip_suggested';
    return t.triage_level;
  };

  const filteredTextures = useMemo(() => {
    const q = query.trim().toLowerCase();
    return project.textures.filter((t) => {
      if (filter === 'localized' && !t.active_version_id) return false;
      if (filter !== 'all' && filter !== 'localized' && effectiveLevel(t) !== filter) return false;
      if (q && !t.pack_rel_path.toLowerCase().includes(q) && !t.triage_reason.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [project.textures, filter, query]);

  const visibleTextures = useMemo(
    () => filteredTextures.slice(0, visibleCount),
    [filteredTextures, visibleCount]
  );

  const filteredLang = useMemo(() => {
    const q = langQuery.trim().toLowerCase();
    if (!q) return project.lang_entries.slice(0, 120);
    return project.lang_entries
      .filter(
        (e: LangEntry) =>
          e.key.toLowerCase().includes(q) ||
          e.zh.toLowerCase().includes(q) ||
          e.en.toLowerCase().includes(q)
      )
      .slice(0, 150);
  }, [project.lang_entries, langQuery]);

  const handleDecision = async (t: TextureItem, dec: 'auto' | 'include' | 'skip') => {
    await api.updateDecision(project.id, t.id, dec);
    await onProjectRefresh();
  };

  const applyManualGrid = async () => {
    if (!selectedTexture) return;
    setUvSaving(true);
    try {
      const slices: UvSlice[] = [];
      const rows = Math.max(1, Math.floor(selectedTexture.height / Math.max(8, sliceH)));
      const effectiveColW = cols === 1 ? selectedTexture.width : Math.min(colW, selectedTexture.width);
      for (let c = 0; c < cols; c++) {
        const x = c * effectiveColW;
        if (x >= selectedTexture.width) break;
        const w = Math.min(effectiveColW, selectedTexture.width - x);
        for (let r = 0; r < rows; r++) {
          const y = r * sliceH;
          if (y >= selectedTexture.height) break;
          slices.push({
            x,
            y,
            w,
            h: Math.min(sliceH, selectedTexture.height - y),
            control_name: `col${c}_row${r}`,
            source: 'manual',
          });
        }
      }
      await api.saveManualUv(project.id, selectedTexture.id, slices);
      await onProjectRefresh();
    } finally {
      setUvSaving(false);
    }
  };

  const clearManualUv = async () => {
    if (!selectedTexture) return;
    setUvSaving(true);
    try {
      await api.saveManualUv(project.id, selectedTexture.id, []);
      await onProjectRefresh();
    } finally {
      setUvSaving(false);
    }
  };

  return (
    <aside className="flex h-full w-full shrink-0 flex-col border-r border-slate-800 bg-[#131620] lg:w-80">
      {/* Mode switcher */}
      <div className="grid grid-cols-3 border-b border-slate-800 text-xs">
        <button
          onClick={() => setTab('textures')}
          className={`flex items-center justify-center gap-1 py-2.5 font-medium transition ${
            tab === 'textures' ? 'border-b-2 border-amber-400 text-amber-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Layers className="h-3.5 w-3.5" /> 贴图 ({project.textures.length})
        </button>
        <button
          onClick={() => setTab('lang')}
          className={`flex items-center justify-center gap-1 py-2.5 font-medium transition ${
            tab === 'lang' ? 'border-b-2 border-amber-400 text-amber-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Languages className="h-3.5 w-3.5" /> 词表 ({project.lang_entries.length})
        </button>
        <button
          onClick={() => setTab('uv')}
          className={`flex items-center justify-center gap-1 py-2.5 font-medium transition ${
            tab === 'uv' ? 'border-b-2 border-amber-400 text-amber-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Grid className="h-3.5 w-3.5" /> UV 切片
        </button>
      </div>

      {tab === 'textures' && (
        <>
          <div className="space-y-2 border-b border-slate-800/80 p-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
              <input
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setVisibleCount(60);
                }}
                placeholder="搜索贴图路径或分类依据..."
                className="w-full rounded-md border border-slate-800 bg-[#0d1017] py-1.5 pl-8 pr-2.5 text-xs text-slate-200 outline-none focus:border-amber-500/70"
              />
            </div>

            <div className="flex flex-wrap gap-1 text-[11px]">
              {(
                [
                  ['must_localize', `🔴 建议 ${counts.must_localize}`],
                  ['review_needed', `🟡 待定 ${counts.review_needed}`],
                  ['localized', `✅ 已汉化 ${counts.localized}`],
                  ['skip_suggested', `⚪ 跳过 ${counts.skip_suggested}`],
                  ['all', `全部 ${counts.all}`],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => {
                    setFilter(k);
                    setVisibleCount(60);
                  }}
                  className={`rounded px-2 py-0.5 transition ${
                    filter === k
                      ? 'bg-amber-500/20 font-medium text-amber-300'
                      : 'bg-slate-800/70 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {counts.review_needed > 0 && (
              <button
                onClick={onVisionTriage}
                disabled={visionTriageBusy}
                className="flex w-full items-center justify-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/15 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
              >
                {visionTriageBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                AI 视觉批量复筛待确认贴图 ({counts.review_needed})
              </button>
            )}
          </div>

          <div
            onScroll={(e) => {
              const el = e.currentTarget;
              if (el.scrollTop + el.clientHeight >= el.scrollHeight - 160 && visibleCount < filteredTextures.length) {
                setVisibleCount((c) => c + 60);
              }
            }}
            className="flex-1 space-y-1.5 overflow-y-auto p-2"
          >
            {visibleTextures.map((tex) => {
              const eff = effectiveLevel(tex);
              const isSelected = selectedTexture?.id === tex.id;
              const uvCount = tex.manual_uv.length || tex.uv_slices.length;
              return (
                <div
                  key={tex.id}
                  onClick={() => onSelectTexture(tex)}
                  className={`group cursor-pointer rounded-lg border p-2 transition ${
                    isSelected
                      ? 'border-amber-500/80 bg-amber-500/10'
                      : 'border-slate-800/80 bg-[#171b26] hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <div className="checker-bg flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded border border-slate-700/80">
                      <img
                        src={api.thumbImageUrl(project.id, tex.id)}
                        alt={tex.pack_rel_path}
                        className="pixelated max-h-full max-w-full object-contain"
                        loading="lazy"
                        decoding="async"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            eff === 'must_localize'
                              ? 'bg-rose-400'
                              : eff === 'review_needed'
                                ? 'bg-amber-400'
                                : 'bg-slate-500'
                          }`}
                        />
                        <span className="truncate font-mono text-[11px] font-medium text-slate-100" title={tex.pack_rel_path}>
                          {tex.pack_rel_path.replace(/^textures\//, '')}
                        </span>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px]">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                          {tex.width}×{tex.height}
                        </span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-sky-300">
                          {SOURCE_LABELS[tex.source_kind] || tex.source_kind}
                        </span>
                        {uvCount > 0 && (
                          <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-violet-300">
                            {uvCount} UV
                          </span>
                        )}
                        {tex.active_version_id && (
                          <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-emerald-300">
                            已汉化
                          </span>
                        )}
                      </div>

                      <p className="mt-1 line-clamp-2 text-[10px] leading-snug text-slate-400" title={tex.triage_reason}>
                        {tex.triage_reason}
                      </p>

                      {/* Quick manual override */}
                      <div className="mt-1.5 hidden items-center gap-1 group-hover:flex">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDecision(tex, tex.user_decision === 'include' ? 'auto' : 'include');
                          }}
                          className={`flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] ${
                            tex.user_decision === 'include'
                              ? 'bg-rose-500/30 text-rose-200'
                              : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                          }`}
                        >
                          <Check className="h-2.5 w-2.5" /> 必汉化
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDecision(tex, tex.user_decision === 'skip' ? 'auto' : 'skip');
                          }}
                          className={`flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] ${
                            tex.user_decision === 'skip'
                              ? 'bg-slate-600 text-white'
                              : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                          }`}
                        >
                          <EyeOff className="h-2.5 w-2.5" /> 无需汉化
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
            {visibleCount < filteredTextures.length && (
              <button
                onClick={() => setVisibleCount((c) => c + 60)}
                className="w-full rounded-md border border-slate-800 bg-[#171b26] py-2 text-center text-xs text-slate-400 hover:border-slate-700 hover:text-amber-300"
              >
                加载更多（还有 {filteredTextures.length - visibleCount} 张）
              </button>
            )}
          </div>
        </>
      )}

      {tab === 'lang' && (
        <div className="flex flex-1 flex-col overflow-hidden p-2.5">
          <input
            value={langQuery}
            onChange={(e) => setLangQuery(e.target.value)}
            placeholder="搜索中文译名、英文原名或 key..."
            className="mb-2 w-full rounded-md border border-slate-800 bg-[#0d1017] px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-amber-500/70"
          />
          <div className="flex-1 space-y-1.5 overflow-y-auto">
            {filteredLang.length === 0 && (
              <div className="py-8 text-center text-xs text-slate-500">未检测到 .lang 词条</div>
            )}
            {filteredLang.map((e) => (
              <div key={e.key} className="rounded border border-slate-800/80 bg-[#171b26] p-2 text-xs">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-medium text-amber-300">{e.zh || '（无中文）'}</span>
                  <span className="rounded bg-slate-800 px-1 text-[10px] text-slate-400">{e.category}</span>
                </div>
                {e.en && <div className="text-[11px] text-slate-300">{e.en}</div>}
                <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500">{e.key}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'uv' && (
        <div className="flex flex-1 flex-col overflow-y-auto p-3 text-xs">
          {!selectedTexture ? (
            <div className="py-8 text-center text-slate-500">请先在贴图列表中选择一张贴图</div>
          ) : (
            <div className="space-y-4">
              <div>
                <div className="flex items-center gap-1.5 font-medium text-slate-200">
                  <BookOpen className="h-3.5 w-3.5 text-amber-400" />
                  手动 UV 网格切分（适用翻页书/模型贴图）
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  当前贴图：{selectedTexture.width} × {selectedTexture.height} px
                </p>

                <div className="mt-2.5 grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[10px] text-slate-400">切片高度</label>
                    <input
                      type="number"
                      value={sliceH}
                      onChange={(e) => setSliceH(parseInt(e.target.value, 10) || 64)}
                      className="mt-1 w-full rounded border border-slate-700 bg-[#0d1017] px-2 py-1 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400">列数</label>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      value={cols}
                      onChange={(e) => setCols(parseInt(e.target.value, 10) || 1)}
                      className="mt-1 w-full rounded border border-slate-700 bg-[#0d1017] px-2 py-1 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400">单列宽度</label>
                    <input
                      type="number"
                      value={colW}
                      onChange={(e) => setColW(parseInt(e.target.value, 10) || 256)}
                      className="mt-1 w-full rounded border border-slate-700 bg-[#0d1017] px-2 py-1 text-xs"
                    />
                  </div>
                </div>

                <div className="mt-2.5 flex gap-2">
                  <button
                    onClick={applyManualGrid}
                    disabled={uvSaving}
                    className="flex-1 rounded bg-amber-500 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    生成并保存网格 UV
                  </button>
                  {selectedTexture.manual_uv.length > 0 && (
                    <button
                      onClick={clearManualUv}
                      disabled={uvSaving}
                      className="rounded bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
                    >
                      重置
                    </button>
                  )}
                </div>
              </div>

              <div className="border-t border-slate-800 pt-3">
                <div className="mb-2 font-medium text-slate-300">
                  当前生效 UV 切片 ({(selectedTexture.manual_uv.length || selectedTexture.uv_slices.length)})
                </div>
                <div className="space-y-1">
                  {(selectedTexture.manual_uv.length ? selectedTexture.manual_uv : selectedTexture.uv_slices).map(
                    (s, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between rounded bg-[#171b26] px-2 py-1 font-mono text-[11px] text-slate-300"
                      >
                        <span className="truncate">{s.control_name || `slice_${i}`}</span>
                        <span className="text-amber-300">
                          [{s.x},{s.y}] {s.w}×{s.h}
                        </span>
                      </div>
                    )
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
