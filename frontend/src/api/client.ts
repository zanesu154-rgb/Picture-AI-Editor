export interface ApiProfile {
  id: string;
  name: string;
  provider: 'openai' | 'gemini';
  base_url: string;
  api_key: string;
  api_key_masked: string;
  model: string;
  temperature: number;
  max_tokens: number;
  is_default: boolean;
}

export interface SkillItem {
  filename: string;
  enabled: boolean;
  size: number;
  content: string;
}

export interface CommunitySkillItem {
  id: string;
  title: string;
  filename: string;
  description: string;
  author: string;
  tags: string[];
  content: string;
  size: number;
  downloads: number;
  avg_rating: number;
  rating_count: number;
  my_rating: number;
  is_mine: boolean;
  created_at: number;
  updated_at: number;
}

export interface FontPreset {
  id: string;
  name: string;
  filename: string;
  recommended_size: number;
  role: string;
  description: string;
  installed: boolean;
  size_bytes: number;
}

export interface FontsResponse {
  fonts_dir: string;
  presets: FontPreset[];
  installed: { filename: string; size_bytes: number; is_custom: boolean }[];
}

export interface UvSliceScene {
  ox: number;
  oy: number;
  oz: number;
  sx: number;
  sy: number;
  px: number;
  py: number;
  rz: number;
  flip_x?: boolean;
  flip_y?: boolean;
}

export interface UvSlice {
  x: number;
  y: number;
  w: number;
  h: number;
  control_name?: string;
  ui_file?: string;
  source?: string;
  scene?: UvSliceScene;
}

export interface LangEntry {
  key: string;
  zh: string;
  en: string;
  category: string;
}

export interface TextureItem {
  id: string;
  project_id: string;
  rel_path: string;
  pack_rel_path: string;
  width: number;
  height: number;
  source_kind: 'ui_json' | 'entity_model' | 'textures_ui' | 'other';
  triage_level: 'must_localize' | 'review_needed' | 'skip_suggested';
  triage_score: number;
  triage_reason: string;
  user_decision: 'auto' | 'include' | 'skip';
  uv_slices: UvSlice[];
  manual_uv: UvSlice[];
  backdrop_texture_id?: string | null;
  active_version_id: string | null;
}

export interface AgentTurnResult {
  ok: boolean;
  version?: TextureVersion;
  diff_stats?: { changed_pixels?: number; total_pixels?: number; changed_ratio?: number };
  script_code?: string;
  thinking?: string;
  reply_text?: string;
  retried?: boolean;
  stdout?: string;
  stderr?: string;
  detail?: string;
}

export interface ChatMessageRecord {
  id: string;
  role: 'user' | 'assistant';
  mode: 'generate' | 'refine';
  text: string;
  annotations?: AnnotationBox[];
  status?: 'pending' | 'done' | 'error';
  elapsed_sec?: number | null;
  thinking?: string;
  stdout?: string;
  stderr?: string;
  retried?: boolean;
  version_num?: number | null;
  version_id?: string | null;
  changed_pixels?: number | null;
  audit_issues?: string[];
  started_at?: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  source_type: string;
  source_filename: string;
  texture_count: number;
  localized_count: number;
  lang_count: number;
  stats: Record<string, number>;
  updated_at: number;
}

export interface ProjectDetail extends ProjectSummary {
  root_dir: string;
  diagnostics: string[];
  lang_entries: LangEntry[];
  textures: TextureItem[];
}

export interface AnnotationBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  comment: string;
}

export interface TextureVersion {
  id: string;
  texture_id: string;
  project_id: string;
  version_num: number;
  mode: 'initial' | 'refine' | 'manual_script' | 'pixel_edit' | 'rollback';
  prompt_summary: string;
  annotations: { x: number; y: number; w: number; h: number; comment: string }[];
  script_code: string;
  stdout_log: string;
  audit_issues: string[];
  created_at: number;
}

export interface FlipbookPage {
  key: string;
  label: string;
  texture_id: string;
  pack_rel_path: string;
  width: number;
  height: number;
  active_version_id: string | null;
  locale: string;
}

export interface FloatingPanelTexRef {
  id: string;
  pack_rel_path?: string;
  path?: string;
  width?: number;
  height?: number;
  active_version_id: string | null;
}

