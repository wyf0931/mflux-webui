import * as Dialog from "@radix-ui/react-dialog";
import { AlertCircle, CheckCircle2, Clock, FileText, Loader2, X, XCircle } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "../lib/api";
import { formatDateTime, formatDuration } from "../lib/format";
import { useDrawerDismiss } from "../lib/useDrawerDismiss";
import { useStudioStore } from "../store/studioStore";
import type { GenerationTask } from "../types";

export function QueueDrawer() {
  const { queueOpen, setQueueOpen, tasks, cancelTask } = useStudioStore();
  const [logModal, setLogModal] = useState<{ taskId: string; text: string } | null>(null);
  const drawerRef = useRef<HTMLElement>(null);

  useDrawerDismiss(drawerRef, queueOpen, () => setQueueOpen(false));

  if (!queueOpen) return null;

  const openLogs = async (task: GenerationTask) => {
    try {
      const detail = await api.getTask(task.taskId);
      setLogModal({ taskId: task.taskId, text: detail.logs || detail.error || "Sin registros detallados" });
    } catch {
      setLogModal({ taskId: task.taskId, text: task.error || "No se pudieron leer los registros" });
    }
  };

  return (
    <>
      <aside
        ref={drawerRef}
        className="fixed top-10 right-0 bottom-0 z-50 flex w-[380px] flex-col border-l bg-[var(--bg-surface)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b px-4 py-3">
          <div>
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Cola de creación</h2>
            <p className="text-[11px] text-[var(--text-muted)]">Sincronización en vivo del progreso y la cola</p>
          </div>
          <button
            type="button"
            onClick={() => setQueueOpen(false)}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-2 overflow-y-auto p-3">
          {tasks.length === 0 ? (
            <div className="py-16 text-center text-[12px] text-[var(--text-muted)]">
              No hay tareas de generación
            </div>
          ) : (
            tasks.map((task) => {
              const canCancel = task.status === "pending" || task.status === "running";
              return (
                <div
                  key={task.taskId}
                  className="space-y-2 rounded-xl border bg-[var(--bg-canvas)] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[11.5px] font-medium">
                      {task.status === "running" && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                      )}
                      {task.status === "pending" && (
                        <Clock className="h-3.5 w-3.5 text-[var(--warning)]" />
                      )}
                      {task.status === "succeeded" && (
                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" />
                      )}
                      {task.status === "failed" && (
                        <AlertCircle className="h-3.5 w-3.5 text-[var(--danger)]" />
                      )}
                      {task.status === "cancelled" && (
                        <XCircle className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      )}
                      <span className="text-[var(--text-primary)]">
                        {task.status === "running"
                          ? task.totalSteps
                            ? `En curso · Paso ${task.step ?? 0}/${task.totalSteps}`
                            : "En curso"
                          : task.status === "pending"
                            ? `En cola (posición ${task.position ?? 1})`
                            : task.status === "succeeded"
                              ? `Completado · ${formatDuration(task.duration)}`
                              : task.status === "cancelled"
                                ? "Cancelado"
                                : "Error"}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {canCancel && (
                        <button
                          type="button"
                          disabled={task.cancelling}
                          onClick={() => cancelTask(task.taskId)}
                          className="rounded border px-2 py-0.5 text-[11px] text-[var(--danger)] hover:bg-[var(--danger)]/10 disabled:opacity-50"
                        >
                          {task.cancelling ? "Cancelando…" : "Cancelar"}
                        </button>
                      )}
                      {task.status === "failed" && (
                        <button
                          type="button"
                          onClick={() => openLogs(task)}
                          className="flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        >
                          <FileText className="h-3 w-3" />
                          <span>Registros</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="line-clamp-2 text-[12px] text-[var(--text-primary)]">{task.prompt}</p>
                  <div className="flex items-center justify-between text-[11px] tabular-nums text-[var(--text-muted)]">
                    <span className="truncate pr-2">{task.modelName || task.modelId}</span>
                    <span>
                      {task.width}×{task.height} · {formatDateTime(task.createdAt)}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      <Dialog.Root open={Boolean(logModal)} onOpenChange={(o) => !o && setLogModal(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
          <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[min(720px,90vw)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border bg-[var(--bg-surface)] p-5 shadow-2xl outline-none">
            <div className="flex items-center justify-between">
              <Dialog.Title className="text-[14px] font-semibold text-[var(--text-primary)]">
                Registro de errores de la tarea
              </Dialog.Title>
              <Dialog.Close className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>
            <p className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">{logModal?.taskId}</p>
            <pre className="mt-3 max-h-[55vh] overflow-auto rounded-xl border bg-[var(--bg-canvas)] p-3.5 font-mono text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
              {logModal?.text}
            </pre>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
