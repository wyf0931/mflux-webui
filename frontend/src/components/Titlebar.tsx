import {
  Bell,
  Command,
  Cpu,
  Download,
  Grid,
  Layers,
  ListChecks,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeft,
  ScanSearch,
  Sparkles,
  Sun,
} from "lucide-react";
import { useEffect, useState } from "react";
import { isTauriDesktop } from "../lib/api";
import { formatBytes } from "../lib/format";
import { useStudioStore } from "../store/studioStore";
import type { ViewId } from "../types";
import { SolisLogo } from "./SolisLogo";

const NAV_ITEMS: { id: ViewId; label: string; icon: typeof Sparkles }[] = [
  { id: "studio", label: "Estudio", icon: Sparkles },
  { id: "gallery", label: "Galería", icon: Grid },
  { id: "describe", label: "Imagen → Prompt", icon: ScanSearch },
  { id: "models", label: "Modelos", icon: Layers },
];

export function Titlebar() {
  const {
    view,
    setView,
    theme,
    toggleTheme,
    inspectorOpen,
    toggleInspector,
    queueOpen,
    setQueueOpen,
    notificationsOpen,
    setNotificationsOpen,
    notifications,
    setCommandOpen,
    queueLength,
    runningTaskId,
    downloads,
    memory,
    unloadModels,
    sseConnected,
  } = useStudioStore();

  const desktop = isTauriDesktop();
  const [isFullscreen, setIsFullscreen] = useState(false);
  const activeCount = queueLength + (runningTaskId ? 1 : 0);
  const unreadCount = notifications.filter((n) => !n.read).length;
  const loadedCount = memory?.loadedModels.length ?? 0;
  const activeDownload = Object.values(downloads).find((d) =>
    ["queued", "downloading", "cancelling"].includes(d.status)
  );
  const activeDlPct =
    activeDownload && activeDownload.bytesTotal > 0
      ? Math.min(100, Math.round((activeDownload.bytesDone / activeDownload.bytesTotal) * 100))
      : null;

  useEffect(() => {
    if (!desktop) return;
    let unlisten: (() => void) | null = null;
    import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        const win = getCurrentWindow();
        setIsFullscreen(await win.isFullscreen());
        unlisten = await win.onResized(async () => {
          setIsFullscreen(await win.isFullscreen());
        });
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, [desktop]);

  const handleMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (!desktop || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea, [data-no-drag]")) return;
    import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().startDragging())
      .catch(() => {});
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
    if (!desktop) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea, [data-no-drag]")) return;
    import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize())
      .catch(() => {});
  };

  const toggleFullscreen = () => {
    if (!desktop) return;
    import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        const win = getCurrentWindow();
        const next = !(await win.isFullscreen());
        await win.setFullscreen(next);
        setIsFullscreen(next);
      })
      .catch(() => {});
  };

  return (
    <header
      data-tauri-drag-region
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
      className="flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-[var(--bg-surface)] px-3 select-none"
    >
      {/* Left: Traffic light clearance (auto-collapses in native fullscreen) */}
      <div className={`flex min-w-0 items-center gap-2 transition-[padding] duration-150 ${desktop && !isFullscreen ? "pl-[68px]" : ""}`}>
        {view === "studio" && (
          <button
            type="button"
            onClick={toggleInspector}
            title={inspectorOpen ? "Ocultar panel de parámetros" : "Mostrar panel de parámetros"}
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${
              inspectorOpen
                ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <PanelLeft className="h-3.5 w-3.5" />
          </button>
        )}
        <div className="flex items-center gap-2 pr-1">
          <SolisLogo size={20} />
          <span className="truncate text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
            Solis Studio
          </span>
        </div>
      </div>

      {/* Center: Segmented View Switcher */}
      <nav
        aria-label="Cambiar de vista"
        className="flex shrink-0 items-center gap-0.5 rounded-lg border bg-[var(--bg-canvas)] p-0.5"
      >
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = view === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setView(id)}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-all ${
                active
                  ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{label}</span>
            </button>
          );
        })}
      </nav>

      {/* Right: Download / Memory / Queue / Command / Fullscreen / Theme */}
      <div className="flex shrink-0 items-center gap-1.5">
        {activeDownload && (
          <button
            type="button"
            onClick={() => setView("models")}
            title={`Descargando ${activeDownload.repoId}`}
            className="flex h-7 items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 text-[11px] font-medium tabular-nums text-[var(--accent)]"
          >
            <Download className="h-3 w-3 animate-bounce" />
            <span>
              {activeDlPct !== null && activeDownload.bytesDone > 0 ? `${activeDlPct}%` : "Descargando"}
              {activeDownload.speedBps ? ` · ${formatBytes(activeDownload.speedBps)}/s` : ""}
            </span>
          </button>
        )}

        {memory && (
          <button
            type="button"
            onClick={() => loadedCount > 0 && unloadModels()}
            title={
              loadedCount > 0
                ? `Apple Silicon ${memory.totalMemoryGB} GB memoria unificada · En memoria: ${memory.loadedModels.join(", ")} (clic para liberar)`
                : `Apple Silicon ${memory.totalMemoryGB} GB memoria unificada · Libre`
            }
            className="hidden h-7 items-center gap-1.5 rounded-md border bg-[var(--bg-elevated)] px-2 text-[11px] tabular-nums text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] lg:flex"
          >
            <Cpu className={`h-3 w-3 ${loadedCount > 0 ? "text-[var(--success)]" : "text-[var(--text-muted)]"}`} />
            <span>
              {loadedCount > 0
                ? `${memory.mlxActiveMB > 0 ? `${(memory.mlxActiveMB / 1024).toFixed(1)}G` : "MLX"} · Liberar`
                : `${memory.totalMemoryGB}G memoria unificada`}
            </span>
          </button>
        )}

        <button
          type="button"
          data-drawer-toggle
          aria-expanded={queueOpen}
          onClick={() => setQueueOpen(!queueOpen)}
          className={`flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors ${
            queueOpen || activeCount > 0
              ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--text-primary)]"
              : "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              runningTaskId
                ? "animate-pulse bg-[var(--accent)]"
                : sseConnected
                  ? "bg-[var(--success)]"
                  : "bg-[var(--warning)]"
            }`}
          />
          <ListChecks className="h-3.5 w-3.5" />
          <span className="hidden tabular-nums md:inline">{activeCount > 0 ? `Cola ${activeCount}` : "Cola"}</span>
        </button>

        <button
          type="button"
          data-drawer-toggle
          aria-expanded={notificationsOpen}
          onClick={() => setNotificationsOpen(!notificationsOpen)}
          title="Centro de mensajes"
          className={`relative flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
            notificationsOpen
              ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Bell className="h-3.5 w-3.5" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[9px] font-semibold tabular-nums text-white">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setCommandOpen(true)}
          title="Paleta de comandos (⌘K)"
          className="flex h-7 items-center gap-1 rounded-md border bg-[var(--bg-elevated)] px-2 text-[11px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
        >
          <Command className="h-3 w-3" />
          <span>K</span>
        </button>

        {desktop && (
          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? "Salir de pantalla completa" : "Pantalla completa"}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        )}

        <button
          type="button"
          onClick={toggleTheme}
          title={theme === "dark" ? "Cambiar a modo claro" : "Cambiar a modo oscuro"}
          className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </button>
      </div>
    </header>
  );
}