export interface FloatingPanelButton {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  target_panel: string | null;
  uv_normal: [number, number, number, number] | null;
  uv_hover: [number, number, number, number] | null;
  uv_on: [number, number, number, number] | null;
  uv_content: [number, number, number, number] | null;
  hidden_default?: boolean;
}

export interface FloatingPanelDecor {
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  uv: [number, number, number, number];
  is_text_pass: boolean;
}

export interface FloatingPanelDynamicSlot {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: 'thumb' | 'value' | 'block3d' | 'vanilla';
  model_3d_key?: string;
  vanilla_item?: string;
  options: FloatingPanelTexRef[];
  default_idx: number;
}

export interface FloatingPanelDef {
  key: string;
  id: string;
  width: number;
  height: number;
  tex_w: number;
  tex_h: number;
  board_uv: [number, number, number, number] | null;
  base_texture: FloatingPanelTexRef | null;
  lang_textures: Record<string, FloatingPanelTexRef>;
  buttons: FloatingPanelButton[];
  decors: FloatingPanelDecor[];
  dynamic_slots?: FloatingPanelDynamicSlot[];
}

export interface InteractiveGuidebookBundle {
  mode: 'ui_layers' | 'flipbook_3d' | 'floating_panel';
  identifier: string;
  // ui_layers fields
  textures?: Record<
    string,
    { id: string; pack_rel_path: string; width: number; height: number; active_version_id: string | null }
  >;
  render_controllers?: {
    id: string;
    condition: string;
    geometry: string;
    textures: string[];
    tex_arrays: Record<string, string[]>;
    geo_arrays: Record<string, string[]>;
    part_visibility: Record<string, unknown>[];
  }[];
  bone_animations?: Record<string, { scale?: unknown; position?: unknown }>;
  geometries?: Record<
    string,
    {
      tw: number;
      th: number;
      bones: Record<
        string,
        {
          parent: string | null;
          px: number;
          py: number;
          rz: number;
          cubes: {
            ox: number;
            oy: number;
            oz: number;
            sx: number;
            sy: number;
            px: number;
            py: number;
            rz: number;
            u: number;
            v: number;
            uw: number;
            vh: number;
            fx: boolean;
            fy: boolean;
          }[];
        }
      >;
    }
  >;
  geometries_3d?: Record<string, BedrockGeo3D>;
  nav?: {
    page_count: number;
    category_counts: Record<string, number>;
    entry_counts: Record<string, number>;
  };
  // flipbook_3d fields
  geometry_3d?: BedrockGeo3D | null;
  pages?: FlipbookPage[];
  base_pages?: FlipbookPage[];
  cover_texture?: FloatingPanelTexRef | null;
  cover_bone_names?: string[];
  page_bone_names?: string[];
  is_spread?: boolean;
  locales?: string[];
  default_locale?: string;
  // floating_panel fields
  home_panel?: string;
  panels?: Record<string, FloatingPanelDef>;
  block_models_3d?: Record<string, BedrockGeo3D>;
}

export interface BedrockGeo3D {
  identifier: string;
  texture_width: number;
  texture_height: number;
  bones: {
    name: string;
    parent: string | null;
    pivot: [number, number, number];
    rotation: [number, number, number];
    texture_width?: number;
    texture_height?: number;
    cubes: {
      origin: [number, number, number];
      size: [number, number, number];
      inflate: number;
      mirror: boolean;
      pivot?: [number, number, number];
      rotation?: [number, number, number];
      uv_box?: [number, number];
      uv_faces?: Record<string, { uv: [number, number]; uv_size: [number, number] }>;
    }[];
  }[];
}

const API_BASE_KEY = 'pae_api_base';

export function getApiBase(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get('backend')?.trim();
    if (fromQuery && /^https?:\/\//i.test(fromQuery)) {
      const clean = fromQuery.replace(/\/+$/, '');
      localStorage.setItem(API_BASE_KEY, clean);
      return clean;
    }
    const stored = localStorage.getItem(API_BASE_KEY)?.trim();
    if (stored) return stored.replace(/\/+$/, '');
  } catch {
    // ignore storage errors
  }
  const envBase =
    ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE || '').trim();
  return envBase.replace(/\/+$/, '');
}

