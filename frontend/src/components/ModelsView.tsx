import * as Dialog from "@radix-ui/react-dialog";
import { CheckCircle2, Cpu, Download, ExternalLink, FolderOpen, Globe, HardDrive, Plus, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, desktop, isTauriDesktop } from "../lib/api";
import { formatBytes, formatDuration } from "../lib/format";
import { useStudioStore } from "../store/studioStore";
import type { EngineInfo, MemoryFit, ModelCatalogItem } from "../types";

type CatalogCategory = "image" | "assistant";
type ModelTab = "all" | "installed" | "available";
type MirrorSource = "huggingface" | "modelscope";

const FIT_BADGE: Record<MemoryFit, { label: string; style: React.CSSProperties }> = {
  optimal: {
    label: "Recomendado",
    style: { backgroundColor: "var(--success-bg)", color: "var(--success)" },
  },
  comfortable: {
    label: "Funciona",
    style: { backgroundColor: "var(--warning-bg)", color: "var(--warning)" },
  },
  tight: {
    label: "Memoria justa",
    style: { backgroundColor: "var(--danger-bg)", color: "var(--danger)" },
  },
};

interface GroupedModel {
  key: string;
  primary: ModelCatalogItem;
  variants: Partial<Record<MirrorSource, ModelCatalogItem>>;
  installedVariant?: ModelCatalogItem;
}

