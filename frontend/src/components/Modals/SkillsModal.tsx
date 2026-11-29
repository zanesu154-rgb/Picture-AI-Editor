import { useEffect, useState } from 'react';
import { FileText, Plus, Save, Trash2, Upload, X } from 'lucide-react';
import { api, SkillItem } from '../../api/client';

interface Props {
  open: boolean;
  onClose: () => void;
}

export function SkillsModal({ open, onClose }: Props) {
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [filename, setFilename] = useState('');
  const [content, setContent] = useState('');
  const [msg, setMsg] = useState('');

  const load = async () => {
    const list = await api.listSkills();
    setSkills(list);
    if (!selected && list.length > 0) {
      setSelected(list[0].filename);
      setFilename(list[0].filename);
      setContent(list[0].content);
    }
  };

  useEffect(() => {
    if (open) {
      load();
      setMsg('');
    }
  }, [open]);

  if (!open) return null;

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const saved = await api.uploadSkill(file);
    await load();
    setSelected(saved.filename);
    setFilename(saved.filename);
    setContent(saved.content);
    setMsg(`已导入 ${saved.filename}`);
  };

  const handleSave = async () => {
    if (!filename.trim()) return;
    const saved = await api.saveSkill(filename.trim(), content, true);
    await load();
    setSelected(saved.filename);
    setFilename(saved.filename);
    setMsg(`已保存 ${saved.filename}`);
  };

  const handleToggle = async (s: SkillItem) => {
    await api.toggleSkill(s.filename, !s.enabled);
    await load();
  };

  const handleDelete = async (fname: string) => {
    await api.deleteSkill(fname);
    if (selected === fname) {
      setSelected(null);
      setFilename('');
      setContent('');
    }
    await load();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex h-[84vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-700/80 bg-[#151821] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-slate-100">SKILL.md 规范管理</h2>
            <p className="text-xs text-slate-400">
              已启用的 Skill 规范会在每次向大模型发起初次汉化或批注返修时自动注入系统提示词
            </p>
          </div>
          <div className="flex items-center gap-2">
            <label className="flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700">
              <Upload className="h-3.5 w-3.5" />
              导入 .md
              <input type="file" accept=".md,.txt" onChange={handleUpload} className="hidden" />
            </label>
            <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="grid flex-1 grid-cols-12 overflow-hidden">
          <div className="col-span-4 space-y-1.5 overflow-y-auto border-r border-slate-800 p-3">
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
                  onChange={() => handleToggle(s)}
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
                    handleDelete(s.filename);
                  }}
                  className="rounded p-1 text-slate-500 hover:bg-rose-500/20 hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="col-span-8 flex flex-col overflow-hidden p-4">
            <div className="mb-2 flex items-center gap-2">
              <input
                value={filename}
                onChange={(e) => setFilename(e.target.value)}
                placeholder="skill-name.md"
                className="flex-1 rounded-md border border-slate-700 bg-[#11141c] px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-amber-500"
              />
              <button
                onClick={handleSave}
                className="flex items-center gap-1.5 rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
              >
                <Save className="h-3.5 w-3.5" /> 保存规范
              </button>
            </div>
            {msg && <div className="mb-2 text-xs text-emerald-400">{msg}</div>}
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              spellCheck={false}
              className="flex-1 resize-none rounded-lg border border-slate-800 bg-[#0d1017] p-3 font-mono text-xs leading-relaxed text-slate-200 outline-none focus:border-amber-500/60"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
