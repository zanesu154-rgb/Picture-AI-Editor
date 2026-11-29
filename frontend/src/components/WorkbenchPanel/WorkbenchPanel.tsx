import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Code2,
  History,
  Loader2,
  Play,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import { AnnotationBox, ApiProfile, TextureItem, TextureVersion } from '../../api/client';

interface Props {
  texture: TextureItem | null;
  profiles: ApiProfile[];
  selectedProfileId: string;
  onSelectProfileId: (id: string) => void;
  versions: TextureVersion[];
  activeVersion: TextureVersion | null;
  annotations: AnnotationBox[];
  onRemoveAnnotation: (id: string) => void;
  onClearAnnotations: () => void;
  onGenerate: (instruction: string) => Promise<void>;
  onRefine: (extraInstruction: string, scriptCode: string) => Promise<void>;
  onRunScript: (scriptCode: string) => Promise<void>;
  onRollback: (versionId: string) => Promise<void>;
  busy: boolean;
  scriptCode: string;
  onScriptCodeChange: (code: string) => void;
  lastError: string;
}

export function WorkbenchPanel({
  texture,
  profiles,
  selectedProfileId,
  onSelectProfileId,
  versions,
  activeVersion,
  annotations,
  onRemoveAnnotation,
  onClearAnnotations,
  onGenerate,
  onRefine,
  onRunScript,
  onRollback,
  busy,
  scriptCode,
  onScriptCodeChange,
  lastError,
}: Props) {
  const [tab, setTab] = useState<'ai' | 'script' | 'versions'>('ai');
  const [instruction, setInstruction] = useState('');
  const [refineNote, setRefineNote] = useState('');

  useEffect(() => {
    if (lastError) {
      setTab('script');
    }
  }, [lastError]);

  if (!texture) {
    return (
      <aside className="flex h-full w-96 shrink-0 flex-col items-center justify-center border-l border-slate-800 bg-[#131620] p-6 text-center text-xs text-slate-500">
        选择贴图后可在此发起 AI 代码驱动汉化、批注返修或直接微调 Python 渲染脚本
      </aside>
    );
  }

  return (
    <aside className="flex h-full w-96 shrink-0 flex-col border-l border-slate-800 bg-[#131620]">
      {/* Tabs */}
      <div className="grid grid-cols-3 border-b border-slate-800 text-xs">
        <button
          onClick={() => setTab('ai')}
          className={`flex items-center justify-center gap-1 py-2.5 font-medium ${
            tab === 'ai' ? 'border-b-2 border-amber-400 text-amber-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" /> AI 汉化
        </button>
        <button
          onClick={() => setTab('script')}
          className={`flex items-center justify-center gap-1 py-2.5 font-medium ${
            tab === 'script' ? 'border-b-2 border-amber-400 text-amber-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Code2 className="h-3.5 w-3.5" /> Python 脚本
        </button>
        <button
          onClick={() => setTab('versions')}
          className={`flex items-center justify-center gap-1 py-2.5 font-medium ${
            tab === 'versions' ? 'border-b-2 border-amber-400 text-amber-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <History className="h-3.5 w-3.5" /> 版本 ({versions.length})
        </button>
      </div>

      {tab === 'ai' && (
        <div className="flex-1 space-y-4 overflow-y-auto p-3.5 text-xs">
          {/* Model selector */}
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">当前视觉大模型</label>
            <select
              value={selectedProfileId}
              onChange={(e) => onSelectProfileId(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-[#0d1017] px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-amber-500"
            >
              {profiles.length === 0 && <option value="">尚未配置 API（请点击右上角设置）</option>}
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.model})
                </option>
              ))}
            </select>
          </div>

          {/* Initial generation box */}
          <div className="rounded-lg border border-slate-800 bg-[#171b26] p-3">
            <div className="mb-2 flex items-center gap-1.5 font-medium text-slate-200">
              <Wand2 className="h-3.5 w-3.5 text-amber-400" />
              代码驱动初次汉化
            </div>
            <textarea
              rows={3}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="可选补充要求，例如：保持双栏布局，右侧图标列 224:256 原样保留，标题使用 12px 奶油渐变..."
              className="w-full resize-none rounded border border-slate-700 bg-[#0d1017] p-2 text-xs text-slate-200 outline-none focus:border-amber-500"
            />
            <button
              onClick={() => onGenerate(instruction)}
              disabled={busy || profiles.length === 0}
              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md bg-amber-500 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {busy ? 'AI 生成脚本并本地渲染中...' : 'AI 生成 Python 脚本并渲染'}
            </button>
          </div>

          {/* Visual annotation refinement loop */}
          <div className="rounded-lg border border-slate-800 bg-[#171b26] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-medium text-rose-300">可视化批注返修 ({annotations.length})</span>
              {annotations.length > 0 && (
                <button onClick={onClearAnnotations} className="text-[11px] text-slate-400 hover:text-rose-300">
                  清空
                </button>
              )}
            </div>

            {annotations.length === 0 ? (
              <div className="rounded border border-dashed border-slate-700 p-3 text-center text-[11px] text-slate-500">
                点击画布上方「可视化批注」后，在预览图上点击或拉框即可添加精准局部返修意见
              </div>
            ) : (
              <div className="mb-2.5 max-h-40 space-y-1.5 overflow-y-auto">
                {annotations.map((ann, idx) => (
                  <div
                    key={ann.id}
                    className="flex items-start justify-between gap-2 rounded border border-rose-500/30 bg-rose-500/10 p-2"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-[10px] text-rose-300">
                        #{idx + 1} ({ann.x}, {ann.y}) {ann.w}×{ann.h}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-100">{ann.comment}</div>
                    </div>
                    <button
                      onClick={() => onRemoveAnnotation(ann.id)}
                      className="text-slate-400 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <input
              value={refineNote}
              onChange={(e) => setRefineNote(e.target.value)}
              placeholder="可选：补充整体返修意见..."
              className="mb-2 w-full rounded border border-slate-700 bg-[#0d1017] px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-rose-500"
            />
            <button
              onClick={() => onRefine(refineNote, scriptCode)}
              disabled={busy || !activeVersion || (annotations.length === 0 && !refineNote.trim())}
              className="flex w-full items-center justify-center gap-1.5 rounded-md bg-rose-500 py-2 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-40"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              提交局部裁剪与脚本返修
            </button>
          </div>

          {/* Audit warnings */}
          {activeVersion && activeVersion.audit_issues.length > 0 && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <div className="mb-1.5 flex items-center gap-1.5 font-medium text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5" /> UV 边界自动审计告警 ({activeVersion.audit_issues.length})
              </div>
              <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-amber-200/90">
                {activeVersion.audit_issues.map((issue, idx) => (
                  <li key={idx}>{issue}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {tab === 'script' && (
        <div className="flex flex-1 flex-col overflow-hidden p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] text-slate-400">
              可直接微调坐标/译文后本地极速重渲染
            </span>
            <button
              onClick={() => onRunScript(scriptCode)}
              disabled={busy || !scriptCode.trim()}
              className="flex items-center gap-1 rounded bg-emerald-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              运行脚本
            </button>
          </div>

          {lastError && (
            <div className="mb-2 max-h-28 overflow-y-auto rounded border border-rose-500/40 bg-rose-950/40 p-2 font-mono text-[11px] text-rose-300">
              {lastError}
            </div>
          )}

          <textarea
            value={scriptCode}
            onChange={(e) => onScriptCodeChange(e.target.value)}
            spellCheck={false}
            placeholder="# AI 生成的 Python 1-bit 像素渲染脚本将显示在这里，您也可以手动编写..."
            className="flex-1 resize-none rounded-lg border border-slate-800 bg-[#0b0e14] p-2.5 font-mono text-[11px] leading-relaxed text-slate-200 outline-none focus:border-amber-500/60"
          />
        </div>
      )}

      {tab === 'versions' && (
        <div className="flex-1 space-y-2 overflow-y-auto p-3 text-xs">
          {versions.length === 0 && (
            <div className="py-8 text-center text-slate-500">暂无版本快照</div>
          )}
          {versions.map((v) => {
            const isCurrent = activeVersion?.id === v.id;
            return (
              <div
                key={v.id}
                className={`rounded-lg border p-3 ${
                  isCurrent
                    ? 'border-emerald-500/60 bg-emerald-500/10'
                    : 'border-slate-800 bg-[#171b26]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono font-semibold text-slate-100">v{v.version_num}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-300">
                      {v.mode === 'initial'
                        ? '初次生成'
                        : v.mode === 'refine'
                          ? '批注返修'
                          : v.mode === 'pixel_edit'
                            ? '画笔微调'
                            : '脚本直跑'}
                    </span>
                    {isCurrent && (
                      <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300">
                        当前激活
                      </span>
                    )}
                  </div>
                  {!isCurrent && (
                    <button
                      onClick={() => onRollback(v.id)}
                      className="flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                    >
                      <RotateCcw className="h-3 w-3" /> 回退
                    </button>
                  )}
                </div>
                <p className="mt-1.5 text-[11px] text-slate-300">{v.prompt_summary}</p>
                <div className="mt-1 text-[10px] text-slate-500">
                  {new Date(v.created_at * 1000).toLocaleString()}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
