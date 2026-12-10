import * as Dialog from "@radix-ui/react-dialog";
import {
  Cpu,
  FolderOpen,
  Grid,
  Layers,
  ListChecks,
  Moon,
  ScanSearch,
  Search,
  Sparkles,
  Sun,
} from "lucide-react";
import { useMemo, useState } from "react";
import { desktop, isTauriDesktop } from "../lib/api";
import { useStudioStore } from "../store/studioStore";

export function CommandPalette() {
  const {
    commandOpen,
    setCommandOpen,
    setView,
    toggleTheme,
    theme,
    setQueueOpen,
    unloadModels,
    models,
    selectModel,
  } = useStudioStore();
  const [query, setQuery] = useState("");

  const actions = useMemo(() => {
    const list: { id: string; label: string; hint?: string; icon: typeof Sparkles; run: () => void }[] = [
      { id: "nav-studio", label: "前往工作台", hint: "Studio", icon: Sparkles, run: () => setView("studio") },
      { id: "nav-gallery", label: "前往画廊", hint: "Gallery", icon: Grid, run: () => setView("gallery") },
      { id: "nav-describe", label: "前往图生文 (VLM)", hint: "Describe", icon: ScanSearch, run: () => setView("describe") },
      { id: "nav-models", label: "前往模型库", hint: "Models", icon: Layers, run: () => setView("models") },
      { id: "open-queue", label: "打开推理任务队列", icon: ListChecks, run: () => setQueueOpen(true) },
      {
        id: "toggle-theme",
        label: theme === "dark" ? "切换至浅色模式 (Studio Light)" : "切换至深色模式 (Studio Dark)",
        icon: theme === "dark" ? Sun : Moon,
        run: toggleTheme,
      },
      { id: "unload-mlx", label: "卸载常驻模型并释放统一内存", icon: Cpu, run: unloadModels },
    ];
    if (isTauriDesktop()) {
      list.push({
        id: "open-logs",
        label: "在 Finder 中打开后端日志目录",
        icon: FolderOpen,
        run: () => desktop.openLogs().catch(() => {}),
      });
    }
    for (const m of models.filter((x) => x.installed)) {
      list.push({
        id: `model-${m.repoId}`,
        label: `切换模型：${m.name}`,
        hint: `${m.sizeGB.toFixed(1)} GB`,
        icon: Layers,
        run: () => {
          selectModel(m.repoId);
          setView("studio");
        },
      });
    }
    return list;
  }, [models, theme, setView, setQueueOpen, toggleTheme, unloadModels, selectModel]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) => a.label.toLowerCase().includes(q) || (a.hint || "").toLowerCase().includes(q)
    );
  }, [actions, query]);

  return (
    <Dialog.Root
      open={commandOpen}
      onOpenChange={(o) => {
        setCommandOpen(o);
        if (!o) setQuery("");
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs" />
        <Dialog.Content className="fixed top-[18%] left-1/2 z-50 w-[min(520px,92vw)] -translate-x-1/2 overflow-hidden rounded-2xl border bg-[var(--bg-surface)] shadow-2xl outline-none">
          <Dialog.Title className="sr-only">命令面板</Dialog.Title>
          <div className="flex items-center gap-2.5 border-b px-4 py-3">
            <Search className="h-4 w-4 text-[var(--text-muted)]" />
            <input
              autoFocus
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="输入命令、视图或模型名称…"
              className="w-full bg-transparent text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
            />
            <kbd className="rounded border px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">ESC</kbd>
          </div>
          <div className="max-h-72 overflow-y-auto p-1.5">
            {filtered.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    item.run();
                    setCommandOpen(false);
                    setQuery("");
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[12.5px] text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    <span>{item.label}</span>
                  </span>
                  {item.hint && <span className="text-[11px] text-[var(--text-muted)]">{item.hint}</span>}
                </button>
              );
            })}
            {filtered.length === 0 && (
              <div className="py-8 text-center text-[12px] text-[var(--text-muted)]">没有匹配的命令</div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
