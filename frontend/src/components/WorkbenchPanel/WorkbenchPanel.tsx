import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  History,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  StickyNote,
  Terminal,
  Trash2,
  User,
  X,
  XCircle,
} from 'lucide-react';
import {
  AgentTurnResult,
  AnnotationBox,
  api,
  ApiProfile,
  ChatMessageRecord,
  TextureItem,
  TextureVersion,
} from '../../api/client';

interface Props {
  projectId: string;
  texture: TextureItem | null;
  profiles: ApiProfile[];
  selectedProfileId: string;
  onSelectProfileId: (id: string) => void;
  versions: TextureVersion[];
  activeVersion: TextureVersion | null;
  annotations: AnnotationBox[];
  onRemoveAnnotation: (id: string) => void;
  onClearAnnotations: () => void;
  onGenerate: (instruction: string) => Promise<AgentTurnResult>;
  onRefine: (extraInstruction: string, scriptCode: string) => Promise<AgentTurnResult>;
  onRunScript: (scriptCode: string) => Promise<void>;
  onRollback: (versionId: string) => Promise<void>;
  onClearVersions: () => Promise<void>;
  busy: boolean;
  scriptCode: string;
  onScriptCodeChange: (code: string) => void;
  lastError: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  mode: 'generate' | 'refine';
  text: string;
  annotations?: AnnotationBox[];
  status?: 'pending' | 'done' | 'error';
  startedAt: number;
  elapsedSec?: number;
  thinking?: string;
  stdout?: string;
  stderr?: string;
  retried?: boolean;
  versionNum?: number;
  versionId?: string;
  changedPixels?: number;
  auditIssues?: string[];
}

function recordToChatMessage(r: ChatMessageRecord): ChatMessage {
  return {
    id: r.id,
    role: r.role,
    mode: r.mode,
    text: r.text || '',
    annotations: r.annotations && r.annotations.length > 0 ? r.annotations : undefined,
    status: r.status || 'done',
    startedAt: r.started_at ? r.started_at * 1000 : Date.now(),
    elapsedSec: r.elapsed_sec ?? undefined,
    thinking: r.thinking || undefined,
    stdout: r.stdout || undefined,
    stderr: r.stderr || undefined,
    retried: r.retried || false,
    versionNum: r.version_num ?? undefined,
    versionId: r.version_id ?? undefined,
    changedPixels: r.changed_pixels ?? undefined,
    auditIssues: r.audit_issues || [],
  };
}

function chatMessageToRecord(m: ChatMessage): ChatMessageRecord {
  return {
    id: m.id,
    role: m.role,
    mode: m.mode,
    text: m.text,
    annotations: m.annotations || [],
    status: m.status || 'done',
    elapsed_sec: m.elapsedSec ?? null,
    thinking: m.thinking || '',
    stdout: m.stdout || '',
    stderr: m.stderr || '',
    retried: Boolean(m.retried),
    version_num: m.versionNum ?? null,
    version_id: m.versionId ?? null,
    changed_pixels: m.changedPixels ?? null,
    audit_issues: m.auditIssues || [],
    started_at: m.startedAt / 1000,
  };
}

