import { useEffect, useState } from 'react';
import { CheckCircle2, Download, Loader2, Upload, X } from 'lucide-react';
import { api, FontsResponse } from '../../api/client';

interface Props {
  open: boolean;
  onClose: () => void;
}

export function FontsModal({ open, onClose }: Props) {
  const [data, setData] = useState<FontsResponse | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = async () => {
    try {
      const res = await api.listFonts();
      setData(res);
    } catch (e) {
      setMsg({ type: 'err', text: (e as Error).message });
    }
  };

  useEffect(() => {
    if (open) {
      load();
      setMsg(null);
    }
  }, [open]);

  if (!open) return null;

  const handleDownloadPreset = async (id: string) => {
    setBusyId(id);
    setMsg(null);
    try {
      await api.downloadPresetFont(id);
      await load();
      setMsg({ type: 'ok', text: '字体下载成功' });
    } catch (e) {
      setMsg({ type: 'err', text: (e as Error).message });
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadAll = async () => {
    setBusyId('__all__');
    setMsg(null);
    try {
      await api.downloadAllFonts();
      await load();
      setMsg({ type: 'ok', text: '已完成全部缺失预置字体的下载检测' });
    } catch (e) {
      setMsg({ type: 'err', text: (e as Error).message });
    } finally {
      setBusyId(null);
    }
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setMsg(null);
    try {
      await api.uploadFont(file);
      await load();
      setMsg({ type: 'ok', text: `已上传字体 ${file.name}` });
    } catch (err) {
      setMsg({ type: 'err', text: (err as Error).message });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2 backdrop-blur-xs sm:p-4">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-700/80 bg-[#151821] shadow-2xl sm:max-h-[86vh]">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-100 sm:text-base">1-bit 像素字体管理</h2>
            <p className="text-[11px] text-slate-400 sm:text-xs">
              内置 Unifont 及 Fusion Pixel 8px / 10px / 12px 预置，支持一键自动下载或离线放入{' '}
              <code className="rounded bg-slate-800 px-1 text-amber-300">{data?.fonts_dir || 'data/fonts'}</code>
            </p>
          </div>
          <button onClick={onClose} className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#12151e] px-4 py-2.5 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleDownloadAll}
              disabled={busyId !== null}
              className="flex items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
            >
              {busyId === '__all__' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              一键下载缺失预置字体
            </button>
            <label className="flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700">
              <Upload className="h-3.5 w-3.5" />
              上传自定义字体 (.ttf/.otf)
              <input type="file" accept=".ttf,.otf,.ttc" onChange={handleUpload} className="hidden" />
            </label>
          </div>
          {msg && (
            <span className={`text-xs break-words ${msg.type === 'ok' ? 'text-emerald-400' : 'text-rose-400'}`}>
              {msg.text}
            </span>
          )}
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
          {data?.presets.map((pr) => (
            <div
              key={pr.id}
              className="rounded-lg border border-slate-800 bg-[#1a1e2a] p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <span className="text-sm font-medium text-slate-100">{pr.name}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                      {pr.recommended_size}px
                    </span>
                    {pr.installed ? (
                      <span className="flex items-center gap-1 text-xs text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" /> 已就绪 ({(pr.size_bytes / 1024 / 1024).toFixed(1)} MB)
                      </span>
                    ) : (
                      <span className="text-xs text-slate-500">未安装</span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-400">{pr.description}</p>
                </div>

                {!pr.installed && (
                  <button
                    onClick={() => handleDownloadPreset(pr.id)}
                    disabled={busyId !== null}
                    className="flex shrink-0 items-center gap-1.5 rounded-md bg-slate-800 px-3 py-1.5 text-xs text-amber-300 hover:bg-slate-700"
                  >
                    {busyId === pr.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                    下载
                  </button>
                )}
              </div>

              {pr.installed && (
                <div className="mt-2.5 overflow-x-auto rounded border border-slate-800 bg-[#12151e] p-2">
                  <img
                    src={api.fontPreviewUrl(pr.filename, pr.recommended_size)}
                    alt={pr.name}
                    className="pixelated h-auto"
                    style={{ transform: 'scale(1.5)', transformOrigin: 'left top', marginBottom: 10 }}
                  />
                </div>
              )}
            </div>
          ))}

          {data && data.installed.some((f) => f.is_custom) && (
            <div className="pt-2">
              <div className="mb-2 text-xs font-medium text-slate-400">用户补充字体</div>
              <div className="space-y-1.5">
                {data.installed
                  .filter((f) => f.is_custom)
                  .map((f) => (
                    <div
                      key={f.filename}
                      className="flex items-center justify-between rounded-md border border-slate-800 bg-[#1a1e2a] px-3 py-2 text-xs"
                    >
                      <span className="font-mono text-slate-200">{f.filename}</span>
                      <span className="text-slate-500">{(f.size_bytes / 1024).toFixed(0)} KB</span>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
