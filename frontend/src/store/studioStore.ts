import { create } from "zustand";
import { api, eventsUrl } from "../lib/api";
import type {
  ActiveLora,
  AssistantModelItem,
  DesktopLaunchStatus,
  DiskSummary,
  DownloadTask,
  GenerationMode,
  GenerationTask,
  HistoryEntry,
  LoraItem,
  ModelCatalogItem,
  ReferenceImageItem,
  StudioNotification,
  SystemMemoryStatus,
  ThemeMode,
  ViewId,
} from "../types";

export interface StudioForm {
  modelId: string;
  prompt: string;
  width: number;
  height: number;
  steps: number;
  guidance: string;
  seed: string;
  imageStrength: number;
  generationMode: GenerationMode;
  batchSize: 1 | 2 | 4;
}

interface StudioState {
  launchStatus: DesktopLaunchStatus;
  sseConnected: boolean;
  toast: { type: "info" | "error" | "success"; text: string } | null;

  theme: ThemeMode;
  view: ViewId;
  inspectorOpen: boolean;
  queueOpen: boolean;
  notificationsOpen: boolean;
  commandOpen: boolean;
  notifications: StudioNotification[];

  models: ModelCatalogItem[];
  assistants: AssistantModelItem[];
  activeAssistantId: string;
  diskSummary: DiskSummary | null;
  downloads: Record<string, DownloadTask>;
  tasks: GenerationTask[];
  queueLength: number;
  runningTaskId: string | null;
  history: HistoryEntry[];
  loras: LoraItem[];
  activeLoras: ActiveLora[];
  memory: SystemMemoryStatus | null;

  form: StudioForm;
  referenceImages: ReferenceImageItem[];
  activeCanvasImage: HistoryEntry | null;
  activeBatchId: string | null;
  submitting: boolean;
  enhancingPrompt: boolean;

  setLaunchStatus: (status: DesktopLaunchStatus) => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setView: (view: ViewId) => void;
  toggleInspector: () => void;
  setQueueOpen: (open: boolean) => void;
  setNotificationsOpen: (open: boolean) => void;
  setCommandOpen: (open: boolean) => void;
  pushNotification: (item: Omit<StudioNotification, "id" | "timestamp" | "read">) => void;
  markAllNotificationsRead: () => void;
  clearNotifications: () => void;
  showToast: (text: string, type?: "info" | "error" | "success") => void;
  clearToast: () => void;

  updateForm: (patch: Partial<StudioForm>) => void;
  selectModel: (modelId: string) => void;
  addReferenceFiles: (files: File[], pasted?: boolean) => void;
  removeReferenceImage: (id?: string) => void;
  setActiveCanvasImage: (entry: HistoryEntry | null) => void;
  setActiveBatchId: (batchId: string | null) => void;
  reuseFromHistory: (entry: HistoryEntry) => void;
  sendPromptToStudio: (prompt: string) => void;
  toggleActiveLora: (lora: LoraItem) => void;
  updateActiveLoraScale: (id: string, scale: number) => void;

  bootstrapData: () => Promise<void>;
  refreshModels: () => Promise<void>;
  refreshAssistants: () => Promise<void>;
  selectAssistant: (repoId: string) => Promise<void>;
  refreshHistory: () => Promise<void>;
  refreshLoras: () => Promise<void>;
  refreshDisk: () => Promise<void>;
  refreshHealth: () => Promise<void>;
  unloadModels: () => Promise<void>;
  submitGeneration: () => Promise<void>;
  enhanceCurrentPrompt: () => Promise<void>;
  inspectAndImportPng: (file: File) => Promise<boolean>;
  cancelTask: (taskId: string) => Promise<void>;
  toggleFavorite: (timestamp: string, next: boolean) => Promise<void>;
  deleteHistoryItem: (timestamp: string) => Promise<void>;
  connectEvents: () => () => void;
}

