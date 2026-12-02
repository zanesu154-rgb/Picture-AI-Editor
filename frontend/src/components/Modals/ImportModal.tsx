import { useState } from 'react';
import { FolderOpen, Loader2, Package, Upload, X } from 'lucide-react';
import { api, ProjectDetail } from '../../api/client';

interface Props {
  open: boolean;
  onClose: () => void;
  onImported: (project: ProjectDetail) => void;
}

export function ImportModal({ open, onClose, onImported }: Props) {
  const [dirPath, setDirPath] = useState('');
  const [dirName, setDirName] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState('');

  if (!open) return null;

  const uploadArchive = async (file: File) => {
    setBusy(true);
    setError('');
    try {
      const proj = await api.importArchive(file);
      onImported(proj);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDirImport = async () => {
    if (!dirPath.trim()) return;
    setBusy(true);
    setError('');
    try {
      const proj = await api.importDirectory(dirPath.trim(), dirName.trim() || undefined);
      onImported(proj);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2 backdrop-blur-xs sm:p-4">
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-700/80 bg-[#151821] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <Package className="h-4 w-4 shrink-0 text-amber-400" />
            <h2 className="truncate text-sm font-semibold text-slate-100 sm:text-base">导入 MCBE 附加包 / 资源包</h2>
          </div>
          <button onClick={onClose} className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-4 sm:space-y-5 sm:p-5">
          {/* Drag and drop zone */}
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const file = e.dataTransfer.files?.[0];
              if (file) uploadArchive(file);
            }}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-5 text-center transition sm:p-8 ${
              dragOver
                ? 'border-amber-400 bg-amber-500/10'
                : 'border-slate-700 bg-[#11141c] hover:border-slate-500'
            }`}
          >
            {busy ? (
              <Loader2 className="mb-2 h-8 w-8 animate-spin text-amber-400" />
            ) : (
              <Upload className="mb-2 h-8 w-8 text-amber-400" />
            )}
            <div className="text-sm font-medium text-slate-200">
              {busy ? '正在解包并智能识别图鉴/UI贴图与 UV 规则...' : '拖拽或点击选择 .mcaddon / .mcpack / .zip'}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              自动展开 JSONC UI 继承树、识别实体翻页书图鉴、提取 texts/zh_CN.lang 词表并分级筛选贴图
            </div>
            <input
              type="file"
              accept=".mcaddon,.mcpack,.zip"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) uploadArchive(file);
              }}
              className="hidden"
            />
          </label>

          {/* Local folder import */}
          <div className="rounded-lg border border-slate-800 bg-[#11141c] p-3.5 sm:p-4">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-slate-300">
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              或导入本地已解包目录路径
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                value={dirPath}
                onChange={(e) => setDirPath(e.target.value)}
                placeholder="/path/to/unpacked_addon_folder"
                className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#181c28] px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-amber-500"
              />
              <input
                value={dirName}
                onChange={(e) => setDirName(e.target.value)}
                placeholder="项目名(可选)"
                className="w-full rounded-md border border-slate-700 bg-[#181c28] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-amber-500 sm:w-32"
              />
              <button
                onClick={handleDirImport}
                disabled={busy || !dirPath.trim()}
                className="w-full shrink-0 rounded-md bg-slate-800 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-slate-700 disabled:opacity-40 sm:w-auto"
              >
                导入
              </button>
            </div>
          </div>

          {error && (
            <div className="rounded-md bg-rose-500/15 px-3 py-2 text-xs break-words text-rose-300">{error}</div>
          )}
        </div>
      </div>
    </div>
  );
}
