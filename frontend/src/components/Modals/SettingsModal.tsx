import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, Plus, Trash2, X, Zap } from 'lucide-react';
import { api, ApiProfile } from '../../api/client';

interface Props {
  open: boolean;
  onClose: () => void;
  onUpdated: () => void;
}

const EMPTY_FORM = {
  name: '',
  provider: 'openai' as 'openai' | 'gemini',
  base_url: 'https://api.openai.com/v1',
  api_key: '',
  model: 'gpt-4o',
  temperature: 0.2,
  max_tokens: 8192,
  is_default: true,
};

export function SettingsModal({ open, onClose, onUpdated }: Props) {
  const [profiles, setProfiles] = useState<ApiProfile[]>([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = async () => {
    try {
      const list = await api.listProfiles();
      setProfiles(list);
    } catch (e) {
      setStatusMsg({ type: 'err', text: String(e) });
    }
  };

  useEffect(() => {
    if (open) {
      load();
      setStatusMsg(null);
    }
  }, [open]);

  if (!open) return null;

  const handleProviderChange = (provider: 'openai' | 'gemini') => {
    setForm((f) => ({
      ...f,
      provider,
      base_url:
        provider === 'gemini'
          ? 'https://generativelanguage.googleapis.com'
          : 'https://api.openai.com/v1',
      model: provider === 'gemini' ? 'gemini-2.5-pro' : 'gpt-4o',
    }));
  };

  const handleSave = async () => {
    setStatusMsg(null);
    try {
      if (editingId) {
        await api.updateProfile(editingId, form);
      } else {
        await api.createProfile(form);
      }
      setForm(EMPTY_FORM);
      setEditingId(null);
      await load();
      onUpdated();
      setStatusMsg({ type: 'ok', text: 'API 配置已保存' });
    } catch (e) {
      setStatusMsg({ type: 'err', text: (e as Error).message });
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    setStatusMsg(null);
    try {
      const res = await api.testProfile(id);
      setStatusMsg({ type: 'ok', text: `连接成功！模型返回：${res.reply}` });
    } catch (e) {
      setStatusMsg({ type: 'err', text: `连接失败：${(e as Error).message}` });
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    await api.deleteProfile(id);
    await load();
    onUpdated();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2 backdrop-blur-xs sm:p-4">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-700/80 bg-[#151821] shadow-2xl sm:max-h-[88vh]">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-100 sm:text-base">大模型 API 配置</h2>
            <p className="text-[11px] text-slate-400 sm:text-xs">支持 OpenAI 兼容格式及 Gemini 原生视觉接口，密钥仅保存在本地</p>
          </div>
          <button onClick={onClose} className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid flex-1 grid-cols-1 gap-4 overflow-y-auto p-4 sm:p-5 md:grid-cols-5">
          {/* Saved profiles */}
          <div className="space-y-2 md:col-span-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-400">已保存配置 ({profiles.length})</span>
              <button
                onClick={() => {
                  setEditingId(null);
                  setForm(EMPTY_FORM);
                }}
                className="flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-xs text-amber-300 hover:bg-slate-700"
              >
                <Plus className="h-3 w-3" /> 新建
              </button>
            </div>

            {profiles.length === 0 && (
              <div className="rounded-lg border border-dashed border-slate-700 p-4 text-center text-xs text-slate-500">
                暂无配置，请在右侧填写并保存
              </div>
            )}

            {profiles.map((p) => (
              <div
                key={p.id}
                onClick={() => {
                  setEditingId(p.id);
                  setForm({
                    name: p.name,
                    provider: p.provider,
                    base_url: p.base_url,
                    api_key: p.api_key,
                    model: p.model,
                    temperature: p.temperature,
                    max_tokens: p.max_tokens,
                    is_default: p.is_default,
                  });
                }}
                className={`cursor-pointer rounded-lg border p-3 transition ${
                  editingId === p.id
                    ? 'border-amber-500/70 bg-amber-500/10'
                    : 'border-slate-800 bg-[#1a1e2a] hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="truncate text-sm font-medium text-slate-100">{p.name}</span>
                  {p.is_default && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                      默认
                    </span>
                  )}
                </div>
                <div className="mt-1 truncate text-xs text-slate-400">
                  {p.provider.toUpperCase()} · {p.model}
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleTest(p.id);
                    }}
                    disabled={testingId === p.id}
                    className="flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-[11px] text-emerald-300 hover:bg-slate-700"
                  >
                    {testingId === p.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                    测试
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDelete(p.id);
                    }}
                    className="ml-auto rounded p-1 text-slate-500 hover:bg-rose-500/20 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Form */}
          <div className="space-y-3 rounded-lg border border-slate-800 bg-[#12151e] p-4 md:col-span-3">
            <div className="text-xs font-medium text-slate-300">
              {editingId ? '编辑配置' : '新增配置'}
            </div>

            <div>
              <label className="mb-1 block text-xs text-slate-400">配置名称</label>
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="例如：Gemini 2.5 Pro / OpenAI GPT-4o"
                className="w-full rounded-md border border-slate-700 bg-[#181c28] px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-amber-500"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-slate-400">接口协议</label>
                <select
                  value={form.provider}
                  onChange={(e) => handleProviderChange(e.target.value as 'openai' | 'gemini')}
                  className="w-full rounded-md border border-slate-700 bg-[#181c28] px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-amber-500"
                >
                  <option value="openai">OpenAI 兼容格式</option>
                  <option value="gemini">Gemini 原生接口</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">视觉模型名称</label>
                <input
                  value={form.model}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                  placeholder="gpt-4o / gemini-2.5-pro / claude-3-7-sonnet"
                  className="w-full rounded-md border border-slate-700 bg-[#181c28] px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-slate-400">Base URL</label>
              <input
                value={form.base_url}
                onChange={(e) => setForm({ ...form, base_url: e.target.value })}
                placeholder="https://api.openai.com/v1"
                className="w-full rounded-md border border-slate-700 bg-[#181c28] px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-slate-400">API Key</label>
              <input
                type="password"
                value={form.api_key}
                onChange={(e) => setForm({ ...form, api_key: e.target.value })}
                placeholder="sk-... 或 AIza..."
                className="w-full rounded-md border border-slate-700 bg-[#181c28] px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-amber-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-slate-400">Temperature</label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="2"
                  value={form.temperature}
                  onChange={(e) => setForm({ ...form, temperature: parseFloat(e.target.value) || 0.2 })}
                  className="w-full rounded-md border border-slate-700 bg-[#181c28] px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">Max Tokens</label>
                <input
                  type="number"
                  step="512"
                  min="512"
                  max="65536"
                  value={form.max_tokens}
                  onChange={(e) => setForm({ ...form, max_tokens: parseInt(e.target.value, 10) || 8192 })}
                  className="w-full rounded-md border border-slate-700 bg-[#181c28] px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={form.is_default}
                onChange={(e) => setForm({ ...form, is_default: e.target.checked })}
                className="accent-amber-500"
              />
              设为默认模型配置
            </label>

            {statusMsg && (
              <div
                className={`flex items-center gap-2 rounded-md px-3 py-2 text-xs ${
                  statusMsg.type === 'ok'
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span className="break-all">{statusMsg.text}</span>
              </div>
            )}

            <div className="flex justify-end pt-1">
              <button
                onClick={handleSave}
                disabled={!form.name || !form.api_key || !form.model}
                className="rounded-md bg-amber-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
              >
                {editingId ? '更新配置' : '保存配置'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
