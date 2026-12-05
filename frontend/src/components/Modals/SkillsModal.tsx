import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileText,
  Globe,
  Loader2,
  Plus,
  Save,
  Search,
  Share2,
  Star,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import { api, CommunitySkillItem, SkillItem } from '../../api/client';

interface Props {
  open: boolean;
  onClose: () => void;
}

const EMPTY_PUBLISH = {
  title: '',
  filename: '',
  author: '',
  tags: '',
  description: '',
  content: '',
};

export function SkillsModal({ open, onClose }: Props) {
  const [tab, setTab] = useState<'local' | 'community'>('local');

  // Local skills state
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [filename, setFilename] = useState('');
  const [content, setContent] = useState('');

  // Community skills state
  const [communitySkills, setCommunitySkills] = useState<CommunitySkillItem[]>([]);
  const [selectedCommId, setSelectedCommId] = useState<string | null>(null);
  const [commQuery, setCommQuery] = useState('');
  const [commSort, setCommSort] = useState<'downloads' | 'rating' | 'newest'>('downloads');
  const [commLoading, setCommLoading] = useState(false);
  const [showPublish, setShowPublish] = useState(false);
  const [pubForm, setPubForm] = useState(EMPTY_PUBLISH);
  const [pubBusy, setPubBusy] = useState(false);
  const [hoverStar, setHoverStar] = useState(0);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [conflictSkill, setConflictSkill] = useState<CommunitySkillItem | null>(null);

  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const loadLocal = async () => {
    try {
      setErr('');
      const list = await api.listSkills();
      setSkills(list);
      if (!selected && list.length > 0) {
        setSelected(list[0].filename);
        setFilename(list[0].filename);
        setContent(list[0].content);
      }
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const loadCommunity = async (q = commQuery, sort = commSort) => {
    setCommLoading(true);
    try {
      setErr('');
      const list = await api.listCommunitySkills(q, sort);
      setCommunitySkills(list);
      if (list.length > 0 && (!selectedCommId || !list.some((x) => x.id === selectedCommId))) {
        setSelectedCommId(list[0].id);
      } else if (list.length === 0) {
        setSelectedCommId(null);
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setCommLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadLocal();
      void loadCommunity(commQuery, commSort);
      setMsg('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || tab !== 'community') return;
    const t = window.setTimeout(() => {
      void loadCommunity(commQuery, commSort);
    }, 180);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commQuery, commSort, tab]);

  if (!open) return null;

  const activeComm = communitySkills.find((s) => s.id === selectedCommId) || null;

  const handleUploadLocal = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setErr('');
      const saved = await api.uploadSkill(file);
      await loadLocal();
      setSelected(saved.filename);
      setFilename(saved.filename);
      setContent(saved.content);
      setMsg(`已导入 ${saved.filename}`);
    } catch (ex) {
      setErr((ex as Error).message);
    }
  };

  const handleSaveLocal = async () => {
    if (!filename.trim()) return;
    try {
      setErr('');
      const saved = await api.saveSkill(filename.trim(), content, true);
      await loadLocal();
      setSelected(saved.filename);
      setFilename(saved.filename);
      setMsg(`已保存 ${saved.filename}`);
    } catch (ex) {
      setErr((ex as Error).message);
    }
  };

  const handleToggleLocal = async (s: SkillItem) => {
    try {
      setErr('');
      await api.toggleSkill(s.filename, !s.enabled);
      await loadLocal();
    } catch (ex) {
      setErr((ex as Error).message);
    }
  };

  const handleDeleteLocal = async (fname: string) => {
    try {
      setErr('');
      await api.deleteSkill(fname);
      if (selected === fname) {
        setSelected(null);
        setFilename('');
        setContent('');
      }
      await loadLocal();
    } catch (ex) {
      setErr((ex as Error).message);
    }
  };

  const handleShareCurrentToCommunity = () => {
    if (!filename.trim() || !content.trim()) return;
    const baseTitle = filename.replace(/\.md$/i, '');
    setPubForm({
      title: baseTitle,
      filename: filename.trim(),
      author: '',
      tags: '',
      description: '',
      content,
    });
    setTab('community');
    setShowPublish(true);
    setMsg('');
    setErr('');
  };

  const handlePublishFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const baseTitle = file.name.replace(/\.md$/i, '');
    setPubForm((prev) => ({
      ...prev,
      title: prev.title || baseTitle,
      filename: file.name.toLowerCase().endsWith('.md') ? file.name : `${file.name}.md`,
      content: text,
    }));
  };

  const handlePublishSubmit = async () => {
    if (!pubForm.title.trim() || !pubForm.filename.trim() || !pubForm.content.trim()) {
      setErr('请填写标题、文件名和 SKILL.md 内容');
      return;
    }
    setPubBusy(true);
    setErr('');
    try {
      const created = await api.publishCommunitySkill({
        title: pubForm.title.trim(),
        filename: pubForm.filename.trim(),
        author: pubForm.author.trim() || '匿名作者',
        tags: pubForm.tags.trim(),
        description: pubForm.description.trim(),
        content: pubForm.content,
      });
      setShowPublish(false);
      setPubForm(EMPTY_PUBLISH);
      await loadCommunity('', 'newest');
      setCommQuery('');
      setCommSort('newest');
      setSelectedCommId(created.id);
      setMsg(`已发布「${created.title}」到社区 SKILL 广场！`);
    } catch (ex) {
      setErr((ex as Error).message);
    } finally {
      setPubBusy(false);
    }
  };

  const updateCommItem = (updated: CommunitySkillItem) => {
    setCommunitySkills((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
  };

  const handleInstallCommunity = async (
    item: CommunitySkillItem,
    conflictMode: 'error' | 'rename' | 'overwrite' = 'error'
  ) => {
    // Client-side pre-check: if a local SKILL with the same filename exists and user hasn't chosen yet, prompt first
    if (
      conflictMode === 'error' &&
      skills.some((s) => s.filename.toLowerCase() === item.filename.toLowerCase())
    ) {
      setConflictSkill(item);
      setErr('');
      return;
    }
    setInstallingId(item.id);
    setErr('');
    try {
      const res = await api.installCommunitySkill(item.id, conflictMode);
      updateCommItem(res.skill);
      setConflictSkill(null);
      await loadLocal();
      setMsg(
        conflictMode === 'rename'
          ? `已保留原文件，并将社区 SKILL 另存安装为「${res.installed_filename}」`
          : conflictMode === 'overwrite'
            ? `已覆盖替换并启用「${res.installed_filename}」`
            : `已安装并启用「${res.installed_filename}」，可在「本地规范」中随时查看或编辑`
      );
    } catch (ex) {
      const message = (ex as Error).message;
      if (message.includes('本地已存在同名规范')) {
        setConflictSkill(item);
      } else {
        setErr(message);
      }
    } finally {
      setInstallingId(null);
    }
  };

  const handleDownloadCommunity = async (item: CommunitySkillItem) => {
    setErr('');
    try {
      const res = await api.downloadCommunitySkill(item.id);
      updateCommItem(res.skill);
      const blob = new Blob([res.skill.content], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.skill.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMsg(`已下载 ${res.skill.filename}`);
    } catch (ex) {
      setErr((ex as Error).message);
    }
  };

  const handleRateCommunity = async (item: CommunitySkillItem, score: number) => {
    setErr('');
    try {
      const updated = await api.rateCommunitySkill(item.id, score);
      updateCommItem(updated);
      setMsg(`已为「${item.title}」评分 ${score} 星`);
    } catch (ex) {
      setErr((ex as Error).message);
    }
  };

  const handleDeleteCommunity = async (item: CommunitySkillItem) => {
    if (!confirm(`确定删除你发布的社区 SKILL「${item.title}」吗？`)) return;
    setErr('');
    try {
      await api.deleteCommunitySkill(item.id);
      await loadCommunity();
      setMsg(`已删除「${item.title}」`);
    } catch (ex) {
      setErr((ex as Error).message);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2 backdrop-blur-xs sm:p-4">
      <div className="flex h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-700/80 bg-[#151821] shadow-2xl sm:h-[86vh]">
        {/* Header with Local / Community tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-3 sm:px-5 sm:py-3.5">
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <h2 className="text-sm font-semibold text-slate-100 sm:text-base">SKILL.md 规范管理</h2>
            <div className="flex items-center gap-1 rounded-lg bg-[#0d1017] p-0.5 text-xs">
              <button
                onClick={() => {
                  setTab('local');
                  setShowPublish(false);
                }}
                className={`flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                  tab === 'local' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                本地规范 ({skills.length})
              </button>
              <button
                onClick={() => setTab('community')}
                className={`flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                  tab === 'community' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Globe className="h-3.5 w-3.5" />
                社区 SKILL 广场 ({communitySkills.length})
              </button>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {tab === 'local' ? (
              <label className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700 sm:px-3">
                <Upload className="h-3.5 w-3.5" />
                导入 .md
                <input type="file" accept=".md,.txt" onChange={handleUploadLocal} className="hidden" />
              </label>
            ) : (
              <button
                onClick={() => {
                  setShowPublish((v) => !v);
                  setErr('');
                }}
                className="flex items-center gap-1.5 whitespace-nowrap rounded-md bg-amber-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 sm:px-3"
              >
                {showPublish ? <X className="h-3.5 w-3.5" /> : <Upload className="h-3.5 w-3.5" />}
                {showPublish ? '返回广场' : '上传分享 SKILL'}
              </button>
            )}
            <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {err && (
          <div className="border-b border-rose-500/30 bg-rose-500/15 px-3 py-2 text-xs text-rose-200 sm:px-5">
            {err}
          </div>
        )}
        {msg && (
          <div className="flex items-center gap-1.5 border-b border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-300 sm:px-5">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>{msg}</span>
          </div>
        )}

        {/* TAB 1: Local Skills */}
        {tab === 'local' && (
          <div className="flex flex-1 flex-col overflow-hidden sm:grid sm:grid-cols-12">
            <div className="max-h-44 shrink-0 space-y-1.5 overflow-y-auto border-b border-slate-800 p-3 sm:col-span-4 sm:max-h-none sm:border-r sm:border-b-0">
              <button
                onClick={() => {
                  setSelected(null);
                  setFilename('custom-skill.md');
                  setContent('# 自定义规范\n\n- ');
                }}
                className="mb-2 flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-slate-700 py-2 text-xs text-amber-300 hover:border-amber-500/50 hover:bg-amber-500/5"
              >
                <Plus className="h-3.5 w-3.5" /> 新建 SKILL.md
              </button>

              {skills.map((s) => (
                <div
                  key={s.filename}
                  onClick={() => {
                    setSelected(s.filename);
                    setFilename(s.filename);
                    setContent(s.content);
                  }}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 transition ${
                    selected === s.filename
                      ? 'border-amber-500/70 bg-amber-500/10'
                      : 'border-slate-800/80 bg-[#1a1e2a] hover:border-slate-700'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={s.enabled}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => handleToggleLocal(s)}
                    className="accent-amber-500"
                    title="启用/停用注入"
                  />
                  <FileText className="h-4 w-4 shrink-0 text-amber-400/80" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-slate-100">{s.filename}</div>
                    <div className="text-[10px] text-slate-500">
                      {(s.size / 1024).toFixed(1)} KB · {s.enabled ? '已启用' : '已停用'}
                    </div>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteLocal(s.filename);
                    }}
                    className="rounded p-1 text-slate-500 hover:bg-rose-500/20 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3 sm:col-span-8 sm:p-4">
              <div className="mb-2 flex items-center gap-2">
                <input
                  value={filename}
                  onChange={(e) => setFilename(e.target.value)}
                  placeholder="skill-name.md"
                  className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#11141c] px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-amber-500 sm:px-3"
                />
                <button
                  onClick={handleShareCurrentToCommunity}
                  disabled={!filename.trim() || !content.trim()}
                  title="将当前 SKILL 分享发布到社区广场"
                  className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">分享到社区</span>
                </button>
                <button
                  onClick={handleSaveLocal}
                  className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 sm:px-3.5"
                >
                  <Save className="h-3.5 w-3.5" /> 保存规范
                </button>
              </div>
              <textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                spellCheck={false}
                className="min-h-0 flex-1 resize-none rounded-lg border border-slate-800 bg-[#0d1017] p-3 font-mono text-xs leading-relaxed text-slate-200 outline-none focus:border-amber-500/60"
              />
            </div>
          </div>
        )}

        {/* TAB 2: Community SKILL Marketplace */}
        {tab === 'community' && showPublish && (
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">发布分享你的 SKILL.md</h3>
                <p className="text-xs text-slate-400">发布后所有群友与用户都可以在社区广场搜索、一键安装、下载和评分</p>
              </div>
              <label className="flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-800 px-3 py-1.5 text-xs text-amber-300 hover:bg-slate-700">
                <Upload className="h-3.5 w-3.5" />
                从本地导入 .md 自动填充
                <input type="file" accept=".md,.txt" onChange={handlePublishFileImport} className="hidden" />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-slate-400">SKILL 标题 *</label>
                <input
                  value={pubForm.title}
                  onChange={(e) => setPubForm({ ...pubForm, title: e.target.value })}
                  placeholder="例如：图鉴自动框选与防误擦 SKILL"
                  className="w-full rounded-md border border-slate-700 bg-[#11141c] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">保存文件名 (.md) *</label>
                <input
                  value={pubForm.filename}
                  onChange={(e) => setPubForm({ ...pubForm, filename: e.target.value })}
                  placeholder="例如：auto-box-selection.md"
                  className="w-full rounded-md border border-slate-700 bg-[#11141c] px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">作者昵称</label>
                <input
                  value={pubForm.author}
                  onChange={(e) => setPubForm({ ...pubForm, author: e.target.value })}
                  placeholder="你的昵称（选填，默认匿名作者）"
                  className="w-full rounded-md border border-slate-700 bg-[#11141c] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">标签（逗号分隔）</label>
                <input
                  value={pubForm.tags}
                  onChange={(e) => setPubForm({ ...pubForm, tags: e.target.value })}
                  placeholder="例如：自动框选, 图鉴, 羊皮纸, UI"
                  className="w-full rounded-md border border-slate-700 bg-[#11141c] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-slate-400">简短说明 / 适用场景</label>
              <input
                value={pubForm.description}
                onChange={(e) => setPubForm({ ...pubForm, description: e.target.value })}
                placeholder="介绍一下这个 SKILL 解决什么问题、适合哪类贴图..."
                className="w-full rounded-md border border-slate-700 bg-[#11141c] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-amber-500"
              />
            </div>

            <div className="flex min-h-[180px] flex-1 flex-col">
              <label className="mb-1 block text-xs text-slate-400">SKILL.md 正文内容 *</label>
              <textarea
                value={pubForm.content}
                onChange={(e) => setPubForm({ ...pubForm, content: e.target.value })}
                spellCheck={false}
                placeholder="# SKILL 规范正文..."
                className="min-h-[160px] flex-1 resize-none rounded-lg border border-slate-800 bg-[#0d1017] p-3 font-mono text-xs leading-relaxed text-slate-200 outline-none focus:border-amber-500/60"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowPublish(false)}
                className="rounded-md bg-slate-800 px-3.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
              >
                取消
              </button>
              <button
                onClick={handlePublishSubmit}
                disabled={pubBusy || !pubForm.title.trim() || !pubForm.filename.trim() || !pubForm.content.trim()}
                className="flex items-center gap-1.5 rounded-md bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
              >
                {pubBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                立即发布到社区
              </button>
            </div>
          </div>
        )}

        {tab === 'community' && !showPublish && (
          <div className="flex flex-1 flex-col overflow-hidden">
            {/* Search & Sort bar */}
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-800/80 bg-[#11141e] px-3 py-2 sm:px-5">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-slate-700/80 bg-[#0d1017] px-2.5 py-1">
                <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                <input
                  value={commQuery}
                  onChange={(e) => setCommQuery(e.target.value)}
                  placeholder="搜索社区 SKILL 标题、标签、作者..."
                  className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 placeholder-slate-500 outline-none"
                />
              </div>
              <select
                value={commSort}
                onChange={(e) => setCommSort(e.target.value as 'downloads' | 'rating' | 'newest')}
                className="rounded-md border border-slate-700 bg-[#0d1017] px-2.5 py-1 text-xs text-slate-200 outline-none focus:border-amber-500"
              >
                <option value="downloads">按下载量排序</option>
                <option value="rating">按评分排序</option>
                <option value="newest">最新发布</option>
              </select>
            </div>

            <div className="flex flex-1 flex-col overflow-hidden sm:grid sm:grid-cols-12">
              {/* Community list */}
              <div className="max-h-48 shrink-0 space-y-2 overflow-y-auto border-b border-slate-800 p-3 sm:col-span-5 sm:max-h-none sm:border-r sm:border-b-0">
                {commLoading ? (
                  <div className="flex items-center justify-center py-10 text-xs text-slate-400">
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin text-amber-400" /> 加载社区 SKILL...
                  </div>
                ) : communitySkills.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-700 p-6 text-center text-xs text-slate-400">
                    <p>社区广场暂时还没有 SKILL</p>
                    <button
                      onClick={() => setShowPublish(true)}
                      className="mt-2 rounded-md bg-amber-500/20 px-3 py-1.5 text-amber-300 hover:bg-amber-500/30"
                    >
                      成为第一个上传分享的人
                    </button>
                  </div>
                ) : (
                  communitySkills.map((item) => (
                    <div
                      key={item.id}
                      onClick={() => {
                        setSelectedCommId(item.id);
                        setHoverStar(0);
                      }}
                      className={`cursor-pointer rounded-lg border p-3 transition ${
                        selectedCommId === item.id
                          ? 'border-emerald-500/70 bg-emerald-500/10'
                          : 'border-slate-800/90 bg-[#1a1e2a] hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold text-slate-100">{item.title}</div>
                          <div className="mt-0.5 flex items-center gap-2 text-[10px] text-slate-400">
                            <span className="flex items-center gap-0.5 truncate">
                              <User className="h-2.5 w-2.5" /> {item.author}
                            </span>
                            <span className="truncate font-mono text-slate-500">{item.filename}</span>
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-0.5 text-[10px]">
                          <span className="flex items-center gap-0.5 font-medium text-amber-300">
                            <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                            {item.rating_count > 0 ? item.avg_rating.toFixed(1) : '暂无'}
                          </span>
                          <span className="flex items-center gap-0.5 text-slate-400">
                            <Download className="h-2.5 w-2.5" /> {item.downloads}
                          </span>
                        </div>
                      </div>
                      {item.description && (
                        <p className="mt-1.5 line-clamp-2 text-[11px] text-slate-400">{item.description}</p>
                      )}
                      {item.tags.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {item.tags.slice(0, 4).map((t) => (
                            <span
                              key={t}
                              className="rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-sky-300"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* Community detail pane */}
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3 sm:col-span-7 sm:p-4">
                {!activeComm ? (
                  <div className="flex flex-1 items-center justify-center text-xs text-slate-500">
                    在左侧选择一个社区 SKILL 查看详情、下载量、评分并一键安装
                  </div>
                ) : (
                  <>
                    <div className="mb-3 space-y-2 rounded-lg border border-slate-800 bg-[#11141c] p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <h3 className="text-sm font-semibold text-slate-100">{activeComm.title}</h3>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                            <span className="flex items-center gap-1">
                              <User className="h-3 w-3 text-slate-500" /> {activeComm.author}
                            </span>
                            <span className="font-mono text-slate-500">{activeComm.filename}</span>
                            <span>{(activeComm.size / 1024).toFixed(1)} KB</span>
                            <span className="flex items-center gap-1 font-medium text-emerald-300">
                              <Download className="h-3 w-3" /> 下载量: {activeComm.downloads}
                            </span>
                          </div>
                        </div>
                        {activeComm.is_mine && (
                          <button
                            onClick={() => handleDeleteCommunity(activeComm)}
                            title="删除我发布的 SKILL"
                            className="rounded p-1.5 text-slate-500 hover:bg-rose-500/20 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      {activeComm.description && (
                        <p className="text-xs leading-relaxed text-slate-300">{activeComm.description}</p>
                      )}

                      {activeComm.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {activeComm.tags.map((t) => (
                            <span
                              key={t}
                              className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-sky-300"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Rating + Install/Download Actions */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5">
                        <div className="flex items-center gap-1.5">
                          <div
                            className="flex items-center gap-0.5"
                            onMouseLeave={() => setHoverStar(0)}
                          >
                            {[1, 2, 3, 4, 5].map((star) => {
                              const lit = (hoverStar || activeComm.my_rating || Math.round(activeComm.avg_rating)) >= star;
                              return (
                                <button
                                  key={star}
                                  onMouseEnter={() => setHoverStar(star)}
                                  onClick={() => void handleRateCommunity(activeComm, star)}
                                  title={`给 ${star} 星`}
                                  className="p-0.5 transition hover:scale-110"
                                >
                                  <Star
                                    className={`h-4 w-4 ${
                                      lit ? 'fill-amber-400 text-amber-400' : 'text-slate-600'
                                    }`}
                                  />
                                </button>
                              );
                            })}
                          </div>
                          <span className="text-xs font-medium text-amber-300">
                            {activeComm.rating_count > 0 ? `${activeComm.avg_rating.toFixed(1)} 分` : '暂无评分'}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            ({activeComm.rating_count} 人评分{activeComm.my_rating > 0 ? ` · 你评了 ${activeComm.my_rating}★` : ' · 点星星评分'})
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            onClick={() => void handleDownloadCommunity(activeComm)}
                            className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                          >
                            <Download className="h-3.5 w-3.5" /> 下载 .md
                          </button>
                          <button
                            onClick={() => void handleInstallCommunity(activeComm, 'error')}
                            disabled={installingId === activeComm.id}
                            className="flex items-center gap-1 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                          >
                            {installingId === activeComm.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Plus className="h-3.5 w-3.5" />
                            )}
                            一键安装到工作台
                          </button>
                        </div>
                      </div>

                      {conflictSkill?.id === activeComm.id && (
                        <div className="mt-2 rounded-md border border-amber-500/50 bg-amber-500/12 p-2.5 text-xs">
                          <div className="font-medium text-amber-200">
                            本地已存在同名规范 <code className="rounded bg-slate-900/70 px-1 text-amber-300">{activeComm.filename}</code>，默认保留原文件不覆盖：
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <button
                              onClick={() => void handleInstallCommunity(activeComm, 'rename')}
                              disabled={installingId === activeComm.id}
                              className="rounded-md bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                            >
                              保留原文件并另存安装（推荐）
                            </button>
                            <button
                              onClick={() => void handleInstallCommunity(activeComm, 'overwrite')}
                              disabled={installingId === activeComm.id}
                              className="rounded-md border border-rose-500/60 bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/35 disabled:opacity-50"
                            >
                              明确覆盖替换原文件
                            </button>
                            <button
                              onClick={() => setConflictSkill(null)}
                              className="rounded-md bg-slate-800 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="mb-1 text-[11px] font-medium text-slate-400">SKILL.md 内容预览</div>
                    <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-[#0d1017] p-3 font-mono text-xs leading-relaxed text-slate-300">
                      {activeComm.content}
                    </pre>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
