import * as Dialog from "@radix-ui/react-dialog";
import { Copy, ExternalLink, Heart, RotateCcw, Search, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, desktop, imageUrl, isTauriDesktop, thumbnailUrl } from "../lib/api";
import { copyToClipboard, formatDuration, formatTimestamp } from "../lib/format";
import { useStudioStore } from "../store/studioStore";
import type { HistoryEntry } from "../types";
import { DeleteConfirmDialog } from "./DeleteConfirmDialog";

export function GalleryView() {
  const { history, models, reuseFromHistory, toggleFavorite, deleteHistoryItem, showToast } = useStudioStore();
  const [query, setQuery] = useState("");
  const [selectedModel, setSelectedModel] = useState("all");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [serverResults, setServerResults] = useState<HistoryEntry[] | null>(null);
  const [preview, setPreview] = useState<HistoryEntry | null>(null);
  const [pendingDelete, setPendingDelete] = useState<HistoryEntry | null>(null);

  const modelLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of models) map.set(m.repoId, m.name);
    return map;
  }, [models]);

  const modelKeys = useMemo(
    () => ["all", ...Array.from(new Set(history.map((h) => h.model).filter(Boolean)))],
    [history]
  );

  // Server-side SQLite FTS5 query when searching or filtering favorites
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed && !favoriteOnly && selectedModel === "all") {
      setServerResults(null);
      return;
    }
    const timer = window.setTimeout(() => {
      api
        .getHistory({ q: trimmed, model: selectedModel, favorite: favoriteOnly })
        .then(setServerResults)
        .catch(() => setServerResults(null));
    }, 140);
    return () => window.clearTimeout(timer);
  }, [query, selectedModel, favoriteOnly, history.length]);

  const displayed = serverResults ?? history;

  const openOriginal = (timestamp: string) => {
    const filename = `${timestamp}.png`;
    if (isTauriDesktop()) desktop.openImage(filename).catch(() => {});
    else window.open(imageUrl(filename), "_blank", "noopener");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-[var(--bg-surface)] px-5 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {modelKeys.map((key) => {
            const active = selectedModel === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setSelectedModel(key)}
                className={`h-7 rounded-full border px-3 text-[11.5px] font-medium transition-colors ${
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                    : "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {key === "all" ? `Todo (${history.length})` : modelLabels.get(key) || key}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setFavoriteOnly((v) => !v)}
            className={`flex h-7 items-center gap-1 rounded-full border px-3 text-[11.5px] font-medium transition-colors ${
              favoriteOnly
                ? "border-rose-500/50 bg-rose-500/15 text-rose-400"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Heart className={`h-3 w-3 ${favoriteOnly ? "fill-current" : ""}`} />
            <span>Solo favoritos</span>
          </button>
        </div>

        <div className="relative w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar prompt, estilo o modelo…"
            className="h-8 w-full rounded-full border bg-[var(--bg-elevated)] pr-3.5 pl-8 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-5">
        {displayed.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-[var(--text-muted)]">
            <p className="text-[14px] font-medium text-[var(--text-secondary)]">No hay imágenes que coincidan</p>
            <p className="mt-1 text-[12px]">Lo que crees en el estudio se archivará aquí automáticamente</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
            {displayed.map((item) => (
              <article
                key={item.timestamp}
                className="group flex flex-col overflow-hidden rounded-2xl border bg-[var(--bg-surface)] transition-colors hover:border-[var(--border-strong)]"
              >
                <div className="relative aspect-[4/5] overflow-hidden bg-[var(--bg-canvas)]">
                  <button type="button" onClick={() => setPreview(item)} className="block h-full w-full">
                    <img
                      src={thumbnailUrl(item.timestamp)}
                      onError={(e) => {
                        e.currentTarget.src = imageUrl(`${item.timestamp}.png`);
                      }}
                      alt={item.prompt}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleFavorite(item.timestamp, !item.favorite)}
                    title={item.favorite ? "Quitar de favoritos" : "Añadir a favoritos"}
                    className={`absolute top-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 backdrop-blur-xs transition-opacity ${
                      item.favorite ? "text-rose-500 opacity-100" : "text-white opacity-0 group-hover:opacity-100"
                    }`}
                  >
                    <Heart className={`h-3.5 w-3.5 ${item.favorite ? "fill-current" : ""}`} />
                  </button>
                  <div className="absolute right-2 bottom-2 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => reuseFromHistory(item)}
                      title="Reutilizar parámetros"
                      className="flex h-7 w-7 items-center justify-center rounded-lg bg-black/75 text-white hover:bg-[var(--accent)]"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        copyToClipboard(item.prompt);
                        showToast("Prompt copiado", "success");
                      }}
                      title="Copiar prompt"
                      className="flex h-7 w-7 items-center justify-center rounded-lg bg-black/75 text-white hover:bg-black"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(item)}
                      title="Eliminar"
                      className="flex h-7 w-7 items-center justify-center rounded-lg bg-black/75 text-white hover:bg-[var(--danger)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="space-y-1 p-2.5">
                  <p className="line-clamp-2 text-[12px] text-[var(--text-primary)]">{item.prompt}</p>
                  <div className="flex items-center justify-between text-[11px] tabular-nums text-[var(--text-muted)]">
                    <span>
                      {item.width}×{item.height}
                    </span>
                    <span>{formatDuration(item.duration)}</span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      <Dialog.Root open={Boolean(preview)} onOpenChange={(open) => !open && setPreview(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm" />
          <Dialog.Content className="fixed top-1/2 left-1/2 z-50 flex max-h-[90vh] w-[min(960px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border bg-[var(--bg-surface)] shadow-2xl outline-none">
            {preview && (
              <>
                <div className="flex items-center justify-between border-b px-5 py-3">
                  <div>
                    <Dialog.Title className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {modelLabels.get(preview.model) || preview.model}
                    </Dialog.Title>
                    <p className="text-[11px] tabular-nums text-[var(--text-muted)]">
                      {formatTimestamp(preview.timestamp)} · {preview.width}×{preview.height} ·{" "}
                      {formatDuration(preview.duration)}
                      {preview.metadata?.seed != null ? ` · Semilla ${preview.metadata.seed}` : ""}
                    </p>
                  </div>
                  <Dialog.Close className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                    <X className="h-4 w-4" />
                  </Dialog.Close>
                </div>
                <div className="studio-canvas-bg flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
                  <img
                    src={imageUrl(`${preview.timestamp}.png`)}
                    alt={preview.prompt}
                    className="max-h-[60vh] max-w-full rounded-lg object-contain"
                  />
                </div>
                <div className="space-y-3 border-t p-4">
                  <p className="max-h-24 overflow-y-auto text-[12.5px] leading-relaxed text-[var(--text-primary)]">
                    {preview.prompt}
                  </p>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => openOriginal(preview.timestamp)}
                      className="flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Abrir original</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        reuseFromHistory(preview);
                        setPreview(null);
                      }}
                      className="flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Enviar al estudio</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <DeleteConfirmDialog
        target={pendingDelete}
        onCancel={() => setPendingDelete(null)}
        onConfirm={(timestamp) => {
          deleteHistoryItem(timestamp);
          if (preview?.timestamp === timestamp) setPreview(null);
          setPendingDelete(null);
        }}
      />
    </div>
  );
}
