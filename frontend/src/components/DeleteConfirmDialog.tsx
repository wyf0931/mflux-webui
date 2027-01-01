import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, X } from "lucide-react";
import { imageUrl, thumbnailUrl } from "../lib/api";
import type { HistoryEntry } from "../types";

interface DeleteConfirmDialogProps {
  target: HistoryEntry | null;
  onCancel: () => void;
  onConfirm: (timestamp: string) => void;
}

export function DeleteConfirmDialog({ target, onCancel, onConfirm }: DeleteConfirmDialogProps) {
  return (
    <Dialog.Root open={Boolean(target)} onOpenChange={(open) => !open && onCancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[min(420px,90vw)] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border bg-[var(--bg-surface)] p-5 shadow-2xl outline-none">
          {target && (
            <>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--danger-bg)] text-[var(--danger)]">
                    <AlertTriangle className="h-4 w-4" />
                  </div>
                  <div>
                    <Dialog.Title className="text-[14px] font-semibold text-[var(--text-primary)]">
                      ¿Eliminar esta imagen?
                    </Dialog.Title>
                    <p className="text-[11.5px] text-[var(--text-muted)]">
                      La imagen original y el registro se borrarán del disco local y no se podrán recuperar
                    </p>
                  </div>
                </div>
                <Dialog.Close className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                  <X className="h-4 w-4" />
                </Dialog.Close>
              </div>

              <div className="flex items-center gap-3 rounded-xl border bg-[var(--bg-canvas)] p-2.5">
                <img
                  src={thumbnailUrl(target.timestamp)}
                  onError={(e) => {
                    e.currentTarget.src = imageUrl(`${target.timestamp}.png`);
                  }}
                  alt={target.prompt}
                  className="h-14 w-14 shrink-0 rounded-lg object-cover"
                />
                <p className="line-clamp-3 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  {target.prompt}
                </p>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onCancel}
                  className="h-8 rounded-full border px-4 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => onConfirm(target.timestamp)}
                  className="h-8 rounded-full bg-[var(--accent)] px-4 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                >
                  Eliminar
                </button>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
