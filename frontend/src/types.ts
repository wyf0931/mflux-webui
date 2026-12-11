export type ViewId = "studio" | "gallery" | "models" | "describe";
export type ThemeMode = "dark" | "light";
export type GenerationMode = "img2img" | "reference";
export type MemoryFit = "optimal" | "comfortable" | "tight";

export interface ModelCatalogItem {
  key: string;
  source: "huggingface" | "modelscope";
  repoId: string;
  repoUrl: string;
  name: string;
  family: string;
  sizeGB: number;
  diskBytes?: number;
  memoryFit?: MemoryFit;
  custom?: boolean;
  steps: number;
  guidance: number | null;
  guidanceMode: "editable" | "fixed" | "ignored";
  scheduler: string | null;
  installed: boolean;
  supportsImageToImage: boolean;
  supportsReferenceEditing: boolean;
  maxReferenceImages: number;
}

export interface AssistantModelItem {
  key: string;
  source: "huggingface";
  repoId: string;
  repoUrl: string;
  name: string;
  family: string;
  quantization: string;
  sizeGB: number;
  minRamGB: number;
  tier: string;
  tagline: string;
  memoryFit: MemoryFit;
  recommended: boolean;
  installed: boolean;
  active: boolean;
}

export interface DownloadTask {
  taskId: string;
  repoId: string;
  source: "huggingface" | "modelscope";
  status: "queued" | "downloading" | "cancelling" | "cancelled" | "completed" | "failed";
  currentFile: string | null;
  filesDone: number;
  filesTotal: number;
  bytesDone: number;
  bytesTotal: number;
  speedBps?: number;
  etaSeconds?: number | null;
  error: string | null;
}

export interface SystemMemoryStatus {
  totalMemoryGB: number;
  recommendedBudgetGB: number;
  allowCoResidency: boolean;
  mlxActiveMB: number;
  mlxCacheMB: number;
  loadedModels: string[];
  loadedSlots: Record<string, string[]>;
}

export interface EngineInfo {
  appVersion: string;
  python: string;
  platform: string;
  packages: { name: string; version: string; role: string }[];
  pythonExecutable: string;
}

export interface DiskSummary {
  huggingfaceBytes: number;
  modelscopeBytes: number;
  totalCacheBytes: number;
  freeDiskBytes: number;
}

export interface LoraItem {
  id: string;
  name: string;
  path: string;
  defaultScale: number;
  createdAt: string;
  exists: boolean;
}

export interface ActiveLora {
  id: string;
  name: string;
  path: string;
  scale: number;
}

export interface GenerationTask {
  taskId: string;
  status: "pending" | "running" | "succeeded" | "failed" | "cancelled";
  createdAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  prompt: string;
  modelId: string;
  modelName?: string;
  width: number;
  height: number;
  steps?: number | null;
  step?: number;
  totalSteps?: number;
  cancelling?: boolean;
  generationMode: GenerationMode;
  batchId?: string | null;
  referenceCount: number;
  duration?: number | null;
  filename?: string | null;
  timestamp?: string | null;
  metadata?: {
    seed?: number | null;
    steps?: number | null;
    guidance?: number | null;
    scheduler?: string | null;
    generationMode?: GenerationMode;
    referenceCount?: number;
    imageStrength?: number | null;
  } | null;
  error?: string | null;
  logs?: string | null;
  position?: number | null;
  ahead?: number;
  queueLength?: number;
  etaSeconds?: number | null;
}

export interface HistoryEntry {
  timestamp: string;
  model: string;
  width: number;
  height: number;
  prompt: string;
  image_path: string;
  thumbnail_path?: string;
  duration: number;
  favorite?: boolean;
  tags?: string[];
  batch_id?: string | null;
  metadata?: GenerationTask["metadata"];
}

export interface DescribeResult {
  model: string;
  duration: number;
  prompt: string;
  structure: { label: string; value: string }[];
}

export interface DesktopLaunchStatus {
  phase: "starting" | "provisioning" | "ready" | "failed";
  message: string;
  detail?: string | null;
  port?: number | null;
  token?: string | null;
}

export interface ReferenceImageItem {
  id: string;
  file: File;
  name: string;
  preview: string;
}

export interface StudioNotification {
  id: string;
  level: "info" | "success" | "warning" | "error";
  title: string;
  detail?: string;
  timestamp: string;
  read: boolean;
  view?: ViewId;
}