export function setApiBase(url: string): void {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean) localStorage.setItem(API_BASE_KEY, clean);
    else localStorage.removeItem(API_BASE_KEY);
  } catch {
    // ignore
  }
}

export function apiUrl(path: string): string {
  const base = getApiBase();
  return base ? `${base}${path}` : path;
}

function getClientId(): string {
  const key = 'pae_client_id';
  try {
    let cid = localStorage.getItem(key);
    if (!cid || !/^[a-zA-Z0-9_-]{4,64}$/.test(cid)) {
      const rand =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
          : Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      cid = `u_${rand}`;
      localStorage.setItem(key, cid);
    }
    return cid;
  } catch {
    return 'u_browser';
  }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || {});
  headers.set('X-PAE-Client-ID', getClientId());
  const resp = await fetch(apiUrl(url), { ...init, headers });
  if (!resp.ok) {
    if (
      (resp.status === 404 || resp.status === 405) &&
      !getApiBase() &&
      typeof window !== 'undefined' &&
      window.location.hostname.endsWith('github.io')
    ) {
      throw new Error(
        '当前为 GitHub Pages 静态页面，尚未连接后端服务器。请先在顶部填写 Railway 后端地址，或直接访问你的 Railway 网址。'
      );
    }
    let msg = `HTTP ${resp.status}`;
    try {
      const data = await resp.json();
      msg = data.detail || data.message || msg;
    } catch {
      const text = await resp.text().catch(() => '');
      if (text && !text.trim().startsWith('<')) msg = text;
    }
    throw new Error(msg);
  }
  return resp.json();
}

