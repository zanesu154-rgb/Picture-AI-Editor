import { useCallback, useEffect, useState } from 'react';
import {
  BookText,
  Download,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  Image as ImageIcon,
  KeyRound,
  Package,
  Sparkles,
  Trash2,
  Type,
} from 'lucide-react';
import {
  AgentTurnResult,
  AnnotationBox,
  api,
  ApiProfile,
  getApiBase,
  ProjectDetail,
  ProjectSummary,
  setApiBase,
  TextureItem,
  TextureVersion,
} from './api/client';
import { InteractiveSimulator } from './components/InteractiveSimulator/InteractiveSimulator';
import { FontsModal } from './components/Modals/FontsModal';
import { ImportModal } from './components/Modals/ImportModal';
import { SettingsModal } from './components/Modals/SettingsModal';
import { SkillsModal } from './components/Modals/SkillsModal';
import { PreviewCanvas } from './components/PreviewCanvas/PreviewCanvas';
import { ResourceSidebar } from './components/Sidebar/ResourceSidebar';
import { WorkbenchPanel } from './components/WorkbenchPanel/WorkbenchPanel';

export default function App() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [selectedTexId, setSelectedTexId] = useState<string | null>(null);
  const [versions, setVersions] = useState<TextureVersion[]>([]);
  const [profiles, setProfiles] = useState<ApiProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState('');

  const [annotations, setAnnotations] = useState<AnnotationBox[]>([]);
  const [scriptCode, setScriptCode] = useState('');
  const [lastError, setLastError] = useState('');
  const [busy, setBusy] = useState(false);
  const [visionTriageBusy, setVisionTriageBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<'sidebar' | 'canvas' | 'agent'>('canvas');
  const isGitHubPages = typeof window !== 'undefined' && window.location.hostname.endsWith('github.io');
  const [backendBase, setBackendBase] = useState(() => getApiBase());
  const [backendDraft, setBackendDraft] = useState(() => getApiBase());

  // Modals
  const [showSettings, setShowSettings] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [showFonts, setShowFonts] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showSimulator, setShowSimulator] = useState(false);
  const [showSimMenu, setShowSimMenu] = useState(false);
  const [interactiveItems, setInteractiveItems] = useState<
    { identifier: string; display_name: string; icon_texture_id: string | null }[]
  >([]);
  const [activeSimItem, setActiveSimItem] = useState<{
    identifier: string;
    display_name: string;
  } | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 4000);
  };

  const loadProfiles = useCallback(async () => {
    const list = await api.listProfiles();
    setProfiles(list);
    if (list.length > 0 && !list.some((p) => p.id === selectedProfileId)) {
      const def = list.find((p) => p.is_default) || list[0];
      setSelectedProfileId(def.id);
    }
  }, [selectedProfileId]);

  const loadProjects = useCallback(async () => {
    const list = await api.listProjects();
    setProjects(list);
    return list;
  }, []);

  const openProject = useCallback(async (projectId: string, keepTexId?: string | null) => {
    const detail = await api.getProject(projectId);
    setProject(detail);
    if (keepTexId && detail.textures.some((t) => t.id === keepTexId)) {
      setSelectedTexId(keepTexId);
    } else if (detail.textures.length > 0) {
      setSelectedTexId(detail.textures[0].id);
    } else {
      setSelectedTexId(null);
    }
  }, []);

  useEffect(() => {
    if (!project?.id) {
      setInteractiveItems([]);
      return;
    }
    api
      .listInteractiveGuidebooks(project.id)
      .then((res) => setInteractiveItems(res.items || []))
      .catch(() => setInteractiveItems([]));
  }, [project?.id]);

  useEffect(() => {
    loadProfiles();
    loadProjects().then((list) => {
      if (list.length > 0) {
        openProject(list[0].id);
      }
    });
  }, []);

  const selectedTexture: TextureItem | null =
    project?.textures.find((t) => t.id === selectedTexId) || null;

  const activeVersion: TextureVersion | null =
    versions.find((v) => v.id === selectedTexture?.active_version_id) || versions[0] || null;

  const loadVersions = useCallback(async (projectId: string, textureId: string) => {
    const list = await api.listVersions(projectId, textureId);
    setVersions(list);
    const active = list.find((v) => v.id === selectedTexture?.active_version_id) || list[0];
    setScriptCode(active?.script_code || '');
  }, [selectedTexture?.active_version_id]);

  useEffect(() => {
    setAnnotations([]);
    setLastError('');
    if (project && selectedTexId) {
      loadVersions(project.id, selectedTexId);
    } else {
      setVersions([]);
      setScriptCode('');
    }
  }, [project?.id, selectedTexId]);

  const handleGenerate = async (instruction: string): Promise<AgentTurnResult> => {
    if (!project || !selectedTexture) return { ok: false, detail: '未选择贴图' };
    setBusy(true);
    setLastError('');
    try {
      const res = await api.generate(project.id, selectedTexture.id, {
        user_instruction: instruction,
        profile_id: selectedProfileId || undefined,
        annotations: annotations.map(({ x, y, w, h, comment }) => ({ x, y, w, h, comment })),
      });
      if (!res.ok) {
        if (res.script_code) setScriptCode(res.script_code);
        setLastError(res.stderr || res.detail || '脚本执行失败');
        notify('AI 脚本执行报错，可在对话或脚本面板查看详情');
        return res;
      }
      setAnnotations([]);
      await openProject(project.id, selectedTexture.id);
      await loadVersions(project.id, selectedTexture.id);
      if (res.version) setScriptCode(res.version.script_code);
      notify(`已完成汉化并生成 v${res.version?.version_num}`);
      return res;
    } catch (e) {
      const msg = (e as Error).message;
      setLastError(msg);
      notify(msg);
      return { ok: false, detail: msg, stderr: msg };
    } finally {
      setBusy(false);
    }
  };

  const handleRefine = async (extraInstruction: string, currentScript: string): Promise<AgentTurnResult> => {
    if (!project || !selectedTexture) return { ok: false, detail: '未选择贴图' };
    setBusy(true);
    setLastError('');
    try {
      const res = await api.refine(project.id, selectedTexture.id, {
        annotations: annotations.map(({ x, y, w, h, comment }) => ({ x, y, w, h, comment })),
        extra_instruction: extraInstruction,
        current_script: currentScript || undefined,
        profile_id: selectedProfileId || undefined,
      });
      if (!res.ok) {
        if (res.script_code) setScriptCode(res.script_code);
        setLastError(res.stderr || res.detail || '返修脚本执行失败');
        notify('返修脚本执行报错，可在对话或脚本面板查看详情');
        return res;
      }
      setAnnotations([]);
      await openProject(project.id, selectedTexture.id);
      await loadVersions(project.id, selectedTexture.id);
      if (res.version) setScriptCode(res.version.script_code);
      notify(`批注返修完成，已更新至 v${res.version?.version_num}`);
      return res;
    } catch (e) {
      const msg = (e as Error).message;
      setLastError(msg);
      notify(msg);
      return { ok: false, detail: msg, stderr: msg };
    } finally {
      setBusy(false);
    }
  };

  const handleRunScript = async (code: string) => {
    if (!project || !selectedTexture) return;
    setBusy(true);
    setLastError('');
    try {
      const res = await api.runScript(project.id, selectedTexture.id, code);
      if (!res.ok) {
        setLastError(res.stderr || res.detail || '脚本执行失败');
        return;
      }
      await openProject(project.id, selectedTexture.id);
      await loadVersions(project.id, selectedTexture.id);
      notify(`脚本运行成功，已保存 v${res.version?.version_num}`);
    } catch (e) {
      setLastError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSavePixelEdit = async (pngBlob: Blob) => {
    if (!project || !selectedTexture) return;
    const res = await api.savePixelEdit(project.id, selectedTexture.id, pngBlob);
    await openProject(project.id, selectedTexture.id);
    await loadVersions(project.id, selectedTexture.id);
    notify(`像素画笔微调已保存为 v${res.version.version_num}`);
  };

  const handleRollback = async (versionId: string) => {
    if (!project || !selectedTexture) return;
    const res = await api.rollback(project.id, selectedTexture.id, versionId);
    await openProject(project.id, selectedTexture.id);
    await loadVersions(project.id, selectedTexture.id);
    setScriptCode(res.version.script_code);
    notify(`已回退到 v${res.version.version_num}`);
  };

  const handleClearVersions = async () => {
    if (!project || !selectedTexture) return;
    await api.clearVersions(project.id, selectedTexture.id);
    setVersions([]);
    setScriptCode('');
    setAnnotations([]);
    setLastError('');
    await openProject(project.id, selectedTexture.id);
    notify('已清除全部旧版本，恢复为未汉化原图（下次发送将全新生成）');
  };

  const handleVisionTriage = async () => {
    if (!project) return;
    setVisionTriageBusy(true);
    try {
      const res = await api.runVisionTriage(project.id, undefined, selectedProfileId || undefined);
      await openProject(project.id, selectedTexId);
      notify(`AI 视觉复筛完成，已更新 ${res.updated.length} 张贴图分类`);
    } catch (e) {
      notify(`AI 筛图失败：${(e as Error).message}`);
    } finally {
      setVisionTriageBusy(false);
    }
  };

  const handleDeleteProject = async () => {
    if (!project) return;
    if (!confirm(`确定删除项目「${project.name}」及其所有本地快照吗？`)) return;
    await api.deleteProject(project.id);
    const list = await loadProjects();
    if (list.length > 0) {
      await openProject(list[0].id);
    } else {
      setProject(null);
      setSelectedTexId(null);
    }
  };

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-[#0f1117] text-slate-100">
      {/* Top Header */}
      <header className="flex h-11 shrink-0 items-center justify-between gap-1.5 overflow-x-auto border-b border-slate-800 bg-[#141722] px-2 lg:h-12 lg:overflow-visible lg:px-4">
        <div className="flex shrink-0 items-center gap-1.5 lg:gap-3">
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/20 text-amber-400">
              <Package className="h-4 w-4" />
            </div>
            <span className="hidden text-sm font-bold tracking-tight text-slate-100 xl:inline">
              MCBE 图鉴与 UI 贴图 AI 汉化工作台
            </span>
          </div>

          <div className="hidden h-4 w-px bg-slate-800 xl:block" />

          {/* Project selector */}
          <div className="flex shrink-0 items-center gap-1">
            <select
              value={project?.id || ''}
              onChange={(e) => e.target.value && openProject(e.target.value)}
              className="max-w-[105px] rounded-md border border-slate-700 bg-[#0d1017] px-1.5 py-1 text-xs text-slate-200 outline-none focus:border-amber-500 sm:max-w-[200px] sm:px-2"
            >
              {projects.length === 0 && <option value="">暂无项目 — 请导入附加包</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.localized_count}/{p.texture_count})
                </option>
              ))}
            </select>
            <button
              onClick={() => setShowImport(true)}
              title="导入附加包"
              className="flex shrink-0 items-center gap-1 rounded-md bg-amber-500 px-2 py-1 text-xs font-semibold text-slate-950 hover:bg-amber-400 sm:px-2.5"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">导入附加包</span>
            </button>
            {project && (
              <button
                onClick={handleDeleteProject}
                title="删除当前项目"
                className="shrink-0 rounded p-1 text-slate-500 hover:bg-rose-500/20 hover:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Right actions */}
        <div className="flex shrink-0 items-center gap-1 text-xs sm:gap-1.5 lg:gap-2">
          {project && interactiveItems.length === 0 && (
            <button
              onClick={() => {
                setActiveSimItem(null);
                setShowSimulator(true);
              }}
              className="flex items-center gap-1 rounded-md border border-purple-500/40 bg-purple-500/10 px-2 py-1 font-medium text-purple-300 hover:bg-purple-500/25 sm:px-2.5"
              title="打开游戏内交互模拟器"
            >
              <Gamepad2 className="h-3.5 w-3.5 text-purple-300" />
              <span className="hidden sm:inline">游戏内交互模拟</span>
            </button>
          )}
          {project && interactiveItems.length === 1 && (
            <button
              onClick={() => {
                setActiveSimItem(interactiveItems[0]);
                setShowSimulator(true);
              }}
              className="flex items-center gap-1.5 rounded-md border border-purple-500/60 bg-purple-500/20 px-2 py-1 font-medium text-purple-200 hover:bg-purple-500/30 sm:px-2.5"
              title={`触发物品 ${interactiveItems[0].identifier} 打开游戏内画面`}
            >
              {interactiveItems[0].icon_texture_id ? (
                <img
                  src={api.thumbImageUrl(project.id, interactiveItems[0].icon_texture_id)}
                  alt=""
                  className="pixelated h-4 w-4 object-contain"
                />
              ) : (
                <Gamepad2 className="h-3.5 w-3.5 text-purple-300" />
              )}
              <span className="hidden sm:inline">使用「{interactiveItems[0].display_name}」</span>
            </button>
          )}
          {project && interactiveItems.length > 1 && (
            <div className="relative">
              <button
                onClick={() => setShowSimMenu((v) => !v)}
                className="flex items-center gap-1 rounded-md border border-purple-500/60 bg-purple-500/20 px-2 py-1 font-medium text-purple-200 hover:bg-purple-500/30 sm:px-2.5"
              >
                <Gamepad2 className="h-3.5 w-3.5 text-purple-300" />
                <span className="hidden sm:inline">触发图鉴物品 ({interactiveItems.length}) ▾</span>
                <span className="sm:hidden">({interactiveItems.length})▾</span>
              </button>
              {showSimMenu && (
                <div
                  onMouseLeave={() => setShowSimMenu(false)}
                  className="absolute right-0 top-9 z-30 w-56 rounded-lg border border-purple-500/40 bg-[#171b26] p-1.5 shadow-xl"
                >
                  {interactiveItems.map((item) => (
                    <button
                      key={item.identifier}
                      onClick={() => {
                        setActiveSimItem(item);
                        setShowSimMenu(false);
                        setShowSimulator(true);
                      }}
                      className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-xs text-slate-200 hover:bg-purple-500/20"
                    >
                      {item.icon_texture_id ? (
                        <img
                          src={api.thumbImageUrl(project.id, item.icon_texture_id)}
                          alt=""
                          className="pixelated h-4 w-4 shrink-0 object-contain"
                        />
                      ) : (
                        <Gamepad2 className="h-3.5 w-3.5 shrink-0 text-purple-300" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-slate-100">使用「{item.display_name}」</div>
                        <div className="truncate font-mono text-[10px] text-slate-400">{item.identifier}</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <button
            onClick={() => setShowFonts(true)}
            title="字体管理"
            className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 px-2 py-1 text-slate-200 hover:bg-slate-700 sm:px-2.5"
          >
            <Type className="h-3.5 w-3.5 text-sky-400" />
            <span className="hidden md:inline">字体管理</span>
          </button>
          <button
            onClick={() => setShowSkills(true)}
            title="SKILL.md 规范管理"
            className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 px-2 py-1 text-slate-200 hover:bg-slate-700 sm:px-2.5"
          >
            <BookText className="h-3.5 w-3.5 text-emerald-400" />
            <span className="hidden md:inline">SKILL.md</span>
          </button>
          <button
            onClick={() => setShowSettings(true)}
            title="API 设置"
            className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 px-2 py-1 text-slate-200 hover:bg-slate-700 sm:px-2.5"
          >
            <KeyRound className="h-3.5 w-3.5 text-amber-400" />
            <span className="hidden md:inline">API 设置</span>
          </button>

          {project && (
            <div className="relative">
              <button
                onClick={() => setShowExportMenu((v) => !v)}
                title="导出资源包"
                className="flex items-center gap-1 rounded-md bg-emerald-500 px-2 py-1 font-semibold text-slate-950 hover:bg-emerald-400 sm:px-3"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">导出资源包</span>
              </button>
              {showExportMenu && (
                <div
                  onMouseLeave={() => setShowExportMenu(false)}
                  className="absolute right-0 top-9 z-30 w-56 rounded-lg border border-slate-700 bg-[#171b26] p-1.5 shadow-xl"
                >
                  <a
                    href={api.exportUrl(project.id, 'full_mcaddon')}
                    className="block rounded px-3 py-2 text-xs text-slate-200 hover:bg-slate-800"
                  >
                    导出完整 .mcaddon（原结构回写）
                  </a>
                  <a
                    href={api.exportUrl(project.id, 'full_zip')}
                    className="block rounded px-3 py-2 text-xs text-slate-200 hover:bg-slate-800"
                  >
                    导出完整 .zip 压缩包
                  </a>
                  <a
                    href={api.exportUrl(project.id, 'override_mcpack')}
                    className="block rounded px-3 py-2 text-xs text-amber-300 hover:bg-slate-800"
                  >
                    仅导出汉化覆盖 .mcpack
                  </a>
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      {/* GitHub Pages remote backend connection banner (hidden when already connected or self-hosted) */}
      {isGitHubPages && !backendBase && (
        <div className="flex flex-wrap items-center justify-center gap-2 border-b border-amber-500/40 bg-amber-950/35 px-3 py-2 text-xs text-amber-200">
          <span>当前为 GitHub Pages 静态前端，请填写你的 Railway 后端地址以启用完整功能：</span>
          <input
            value={backendDraft}
            onChange={(e) => setBackendDraft(e.target.value)}
            placeholder="https://xxx.up.railway.app"
            className="w-64 rounded border border-amber-500/50 bg-[#0d1017] px-2.5 py-1 font-mono text-xs text-slate-100 outline-none focus:border-amber-400"
          />
          <button
            onClick={() => {
              const cleaned = backendDraft.trim().replace(/\/+$/, '');
              if (!/^https?:\/\//i.test(cleaned)) {
                notify('请输入以 http:// 或 https:// 开头的后端地址');
                return;
              }
              setApiBase(cleaned);
              setBackendBase(cleaned);
              window.location.reload();
            }}
            className="rounded bg-amber-500 px-3 py-1 font-semibold text-slate-950 hover:bg-amber-400"
          >
            连接后端
          </button>
        </div>
      )}

      {/* Main workspace: 3 columns on lg+, single active pane + bottom nav on mobile/tablet */}
      {project ? (
        <>
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <div
              className={`${
                mobilePane === 'sidebar' ? 'flex w-full' : 'hidden'
              } min-h-0 flex-1 lg:flex lg:w-auto lg:flex-none`}
            >
              <ResourceSidebar
                project={project}
                selectedTexture={selectedTexture}
                onSelectTexture={(t) => {
                  setSelectedTexId(t.id);
                  setMobilePane('canvas');
                }}
                onProjectRefresh={() => openProject(project.id, selectedTexId)}
                onVisionTriage={handleVisionTriage}
                visionTriageBusy={visionTriageBusy}
              />
            </div>
            <div
              className={`${
                mobilePane === 'canvas' ? 'flex w-full' : 'hidden'
              } min-h-0 min-w-0 flex-1 lg:flex`}
            >
              <PreviewCanvas
                projectId={project.id}
                texture={selectedTexture}
                allTextures={project.textures}
                activeVersion={activeVersion}
                annotations={annotations}
                selectedProfileId={selectedProfileId}
                onAddAnnotation={(ann) => setAnnotations((prev) => [...prev, ann])}
                onRemoveAnnotation={(id) => setAnnotations((prev) => prev.filter((a) => a.id !== id))}
                onSavePixelEdit={handleSavePixelEdit}
              />
            </div>
            <div
              className={`${
                mobilePane === 'agent' ? 'flex w-full' : 'hidden'
              } min-h-0 flex-1 lg:flex lg:w-auto lg:flex-none`}
            >
              <WorkbenchPanel
                projectId={project.id}
                texture={selectedTexture}
                profiles={profiles}
                selectedProfileId={selectedProfileId}
                onSelectProfileId={setSelectedProfileId}
                versions={versions}
                activeVersion={activeVersion}
                annotations={annotations}
                onRemoveAnnotation={(id) => setAnnotations((prev) => prev.filter((a) => a.id !== id))}
                onClearAnnotations={() => setAnnotations([])}
                onGenerate={handleGenerate}
                onRefine={handleRefine}
                onRunScript={handleRunScript}
                onRollback={handleRollback}
                onClearVersions={handleClearVersions}
                busy={busy}
                scriptCode={scriptCode}
                onScriptCodeChange={setScriptCode}
                lastError={lastError}
              />
            </div>
          </div>

          {/* Mobile/Tablet Bottom Navigation Bar */}
          <nav className="grid shrink-0 grid-cols-3 border-t border-slate-800 bg-[#141722] pb-[env(safe-area-inset-bottom)] text-xs lg:hidden">
            <button
              onClick={() => setMobilePane('sidebar')}
              className={`flex flex-col items-center justify-center gap-0.5 py-2 ${
                mobilePane === 'sidebar' ? 'text-amber-400' : 'text-slate-400'
              }`}
            >
              <FolderOpen className="h-4 w-4" />
              <span className="text-[11px] font-medium">贴图列表</span>
            </button>
            <button
              onClick={() => setMobilePane('canvas')}
              className={`flex flex-col items-center justify-center gap-0.5 py-2 ${
                mobilePane === 'canvas' ? 'text-amber-400' : 'text-slate-400'
              }`}
            >
              <ImageIcon className="h-4 w-4" />
              <span className="text-[11px] font-medium">画布预览</span>
            </button>
            <button
              onClick={() => setMobilePane('agent')}
              className={`relative flex flex-col items-center justify-center gap-0.5 py-2 ${
                mobilePane === 'agent' ? 'text-amber-400' : 'text-slate-400'
              }`}
            >
              <Sparkles className="h-4 w-4" />
              <span className="text-[11px] font-medium">Agent 对话</span>
              {annotations.length > 0 && (
                <span className="absolute right-6 top-1 rounded-full bg-rose-500 px-1.5 text-[9px] font-bold text-white">
                  {annotations.length}
                </span>
              )}
              {busy && (
                <span className="absolute right-5 top-1.5 h-2 w-2 animate-ping rounded-full bg-amber-400" />
              )}
            </button>
          </nav>
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <div className="max-w-md rounded-2xl border border-slate-800 bg-[#141722] p-8 shadow-xl">
            <Package className="mx-auto mb-3 h-10 w-10 text-amber-400" />
            <h1 className="text-lg font-semibold text-slate-100">欢迎使用 MCBE 图鉴与 UI 贴图 AI 汉化工作台</h1>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              拖入 <code className="text-amber-300">.mcaddon</code> / <code className="text-amber-300">.zip</code> 或本地解包目录，自动解析 JSONC UI 继承树、识别实体翻页书图鉴、智能筛选需汉化贴图，并通过「AI 生成 Python 1-bit 渲染脚本」实现像素级精准汉化与批注返修。
            </p>
            <div className="mt-5 flex justify-center gap-3">
              <button
                onClick={() => setShowImport(true)}
                className="flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
              >
                <FolderPlus className="h-4 w-4" /> 导入第一个附加包
              </button>
              <button
                onClick={() => setShowSettings(true)}
                className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-xs text-slate-200 hover:bg-slate-700"
              >
                <KeyRound className="h-4 w-4 text-amber-400" /> 配置大模型 API
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast notification */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 rounded-lg border border-amber-500/40 bg-[#181c28] px-4 py-2.5 text-xs text-amber-200 shadow-2xl">
          {toast}
        </div>
      )}

      {/* Modals */}
      <SettingsModal open={showSettings} onClose={() => setShowSettings(false)} onUpdated={loadProfiles} />
      <SkillsModal open={showSkills} onClose={() => setShowSkills(false)} />
      <FontsModal open={showFonts} onClose={() => setShowFonts(false)} />
      <ImportModal
        open={showImport}
        onClose={() => setShowImport(false)}
        onImported={async (proj) => {
          await loadProjects();
          setProject(proj);
          setSelectedTexId(proj.textures[0]?.id || null);
          notify(`已导入「${proj.name}」，共扫描 ${proj.textures.length} 张贴图`);
        }}
      />
      {project && (
        <InteractiveSimulator
          open={showSimulator}
          projectId={project.id}
          identifier={activeSimItem?.identifier}
          displayName={activeSimItem?.display_name}
          onClose={() => setShowSimulator(false)}
          onJumpToTexture={(tid) => setSelectedTexId(tid)}
        />
      )}
    </div>
  );
}
