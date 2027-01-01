import { AlertTriangle, FolderOpen, Loader2, RefreshCw } from "lucide-react";
import { desktop, isTauriDesktop } from "../lib/api";
import { useStudioStore } from "../store/studioStore";
import { SolisLogo } from "./SolisLogo";

export function BootstrapScreen() {
  const { launchStatus } = useStudioStore();
  const isFailed = launchStatus.phase === "failed";
  const isProvisioning = launchStatus.phase === "provisioning";

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isTauriDesktop() || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, pre")) return;
    import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().startDragging())
      .catch(() => {});
  };

  return (
    <div
      data-tauri-drag-region
      onMouseDown={handleMouseDown}
      className="studio-canvas-bg flex h-full w-full flex-col items-center justify-center p-6 select-none"
    >
      <div className="w-full max-w-md rounded-2xl border bg-[var(--bg-surface)] p-7 shadow-2xl">
        <div className="flex items-center gap-3">
          {isFailed ? (
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--danger-bg)] text-[var(--danger)]">
              <AlertTriangle className="h-5 w-5" />
            </div>
          ) : (
            <SolisLogo size={40} />
          )}
          <div>
            <h1 className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
              Solis Studio
            </h1>
            <p className="text-[12px] text-[var(--text-secondary)]">
              Estudio de creación de imágenes nativo con MLX para Apple Silicon
            </p>
          </div>
        </div>

        <div className="mt-6 rounded-xl border bg-[var(--bg-canvas)] p-4">
          <div className="flex items-center gap-2.5">
            {!isFailed && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)]" />}
            <span className="text-[13px] font-medium text-[var(--text-primary)]">
              {isProvisioning
                ? "Inicializando el entorno de inferencia MLX por primera vez"
                : isFailed
                  ? "Error al iniciar el motor local"
                  : "Despertando el motor de inferencia local"}
            </span>
          </div>
          <p className="mt-2 whitespace-pre-wrap text-[12px] leading-relaxed text-[var(--text-secondary)]">
            {launchStatus.message}
          </p>
          {launchStatus.detail && (
            <pre className="mt-3 max-h-36 overflow-y-auto rounded-lg border bg-[var(--bg-surface)] p-2.5 font-mono text-[11px] text-[var(--text-muted)]">
              {launchStatus.detail}
            </pre>
          )}
        </div>

        {isTauriDesktop() && (
          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => desktop.openLogs().catch(() => {})}
              className="flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>Abrir carpeta de registros</span>
            </button>
            {isFailed && (
              <button
                type="button"
                onClick={() => desktop.retry().catch(() => {})}
                className="flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-[12px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Reiniciar</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