function ThinkingAccordion({
  msg,
  liveElapsed,
}: {
  msg: ChatMessage;
  liveElapsed: number;
}) {
  const isPending = msg.status === 'pending';
  const hasDetail = Boolean(msg.thinking || msg.stdout || msg.retried);
  const [open, setOpen] = useState(isPending || msg.status === 'error');

  useEffect(() => {
    if (!isPending && msg.status === 'done') {
      setOpen(false);
    }
  }, [isPending, msg.status]);

  if (!isPending && !hasDetail) return null;

  const durationLabel = isPending
    ? `${liveElapsed.toFixed(1)}s`
    : msg.elapsedSec !== undefined
      ? `${msg.elapsedSec.toFixed(1)}s`
      : '';

  return (
    <div className="mb-2 overflow-hidden rounded-lg border border-slate-700/70 bg-[#0d1018]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] text-slate-300 hover:bg-slate-800/50"
      >
        <span className="flex items-center gap-1.5">
          {isPending ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
          ) : (
            <Brain className="h-3.5 w-3.5 text-amber-400/90" />
          )}
          <span className="font-medium text-slate-200">
            {isPending
              ? msg.mode === 'refine'
                ? '正在分析批注并返修脚本...'
                : '正在思考并编写渲染脚本...'
              : msg.thinking
                ? '思考过程与执行日志'
                : '执行与自检日志'}
          </span>
          {msg.retried && (
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
              自动纠错重试
            </span>
          )}
        </span>
        <span className="flex items-center gap-1 font-mono text-[10px] text-slate-400">
          {durationLabel}
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </span>
      </button>

      {open && (
        <div className="space-y-2 border-t border-slate-800/80 px-2.5 py-2 text-[11px]">
          {isPending ? (
            <div className="space-y-1 text-slate-400">
              <div className="flex items-center gap-1.5 text-amber-300/90">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                读取原图、UV 切片与词表，按启用的 SKILL 规范分析文字位置与配色
              </div>
              <div className="flex items-center gap-1.5 text-slate-400">
                <span className="h-1.5 w-1.5 rounded-full bg-slate-600" />
                生成 1-bit 像素渲染 Python 脚本并在本地沙箱执行校验
              </div>
            </div>
          ) : (
            <>
              {msg.thinking && (
                <div className="max-h-48 overflow-y-auto whitespace-pre-wrap leading-relaxed text-slate-300/90">
                  {msg.thinking}
                </div>
              )}
              {msg.stdout && (
                <div className="rounded border border-slate-800 bg-[#090b10] p-2">
                  <div className="mb-1 flex items-center gap-1 text-[10px] text-slate-500">
                    <Terminal className="h-3 w-3" /> 脚本自检输出 (stdout)
                  </div>
                  <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap break-all font-mono text-[10px] leading-snug text-emerald-300/90">
                    {msg.stdout}
                  </pre>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function WorkbenchPanel({
  projectId,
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
  onClearVersions,
  busy,
  scriptCode,
  onScriptCodeChange,
  lastError,
}: Props) {
  const [tab, setTab] = useState<'ai' | 'script' | 'versions'>('ai');
  const [inputText, setInputText] = useState('');
  const [forceGenerate, setForceGenerate] = useState(false);
  const [chatByTexId, setChatByTexId] = useState<Record<string, ChatMessage[]>>({});
  const loadedTexIdsRef = useRef<Set<string>>(new Set());
  const [liveElapsed, setLiveElapsed] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  const messages = texture ? chatByTexId[texture.id] || [] : [];
  const effectiveMode: 'generate' | 'refine' =
    activeVersion && !forceGenerate ? 'refine' : 'generate';

  // Reset forceGenerate & load persisted chat history when switching textures
  useEffect(() => {
    setForceGenerate(false);
    if (!projectId || !texture?.id) return;
    const key = `${projectId}:${texture.id}`;
    if (loadedTexIdsRef.current.has(key)) return;
    loadedTexIdsRef.current.add(key);
    let cancelled = false;
    api
      .listChat(projectId, texture.id)
      .then((rows) => {
        if (cancelled || rows.length === 0) return;
        setChatByTexId((prev) => {
          if (prev[texture.id] && prev[texture.id].length > 0) return prev;
          return { ...prev, [texture.id]: rows.map(recordToChatMessage) };
        });
      })
      .catch(() => {
        loadedTexIdsRef.current.delete(key);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, texture?.id]);

  // Live timer while an assistant message is pending
  useEffect(() => {
    if (!busy) return;
    const t0 = Date.now();
    setLiveElapsed(0);
    const id = window.setInterval(() => {
      setLiveElapsed((Date.now() - t0) / 1000);
    }, 100);
    return () => window.clearInterval(id);
  }, [busy]);

  // Auto-scroll chat to bottom when messages change
  useEffect(() => {
    if (tab === 'ai' && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, tab, busy]);

  if (!texture) {
    return (
      <aside className="flex h-full w-full shrink-0 flex-col items-center justify-center border-l border-slate-800 bg-[#131620] p-6 text-center text-xs text-slate-500 lg:w-96">
        选择贴图后可在此与 AI Agent 对话，发起代码驱动汉化、附带批注便签返修或微调 Python 脚本
      </aside>
    );
  }

  const texId = texture.id;

  const appendMessages = (newMsgs: ChatMessage[]) => {
    setChatByTexId((prev) => ({
      ...prev,
      [texId]: [...(prev[texId] || []), ...newMsgs],
    }));
  };

  const updateMessage = (msgId: string, patch: Partial<ChatMessage>) => {
    setChatByTexId((prev) => ({
      ...prev,
      [texId]: (prev[texId] || []).map((m) => (m.id === msgId ? { ...m, ...patch } : m)),
    }));
  };

  const handleSend = async (overrideText?: string, overrideMode?: 'generate' | 'refine') => {
    if (busy || profiles.length === 0) return;
    const text = (overrideText !== undefined ? overrideText : inputText).trim();
    const mode = overrideMode || effectiveMode;

    // In refine mode, require either text or annotations
    if (mode === 'refine' && !text && annotations.length === 0) return;

    const attachedAnns = annotations.length > 0 ? [...annotations] : undefined;
    const userMsgId = `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const assistantMsgId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const startedAt = Date.now();

    const displayUserText =
      text ||
      (attachedAnns && attachedAnns.length > 0
        ? `请按以上 ${attachedAnns.length} 条画布批注便签处理`
        : '请完整汉化当前贴图中的所有英文文本');

    const userMsg: ChatMessage = {
      id: userMsgId,
      role: 'user',
      mode,
      text: displayUserText,
      annotations: attachedAnns,
      startedAt,
    };

    appendMessages([
      userMsg,
      {
        id: assistantMsgId,
        role: 'assistant',
        mode,
        text: '',
        status: 'pending',
        startedAt: startedAt + 1,
      },
    ]);
    void api.saveChatMessage(projectId, texId, chatMessageToRecord(userMsg)).catch(() => {});

    if (overrideText === undefined) {
      setInputText('');
    }

    const res =
      mode === 'refine' ? await onRefine(text, scriptCode) : await onGenerate(text);

    const elapsedSec = (Date.now() - startedAt) / 1000;

    if (!res.ok) {
      const errMsg: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        mode,
        status: 'error',
        startedAt: startedAt + 1,
        elapsedSec,
        thinking: res.thinking || '',
        stdout: res.stdout || '',
        stderr: res.stderr || res.detail || '执行失败',
        retried: res.retried,
        text:
          res.reply_text ||
          res.detail ||
          '本次生成的 Python 脚本执行出错，你可以切换到「Python 脚本」面板查看报错并手动运行，或继续发送指令让我修复。',
      };
      updateMessage(assistantMsgId, errMsg);
      void api.saveChatMessage(projectId, texId, chatMessageToRecord(errMsg)).catch(() => {});
      return;
    }

    const vNum = res.version?.version_num;
    const changedPx = res.diff_stats?.changed_pixels;
    const fallbackSummary =
      mode === 'refine'
        ? `已根据你的批注与要求完成返修并渲染为 v${vNum ?? '?'}。${
            changedPx !== undefined ? `（共改动 ${changedPx.toLocaleString()} 个像素）` : ''
          }`
        : `已完成像素级汉化并渲染为 v${vNum ?? '?'}。${
            changedPx !== undefined ? `（共改动 ${changedPx.toLocaleString()} 个像素）` : ''
          }`;

    const doneMsg: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      mode,
      status: 'done',
      startedAt: startedAt + 1,
      elapsedSec,
      thinking: res.thinking || '',
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      retried: res.retried,
      versionNum: vNum,
      versionId: res.version?.id,
      changedPixels: changedPx,
      auditIssues: res.version?.audit_issues || [],
      text: res.reply_text || fallbackSummary,
    };
    updateMessage(assistantMsgId, doneMsg);
    void api.saveChatMessage(projectId, texId, chatMessageToRecord(doneMsg)).catch(() => {});
    setForceGenerate(false);
  };

  const canSend =
    !busy &&
    profiles.length > 0 &&
    (effectiveMode === 'generate' || Boolean(inputText.trim()) || annotations.length > 0);

  return (
    <aside className="flex h-full min-h-0 w-full shrink-0 flex-col overflow-hidden border-l border-slate-800 bg-[#131620] lg:w-96">
      {/* Top Tabs */}
      <div className="grid shrink-0 grid-cols-3 border-b border-slate-800 text-xs">
        <button
          onClick={() => setTab('ai')}
          className={`flex items-center justify-center gap-1 py-2.5 font-medium ${
            tab === 'ai' ? 'border-b-2 border-amber-400 text-amber-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" /> Agent 对话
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

      {/* Agent Chat Tab */}
      {tab === 'ai' && (
        <div className="flex min-h-0 flex-1 flex-col text-xs">
          {/* Compact Model Selector Header */}
          <div className="flex shrink-0 items-center gap-1.5 border-b border-slate-800/80 bg-[#11141e] px-3 py-2">
            <Bot className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <select
              value={selectedProfileId}
              onChange={(e) => onSelectProfileId(e.target.value)}
              className="min-w-0 flex-1 rounded border border-slate-700/80 bg-[#0c0f16] px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-amber-500"
            >
              {profiles.length === 0 && <option value="">尚未配置 API（请点击右上角设置）</option>}
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.model})
                </option>
              ))}
            </select>
            {messages.length > 0 && (
              <button
                onClick={() => {
                  setChatByTexId((prev) => ({ ...prev, [texId]: [] }));
                  void api.clearChat(projectId, texId).catch(() => {});
                }}
                disabled={busy}
                title="清空当前贴图对话记录"
                className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-30"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Scrollable Conversation Stream */}
          <div ref={scrollRef} className="flex-1 space-y-3.5 overflow-y-auto px-3 py-3">
            {messages.length === 0 ? (
              <div className="space-y-3 pt-2">
                <div className="rounded-xl border border-slate-800 bg-[#171b26] p-3.5">
                  <div className="flex items-center gap-2 text-slate-100">
                    <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-amber-500/20 text-amber-400">
                      <Sparkles className="h-3.5 w-3.5" />
                    </div>
                    <span className="font-semibold">像素汉化 Agent 已就绪</span>
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
                    当前贴图：<span className="font-mono text-slate-200">{texture.pack_rel_path}</span>（{texture.width}×{texture.height}）。
                    {activeVersion
                      ? ` 已有激活版本 v${activeVersion.version_num}，你可以直接在画布上框选批注或发消息继续返修。`
                      : ' 直接在下方发送指令即可自动生成 1-bit 像素汉化脚本并渲染。'}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {!activeVersion ? (
                      <>
                        <button
                          onClick={() => handleSend('', 'generate')}
                          disabled={busy || profiles.length === 0}
                          className="rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-40"
                        >
                          一键完整汉化
                        </button>
                        <button
                          onClick={() =>
                            handleSend('保持原有低透明度，不要提亮或改变文字透明度', 'generate')
                          }
                          disabled={busy || profiles.length === 0}
                          className="rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-700 disabled:opacity-40"
                        >
                          保持原透明度汉化
                        </button>
                        <button
                          onClick={() =>
                            handleSend('保留艺术字大标题原样，仅汉化正文与按钮文字', 'generate')
                          }
                          disabled={busy || profiles.length === 0}
                          className="rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-700 disabled:opacity-40"
                        >
                          保留标题仅译正文
                        </button>
                        <button
                          onClick={() =>
                            handleSend(
                              '只擦除图中所有英文像素文字并用原背景底纹自然修补，不要绘制任何中文，100% 保护所有图标、边框、艺术字标题和插画。',
                              'generate'
                            )
                          }
                          disabled={busy || profiles.length === 0}
                          className="rounded-md border border-cyan-500/40 bg-cyan-500/12 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-40"
                        >
                          仅擦除英文（手动加中文）
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() =>
                            handleSend('检查是否有遗漏未汉化的英文或超出边界的文字并修复', 'refine')
                          }
                          disabled={busy || profiles.length === 0}
                          className="rounded-md border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25 disabled:opacity-40"
                        >
                          自查遗漏与溢出
                        </button>
                        <button
                          onClick={() => handleSend('', 'generate')}
                          disabled={busy || profiles.length === 0}
                          className="rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-700 disabled:opacity-40"
                        >
                          重新从头生成
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {activeVersion && activeVersion.audit_issues.length > 0 && (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
                    <div className="mb-1 flex items-center gap-1.5 font-medium text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5" /> 当前版本 UV 边界告警 ({activeVersion.audit_issues.length})
                    </div>
                    <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-amber-200/90">
                      {activeVersion.audit_issues.map((issue, idx) => (
                        <li key={idx}>{issue}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              messages.map((msg) =>
                msg.role === 'user' ? (
                  <div key={msg.id} className="flex flex-col items-end gap-1">
                    <div className="flex items-center gap-1 text-[10px] text-slate-500">
                      <span>{msg.mode === 'refine' ? '批注返修' : '初次汉化'}</span>
                      <User className="h-3 w-3" />
                    </div>
                    <div className="max-w-[92%] rounded-2xl rounded-tr-sm border border-amber-500/30 bg-amber-500/12 px-3 py-2 text-slate-100">
                      {msg.annotations && msg.annotations.length > 0 && (
                        <div className="mb-2 flex flex-wrap gap-1.5">
                          {msg.annotations.map((ann, idx) => (
                            <div
                              key={ann.id}
                              className="rounded-md border border-rose-400/40 bg-rose-950/60 px-2 py-1 text-[10px] shadow-xs"
                            >
                              <div className="flex items-center gap-1 font-mono text-rose-300">
                                <StickyNote className="h-2.5 w-2.5 shrink-0" />
                                #{idx + 1} ({ann.x},{ann.y}) {ann.w}×{ann.h}
                              </div>
                              <div className="mt-0.5 text-[11px] text-rose-100">{ann.comment}</div>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="whitespace-pre-wrap leading-relaxed">{msg.text}</div>
                    </div>
                  </div>
                ) : (
                  <div key={msg.id} className="flex flex-col items-start gap-1">
                    <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
                      <Bot className="h-3 w-3 text-amber-400" />
                      <span>汉化 Agent</span>
                      {msg.status === 'done' && (
                        <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                      )}
                      {msg.status === 'error' && (
                        <XCircle className="h-3 w-3 text-rose-400" />
                      )}
                    </div>

                    <div className="w-full rounded-2xl rounded-tl-sm border border-slate-800 bg-[#171b26] p-3">
                      <ThinkingAccordion msg={msg} liveElapsed={liveElapsed} />

                      {msg.status !== 'pending' && (
                        <>
                          <div className="whitespace-pre-wrap leading-relaxed text-slate-200">
                            {msg.text}
                          </div>

                          {msg.status === 'error' && msg.stderr && (
                            <div className="mt-2 max-h-32 overflow-y-auto rounded border border-rose-500/40 bg-rose-950/40 p-2 font-mono text-[10px] leading-snug text-rose-300">
                              {msg.stderr}
                            </div>
                          )}

                          {msg.auditIssues && msg.auditIssues.length > 0 && (
                            <div className="mt-2 rounded border border-amber-500/40 bg-amber-500/10 p-2">
                              <div className="mb-1 flex items-center gap-1 text-[11px] font-medium text-amber-300">
                                <AlertTriangle className="h-3 w-3" /> UV 边界告警 ({msg.auditIssues.length})
                              </div>
                              <ul className="list-disc space-y-0.5 pl-4 text-[10px] text-amber-200/90">
                                {msg.auditIssues.map((issue, idx) => (
                                  <li key={idx}>{issue}</li>
                                ))}
                              </ul>
                            </div>
                          )}

                          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                            {msg.versionNum !== undefined && (
                              <button
                                onClick={() => msg.versionId && onRollback(msg.versionId)}
                                disabled={!msg.versionId || activeVersion?.id === msg.versionId}
                                className={`rounded px-2 py-0.5 font-mono text-[10px] ${
                                  activeVersion?.id === msg.versionId
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                                }`}
                              >
                                v{msg.versionNum}
                                {activeVersion?.id === msg.versionId ? ' · 当前激活' : ' · 切换至此版本'}
                              </button>
                            )}
                            <button
                              onClick={() => setTab('script')}
                              className="flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700 hover:text-white"
                            >
                              <Code2 className="h-3 w-3" /> 查看脚本
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                )
              )
            )}
          </div>

          {/* Bottom Agent Composer (with attached sticky-note annotations) */}
          <div className="shrink-0 border-t border-slate-800 bg-[#11141e] p-2.5">
            <div className="rounded-xl border border-slate-700/80 bg-[#0d1017] transition focus-within:border-amber-500/70">
              {/* Sticky-note annotations strip */}
              {annotations.length > 0 && (
                <div className="border-b border-slate-800/90 px-2.5 py-2">
                  <div className="mb-1 flex items-center justify-between text-[10px]">
                    <span className="flex items-center gap-1 font-medium text-amber-300">
                      <StickyNote className="h-3 w-3" />
                      已附带画布批注便签 ({annotations.length})
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleSend()}
                        disabled={!canSend}
                        className="flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 font-medium text-amber-200 hover:bg-amber-500/30 disabled:opacity-40"
                      >
                        <Send className="h-2.5 w-2.5" /> 立即发送
                      </button>
                      <button
                        onClick={onClearAnnotations}
                        className="text-slate-500 hover:text-rose-300"
                      >
                        清空
                      </button>
                    </div>
                  </div>
                  <div className="flex max-h-20 flex-wrap gap-1 overflow-y-auto">
                    {annotations.map((ann, idx) => (
                      <div
                        key={ann.id}
                        className="group flex max-w-full items-start gap-1.5 rounded-md border border-amber-400/35 bg-amber-500/12 px-2 py-1 text-[11px] shadow-xs"
                      >
                        <div className="min-w-0">
                          <span className="mr-1 font-mono text-[10px] font-semibold text-amber-300">
                            #{idx + 1}
                          </span>
                          <span className="font-mono text-[9px] text-amber-200/70">
                            ({ann.x},{ann.y}) {ann.w}×{ann.h}
                          </span>
                          <div className="truncate text-[11px] text-slate-100" title={ann.comment}>
                            {ann.comment}
                          </div>
                        </div>
                        <button
                          onClick={() => onRemoveAnnotation(ann.id)}
                          title="移除此便签"
                          className="mt-0.5 shrink-0 rounded p-0.5 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Text Input */}
              <textarea
                rows={2}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (canSend) handleSend();
                  }
                }}
                placeholder={
                  effectiveMode === 'refine'
                    ? annotations.length > 0
                      ? '可补充说明，或直接回车发送批注便签让 Agent 返修...'
                      : '输入修改意见，或在画布点「批注」框选局部问题...'
                    : '输入汉化要求（留空直接发送则按默认 SKILL 完整汉化）...'
                }
                className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-xs text-slate-100 placeholder-slate-500 outline-none"
              />

              {/* Composer Footer */}
              <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1">
                <div className="flex items-center gap-1.5">
                  {activeVersion ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setForceGenerate((v) => !v)}
                        title="切换「基于当前版本返修」或「忽略当前版本重新从头生成」"
                        className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium transition ${
                          effectiveMode === 'refine'
                            ? 'bg-rose-500/20 text-rose-300 hover:bg-rose-500/30'
                            : 'bg-amber-500/20 text-amber-300 hover:bg-amber-500/30'
                        }`}
                      >
                        <RefreshCw className="h-2.5 w-2.5" />
                        {effectiveMode === 'refine' ? `返修 v${activeVersion.version_num}` : '从头生成'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          if (!confirm(`确定一键清除该贴图的全部 ${versions.length} 个旧版本与对话记录，恢复未汉化原图吗？`)) {
                            return;
                          }
                          await onClearVersions();
                          setChatByTexId((prev) => ({ ...prev, [texture.id]: [] }));
                          setForceGenerate(false);
                        }}
                        title="一键清除该贴图全部旧版本与历史脚本，恢复未汉化原图，避免 AI 继续沿用旧版错误"
                        className="flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-rose-500/20 hover:text-rose-300 disabled:opacity-40"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                        清除旧版
                      </button>
                    </>
                  ) : (
                    <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-300">
                      初次汉化
                    </span>
                  )}
                  <span className="hidden text-[10px] text-slate-500 sm:inline">Enter 发送 · Shift+Enter 换行</span>
                </div>

                <button
                  onClick={() => handleSend()}
                  disabled={!canSend}
                  title={effectiveMode === 'refine' ? '发送返修指令' : '发送生成指令'}
                  className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-35 ${
                    effectiveMode === 'refine'
                      ? 'bg-rose-500 text-white hover:bg-rose-400'
                      : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                  }`}
                >
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  发送
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Python Script Tab */}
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

      {/* Versions Tab */}
      {tab === 'versions' && (
        <div className="flex-1 space-y-2 overflow-y-auto p-3 text-xs">
          {versions.length > 0 && (
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#141722] px-3 py-2">
              <span className="text-[11px] text-slate-400">共 {versions.length} 个版本快照</span>
              <button
                disabled={busy}
                onClick={async () => {
                  if (!confirm(`确定一键清除该贴图的全部 ${versions.length} 个旧版本与对话记录，恢复未汉化原图吗？`)) {
                    return;
                  }
                  await onClearVersions();
                  setChatByTexId((prev) => ({ ...prev, [texture.id]: [] }));
                  setForceGenerate(false);
                }}
                className="flex items-center gap-1 rounded bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/25 disabled:opacity-40"
              >
                <Trash2 className="h-3 w-3" /> 一键清除旧版本
              </button>
            </div>
          )}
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
