import { ArrowRight, Copy, ImagePlus, Loader2, ScanSearch } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { copyToClipboard } from "../lib/format";
import { useStudioStore } from "../store/studioStore";
import type { DescribeResult } from "../types";

const FOCUS_PRESETS = ["Personas y vestuario", "Luz y ambiente", "Composición y cámara", "Color y tono", "Arquitectura y materiales", "Textura y detalle"];

export function DescribeView() {
  const { assistants, activeAssistantId, selectAssistant, sendPromptToStudio, setView, showToast } = useStudioStore();
  const fileRef = useRef<HTMLInputElement>(null);
  const [modelInfo, setModelInfo] = useState<{ modelId: string; cached: boolean } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [customFocus, setCustomFocus] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<DescribeResult | null>(null);

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  const installedAssistants = assistants.filter((a) => a.installed);

  useEffect(() => {
    api.getDescribeModel().then(setModelInfo).catch(() => {});
  }, [activeAssistantId]);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  const pickFile = (next: File | null) => {
    if (!next) return;
    if (preview) URL.revokeObjectURL(preview);
    setFile(next);
    setPreview(URL.createObjectURL(next));
    setResult(null);
  };

  const handleAnalyze = async () => {
    if (!file) {
      showToast("Selecciona o pega primero una imagen", "error");
      return;
    }
    setLoading(true);
    try {
      const fd = new FormData();
      fd.set("image", file, file.name);
      const combinedFocus = [...selectedTags, customFocus.trim()].filter(Boolean).join(", ");
      if (combinedFocus) fd.set("focus", combinedFocus);
      const res = await api.describeImage(fd);
      setResult(res);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Error al analizar la imagen", "error");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-[var(--bg-canvas)]">
      {/* Left Input */}
      <div className="flex w-[360px] shrink-0 flex-col gap-4 overflow-y-auto border-r bg-[var(--bg-surface)] p-4">
        <div className="space-y-2">
          <h1 className="text-[14px] font-semibold text-[var(--text-primary)]">Imagen → prompt (VLM)</h1>
          {installedAssistants.length > 0 ? (
            <select
              value={activeAssistantId}
              onChange={(e) => selectAssistant(e.target.value)}
              className="h-8 w-full rounded-xl border bg-[var(--bg-elevated)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            >
              {installedAssistants.map((a) => (
                <option key={a.repoId} value={a.repoId}>
                  {a.name} ({a.quantization})
                </option>
              ))}
            </select>
          ) : (
            <button
              type="button"
              onClick={() => setView("models")}
              className="flex h-8 w-full items-center justify-center rounded-xl border border-dashed text-[11.5px] text-[var(--accent)] hover:bg-[var(--accent-soft)]"
            >
              {modelInfo?.cached ? modelInfo.modelId : "Aún no has descargado un asistente visual · Descárgalo en la biblioteca de modelos →"}
            </button>
          )}
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
        />

        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="flex min-h-[200px] w-full flex-col items-center justify-center overflow-hidden rounded-xl border border-dashed bg-[var(--bg-canvas)] p-3 text-[var(--text-muted)] hover:border-[var(--border-strong)]"
        >
          {preview ? (
            <img src={preview} alt="Imagen a analizar" className="max-h-56 rounded-lg object-contain" />
          ) : (
            <div className="flex flex-col items-center gap-2">
              <ImagePlus className="h-6 w-6 opacity-70" />
              <span className="text-[12px]">Haz clic para elegir una imagen de referencia</span>
            </div>
          )}
        </button>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              Enfoque del análisis (opcional, varios)
            </span>
            {selectedTags.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedTags([])}
                className="text-[11px] text-[var(--text-muted)] hover:text-[var(--accent)]"
              >
                Restablecer equilibrio
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedTags([])}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                selectedTags.length === 0
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              Descripción equilibrada
            </button>
            {FOCUS_PRESETS.map((preset) => {
              const active = selectedTags.includes(preset);
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => toggleTag(preset)}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {preset}
                </button>
              );
            })}
          </div>
          <input
            type="text"
            value={customFocus}
            onChange={(e) => setCustomFocus(e.target.value)}
            placeholder="Añade un enfoque personalizado (se suma a las etiquetas)…"
            className="h-8 w-full rounded-xl border bg-[var(--bg-elevated)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          />
        </div>

        <button
          type="button"
          disabled={loading || !file}
          onClick={handleAnalyze}
          className="mt-auto flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />}
          <span>{loading ? "Analizando con el modelo visual…" : "Generar prompt"}</span>
        </button>
      </div>

      {/* Right Result */}
      <div className="flex-1 overflow-y-auto p-6">
        {result ? (
          <div className="mx-auto max-w-3xl space-y-5">
            <div className="rounded-xl border bg-[var(--bg-surface)] p-4">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                  Prompt en inglés generado ({result.duration}s)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      copyToClipboard(result.prompt);
                      showToast("Prompt copiado", "success");
                    }}
                    className="flex h-7 items-center gap-1 rounded-md border px-2.5 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Copy className="h-3 w-3" />
                    <span>Copiar</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => sendPromptToStudio(result.prompt)}
                    className="flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-3 text-[11.5px] font-medium text-white hover:bg-[var(--accent-hover)]"
                  >
                    <span>Enviar al estudio</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
              </div>
              <p className="mt-3 rounded-lg border bg-[var(--bg-canvas)] p-3 text-[13px] leading-relaxed text-[var(--text-primary)]">
                {result.prompt}
              </p>
            </div>

            {result.structure.length > 0 && (
              <div className="overflow-hidden rounded-xl border bg-[var(--bg-surface)]">
                <div className="border-b px-4 py-2.5 text-[12px] font-semibold text-[var(--text-primary)]">
                  Desglose visual estructurado
                </div>
                <dl className="divide-y">
                  {result.structure.map((row) => (
                    <div key={row.label} className="grid grid-cols-[120px_1fr] gap-4 px-4 py-2.5 text-[12.5px]">
                      <dt className="font-medium text-[var(--text-secondary)]">{row.label}</dt>
                      <dd className="text-[var(--text-primary)]">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center text-[var(--text-muted)]">
            <ScanSearch className="h-8 w-8 opacity-50" />
            <p className="mt-2 text-[13px]">Elige una imagen de referencia para extraer un prompt profesional localmente</p>
          </div>
        )}
      </div>
    </div>
  );
}
