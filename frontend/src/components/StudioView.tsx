import * as Slider from "@radix-ui/react-slider";
import {
  ClipboardPaste,
  Copy,
  ExternalLink,
  Heart,
  ImagePlus,
  Loader2,
  Maximize2,
  Plus,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, desktop, imageUrl, isTauriDesktop, thumbnailUrl } from "../lib/api";
import { ASPECT_PRESETS, copyToClipboard, formatDuration } from "../lib/format";
import { useStudioStore } from "../store/studioStore";
import type { HistoryEntry } from "../types";
import { DeleteConfirmDialog } from "./DeleteConfirmDialog";

export function StudioView() {
  const {
    inspectorOpen,
    models,
    form,
    updateForm,
    selectModel,
    referenceImages,
    addReferenceFiles,
    removeReferenceImage,
    history,
    loras,
    activeLoras,
    toggleActiveLora,
    updateActiveLoraScale,
    refreshLoras,
    activeCanvasImage,
    setActiveCanvasImage,
    activeBatchId,
    setActiveBatchId,
    tasks,
    runningTaskId,
    submitting,
    enhancingPrompt,
    submitGeneration,
    enhanceCurrentPrompt,
    inspectAndImportPng,
    cancelTask,
    reuseFromHistory,
    toggleFavorite,
    deleteHistoryItem,
    setView,
    showToast,
  } = useStudioStore();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [zoom, setZoom] = useState(1);
  const [compareMode, setCompareMode] = useState(false);
  const [compareSplit, setCompareSplit] = useState(50);
  const [dragActive, setDragActive] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showLoraAdd, setShowLoraAdd] = useState(false);
  const [loraPathInput, setLoraPathInput] = useState("");
  const [pendingDelete, setPendingDelete] = useState<HistoryEntry | null>(null);

  const installedModels = useMemo(() => models.filter((m) => m.installed), [models]);
  const selectedModel = useMemo(
    () => installedModels.find((m) => m.repoId === form.modelId),
    [installedModels, form.modelId]
  );
  const isQwenTurbo = selectedModel?.family === "Qwen Image 2.1 Turbo";
  const isRefEditing = isQwenTurbo && form.generationMode === "reference";
  const guidanceEditable = selectedModel?.guidanceMode === "editable";

  const runningTask = useMemo(
    () => tasks.find((t) => t.taskId === runningTaskId) || tasks.find((t) => t.status === "running"),
    [tasks, runningTaskId]
  );

  const batchItems = useMemo(
    () => (activeBatchId ? history.filter((h) => h.batch_id === activeBatchId) : []),
    [history, activeBatchId]
  );

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const items = Array.from(event.clipboardData?.items || []);
      const imgItem = items.find((i) => i.kind === "file" && i.type.startsWith("image/"));
      if (!imgItem) return;
      const file = imgItem.getAsFile();
      if (file) {
        event.preventDefault();
        addReferenceFiles([file], true);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [addReferenceFiles]);

  const canCompare = Boolean(activeCanvasImage && referenceImages[0] && !activeBatchId);

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (!files.length) return;
    if (files.length === 1 && files[0].type === "image/png") {
      const restored = await inspectAndImportPng(files[0]);
      if (restored) return;
    }
    addReferenceFiles(files);
  };

  const handleOpenExternal = (filename: string) => {
    if (isTauriDesktop()) desktop.openImage(filename).catch(() => {});
    else window.open(imageUrl(filename), "_blank", "noopener");
  };

  const handleAddLora = async () => {
    if (!loraPathInput.trim()) return;
    try {
      await api.addLora(loraPathInput.trim());
      setLoraPathInput("");
      setShowLoraAdd(false);
      await refreshLoras();
      showToast("LoRA 权重已登记", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "添加 LoRA 失败", "error");
    }
  };

  const stepProgress =
    runningTask && runningTask.totalSteps && runningTask.totalSteps > 0
      ? Math.min(100, Math.round(((runningTask.step ?? 0) / runningTask.totalSteps) * 100))
      : null;

  return (
    <div
      className="flex min-h-0 flex-1 overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={handleDrop}
    >
      {inspectorOpen && (
        <aside className="flex w-[288px] shrink-0 flex-col border-r bg-[var(--bg-surface)] xl:w-[332px] 2xl:w-[360px]">
          <div className="flex-1 space-y-4 overflow-y-auto p-3.5">
            {/* Model Picker */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  模型
                </label>
                {selectedModel && (
                  <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
                    {selectedModel.sizeGB.toFixed(1)} GB · {selectedModel.steps} 步
                  </span>
                )}
              </div>
              {installedModels.length > 0 ? (
                <select
                  value={form.modelId}
                  onChange={(e) => selectModel(e.target.value)}
                  className="h-8 w-full rounded-lg border bg-[var(--bg-elevated)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  {installedModels.map((m) => (
                    <option key={m.repoId} value={m.repoId}>
                      {m.name}
                    </option>
                  ))}
                </select>
              ) : (
                <button
                  type="button"
                  onClick={() => setView("models")}
                  className="flex h-9 w-full items-center justify-center rounded-lg border border-dashed text-[12px] text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                >
                  尚未下载模型 · 前往模型库 →
                </button>
              )}
            </div>

            {/* Prompt Box + Inline AI Enhance */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  提示词
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={enhancingPrompt || !form.prompt.trim()}
                    onClick={enhanceCurrentPrompt}
                    title="调用本地 Qwen3-VL 将中文/简短想法扩写为专业英文提示词"
                    className="flex h-5 items-center gap-1 rounded bg-[var(--accent-soft)] px-1.5 text-[10.5px] font-medium text-[var(--accent)] transition-opacity hover:opacity-90 disabled:opacity-40"
                  >
                    {enhancingPrompt ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Wand2 className="h-3 w-3" />
                    )}
                    <span>AI 扩写</span>
                  </button>
                  <span className="text-[10.5px] text-[var(--text-muted)]">⌘↵</span>
                </div>
              </div>
              <textarea
                value={form.prompt}
                onChange={(e) => updateForm({ prompt: e.target.value })}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    submitGeneration();
                  }
                }}
                rows={4}
                placeholder="描述画面主体、光线、构图与质感…（支持拖入历史 PNG 自动还原参数）"
                className="w-full resize-none rounded-lg border bg-[var(--bg-elevated)] p-2.5 text-[12.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
              />
            </div>

            {/* Aspect Ratio Visual Grid */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  画幅比例
                </span>
                <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">
                  {form.width} × {form.height}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {ASPECT_PRESETS.map((p) => {
                  const active = form.width === p.width && form.height === p.height;
                  const maxSide = 14;
                  const ratio = p.width / p.height;
                  const iconW = ratio >= 1 ? maxSide : Math.max(6, Math.round(maxSide * ratio));
                  const iconH = ratio <= 1 ? maxSide : Math.max(6, Math.round(maxSide / ratio));
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => updateForm({ width: p.width, height: p.height })}
                      className={`flex h-12 flex-col items-center justify-center gap-1 rounded-xl border text-[10.5px] font-medium tabular-nums transition-colors ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <span className="flex h-4 items-center justify-center">
                        <span
                          style={{ width: `${iconW}px`, height: `${iconH}px` }}
                          className={`block rounded-[2px] border-[1.5px] ${
                            active ? "border-[var(--accent)] bg-[var(--accent)]/15" : "border-current opacity-70"
                          }`}
                        />
                      </span>
                      <span>{p.label}</span>
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center justify-between rounded-md border bg-[var(--bg-elevated)] px-2.5 py-1">
                  <span className="text-[11px] text-[var(--text-muted)]">宽</span>
                  <input
                    type="number"
                    min={256}
                    max={2048}
                    step={isRefEditing ? 32 : 16}
                    value={form.width}
                    onChange={(e) => updateForm({ width: Number(e.target.value) || 768 })}
                    className="w-16 bg-transparent text-right text-[12px] tabular-nums text-[var(--text-primary)] outline-none"
                  />
                </label>
                <label className="flex items-center justify-between rounded-md border bg-[var(--bg-elevated)] px-2.5 py-1">
                  <span className="text-[11px] text-[var(--text-muted)]">高</span>
                  <input
                    type="number"
                    min={256}
                    max={2048}
                    step={isRefEditing ? 32 : 16}
                    value={form.height}
                    onChange={(e) => updateForm({ height: Number(e.target.value) || 1024 })}
                    className="w-16 bg-transparent text-right text-[12px] tabular-nums text-[var(--text-primary)] outline-none"
                  />
                </label>
              </div>
            </div>

            {/* Steps Slider */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  推理步数
                </span>
                <span className="text-[12px] font-medium tabular-nums text-[var(--text-primary)]">
                  {form.steps}
                </span>
              </div>
              <Slider.Root
                value={[form.steps]}
                min={isRefEditing ? 2 : 1}
                max={50}
                step={1}
                onValueChange={([val]) => updateForm({ steps: val })}
                className="relative flex h-4 w-full touch-none items-center select-none"
              >
                <Slider.Track className="relative h-1 w-full grow overflow-hidden rounded-full bg-[var(--bg-active)]">
                  <Slider.Range className="absolute h-full bg-[var(--accent)]" />
                </Slider.Track>
                <Slider.Thumb className="block h-3.5 w-3.5 rounded-full border border-[var(--accent)] bg-white shadow-sm outline-none focus:ring-2 focus:ring-[var(--accent)]" />
              </Slider.Root>
            </div>

            {/* Reference Images */}
            <div className="space-y-2 rounded-xl border bg-[var(--bg-canvas)] p-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  参考图 {referenceImages.length > 0 ? `(${referenceImages.length})` : ""}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ImagePlus className="h-3 w-3" />
                    <span>选择</span>
                  </button>
                  {referenceImages.length > 0 && (
                    <button
                      type="button"
                      onClick={() => removeReferenceImage()}
                      className="flex h-6 items-center rounded-md px-1.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--danger)]"
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>

              {isQwenTurbo && (
                <div className="grid grid-cols-2 gap-1 rounded-lg border bg-[var(--bg-surface)] p-0.5">
                  {(["img2img", "reference"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => updateForm({ generationMode: mode })}
                      className={`h-6 rounded-md text-[11px] font-medium transition-colors ${
                        form.generationMode === mode
                          ? "bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {mode === "img2img" ? "单图构图" : "多图编辑 (1-10)"}
                    </button>
                  ))}
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                multiple={isRefEditing}
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  if (files.length) addReferenceFiles(files);
                  e.target.value = "";
                }}
              />

              {referenceImages.length === 0 ? (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed py-3.5 text-[11px] text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-secondary)]"
                >
                  <ClipboardPaste className="h-4 w-4 opacity-70" />
                  <span>拖入参考图、粘贴 ⌘V 或拖入作品 PNG 还原参数</span>
                </button>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {referenceImages.map((img, idx) => (
                    <div
                      key={img.id}
                      className="group relative overflow-hidden rounded-lg border bg-[var(--bg-surface)]"
                    >
                      <img src={img.preview} alt={img.name} className="h-20 w-full object-cover" />
                      <button
                        type="button"
                        onClick={() => removeReferenceImage(img.id)}
                        className="absolute top-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/70 text-white opacity-0 transition-opacity group-hover:opacity-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                      {isRefEditing && (
                        <button
                          type="button"
                          onClick={() =>
                            updateForm({ prompt: `${form.prompt}${form.prompt ? " " : ""}<image${idx + 1}>` })
                          }
                          className="absolute bottom-1 left-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-[var(--accent)]"
                        >
                          + 图{idx + 1}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {referenceImages.length > 0 && !isRefEditing && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[var(--text-muted)]">原图保留强度</span>
                    <span className="tabular-nums text-[var(--text-primary)]">
                      {form.imageStrength.toFixed(2)}
                    </span>
                  </div>
                  <Slider.Root
                    value={[form.imageStrength]}
                    min={0}
                    max={1}
                    step={0.05}
                    onValueChange={([val]) => updateForm({ imageStrength: val })}
                    className="relative flex h-4 w-full touch-none items-center select-none"
                  >
                    <Slider.Track className="relative h-1 w-full grow overflow-hidden rounded-full bg-[var(--bg-active)]">
                      <Slider.Range className="absolute h-full bg-[var(--accent)]" />
                    </Slider.Track>
                    <Slider.Thumb className="block h-3 w-3 rounded-full border border-[var(--accent)] bg-white shadow-sm outline-none" />
                  </Slider.Root>
                </div>
              )}
            </div>

            {/* LoRA Management Section */}
            <div className="space-y-2 rounded-xl border bg-[var(--bg-canvas)] p-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  LoRA 风格微调 {activeLoras.length > 0 ? `(${activeLoras.length})` : ""}
                </span>
                <button
                  type="button"
                  onClick={() => setShowLoraAdd(!showLoraAdd)}
                  className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  <Plus className="h-3 w-3" />
                  <span>添加</span>
                </button>
              </div>

              {showLoraAdd && (
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={loraPathInput}
                    onChange={(e) => setLoraPathInput(e.target.value)}
                    placeholder="本地 .safetensors 绝对路径…"
                    className="h-7 flex-1 rounded-md border bg-[var(--bg-elevated)] px-2 text-[11.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    onClick={handleAddLora}
                    className="h-7 rounded-md bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white"
                  >
                    保存
                  </button>
                </div>
              )}

              {loras.length === 0 ? (
                <p className="text-[11px] text-[var(--text-muted)]">
                  暂无已登记 LoRA，可点击右上角添加本地 .safetensors 文件
                </p>
              ) : (
                <div className="space-y-2">
                  {loras.map((lora) => {
                    const active = activeLoras.find((a) => a.id === lora.id);
                    return (
                      <div key={lora.id} className="space-y-1 rounded-lg border bg-[var(--bg-surface)] p-2">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => toggleActiveLora(lora)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${
                                active ? "bg-[var(--accent)]" : "bg-[var(--border-strong)]"
                              }`}
                            />
                            <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                              {lora.name}
                            </span>
                          </button>
                          {active && (
                            <span className="text-[11px] tabular-nums text-[var(--accent)]">
                              {active.scale.toFixed(2)}
                            </span>
                          )}
                        </div>
                        {active && (
                          <Slider.Root
                            value={[active.scale]}
                            min={0}
                            max={2}
                            step={0.05}
                            onValueChange={([v]) => updateActiveLoraScale(lora.id, v)}
                            className="relative flex h-3.5 w-full touch-none items-center select-none"
                          >
                            <Slider.Track className="relative h-1 w-full grow overflow-hidden rounded-full bg-[var(--bg-active)]">
                              <Slider.Range className="absolute h-full bg-[var(--accent)]" />
                            </Slider.Track>
                            <Slider.Thumb className="block h-3 w-3 rounded-full border border-[var(--accent)] bg-white" />
                          </Slider.Root>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Advanced Options */}
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => setShowAdvanced(!showAdvanced)}
                className="flex w-full items-center justify-between text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <span className="flex items-center gap-1.5">
                  <SlidersHorizontal className="h-3 w-3" />
                  高级参数（种子 / 引导系数）
                </span>
                <span>{showAdvanced ? "收起" : "展开"}</span>
              </button>

              {showAdvanced && (
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">随机种子</label>
                    <div className="flex items-center rounded-md border bg-[var(--bg-elevated)] pr-1">
                      <input
                        type="number"
                        placeholder="随机"
                        value={form.seed}
                        onChange={(e) => updateForm({ seed: e.target.value })}
                        className="h-7 w-full bg-transparent px-2 text-[12px] tabular-nums text-[var(--text-primary)] outline-none"
                      />
                      <button
                        type="button"
                        title="随机生成种子"
                        onClick={() =>
                          updateForm({ seed: String(Math.floor(Math.random() * 1_000_000_000)) })
                        }
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        <Shuffle className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">
                      引导系数 {guidanceEditable ? "" : "(固定)"}
                    </label>
                    <input
                      type="number"
                      step={0.5}
                      min={0}
                      max={20}
                      disabled={!guidanceEditable}
                      placeholder={selectedModel?.guidanceMode === "ignored" ? "不适用" : "1.0"}
                      value={form.guidance}
                      onChange={(e) => updateForm({ guidance: e.target.value })}
                      className="h-7 w-full rounded-md border bg-[var(--bg-elevated)] px-2 text-[12px] tabular-nums text-[var(--text-primary)] outline-none disabled:opacity-50"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Primary Generate Footer with Batch 1/2/4 */}
          <div className="flex items-center gap-2 border-t bg-[var(--bg-surface)] p-3">
            <div className="flex h-9 items-center rounded-lg border bg-[var(--bg-canvas)] p-0.5">
              {([1, 2, 4] as const).map((count) => (
                <button
                  key={count}
                  type="button"
                  title={`单次生成 ${count} 张`}
                  onClick={() => updateForm({ batchSize: count })}
                  className={`h-7 w-7 rounded-md text-[11.5px] font-medium tabular-nums transition-colors ${
                    form.batchSize === count
                      ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {count}×
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={submitting || !form.modelId}
              onClick={submitGeneration}
              className="flex h-9 flex-1 items-center justify-center gap-2 rounded-full bg-[var(--accent)] text-[13px] font-semibold text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              <span>{submitting ? "正在入队…" : form.batchSize > 1 ? `批量生成 ${form.batchSize} 张` : "生成图像"}</span>
            </button>
          </div>
        </aside>
      )}

      {/* Center Canvas + Bottom Filmstrip */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {dragActive && (
          <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-[var(--accent)] bg-[var(--bg-canvas)]/80 backdrop-blur-xs">
            <p className="text-[14px] font-medium text-[var(--text-primary)]">
              松开以解析作品参数或添加为参考图
            </p>
          </div>
        )}

        <div
          className="studio-canvas-bg relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4 lg:p-6"
          onWheel={(e) => {
            if (e.metaKey || e.ctrlKey) {
              e.preventDefault();
              setZoom((z) => Math.max(0.25, Math.min(3, +(z + (e.deltaY < 0 ? 0.1 : -0.1)).toFixed(2))));
            }
          }}
        >
          {/* Top-right Canvas Controls */}
          <div className="absolute top-3 right-3 z-20 flex items-center gap-1 rounded-lg border bg-[var(--bg-surface)]/90 p-1 backdrop-blur-md">
            {activeBatchId && (
              <button
                type="button"
                onClick={() => setActiveBatchId(null)}
                className="mr-1 rounded px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
              >
                退出四宫格
              </button>
            )}
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)))}
              title="缩小"
              className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              className="px-1.5 text-[11px] tabular-nums text-[var(--text-secondary)]"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))}
              title="放大"
              className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              title="适应画布"
              className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
            {canCompare && (
              <button
                type="button"
                onClick={() => setCompareMode((v) => !v)}
                className={`ml-0.5 flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors ${
                  compareMode
                    ? "bg-[var(--accent)] text-white"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <SplitSquareHorizontal className="h-3.5 w-3.5" />
                <span>对比</span>
              </button>
            )}
          </div>

          {/* Live Running Task HUD */}
          {runningTask && (
            <div className="absolute top-3 left-3 z-20 flex w-72 flex-col gap-2 rounded-xl border bg-[var(--bg-surface)]/95 p-3 shadow-xl backdrop-blur-md">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                  <span className="text-[12px] font-medium text-[var(--text-primary)]">
                    {runningTask.cancelling ? "正在中止…" : "MLX 推理中"}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={runningTask.cancelling}
                  onClick={() => cancelTask(runningTask.taskId)}
                  className="rounded-md border px-2 py-0.5 text-[11px] text-[var(--danger)] hover:bg-[var(--danger)]/10 disabled:opacity-50"
                >
                  取消
                </button>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-active)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                  style={{ width: `${stepProgress ?? 18}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] tabular-nums text-[var(--text-secondary)]">
                <span className="truncate pr-2">{runningTask.modelName || runningTask.modelId}</span>
                <span>
                  {runningTask.totalSteps
                    ? `Step ${runningTask.step ?? 0} / ${runningTask.totalSteps}`
                    : "准备中"}
                </span>
              </div>
            </div>
          )}

          {/* 2x2 Batch Comparison Grid OR Single Image Canvas */}
          {activeBatchId && batchItems.length > 0 ? (
            <div className="grid max-h-full w-full max-w-3xl grid-cols-2 gap-3 p-2">
              {batchItems.map((item) => (
                <button
                  key={item.timestamp}
                  type="button"
                  onClick={() => setActiveCanvasImage(item)}
                  className="group relative overflow-hidden rounded-xl border bg-[var(--bg-surface)] shadow-xl transition-transform hover:scale-[1.01]"
                >
                  <img
                    src={imageUrl(`${item.timestamp}.png`)}
                    alt={item.prompt}
                    className="max-h-[36vh] w-full object-contain"
                  />
                  <span className="absolute right-2 bottom-2 rounded bg-black/75 px-2 py-0.5 text-[10.5px] tabular-nums text-white opacity-0 transition-opacity group-hover:opacity-100">
                    Seed {item.metadata?.seed ?? "—"} · 点击放大
                  </span>
                </button>
              ))}
            </div>
          ) : activeCanvasImage ? (
            <div
              className="relative flex max-h-full max-w-full items-center justify-center transition-transform duration-150"
              style={{ transform: `scale(${zoom})` }}
            >
              {compareMode && referenceImages[0] ? (
                <div className="relative overflow-hidden rounded-xl border shadow-2xl">
                  <img
                    src={imageUrl(`${activeCanvasImage.timestamp}.png`)}
                    alt={activeCanvasImage.prompt}
                    className="block max-h-[calc(100vh-210px)] max-w-full object-contain"
                  />
                  <div
                    className="pointer-events-none absolute inset-0 overflow-hidden"
                    style={{ clipPath: `inset(0 ${100 - compareSplit}% 0 0)` }}
                  >
                    <img src={referenceImages[0].preview} alt="参考原图" className="h-full w-full object-cover" />
                  </div>
                  <div
                    className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white shadow"
                    style={{ left: `${compareSplit}%` }}
                  />
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={compareSplit}
                    onChange={(e) => setCompareSplit(Number(e.target.value))}
                    aria-label="对比滑块"
                    className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
                  />
                </div>
              ) : (
                <img
                  src={imageUrl(`${activeCanvasImage.timestamp}.png`)}
                  alt={activeCanvasImage.prompt}
                  className="max-h-[calc(100vh-210px)] max-w-full rounded-xl border object-contain shadow-2xl"
                />
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border bg-[var(--bg-surface)] text-[var(--text-muted)]">
                <Sparkles className="h-5 w-5" />
              </div>
              <div>
                <p className="text-[14px] font-medium text-[var(--text-primary)]">画布就绪</p>
                <p className="mt-1 text-[12px] text-[var(--text-muted)]">
                  输入提示词按 ⌘Enter 生成，或直接拖入历史 PNG 还原全部参数
                </p>
              </div>
            </div>
          )}

          {/* Floating Action Pill */}
          {activeCanvasImage && !activeBatchId && (
            <div className="absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-xl border bg-[var(--bg-surface)]/92 px-2 py-1.5 shadow-xl backdrop-blur-md">
              <span className="px-2 text-[11px] tabular-nums text-[var(--text-secondary)]">
                {activeCanvasImage.width}×{activeCanvasImage.height} · {formatDuration(activeCanvasImage.duration)}
              </span>
              <div className="h-3.5 w-px bg-[var(--border-strong)]" />
              <button
                type="button"
                onClick={() => toggleFavorite(activeCanvasImage.timestamp, !activeCanvasImage.favorite)}
                title={activeCanvasImage.favorite ? "取消收藏" : "收藏"}
                className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                  activeCanvasImage.favorite
                    ? "text-rose-500"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Heart className={`h-3.5 w-3.5 ${activeCanvasImage.favorite ? "fill-current" : ""}`} />
              </button>
              <button
                type="button"
                onClick={() => {
                  copyToClipboard(activeCanvasImage.prompt);
                  showToast("已复制提示词", "success");
                }}
                className="flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Copy className="h-3 w-3" />
                <span>复制词</span>
              </button>
              <button
                type="button"
                onClick={() => reuseFromHistory(activeCanvasImage)}
                className="flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
                <span>复用参数</span>
              </button>
              <button
                type="button"
                onClick={() => handleOpenExternal(`${activeCanvasImage.timestamp}.png`)}
                className="flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ExternalLink className="h-3 w-3" />
                <span>原图</span>
              </button>
              <button
                type="button"
                onClick={() => setPendingDelete(activeCanvasImage)}
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--danger)]/10 hover:text-[var(--danger)]"
                title="删除作品"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Bottom Filmstrip using lightweight WebP thumbnails */}
        {history.length > 0 && (
          <div className="flex h-[76px] shrink-0 items-center gap-2 overflow-x-auto border-t bg-[var(--bg-surface)] px-3 py-2">
            {history.slice(0, 60).map((item) => {
              const active = !activeBatchId && activeCanvasImage?.timestamp === item.timestamp;
              return (
                <button
                  key={item.timestamp}
                  type="button"
                  onClick={() => setActiveCanvasImage(item)}
                  className={`relative h-[56px] w-[56px] shrink-0 overflow-hidden rounded-lg border transition-all ${
                    active
                      ? "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-surface)]"
                      : "opacity-75 hover:opacity-100"
                  }`}
                >
                  <img
                    src={thumbnailUrl(item.timestamp)}
                    onError={(e) => {
                      e.currentTarget.src = imageUrl(`${item.timestamp}.png`);
                    }}
                    alt={item.prompt}
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>
      <DeleteConfirmDialog
        target={pendingDelete}
        onCancel={() => setPendingDelete(null)}
        onConfirm={(timestamp) => {
          deleteHistoryItem(timestamp);
          setPendingDelete(null);
        }}
      />
    </div>
  );
}