export function ModelsView() {
  const {
    models,
    assistants,
    memory,
    diskSummary,
    downloads,
    refreshModels,
    refreshAssistants,
    selectAssistant,
    refreshDisk,
    setLaunchStatus,
    showToast,
  } = useStudioStore();
  const [category, setCategory] = useState<CatalogCategory>("image");
  const [activeTab, setActiveTab] = useState<ModelTab>("all");
  const [preferredSource, setPreferredSource] = useState<MirrorSource>("huggingface");
  const [engineOpen, setEngineOpen] = useState(false);
  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null);
  const [proxyOpen, setProxyOpen] = useState(false);
  const [proxyUrl, setProxyUrl] = useState("");
  const [systemProxy, setSystemProxy] = useState("");
  const [proxyDraft, setProxyDraft] = useState("");
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customRepo, setCustomRepo] = useState("");
  const [customName, setCustomName] = useState("");
  const [customBackend, setCustomBackend] = useState("flux2-4b");

  useEffect(() => {
    api.getEngineInfo().then(setEngineInfo).catch(() => {});
    api.getProxy().then((res) => {
      setProxyUrl(res.proxy || "");
      setSystemProxy(res.systemProxy || "");
      setProxyDraft(res.proxy || "");
    }).catch(() => {});
  }, []);

  const openProxyDialog = () => {
    setProxyDraft(proxyUrl);
    setProxyTestResult(null);
    setProxyOpen(true);
    api.getProxy().then((res) => setSystemProxy(res.systemProxy || "")).catch(() => {});
  };

  const handleTestProxy = async () => {
    setTestingProxy(true);
    setProxyTestResult(null);
    try {
      const res = await api.testProxy(proxyDraft);
      setProxyTestResult({
        ok: true,
        text: `Conexión correcta · ${res.target} · ${res.latencyMs} ms`,
      });
    } catch (err) {
      setProxyTestResult({
        ok: false,
        text: err instanceof Error ? err.message : "La prueba de conexión ha fallado",
      });
    } finally {
      setTestingProxy(false);
    }
  };

  const handleSaveProxy = async (value: string) => {
    try {
      const res = await api.setProxy(value);
      setProxyUrl(res.proxy || "");
      setProxyDraft(res.proxy || "");
      setProxyOpen(false);
      showToast(res.proxy ? `Proxy de descargas activado: ${res.proxy}` : "Modo directo activado", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "No se pudo guardar el proxy", "error");
    }
  };

  const mfluxVersion = engineInfo?.packages.find((p) => p.name === "mflux")?.version;
  const mlxVersion = engineInfo?.packages.find((p) => p.name === "mlx")?.version;

  // Agrupa por clave de modelo para no mostrar dos tarjetas del mismo modelo en HF / MS
  const groupedModels = useMemo<GroupedModel[]>(() => {
    const map = new Map<string, GroupedModel>();
    for (const item of models) {
      let group = map.get(item.key);
      if (!group) {
        group = { key: item.key, primary: item, variants: {} };
        map.set(item.key, group);
      }
      group.variants[item.source] = item;
      if (item.installed) group.installedVariant = item;
    }
    return Array.from(map.values()).map((g) => ({
      ...g,
      primary: g.installedVariant || g.variants[preferredSource] || g.variants.huggingface || g.variants.modelscope || g.primary,
    }));
  }, [models, preferredSource]);

  const counts = useMemo(() => {
    const installed = groupedModels.filter((g) => Boolean(g.installedVariant)).length;
    return {
      all: groupedModels.length,
      installed,
      available: groupedModels.length - installed,
    };
  }, [groupedModels]);

  const filteredGroups = useMemo(() => {
    if (activeTab === "installed") return groupedModels.filter((g) => Boolean(g.installedVariant));
    if (activeTab === "available") return groupedModels.filter((g) => !g.installedVariant);
    return groupedModels;
  }, [groupedModels, activeTab]);

  const startDownload = async (repoId: string, source: string) => {
    try {
      await api.startDownload(repoId, source);
      showToast(`Descarga iniciada: ${repoId}`, "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "No se pudo crear la tarea de descarga", "error");
    }
  };

  const cancelDownload = async (repoId: string, source: string) => {
    try {
      await api.cancelDownload(repoId, source);
      showToast("Cancelación de la descarga solicitada", "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "No se pudo cancelar", "error");
    }
  };

  const handleCleanCache = async (repoId: string, source: string) => {
    try {
      const res = await api.deleteModelCache(repoId, source);
      await Promise.all([refreshModels(), refreshAssistants(), refreshDisk()]);
      showToast(`Caché eliminada; liberados ${formatBytes(res.freedBytes)}`, "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "No se pudo limpiar la caché", "error");
    }
  };

  const handleAddCustom = async () => {
    if (!customRepo.trim()) return;
    try {
      await api.addCustomModel({
        repoId: customRepo.trim(),
        name: customName.trim() || customRepo.trim(),
        backend: customBackend,
      });
      setCustomOpen(false);
      setCustomRepo("");
      setCustomName("");
      await refreshModels();
      showToast("Modelo personalizado añadido", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "No se pudo añadir", "error");
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Header + Tabs + Mirror Source Switcher */}
      <div className="border-b bg-[var(--bg-surface)] px-5 py-3.5">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">Biblioteca de modelos</h1>
            <p className="mt-0.5 flex items-center gap-1.5 text-[11.5px] tabular-nums text-[var(--text-muted)]">
              {diskSummary ? (
                <>
                  <HardDrive className="h-3 w-3" />
                  <span>
                    En uso {formatBytes(diskSummary.totalCacheBytes)} · Libre en disco{" "}
                    {formatBytes(diskSummary.freeDiskBytes)}
                  </span>
                </>
              ) : (
                <span>Los modelos se recomiendan según la memoria de tu Mac</span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setCustomOpen(true)}
              className="flex h-8 items-center gap-1.5 rounded-full border bg-[var(--bg-elevated)] px-3.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Modelo personalizado</span>
            </button>
            <button
              type="button"
              onClick={openProxyDialog}
              className="flex h-8 items-center gap-1.5 rounded-full border bg-[var(--bg-elevated)] px-3.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <Globe className="h-3.5 w-3.5" />
              <span>Proxy de red</span>
              {proxyUrl && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />}
            </button>
            <button
              type="button"
              onClick={() => {
                setEngineOpen(true);
                api.getEngineInfo().then(setEngineInfo).catch(() => {});
              }}
              className="flex h-8 items-center gap-1.5 rounded-full border bg-[var(--bg-elevated)] px-3.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <Cpu className="h-3.5 w-3.5" />
              <span className="tabular-nums">
                {mfluxVersion && mlxVersion ? `Motor · MLX ${mlxVersion}` : "Motor y versiones"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                refreshModels();
                refreshAssistants();
                refreshDisk();
              }}
              title="Volver a escanear los modelos locales"
              className="flex h-8 w-8 items-center justify-center rounded-full border bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Sub-bar: Category Toggle + Status Tabs / Mirror Selector */}
        <div className="mx-auto mt-3.5 flex max-w-5xl flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Primary Category Switcher */}
            <div className="flex items-center rounded-full border bg-[var(--bg-canvas)] p-0.5">
              {(
                [
                  ["image", `Modelos de imagen (${counts.all})`],
                  ["assistant", `Asistentes visuales y de prompt (${assistants.length})`],
                ] as const
              ).map(([cat, label]) => {
                const active = category === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategory(cat)}
                    className={`h-7 rounded-full px-3.5 text-[12px] font-medium transition-colors ${
                      active
                        ? "bg-[var(--text-primary)] text-[var(--bg-canvas)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {category === "image" && (
              <div className="flex items-center gap-1">
                {(
                  [
                    ["all", "Todos"],
                    ["installed", `Instalados ${counts.installed}`],
                    ["available", `Disponibles ${counts.available}`],
                  ] as const
                ).map(([tab, label]) => {
                  const active = activeTab === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setActiveTab(tab)}
                      className={`h-7 rounded-full px-3 text-[11.5px] font-medium transition-colors ${
                        active
                          ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-active)]"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {category === "image" && (
            <div className="flex items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
              <span>Origen de descarga</span>
              <div className="flex items-center rounded-full border bg-[var(--bg-canvas)] p-0.5">
                {(
                  [
                    ["huggingface", "HuggingFace"],
                    ["modelscope", "ModelScope"],
                  ] as const
                ).map(([src, label]) => {
                  const active = preferredSource === src;
                  return (
                    <button
                      key={src}
                      type="button"
                      onClick={() => setPreferredSource(src)}
                      className={`h-6 rounded-full px-3 text-[11.5px] font-medium transition-colors ${
                        active
                          ? "bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Main Content Area: Image Models OR Curated VLM Assistants */}
      <div className="flex-1 overflow-y-auto p-5">
        {category === "assistant" ? (
          <div className="mx-auto max-w-5xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border bg-[var(--bg-surface)] px-4 py-3 text-[12px]">
              <div className="flex items-center gap-2 text-[var(--text-secondary)]">
                <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                <span>
                  Se usan en el estudio para <strong className="text-[var(--text-primary)]">ampliar y pulir prompts con IA</strong> y{" "}
                  <strong className="text-[var(--text-primary)]">describir imágenes (imagen → prompt)</strong>.
                  {memory
                    ? ` Detectados ${memory.totalMemoryGB} GB de memoria unificada; se marca la cuantización más adecuada.`
                    : " Elige una versión ligera o de alta precisión según la memoria de tu Mac."}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              {assistants.map((a) => {
                const dlKey = `huggingface:${a.repoId}`;
                const dl = downloads[dlKey];
                const isDownloading = dl && ["queued", "downloading", "cancelling"].includes(dl.status);
                const pct =
                  dl && dl.bytesTotal > 0 ? Math.min(100, Math.round((dl.bytesDone / dl.bytesTotal) * 100)) : 0;
                const fit = FIT_BADGE[a.memoryFit];

                return (
                  <div
                    key={a.key}
                    className="flex flex-col justify-between gap-3.5 rounded-2xl border bg-[var(--bg-surface)] p-4.5 transition-colors hover:border-[var(--accent)]"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h2 className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
                              {a.name}
                            </h2>
                            {a.recommended && (
                              <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
                                Recomendado para tu Mac
                              </span>
                            )}
                            <span
                              style={fit.style}
                              className="rounded-full px-2.5 py-0.5 text-[10.5px] font-medium"
                            >
                              {fit.label}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                            {a.repoId}
                          </p>
                        </div>
                        <span className="shrink-0 rounded-full bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                          {a.quantization}
                        </span>
                      </div>

                      <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">{a.tagline}</p>

                      <div className="flex flex-wrap items-center gap-2 text-[11.5px] tabular-nums text-[var(--text-muted)]">
                        <span>{a.family}</span>
                        <span>·</span>
                        <span>~{a.sizeGB.toFixed(1)} GB</span>
                        <span>·</span>
                        <span>{a.tier}</span>
                      </div>
                    </div>

                    {isDownloading && dl && (
                      <div className="space-y-1.5 rounded-xl border bg-[var(--bg-canvas)] p-3">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="truncate pr-2 text-[var(--text-secondary)]">
                            {dl.currentFile || "Conectando con el repositorio…"}
                          </span>
                          <span className="shrink-0 tabular-nums font-medium text-[var(--text-primary)]">
                            {dl.speedBps ? `${formatBytes(dl.speedBps)}/s` : "Conectando…"}
                            {dl.etaSeconds ? ` · ~${formatDuration(dl.etaSeconds)}` : ""}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-active)]">
                          {dl.bytesDone > 0 && dl.bytesTotal > 0 ? (
                            <div
                              className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                              style={{ width: `${Math.max(pct, 3)}%` }}
                            />
                          ) : (
                            <div className="solis-progress-indeterminate h-full rounded-full bg-[var(--accent)]" />
                          )}
                        </div>
                        <div className="flex items-center justify-between text-[11px] tabular-nums text-[var(--text-muted)]">
                          <span>
                            {dl.filesTotal ? `Archivos ${dl.filesDone}/${dl.filesTotal}` : "Descargando la lista de archivos"}
                          </span>
                          <span>
                            {dl.bytesTotal > 0
                              ? `${formatBytes(dl.bytesDone)} / ${formatBytes(dl.bytesTotal)} (${pct}%)`
                              : formatBytes(dl.bytesDone)}
                          </span>
                        </div>
                      </div>
                    )}

                    {dl?.status === "failed" && (
                      <div className="space-y-2 rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-bg)] p-3 text-[11.5px] text-[var(--danger)]">
                        <p className="break-words leading-relaxed">
                          Error de descarga: {dl.error || "Tiempo de espera agotado o conexión interrumpida; configura un proxy y vuelve a intentarlo"}
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setProxyDraft(proxyUrl);
                              setProxyOpen(true);
                            }}
                            className="rounded-full border border-current px-2.5 py-0.5 text-[11px] font-medium hover:opacity-80"
                          >
                            Configurar proxy
                          </button>
                          <button
                            type="button"
                            onClick={() => startDownload(a.repoId, "huggingface")}
                            className="rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)]"
                          >
                            Reintentar descarga
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-between border-t pt-3">
                      <a
                        href={a.repoUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span>Ver detalles</span>
                      </a>

                      {a.installed ? (
                        <div className="flex items-center gap-2">
                          {a.active ? (
                            <span
                              style={{ color: "var(--success)" }}
                              className="flex items-center gap-1 text-[12px] font-medium"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>En uso</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => selectAssistant(a.repoId)}
                              className="h-7 rounded-full bg-[var(--text-primary)] px-3 text-[11.5px] font-medium text-[var(--bg-canvas)] hover:opacity-90"
                            >
                              Usar como asistente
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleCleanCache(a.repoId, "huggingface")}
                            title="Elimina los pesos locales para liberar espacio en disco"
                            className="flex h-7 items-center gap-1 rounded-full border px-2.5 text-[11px] text-[var(--text-muted)] hover:border-[var(--danger)]/40 hover:text-[var(--danger)]"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>Limpiar</span>
                          </button>
                        </div>
                      ) : isDownloading ? (
                        <button
                          type="button"
                          onClick={() => cancelDownload(a.repoId, "huggingface")}
                          className="flex h-8 items-center gap-1 rounded-full border px-3 text-[11.5px] font-medium text-[var(--danger)] hover:bg-[var(--danger-bg)]"
                        >
                          <X className="h-3.5 w-3.5" />
                          <span>Cancelar descarga</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => startDownload(a.repoId, "huggingface")}
                          className="flex h-8 items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-[12px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>{dl && dl.bytesDone > 0 ? "Continuar descarga" : "Descargar asistente"}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : filteredGroups.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center text-[var(--text-muted)]">
            <p className="text-[13px] font-medium text-[var(--text-secondary)]">No hay modelos en esta categoría</p>
          </div>
        ) : (
          <div className="mx-auto grid max-w-5xl grid-cols-1 gap-3.5 md:grid-cols-2">
            {filteredGroups.map((group) => {
              const m = group.primary;
              const dlKey = `${m.source}:${m.repoId}`;
              const dl = downloads[dlKey];
              const isDownloading = dl && ["queued", "downloading", "cancelling"].includes(dl.status);
              const pct =
                dl && dl.bytesTotal > 0 ? Math.min(100, Math.round((dl.bytesDone / dl.bytesTotal) * 100)) : 0;
              const fit = m.memoryFit ? FIT_BADGE[m.memoryFit] : null;
              const hasBothMirrors = Boolean(group.variants.huggingface && group.variants.modelscope);

              return (
                <div
                  key={group.key}
                  className="flex flex-col justify-between gap-3.5 rounded-2xl border bg-[var(--bg-surface)] p-4.5 transition-colors hover:border-[var(--accent)]"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h2 className="truncate text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
                            {m.name}
                          </h2>
                          {fit && (
                            <span
                              style={fit.style}
                              className="shrink-0 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium"
                            >
                              {fit.label}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                          {m.repoId}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                        {m.source === "huggingface" ? "HF" : "MS"}
                        {hasBothMirrors && !m.installed ? " · 2 orígenes" : ""}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11.5px] tabular-nums text-[var(--text-secondary)]">
                      <span>{m.family}</span>
                      <span>·</span>
                      <span>{m.diskBytes ? formatBytes(m.diskBytes) : `${m.sizeGB.toFixed(1)} GB`}</span>
                      <span>·</span>
                      <span>Por defecto {m.steps} pasos</span>
                      {m.supportsReferenceEditing && (
                        <>
                          <span>·</span>
                          <span className="font-medium text-[var(--accent)]">Edición con varias referencias</span>
                        </>
                      )}
                    </div>
                  </div>

                  {isDownloading && dl && (
                    <div className="space-y-1.5 rounded-xl border bg-[var(--bg-canvas)] p-3">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="truncate pr-2 text-[var(--text-secondary)]">
                          {dl.currentFile || "Conectando con el repositorio…"}
                        </span>
                        <span className="shrink-0 tabular-nums text-[var(--text-primary)]">
                          {dl.speedBps ? `${formatBytes(dl.speedBps)}/s` : ""}
                          {dl.etaSeconds ? ` · ~${formatDuration(dl.etaSeconds)}` : ""}
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-active)]">
                        {dl.bytesDone > 0 && dl.bytesTotal > 0 ? (
                          <div
                            className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                            style={{ width: `${Math.max(pct, 3)}%` }}
                          />
                        ) : (
                          <div className="solis-progress-indeterminate h-full rounded-full bg-[var(--accent)]" />
                        )}
                      </div>
                      <div className="flex items-center justify-between text-[10.5px] tabular-nums text-[var(--text-muted)]">
                        <span>
                          Archivos {dl.filesDone}/{dl.filesTotal || "?"}
                        </span>
                        <span>
                          {dl.bytesTotal > 0
                            ? `${formatBytes(dl.bytesDone)} / ${formatBytes(dl.bytesTotal)} (${pct}%)`
                            : dl.status}
                        </span>
                      </div>
                    </div>
                  )}

                  {dl?.status === "failed" && (
                    <div className="space-y-2 rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-bg)] p-3 text-[11.5px] text-[var(--danger)]">
                      <p className="break-words leading-relaxed">
                        Error de descarga: {dl.error || "Tiempo de espera agotado o conexión interrumpida; configura un proxy y vuelve a intentarlo"}
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setProxyDraft(proxyUrl);
                            setProxyOpen(true);
                          }}
                          className="rounded-full border border-current px-2.5 py-0.5 text-[11px] font-medium hover:opacity-80"
                        >
                          Configurar proxy
                        </button>
                        <button
                          type="button"
                          onClick={() => startDownload(m.repoId, m.source)}
                          className="rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)]"
                        >
                          Reintentar descarga
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between border-t pt-3">
                    <a
                      href={m.repoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>Ver detalles</span>
                    </a>

                    {m.installed ? (
                      <div className="flex items-center gap-2">
                        <span
                          style={{ color: "var(--success)" }}
                          className="flex items-center gap-1 text-[12px] font-medium"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Listo</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCleanCache(m.repoId, m.source)}
                          title="Elimina los pesos locales para liberar espacio en disco"
                          className="flex h-7 items-center gap-1 rounded-full border px-2.5 text-[11px] text-[var(--text-muted)] hover:border-[var(--danger)]/40 hover:text-[var(--danger)]"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Limpiar</span>
                        </button>
                      </div>
                    ) : isDownloading ? (
                      <button
                        type="button"
                        onClick={() => cancelDownload(m.repoId, m.source)}
                        className="flex h-8 items-center gap-1 rounded-full border px-3 text-[11.5px] font-medium text-[var(--danger)] hover:bg-[var(--danger-bg)]"
                      >
                        <X className="h-3.5 w-3.5" />
                        <span>Cancelar descarga</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => startDownload(m.repoId, m.source)}
                        className="flex h-8 items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-[12px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>{dl && dl.bytesDone > 0 ? "Continuar descarga" : "Descargar modelo"}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Network Proxy Dialog */}
      <Dialog.Root open={proxyOpen} onOpenChange={setProxyOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs" />
          <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[min(460px,92vw)] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border bg-[var(--bg-surface)] p-5 shadow-2xl outline-none">
            <div className="flex items-center justify-between">
              <div>
                <Dialog.Title className="text-[14px] font-semibold text-[var(--text-primary)]">
                  Proxy de red para descargas
                </Dialog.Title>
                <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                  Compatible con proxies HTTP / HTTPS / SOCKS5; se aplica de inmediato a todas las descargas de modelos y asistentes
                </p>
              </div>
              <Dialog.Close className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>

            <div className="space-y-2.5">
              {systemProxy && (
                <div className="flex items-center justify-between gap-2 rounded-xl border bg-[var(--bg-canvas)] px-3 py-2 text-[11.5px]">
                  <span className="truncate text-[var(--text-secondary)]">
                    Proxy del sistema macOS detectado:<strong className="font-mono text-[var(--text-primary)]">{systemProxy}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setProxyDraft(systemProxy);
                      setProxyTestResult(null);
                    }}
                    className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:opacity-85"
                  >
                    Rellenar
                  </button>
                </div>
              )}

              <input
                type="text"
                value={proxyDraft}
                onChange={(e) => {
                  setProxyDraft(e.target.value);
                  setProxyTestResult(null);
                }}
                placeholder="Ej.: http://127.0.0.1:7897 o socks5://127.0.0.1:7897"
                className="h-9 w-full rounded-xl border bg-[var(--bg-elevated)] px-3 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: "Clash Verge (7897)", value: "http://127.0.0.1:7897" },
                  { label: "Clash (7890)", value: "http://127.0.0.1:7890" },
                  { label: "Surge (6152)", value: "http://127.0.0.1:6152" },
                  { label: "V2Ray (1087)", value: "http://127.0.0.1:1087" },
                  { label: "Sin proxy (vaciar)", value: "" },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setProxyDraft(preset.value);
                      setProxyTestResult(null);
                    }}
                    className="rounded-full border bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              {proxyTestResult && (
                <div
                  style={
                    proxyTestResult.ok
                      ? { backgroundColor: "var(--success-bg)", color: "var(--success)" }
                      : { backgroundColor: "var(--danger-bg)", color: "var(--danger)" }
                  }
                  className="rounded-xl px-3 py-2 text-[11.5px] font-medium"
                >
                  {proxyTestResult.ok ? `✓ ${proxyTestResult.text}` : `✕ ${proxyTestResult.text}`}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={testingProxy}
                onClick={handleTestProxy}
                className="h-8 rounded-full border px-3.5 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                {testingProxy ? "Probando…" : "Probar conexión"}
              </button>
              <div className="flex items-center gap-2">
                <Dialog.Close className="h-8 rounded-full border px-4 text-[12px] text-[var(--text-secondary)]">
                  Cancelar
                </Dialog.Close>
                <button
                  type="button"
                  onClick={() => handleSaveProxy(proxyDraft)}
                  className="h-8 rounded-full bg-[var(--accent)] px-4 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                >
                  Guardar configuración
                </button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Engine Version & Hot-Upgrade Dialog */}
      <Dialog.Root open={engineOpen} onOpenChange={setEngineOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs" />
          <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[min(480px,92vw)] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border bg-[var(--bg-surface)] p-5 shadow-2xl outline-none">
            <div className="flex items-center justify-between">
              <div>
                <Dialog.Title className="text-[14px] font-semibold text-[var(--text-primary)]">
                  Motor de inferencia y versiones
                </Dialog.Title>
                <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                  {engineInfo ? `${engineInfo.platform} · Python ${engineInfo.python}` : "Leyendo las versiones del entorno local…"}
                </p>
              </div>
              <Dialog.Close className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>

            {engineInfo && (
              <div className="overflow-hidden rounded-xl border bg-[var(--bg-canvas)]">
                <dl className="divide-y">
                  {engineInfo.packages.map((pkg) => (
                    <div key={pkg.name} className="flex items-center justify-between px-3.5 py-2.5 text-[12px]">
                      <div>
                        <dt className="font-mono font-medium text-[var(--text-primary)]">{pkg.name}</dt>
                        <dd className="text-[11px] text-[var(--text-muted)]">{pkg.role}</dd>
                      </div>
                      <span className="rounded-full bg-[var(--bg-elevated)] px-2.5 py-0.5 font-mono text-[11.5px] tabular-nums text-[var(--text-secondary)]">
                        v{pkg.version}
                      </span>
                    </div>
                  ))}
                </dl>
              </div>
            )}

            <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
              Solis Studio ejecuta el motor de inferencia en un entorno virtual de Python gestionado aparte. Al pulsar «Actualizar motor» se actualizan MLX, Metal y las dependencias de descarga dentro de los límites de compatibilidad de la app y se reinicia el servicio local; las versiones mayores de <code className="font-mono">mflux</code>{" "}
              que cambian la arquitectura de los modelos se publican tras validarlas con cada versión de Solis Studio para garantizar la estabilidad.
            </p>

            <div className="flex items-center justify-between gap-2 pt-1">
              {isTauriDesktop() ? (
                <button
                  type="button"
                  onClick={() => desktop.openLogs().catch(() => {})}
                  className="flex h-8 items-center gap-1.5 rounded-full border px-3.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>Ver registros</span>
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <Dialog.Close className="h-8 rounded-full border px-4 text-[12px] text-[var(--text-secondary)]">
                  Cerrar
                </Dialog.Close>
                {isTauriDesktop() && (
                  <button
                    type="button"
                    onClick={() => {
                      setEngineOpen(false);
                      desktop
                        .upgradeRuntime()
                        .then(() => {
                          setLaunchStatus({
                            phase: "provisioning",
                            message: "Actualizando el motor de inferencia MLX y reiniciando el servicio local; espera un momento…",
                          });
                        })
                        .catch((err) => showToast(String(err), "error"));
                    }}
                    className="flex h-8 items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Actualizar motor ahora</span>
                  </button>
                )}
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Add Custom Model Dialog */}
      <Dialog.Root open={customOpen} onOpenChange={setCustomOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs" />
          <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[min(440px,90vw)] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border bg-[var(--bg-surface)] p-5 shadow-2xl outline-none">
            <div className="flex items-center justify-between">
              <Dialog.Title className="text-[14px] font-semibold text-[var(--text-primary)]">
                Añadir modelo personalizado
              </Dialog.Title>
              <Dialog.Close className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>
            <div className="space-y-3">
              <label className="block space-y-1">
                <span className="text-[11.5px] text-[var(--text-secondary)]">ID del repositorio</span>
                <input
                  type="text"
                  value={customRepo}
                  onChange={(e) => setCustomRepo(e.target.value)}
                  placeholder="Ej.: mflux-community/flux2-klein-9b-mflux-q4"
                  className="h-9 w-full rounded-xl border bg-[var(--bg-elevated)] px-3 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11.5px] text-[var(--text-secondary)]">Nombre visible (opcional)</span>
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="Si lo dejas vacío se usa el ID del repositorio"
                  className="h-9 w-full rounded-xl border bg-[var(--bg-elevated)] px-3 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11.5px] text-[var(--text-secondary)]">Arquitectura del modelo</span>
                <select
                  value={customBackend}
                  onChange={(e) => setCustomBackend(e.target.value)}
                  className="h-9 w-full rounded-xl border bg-[var(--bg-elevated)] px-3 text-[12px] text-[var(--text-primary)] outline-none"
                >
                  <option value="qwen21">Qwen Image 2.1 Turbo</option>
                  <option value="krea2">Krea 2 Turbo</option>
                  <option value="zimage">Z-Image Turbo</option>
                  <option value="flux2-4b">FLUX.2 Klein 4B</option>
                  <option value="flux2-9b">FLUX.2 Klein 9B</option>
                </select>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Dialog.Close className="h-8 rounded-full border px-4 text-[12px] text-[var(--text-secondary)]">
                Cancelar
              </Dialog.Close>
              <button
                type="button"
                onClick={handleAddCustom}
                className="h-8 rounded-full bg-[var(--accent)] px-4 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                Añadir a la biblioteca
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
