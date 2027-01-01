import type {
  AssistantModelItem,
  DescribeResult,
  DesktopLaunchStatus,
  DiskSummary,
  DownloadTask,
  EngineInfo,
  GenerationTask,
  HistoryEntry,
  LoraItem,
  ModelCatalogItem,
  SystemMemoryStatus,
} from "../types";

export interface ApiConfig {
  baseUrl: string;
  token: string | null;
}

let apiConfig: ApiConfig = {
  baseUrl: "",
  token: null,
};

export function setApiConfig(config: ApiConfig) {
  apiConfig = config;
}

export function isTauriDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function imageUrl(filename: string): string {
  const base = apiConfig.baseUrl;
  const query = apiConfig.token ? `?token=${encodeURIComponent(apiConfig.token)}` : "";
  return `${base}/static/images/${encodeURIComponent(filename)}${query}`;
}

export function thumbnailUrl(timestamp: string): string {
  const base = apiConfig.baseUrl;
  const query = apiConfig.token ? `?token=${encodeURIComponent(apiConfig.token)}` : "";
  return `${base}/static/thumbnails/${encodeURIComponent(`${timestamp}.webp`)}${query}`;
}

export function eventsUrl(): string {
  const base = apiConfig.baseUrl;
  const query = apiConfig.token ? `?token=${encodeURIComponent(apiConfig.token)}` : "";
  return `${base}/api/events${query}`;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (apiConfig.token) {
    headers.set("Authorization", `Bearer ${apiConfig.token}`);
  }
  const response = await fetch(`${apiConfig.baseUrl}${path}`, {
    ...options,
    headers,
  });
  const payload = await response.json().catch(() => null);
  if (!payload || typeof payload.code !== "number") {
    throw new Error(`El servidor devolvió una respuesta no válida (${response.status})`);
  }
  if (payload.code !== 0) {
    throw new Error(payload.message || "La solicitud ha fallado");
  }
  return payload.data as T;
}

export const api = {
  health: () =>
    request<{ status: string; version: string; loadedModels: string[]; memory?: SystemMemoryStatus }>("/api/health"),
  getMemory: () => request<SystemMemoryStatus>("/api/system/memory"),
  getEngineInfo: () => request<EngineInfo>("/api/system/engine"),
  getProxy: () => request<{ proxy: string; systemProxy: string }>("/api/system/proxy"),
  setProxy: (proxy: string) =>
    request<{ proxy: string }>("/api/system/proxy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proxy }),
    }),
  testProxy: (proxy: string) =>
    request<{ ok: boolean; statusCode: number; latencyMs: number; target: string }>("/api/system/proxy/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proxy }),
    }),
  unloadModels: () => request<SystemMemoryStatus>("/api/system/unload", { method: "POST" }),
  getCatalog: () => request<ModelCatalogItem[]>("/api/models/catalog"),
  getAssistants: () =>
    request<{ activeModelId: string; totalMemoryGB: number; models: AssistantModelItem[] }>("/api/models/assistants"),
  setActiveAssistant: (repoId: string) =>
    request<{ activeModelId: string }>("/api/models/assistants/active", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoId }),
    }),
  getDiskSummary: () => request<DiskSummary>("/api/models/disk"),
  deleteModelCache: (repoId: string, source: string) =>
    request<{ repoId: string; freedBytes: number }>("/api/models/cache", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoId, source }),
    }),
  addCustomModel: (payload: {
    repoId: string;
    name: string;
    backend: string;
    sizeGB?: number;
    steps?: number;
  }) =>
    request<Record<string, unknown>>("/api/models/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  deleteCustomModel: (repoId: string) =>
    request<null>(`/api/models/custom/${encodeURIComponent(repoId)}`, { method: "DELETE" }),
  getDownloads: () => request<DownloadTask[]>("/api/models/downloads"),
  startDownload: (repoId: string, source: string) =>
    request<DownloadTask>("/api/models/downloads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoId, source }),
    }),
  cancelDownload: (repoId: string, source: string) =>
    request<null>("/api/models/downloads", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoId, source }),
    }),
  getLoras: () => request<LoraItem[]>("/api/loras"),
  addLora: (path: string, name?: string, defaultScale = 0.8) =>
    request<LoraItem>("/api/loras", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, name, defaultScale }),
    }),
  deleteLora: (loraId: string) =>
    request<null>(`/api/loras/${encodeURIComponent(loraId)}`, { method: "DELETE" }),
  getTasks: () =>
    request<{ tasks: GenerationTask[]; queueLength: number; runningTaskId: string | null }>("/api/generate/tasks"),
  getTask: (taskId: string) => request<GenerationTask>(`/api/generate/tasks/${encodeURIComponent(taskId)}`),
  cancelTask: (taskId: string) =>
    request<GenerationTask>(`/api/generate/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" }),
  submitGeneration: (formData: FormData) =>
    request<GenerationTask & { batchId?: string; batchTasks?: GenerationTask[] }>("/api/generate", {
      method: "POST",
      body: formData,
    }),
  enhancePrompt: (prompt: string, style = "") =>
    request<{ prompt: string; model: string; duration: number }>("/api/prompt/enhance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt, style }),
    }),
  inspectMedia: (file: File) => {
    const fd = new FormData();
    fd.set("image", file, file.name);
    return request<Record<string, unknown>>("/api/media/inspect", { method: "POST", body: fd });
  },
  getHistory: (params?: { q?: string; model?: string; favorite?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.model && params.model !== "all") qs.set("model", params.model);
    if (params?.favorite) qs.set("favorite", "true");
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<HistoryEntry[]>(`/api/history${suffix}`);
  },
  patchHistory: (timestamp: string, patch: { favorite?: boolean; tags?: string[] }) =>
    request<HistoryEntry>(`/api/history/${encodeURIComponent(timestamp)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
  deleteHistory: (timestamp: string) =>
    request<null>(`/api/history/${encodeURIComponent(timestamp)}`, { method: "DELETE" }),
  getDescribeModel: () => request<{ modelId: string; cached: boolean }>("/api/describe/model"),
  describeImage: (formData: FormData) =>
    request<DescribeResult>("/api/describe", { method: "POST", body: formData }),
};

export async function invokeDesktop<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

export const desktop = {
  status: () => invokeDesktop<DesktopLaunchStatus>("desktop_status"),
  retry: () => invokeDesktop<void>("desktop_retry"),
  openLogs: () => invokeDesktop<void>("desktop_open_logs"),
  openImage: (filename: string) => invokeDesktop<void>("desktop_open_image", { filename }),
  upgradeRuntime: () => invokeDesktop<void>("desktop_upgrade_runtime"),
};