const initialTheme: ThemeMode = (() => {
  try {
    return localStorage.getItem("solis.studio.theme") === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
})();

function applyThemeClass(theme: ThemeMode) {
  document.documentElement.classList.remove("dark", "light");
  document.documentElement.classList.add(theme);
  try {
    localStorage.setItem("solis.studio.theme", theme);
  } catch {
    // ignore
  }
}

const loadSavedNotifications = (): StudioNotification[] => {
  try {
    const raw = localStorage.getItem("solis.studio.notifications");
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 80) : [];
  } catch {
    return [];
  }
};

const persistNotifications = (items: StudioNotification[]) => {
  try {
    localStorage.setItem("solis.studio.notifications", JSON.stringify(items.slice(0, 80)));
  } catch {
    // ignore
  }
};

applyThemeClass(initialTheme);

export const useStudioStore = create<StudioState>((set, get) => ({
  launchStatus: { phase: "starting", message: "正在连接本地推理引擎…" },
  sseConnected: false,
  toast: null,

  theme: initialTheme,
  view: "studio",
  inspectorOpen: true,
  queueOpen: false,
  notificationsOpen: false,
  commandOpen: false,
  notifications: loadSavedNotifications(),

  models: [],
  assistants: [],
  activeAssistantId: "",
  diskSummary: null,
  downloads: {},
  tasks: [],
  queueLength: 0,
  runningTaskId: null,
  history: [],
  loras: [],
  activeLoras: [],
  memory: null,

  form: {
    modelId: "",
    prompt: "",
    width: 768,
    height: 1376,
    steps: 8,
    guidance: "",
    seed: "",
    imageStrength: 0.35,
    generationMode: "img2img",
    batchSize: 1,
  },
  referenceImages: [],
  activeCanvasImage: null,
  activeBatchId: null,
  submitting: false,
  enhancingPrompt: false,

  setLaunchStatus: (launchStatus) => set({ launchStatus }),
  setTheme: (theme) => {
    applyThemeClass(theme);
    set({ theme });
  },
  toggleTheme: () => {
    const next: ThemeMode = get().theme === "dark" ? "light" : "dark";
    applyThemeClass(next);
    set({ theme: next });
  },
  setView: (view) => set({ view }),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
  setQueueOpen: (queueOpen) => set({ queueOpen, notificationsOpen: queueOpen ? false : get().notificationsOpen }),
  setNotificationsOpen: (notificationsOpen) =>
    set((s) => {
      if (notificationsOpen) {
        const readAll = s.notifications.map((n) => (n.read ? n : { ...n, read: true }));
        persistNotifications(readAll);
        return { notificationsOpen: true, queueOpen: false, notifications: readAll };
      }
      return { notificationsOpen: false };
    }),
  setCommandOpen: (commandOpen) => set({ commandOpen }),

  pushNotification: (item) => {
    const nextItem: StudioNotification = {
      ...item,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      read: get().notificationsOpen,
    };
    set((s) => {
      const next = [nextItem, ...s.notifications].slice(0, 80);
      persistNotifications(next);
      return { notifications: next };
    });
  },

  markAllNotificationsRead: () => {
    set((s) => {
      const next = s.notifications.map((n) => ({ ...n, read: true }));
      persistNotifications(next);
      return { notifications: next };
    });
  },

  clearNotifications: () => {
    persistNotifications([]);
    set({ notifications: [] });
  },

  showToast: (text, type = "info") => {
    set({ toast: { text, type } });
    if (type === "error") {
      get().pushNotification({ level: "error", title: "操作失败", detail: text });
    }
    window.setTimeout(() => {
      if (get().toast?.text === text) set({ toast: null });
    }, 5200);
  },
  clearToast: () => set({ toast: null }),

  updateForm: (patch) => set((s) => ({ form: { ...s.form, ...patch } })),

  selectModel: (modelId) => {
    const model = get().models.find((m) => m.repoId === modelId);
    const isQwen = model?.family === "Qwen Image 2.1 Turbo";
    const nextMode: GenerationMode = isQwen ? get().form.generationMode : "img2img";
    let refs = get().referenceImages;
    if (nextMode !== "reference" && refs.length > 1) {
      refs.slice(1).forEach((r) => URL.revokeObjectURL(r.preview));
      refs = refs.slice(0, 1);
    }
    set((s) => ({
      referenceImages: refs,
      form: {
        ...s.form,
        modelId,
        generationMode: nextMode,
        steps: model?.steps ?? s.form.steps,
        guidance: model?.guidanceMode === "fixed" && model.guidance !== null ? String(model.guidance) : "",
      },
    }));
  },

  addReferenceFiles: (files, pasted = false) => {
    const state = get();
    const model = state.models.find((m) => m.repoId === state.form.modelId);
    const isRefMode = model?.family === "Qwen Image 2.1 Turbo" && state.form.generationMode === "reference";
    const valid = files.filter((f) => ["image/png", "image/jpeg", "image/webp"].includes(f.type));
    if (!valid.length) {
      state.showToast("参考图仅支持 PNG、JPG、WebP 格式", "error");
      return;
    }
    let nextRefs = [...state.referenceImages];
    if (!isRefMode) {
      nextRefs.forEach((r) => URL.revokeObjectURL(r.preview));
      nextRefs = [];
    }
    for (const raw of valid) {
      if (isRefMode && nextRefs.length >= 10) {
        state.showToast("多参考图编辑最多支持 10 张图片", "error");
        break;
      }
      const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[raw.type] || "png";
      const file = pasted ? new File([raw], `clipboard-${Date.now()}.${ext}`, { type: raw.type }) : raw;
      nextRefs.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        name: pasted ? "剪贴板图片" : file.name,
        preview: URL.createObjectURL(file),
      });
      if (!isRefMode) break;
    }
    set({ referenceImages: nextRefs });
    state.showToast(pasted ? "已粘贴参考图" : `已添加 ${valid.length} 张参考图`, "success");
  },

  removeReferenceImage: (id) => {
    const refs = get().referenceImages;
    if (!id) {
      refs.forEach((r) => URL.revokeObjectURL(r.preview));
      set({ referenceImages: [] });
      return;
    }
    const target = refs.find((r) => r.id === id);
    if (target) URL.revokeObjectURL(target.preview);
    set({ referenceImages: refs.filter((r) => r.id !== id) });
  },

  setActiveCanvasImage: (activeCanvasImage) => set({ activeCanvasImage, activeBatchId: null }),
  setActiveBatchId: (activeBatchId) => set({ activeBatchId }),

  reuseFromHistory: (entry) => {
    const state = get();
    const model = state.models.find((m) => m.repoId === entry.model);
    const isQwen = model?.family === "Qwen Image 2.1 Turbo";
    const mode: GenerationMode =
      isQwen && entry.metadata?.generationMode === "reference" ? "reference" : "img2img";
    set((s) => ({
      view: "studio",
      activeCanvasImage: entry,
      activeBatchId: null,
      form: {
        ...s.form,
        modelId: model ? entry.model : s.form.modelId,
        prompt: entry.prompt || "",
        width: entry.width || s.form.width,
        height: entry.height || s.form.height,
        steps: entry.metadata?.steps ?? model?.steps ?? s.form.steps,
        guidance:
          model?.guidanceMode === "editable" && entry.metadata?.guidance != null
            ? String(entry.metadata.guidance)
            : model?.guidanceMode === "fixed" && model.guidance !== null
              ? String(model.guidance)
              : "",
        seed: entry.metadata?.seed != null ? String(entry.metadata.seed) : "",
        imageStrength: entry.metadata?.imageStrength ?? s.form.imageStrength,
        generationMode: mode,
      },
    }));
    state.showToast("已恢复历史生成参数", "success");
  },

  sendPromptToStudio: (prompt) => {
    set((s) => ({ view: "studio", form: { ...s.form, prompt } }));
    get().showToast("已将提示词发送至工作台", "success");
  },

  toggleActiveLora: (lora) => {
    set((s) => {
      const exists = s.activeLoras.some((l) => l.id === lora.id);
      if (exists) return { activeLoras: s.activeLoras.filter((l) => l.id !== lora.id) };
      return {
        activeLoras: [...s.activeLoras, { id: lora.id, name: lora.name, path: lora.path, scale: lora.defaultScale }],
      };
    });
  },

  updateActiveLoraScale: (id, scale) => {
    set((s) => ({
      activeLoras: s.activeLoras.map((l) => (l.id === id ? { ...l, scale } : l)),
    }));
  },

  bootstrapData: async () => {
    await Promise.allSettled([
      get().refreshModels(),
      get().refreshAssistants(),
      get().refreshHistory(),
      get().refreshLoras(),
      get().refreshDisk(),
      get().refreshHealth(),
      api.getTasks().then((res) =>
        set({ tasks: res.tasks, queueLength: res.queueLength, runningTaskId: res.runningTaskId })
      ),
      api.getDownloads().then((list) => {
        const map: Record<string, DownloadTask> = {};
        for (const item of list) map[item.taskId] = item;
        set({ downloads: map });
      }),
    ]);
  },

  refreshModels: async () => {
    try {
      const models = await api.getCatalog();
      const installed = models.filter((m) => m.installed);
      const currentId = get().form.modelId;
      const shouldSelectDefault = !currentId || !installed.some((m) => m.repoId === currentId);
      set({ models });
      if (shouldSelectDefault && installed[0]) get().selectModel(installed[0].repoId);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : "加载模型目录失败", "error");
    }
  },

  refreshAssistants: async () => {
    try {
      const res = await api.getAssistants();
      set({ assistants: res.models, activeAssistantId: res.activeModelId });
    } catch {
      // ignore
    }
  },

  selectAssistant: async (repoId) => {
    try {
      const res = await api.setActiveAssistant(repoId);
      set((s) => ({
        activeAssistantId: res.activeModelId,
        assistants: s.assistants.map((a) => ({ ...a, active: a.repoId === res.activeModelId })),
      }));
      get().showToast("已切换当前视觉与提示词助手", "success");
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : "切换助手失败", "error");
    }
  },

  refreshHistory: async () => {
    try {
      const history = await api.getHistory();
      set((s) => ({ history, activeCanvasImage: s.activeCanvasImage ?? history[0] ?? null }));
    } catch {
      // ignore
    }
  },

  refreshLoras: async () => {
    try {
      const loras = await api.getLoras();
      set({ loras });
    } catch {
      // ignore
    }
  },

  refreshDisk: async () => {
    try {
      const diskSummary = await api.getDiskSummary();
      set({ diskSummary });
    } catch {
      // ignore
    }
  },

  refreshHealth: async () => {
    try {
      const h = await api.health();
      if (h.memory) set({ memory: h.memory });
    } catch {
      // ignore
    }
  },

  unloadModels: async () => {
    try {
      const memory = await api.unloadModels();
      set({ memory });
      get().showToast("已卸载全部常驻模型并释放统一内存", "success");
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : "释放显存失败", "error");
    }
  },

  submitGeneration: async () => {
    const state = get();
    const { form, referenceImages, activeLoras } = state;
    if (!form.modelId) {
      state.showToast("请先在模型库下载至少一个模型", "error");
      return;
    }
    if (!form.prompt.trim()) {
      state.showToast("请输入提示词", "error");
      return;
    }
    const model = state.models.find((m) => m.repoId === form.modelId);
    const isRefMode = model?.family === "Qwen Image 2.1 Turbo" && form.generationMode === "reference";
    if (isRefMode && !referenceImages.length) {
      state.showToast("多参考图编辑需要至少添加一张参考图", "error");
      return;
    }

    set({ submitting: true });
    try {
      const fd = new FormData();
      fd.set("modelId", form.modelId);
      fd.set("prompt", form.prompt);
      fd.set("width", String(form.width));
      fd.set("height", String(form.height));
      fd.set("steps", String(form.steps));
      fd.set("generationMode", form.generationMode);
      fd.set("batchSize", String(form.batchSize));
      if (activeLoras.length > 0) {
        fd.set("loras", JSON.stringify(activeLoras.map((l) => ({ path: l.path, scale: l.scale }))));
      }
      if (model?.guidanceMode === "editable" && form.guidance.trim()) fd.set("guidance", form.guidance.trim());
      if (form.seed.trim()) fd.set("seed", form.seed.trim());
      if (isRefMode) {
        for (const img of referenceImages) fd.append("images", img.file, img.file.name);
      } else if (referenceImages[0]) {
        fd.set("image", referenceImages[0].file, referenceImages[0].file.name);
        fd.set("imageStrength", String(form.imageStrength));
      }

      const created = await api.submitGeneration(fd);
      if (created.batchId) {
        set({ activeBatchId: created.batchId });
        state.showToast(`已提交 ${form.batchSize} 张批量对比任务`, "info");
      } else {
        state.showToast("任务已提交至 MLX 推理队列", "info");
      }
    } catch (err) {
      state.showToast(err instanceof Error ? err.message : "提交生成任务失败", "error");
    } finally {
      set({ submitting: false });
    }
  },

  enhanceCurrentPrompt: async () => {
    const raw = get().form.prompt.trim();
    if (!raw) {
      get().showToast("请先输入简短想法，再点击 AI 扩写", "error");
      return;
    }
    set({ enhancingPrompt: true });
    try {
      const res = await api.enhancePrompt(raw);
      get().updateForm({ prompt: res.prompt });
      get().showToast(`提示词已由本地 VLM 扩写（${res.duration}s）`, "success");
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : "提示词扩写失败", "error");
    } finally {
      set({ enhancingPrompt: false });
    }
  },

  inspectAndImportPng: async (file) => {
    if (file.type !== "image/png") return false;
    try {
      const meta = await api.inspectMedia(file);
      if (meta && meta.embedded && typeof meta.prompt === "string") {
        set((s) => ({
          form: {
            ...s.form,
            prompt: String(meta.prompt || s.form.prompt),
            width: Number(meta.width) || s.form.width,
            height: Number(meta.height) || s.form.height,
            steps: Number(meta.steps) || s.form.steps,
            seed: meta.seed != null ? String(meta.seed) : s.form.seed,
          },
        }));
        get().showToast("已自动解析 PNG 内嵌元数据并还原生成参数", "success");
        return true;
      }
    } catch {
      // fall back to reference image
    }
    return false;
  },

  cancelTask: async (taskId) => {
    try {
      await api.cancelTask(taskId);
      get().showToast("已发送取消指令", "info");
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : "取消任务失败", "error");
    }
  },

  toggleFavorite: async (timestamp, next) => {
    try {
      const updated = await api.patchHistory(timestamp, { favorite: next });
      set((s) => ({
        history: s.history.map((h) => (h.timestamp === timestamp ? { ...h, favorite: updated.favorite } : h)),
        activeCanvasImage:
          s.activeCanvasImage?.timestamp === timestamp
            ? { ...s.activeCanvasImage, favorite: updated.favorite }
            : s.activeCanvasImage,
      }));
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : "更新收藏失败", "error");
    }
  },

  deleteHistoryItem: async (timestamp) => {
    try {
      await api.deleteHistory(timestamp);
      set((s) => {
        const nextHistory = s.history.filter((h) => h.timestamp !== timestamp);
        const nextCanvas =
          s.activeCanvasImage?.timestamp === timestamp ? nextHistory[0] ?? null : s.activeCanvasImage;
        return { history: nextHistory, activeCanvasImage: nextCanvas };
      });
      get().showToast("已删除作品", "info");
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : "删除失败", "error");
    }
  },

  connectEvents: () => {
    let source: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let closed = false;

    const upsertTask = (incoming: GenerationTask) => {
      set((s) => {
        const exists = s.tasks.some((t) => t.taskId === incoming.taskId);
        const tasks = exists
          ? s.tasks.map((t) => (t.taskId === incoming.taskId ? { ...t, ...incoming } : t))
          : [incoming, ...s.tasks];
        return {
          tasks,
          queueLength: tasks.filter((t) => t.status === "pending").length,
          runningTaskId: tasks.find((t) => t.status === "running")?.taskId ?? null,
        };
      });
    };

    const connect = () => {
      if (closed) return;
      source = new EventSource(eventsUrl());
      source.onopen = () => set({ sseConnected: true });
      source.onerror = () => {
        set({ sseConnected: false });
        source?.close();
        if (!closed) reconnectTimer = window.setTimeout(connect, 2000);
      };

      source.addEventListener("snapshot", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data);
          if (data.tasks) {
            set({
              tasks: data.tasks.tasks || [],
              queueLength: data.tasks.queueLength || 0,
              runningTaskId: data.tasks.runningTaskId || null,
            });
          }
          if (Array.isArray(data.downloads)) {
            const map: Record<string, DownloadTask> = {};
            for (const item of data.downloads) map[item.taskId] = item;
            set({ downloads: map });
          }
          if (data.memory) set({ memory: data.memory });
        } catch {
          // ignore
        }
      });

      source.addEventListener("system.memory", (ev) => {
        try {
          set({ memory: JSON.parse((ev as MessageEvent).data) });
        } catch {
          // ignore
        }
      });

      const handleTaskEvent = (ev: Event) => {
        try {
          upsertTask(JSON.parse((ev as MessageEvent).data));
        } catch {
          // ignore
        }
      };

      source.addEventListener("task.created", handleTaskEvent);
      source.addEventListener("task.started", handleTaskEvent);
      source.addEventListener("task.cancelling", handleTaskEvent);
      source.addEventListener("task.cancelled", (ev) => {
        handleTaskEvent(ev);
        get().showToast("任务已取消", "info");
      });
      source.addEventListener("task.progress", (ev) => {
        try {
          const { taskId, step, totalSteps } = JSON.parse((ev as MessageEvent).data);
          set((s) => ({
            tasks: s.tasks.map((t) => (t.taskId === taskId ? { ...t, step, totalSteps } : t)),
          }));
        } catch {
          // ignore
        }
      });
      source.addEventListener("task.completed", (ev) => {
        try {
          const task: GenerationTask = JSON.parse((ev as MessageEvent).data);
          upsertTask(task);
          get().refreshHistory().then(() => {
            if (task.timestamp && !get().activeBatchId) {
              const found = get().history.find((h) => h.timestamp === task.timestamp);
              if (found) set({ activeCanvasImage: found });
            }
          });
          get().showToast(`生成完成（${task.duration ? `${task.duration.toFixed(1)}s` : "已完成"}）`, "success");
          get().pushNotification({
            level: "success",
            title: `图像生成完成（${task.duration ? `${task.duration.toFixed(1)}s` : "已完成"}）`,
            detail: task.prompt,
            view: "studio",
          });
        } catch {
          // ignore
        }
      });
      source.addEventListener("task.failed", (ev) => {
        try {
          const task: GenerationTask = JSON.parse((ev as MessageEvent).data);
          upsertTask(task);
          const errText = task.error || "生成失败";
          set({ toast: { text: errText, type: "error" } });
          get().pushNotification({
            level: "error",
            title: "图像生成失败",
            detail: errText,
            view: "studio",
          });
        } catch {
          // ignore
        }
      });
      source.addEventListener("download.updated", (ev) => {
        try {
          const dl: DownloadTask = JSON.parse((ev as MessageEvent).data);
          const prevStatus = get().downloads[dl.taskId]?.status;
          set((s) => ({ downloads: { ...s.downloads, [dl.taskId]: dl } }));
          if (dl.status === "completed" && prevStatus !== "completed") {
            get().refreshModels();
            get().refreshAssistants();
            get().refreshDisk();
            get().showToast(`模型下载完成：${dl.repoId}`, "success");
            get().pushNotification({
              level: "success",
              title: "模型下载完成",
              detail: dl.repoId,
              view: "models",
            });
          } else if (dl.status === "failed" && prevStatus !== "failed") {
            const errMsg = dl.error || "网络连接超时或被中断，建议在模型库配置代理后重试";
            set({ toast: { text: `下载失败：${dl.repoId}`, type: "error" } });
            get().pushNotification({
              level: "error",
              title: `模型下载失败：${dl.repoId}`,
              detail: errMsg,
              view: "models",
            });
          } else if (dl.status === "cancelled" && prevStatus !== "cancelled") {
            get().pushNotification({
              level: "info",
              title: "已取消模型下载",
              detail: dl.repoId,
              view: "models",
            });
          }
        } catch {
          // ignore
        }
      });
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      source?.close();
    };
  },
}));
