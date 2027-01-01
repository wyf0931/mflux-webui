import { AlertCircle, Bell, CheckCheck, CheckCircle2, Info, Trash2, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { formatDateTime } from "../lib/format";
import { useDrawerDismiss } from "../lib/useDrawerDismiss";
import { useStudioStore } from "../store/studioStore";

export function NotificationDrawer() {
  const {
    notificationsOpen,
    setNotificationsOpen,
    notifications,
    markAllNotificationsRead,
    clearNotifications,
    setView,
  } = useStudioStore();
  const [filter, setFilter] = useState<"all" | "error">("all");
  const drawerRef = useRef<HTMLElement>(null);

  const items = useMemo(
    () => (filter === "error" ? notifications.filter((n) => n.level === "error") : notifications),
    [notifications, filter]
  );

  useDrawerDismiss(drawerRef, notificationsOpen, () => setNotificationsOpen(false));

  if (!notificationsOpen) return null;

  return (
    <>
      <aside
        ref={drawerRef}
        className="fixed top-10 right-0 bottom-0 z-50 flex w-[400px] max-w-[92vw] flex-col border-l bg-[var(--bg-surface)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b px-4 py-3">
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-[var(--accent)]" />
            <div>
              <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">Centro de mensajes</h2>
              <p className="text-[11px] text-[var(--text-muted)]">Resumen de eventos asíncronos: generación, descargas, motor…</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setNotificationsOpen(false)}
            className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between border-b bg-[var(--bg-canvas)] px-4 py-2">
          <div className="flex items-center gap-1">
            {(
              [
                ["all", `Todo (${notifications.length})`],
                ["error", `Errores (${notifications.filter((n) => n.level === "error").length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`h-6 rounded-full px-2.5 text-[11px] font-medium transition-colors ${
                  filter === key
                    ? "bg-[var(--text-primary)] text-[var(--bg-canvas)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={markAllNotificationsRead}
              title="Marcar todo como leído"
              className="flex h-6 items-center gap-1 rounded-full px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <CheckCheck className="h-3 w-3" />
              <span>Leído</span>
            </button>
            <button
              type="button"
              onClick={clearNotifications}
              title="Borrar todos los mensajes"
              className="flex h-6 items-center gap-1 rounded-full px-2 text-[11px] text-[var(--text-muted)] hover:text-[var(--danger)]"
            >
              <Trash2 className="h-3 w-3" />
              <span>Vaciar</span>
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-2 overflow-y-auto p-3">
          {items.length === 0 ? (
            <div className="py-16 text-center text-[12px] text-[var(--text-muted)]">
              {filter === "error" ? "No hay errores" : "No hay mensajes del sistema"}
            </div>
          ) : (
            items.map((item) => (
              <div
                key={item.id}
                onClick={() => {
                  if (item.view) {
                    setView(item.view);
                    setNotificationsOpen(false);
                  }
                }}
                className={`space-y-1.5 rounded-xl border bg-[var(--bg-canvas)] p-3 transition-colors ${
                  item.view ? "cursor-pointer hover:border-[var(--accent)]" : ""
                } ${!item.read ? "border-[var(--border-strong)]" : ""}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2">
                    {item.level === "error" ? (
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--danger)]" />
                    ) : item.level === "success" ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: "var(--success)" }} />
                    ) : (
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <span className="text-[12.5px] font-medium text-[var(--text-primary)]">{item.title}</span>
                  </div>
                  {!item.read && <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />}
                </div>
                {item.detail && (
                  <p className="pl-5.5 text-[11.5px] leading-relaxed break-words text-[var(--text-secondary)]">
                    {item.detail}
                  </p>
                )}
                <div className="flex items-center justify-between pl-5.5 text-[10.5px] tabular-nums text-[var(--text-muted)]">
                  <span>{formatDateTime(item.timestamp)}</span>
                  {item.view && <span className="text-[var(--accent)]">Ir →</span>}
                </div>
              </div>
            ))
          )}
        </div>
      </aside>
    </>
  );
}
