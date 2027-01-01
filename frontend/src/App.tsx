import { useEffect } from "react";
import { BootstrapScreen } from "./components/BootstrapScreen";
import { CommandPalette } from "./components/CommandPalette";
import { DescribeView } from "./components/DescribeView";
import { GalleryView } from "./components/GalleryView";
import { ModelsView } from "./components/ModelsView";
import { NotificationDrawer } from "./components/NotificationDrawer";
import { QueueDrawer } from "./components/QueueDrawer";
import { StudioView } from "./components/StudioView";
import { Titlebar } from "./components/Titlebar";
import { desktop, isTauriDesktop, setApiConfig } from "./lib/api";
import { useStudioStore } from "./store/studioStore";

export function App() {
  const {
    launchStatus,
    setLaunchStatus,
    view,
    bootstrapData,
    connectEvents,
    commandOpen,
    setCommandOpen,
    toast,
    clearToast,
  } = useStudioStore();

  // Desktop Tauri runtime bootstrap & hot-upgrade polling -> whenever phase !== "ready", poll until ready with new port/token
  useEffect(() => {
    if (!isTauriDesktop()) {
      setApiConfig({ baseUrl: "", token: null });
      if (launchStatus.phase !== "ready") {
        setLaunchStatus({ phase: "ready", message: "Conectado al servicio local" });
      }
      return;
    }
    if (launchStatus.phase === "ready") {
      return;
    }

    let cancelled = false;
    let timer: number | null = null;

    const pollDesktop = async () => {
      try {
        const status = await desktop.status();
        if (cancelled) return;
        if (status.phase === "ready" && status.port && status.token) {
          setApiConfig({
            baseUrl: `http://127.0.0.1:${status.port}`,
            token: status.token,
          });
          setLaunchStatus(status);
          return;
        }
        setLaunchStatus(status);
      } catch (err) {
        if (!cancelled) {
          setLaunchStatus({
            phase: "failed",
            message: err instanceof Error ? err.message : "No se pudo leer el estado del motor de escritorio",
          });
        }
      }
      if (!cancelled) {
        timer = window.setTimeout(pollDesktop, 450);
      }
    };

    pollDesktop();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [launchStatus.phase, setLaunchStatus]);

  // Connect SSE & load data once backend is ready
  useEffect(() => {
    if (launchStatus.phase !== "ready") return;
    bootstrapData();
    const disconnect = connectEvents();
    return disconnect;
  }, [launchStatus.phase, bootstrapData, connectEvents]);

  // Global ⌘K shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen(!commandOpen);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commandOpen, setCommandOpen]);

  if (launchStatus.phase !== "ready") {
    return <BootstrapScreen />;
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <Titlebar />
      <main className="flex min-h-0 flex-1 overflow-hidden">
        {view === "studio" && <StudioView />}
        {view === "gallery" && <GalleryView />}
        {view === "describe" && <DescribeView />}
        {view === "models" && <ModelsView />}
      </main>
      <QueueDrawer />
      <NotificationDrawer />
      <CommandPalette />

      {toast && (
        <div
          role="status"
          onClick={clearToast}
          className={`fixed right-4 bottom-4 z-50 cursor-pointer rounded-xl border px-3.5 py-2.5 text-[12px] font-medium shadow-xl backdrop-blur-md ${
            toast.type === "error"
              ? "border-[var(--danger)]/40 bg-[var(--bg-surface)] text-[var(--danger)]"
              : toast.type === "success"
                ? "border-[var(--success)]/40 bg-[var(--bg-surface)] text-[var(--success)]"
                : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