export const api = {
  // Profiles
  listProfiles: () => req<ApiProfile[]>('/api/profiles'),
  createProfile: (body: Omit<ApiProfile, 'id' | 'api_key_masked'>) =>
    req<ApiProfile>('/api/profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateProfile: (id: string, body: Partial<ApiProfile>) =>
    req<ApiProfile>(`/api/profiles/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deleteProfile: (id: string) => req(`/api/profiles/${id}`, { method: 'DELETE' }),
  testProfile: (id: string) =>
    req<{ ok: boolean; reply: string }>(`/api/profiles/${id}/test`, { method: 'POST' }),

  // Skills
  listSkills: () => req<SkillItem[]>('/api/skills'),
  saveSkill: (filename: string, content: string, enabled = true) =>
    req<SkillItem>('/api/skills', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename, content, enabled }),
    }),
  uploadSkill: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return req<SkillItem>('/api/skills/upload', { method: 'POST', body: fd });
  },
  toggleSkill: (filename: string, enabled: boolean) =>
    req(`/api/skills/${encodeURIComponent(filename)}/toggle`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    }),
  deleteSkill: (filename: string) =>
    req(`/api/skills/${encodeURIComponent(filename)}`, { method: 'DELETE' }),

  // Community Skills Marketplace
  listCommunitySkills: (q = '', sort: 'downloads' | 'rating' | 'newest' = 'downloads') =>
    req<CommunitySkillItem[]>(
      `/api/skills/community?q=${encodeURIComponent(q)}&sort=${encodeURIComponent(sort)}`
    ),
  publishCommunitySkill: (body: {
    title: string;
    filename: string;
    description: string;
    author: string;
    tags: string;
    content: string;
  }) =>
    req<CommunitySkillItem>('/api/skills/community', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  installCommunitySkill: (skillId: string, conflictMode: 'error' | 'rename' | 'overwrite' = 'error') =>
    req<{ ok: boolean; installed_filename: string; skill: CommunitySkillItem }>(
      `/api/skills/community/${encodeURIComponent(skillId)}/install`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conflict_mode: conflictMode }),
      }
    ),
  downloadCommunitySkill: (skillId: string) =>
    req<{ ok: boolean; skill: CommunitySkillItem }>(
      `/api/skills/community/${encodeURIComponent(skillId)}/download`,
      { method: 'POST' }
    ),
  rateCommunitySkill: (skillId: string, score: number) =>
    req<CommunitySkillItem>(`/api/skills/community/${encodeURIComponent(skillId)}/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ score }),
    }),
  deleteCommunitySkill: (skillId: string) =>
    req(`/api/skills/community/${encodeURIComponent(skillId)}`, { method: 'DELETE' }),

  // Fonts
  listFonts: () => req<FontsResponse>('/api/fonts'),
  uploadFont: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return req('/api/fonts/upload', { method: 'POST', body: fd });
  },
  downloadPresetFont: (presetId: string) =>
    req(`/api/fonts/presets/${encodeURIComponent(presetId)}/download`, { method: 'POST' }),
  downloadAllFonts: () => req('/api/fonts/presets/download-all', { method: 'POST' }),
  fontPreviewUrl: (filename: string, size: number) =>
    apiUrl(`/api/fonts/preview?filename=${encodeURIComponent(filename)}&size=${size}`),
  renderText1Bit: async (body: {
    text: string;
    font_filename?: string;
    size: number;
    color: string;
    alpha: number;
    shadow?: boolean;
    shadow_color?: string;
    shadow_alpha?: number;
    shadow_dx?: number;
    shadow_dy?: number;
    line_height?: number;
    align?: 'left' | 'center' | 'right';
  }): Promise<Blob> => {
    const resp = await fetch(apiUrl('/api/fonts/render-text'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-PAE-Client-ID': getClientId(),
      },
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      let msg = `HTTP ${resp.status}`;
      try {
        const j = await resp.json();
        msg = j.detail || msg;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    return resp.blob();
  },

  // Projects
  listProjects: () => req<ProjectSummary[]>('/api/projects'),
  getProject: (id: string) => req<ProjectDetail>(`/api/projects/${id}`),
  deleteProject: (id: string) => req(`/api/projects/${id}`, { method: 'DELETE' }),
  importArchive: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return req<ProjectDetail>('/api/projects/import-archive', { method: 'POST', body: fd });
  },
  importDirectory: (directory_path: string, name?: string) =>
    req<ProjectDetail>('/api/projects/import-directory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory_path, name }),
    }),
  updateDecision: (projectId: string, textureId: string, user_decision: 'auto' | 'include' | 'skip') =>
    req(`/api/projects/${projectId}/textures/${textureId}/decision`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_decision }),
    }),
  saveManualUv: (projectId: string, textureId: string, slices: UvSlice[]) =>
    req(`/api/projects/${projectId}/textures/${textureId}/manual-uv`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slices }),
    }),
  runVisionTriage: (projectId: string, textureIds?: string[], profileId?: string) =>
    req<{ updated: { id: string; triage_level: string; reason: string }[] }>(
      `/api/projects/${projectId}/vision-triage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texture_ids: textureIds, profile_id: profileId }),
      }
    ),
  originalImageUrl: (projectId: string, textureId: string) =>
    apiUrl(`/api/projects/${projectId}/textures/${textureId}/original.png`),
  thumbImageUrl: (projectId: string, textureId: string) =>
    apiUrl(`/api/projects/${projectId}/textures/${textureId}/thumb.png`),
  listInteractiveGuidebooks: (projectId: string) =>
    req<{
      items: { identifier: string; display_name: string; icon_texture_id: string | null }[];
    }>(`/api/projects/${projectId}/interactive-guidebooks`),
  getInteractiveGuidebook: (projectId: string, identifier?: string | null) =>
    req<{ supported: boolean; bundle: InteractiveGuidebookBundle | null }>(
      `/api/projects/${projectId}/interactive-guidebook${identifier ? `?identifier=${encodeURIComponent(identifier)}` : ''}`
    ),
  getTextureModel3D: (projectId: string, textureId: string) =>
    req<{
      supported: boolean;
      model: { entity_id: string; geometry: BedrockGeo3D; sibling_textures: Record<string, string> } | null;
    }>(`/api/projects/${projectId}/textures/${textureId}/model3d`),
  exportUrl: (projectId: string, mode: 'full_mcaddon' | 'full_zip' | 'override_mcpack') =>
    apiUrl(`/api/projects/${projectId}/export?mode=${mode}`),

  // Workbench
  listVersions: (projectId: string, textureId: string) =>
    req<TextureVersion[]>(`/api/projects/${projectId}/textures/${textureId}/versions`),
  versionImageUrl: (projectId: string, textureId: string, versionId: string) =>
    apiUrl(`/api/projects/${projectId}/textures/${textureId}/versions/${versionId}/image.png`),
  versionDiffUrl: (projectId: string, textureId: string, versionId: string) =>
    apiUrl(`/api/projects/${projectId}/textures/${textureId}/versions/${versionId}/diff.png`),
  generate: (
    projectId: string,
    textureId: string,
    body: {
      user_instruction: string;
      lang_keys?: string[];
      profile_id?: string;
      annotations?: { x: number; y: number; w: number; h: number; comment: string }[];
    }
  ) =>
    req<{
      ok: boolean;
      version?: TextureVersion;
      diff_stats?: { changed_pixels?: number; total_pixels?: number; changed_ratio?: number };
      script_code?: string;
      thinking?: string;
      reply_text?: string;
      retried?: boolean;
      stderr?: string;
      stdout?: string;
      detail?: string;
    }>(`/api/projects/${projectId}/textures/${textureId}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  refine: (
    projectId: string,
    textureId: string,
    body: {
      annotations: { x: number; y: number; w: number; h: number; comment: string }[];
      extra_instruction: string;
      current_script?: string;
      profile_id?: string;
    }
  ) =>
    req<{
      ok: boolean;
      version?: TextureVersion;
      diff_stats?: { changed_pixels?: number; total_pixels?: number; changed_ratio?: number };
      script_code?: string;
      thinking?: string;
      reply_text?: string;
      retried?: boolean;
      stderr?: string;
      stdout?: string;
      detail?: string;
    }>(`/api/projects/${projectId}/textures/${textureId}/refine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  runScript: (projectId: string, textureId: string, script_code: string, summary = '手动修改脚本执行') =>
    req<{
      ok: boolean;
      version?: TextureVersion;
      script_code?: string;
      stderr?: string;
      stdout?: string;
      detail?: string;
    }>(`/api/projects/${projectId}/textures/${textureId}/run-script`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ script_code, summary }),
    }),
  savePixelEdit: (projectId: string, textureId: string, pngBlob: Blob, summary = '像素画笔手动微调') => {
    const fd = new FormData();
    fd.append('file', pngBlob, 'edited.png');
    fd.append('summary', summary);
    return req<{ ok: boolean; version: TextureVersion }>(
      `/api/projects/${projectId}/textures/${textureId}/save-pixel-edit`,
      { method: 'POST', body: fd }
    );
  },
  rollback: (projectId: string, textureId: string, versionId: string) =>
    req<{ active_version_id: string; version: TextureVersion }>(
      `/api/projects/${projectId}/textures/${textureId}/rollback/${versionId}`,
      { method: 'POST' }
    ),
  clearVersions: (projectId: string, textureId: string) =>
    req<{ ok: boolean; deleted_versions: number }>(
      `/api/projects/${projectId}/textures/${textureId}/versions`,
      { method: 'DELETE' }
    ),
  scanTextureText: (
    projectId: string,
    textureId: string,
    opts?: { mode?: 'auto' | 'ai' | 'local'; target?: 'current' | 'original'; profile_id?: string | null }
  ) =>
    req<{
      boxes: Array<{
        x: number;
        y: number;
        w: number;
        h: number;
        text?: string;
        zh?: string;
        source?: string;
      }>;
      engine: 'ai+pixel' | 'ocr+pixel' | 'local';
      image_width: number;
      image_height: number;
      note: string;
    }>(`/api/projects/${projectId}/textures/${textureId}/scan-text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: opts?.mode ?? 'auto',
        target: opts?.target ?? 'current',
        profile_id: opts?.profile_id ?? null,
      }),
    }),
  listChat: (projectId: string, textureId: string) =>
    req<ChatMessageRecord[]>(`/api/projects/${projectId}/textures/${textureId}/chat`),
  saveChatMessage: (projectId: string, textureId: string, msg: ChatMessageRecord) =>
    req<{ ok: boolean; id: string }>(`/api/projects/${projectId}/textures/${textureId}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(msg),
    }),
  clearChat: (projectId: string, textureId: string) =>
    req<{ ok: boolean }>(`/api/projects/${projectId}/textures/${textureId}/chat`, {
      method: 'DELETE',
    }),
};
