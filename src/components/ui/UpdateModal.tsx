import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Download, RefreshCw, X } from "lucide-react";
import { api, isTauri } from "../../lib/api";
import { spring } from "../../lib/utils";
import logoUrl from "../../assets/logo.png";
import { useUIStore } from "../../store/ui";
import { toast } from "../../store/toast";
import { Spinner } from "./Spinner";
import { Button } from "./Button";

type Phase = "idle" | "downloading" | "applying";

/**
 * Discord-style update prompt: shown only when a newer GitHub release
 * exists. Download → swap exe (or launch installer) → quit → relaunch.
 */
export function UpdateModal() {
  const info = useUIStore((state) => state.updateInfo);
  const open = useUIStore((state) => state.updateModalOpen);
  const setOpen = useUIStore((state) => state.setUpdateModalOpen);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);

  const busy = phase !== "idle";

  const install = async () => {
    if (!info || busy) return;
    if (!isTauri()) {
      void api.openExternal(info.pageUrl);
      return;
    }
    const url = info.appAssetUrl ?? info.setupAssetUrl;
    if (!url) return;
    setError(null);
    setPhase("downloading");
    try {
      const pending = await api.updateDownload(url);
      setPhase("applying");
      if (info.appAssetUrl) {
        await api.updateApply(pending);
      } else {
        await api.updateRunInstaller(pending);
      }
      // App quits/restarts itself from here (swap script relaunches the
      // new exe after this process exits).
      window.setTimeout(() => {
        void api.appQuit().catch(() => undefined);
      }, 350);
    } catch (caught) {
      setPhase("idle");
      setError(String(caught));
      toast("Не удалось установить обновление", "error", String(caught));
    }
  };

  return (
    <AnimatePresence>
      {open && info && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-[260] grid place-items-center bg-ink-950/60 p-5 backdrop-blur-[3px]"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) setOpen(false);
          }}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={spring}
            className="relative w-[380px] max-w-[92vw] rounded-[28px] border border-white/[0.14] bg-[rgba(20,22,30,0.85)] p-6 text-center shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_40px_120px_-30px_rgba(0,0,0,0.95)] backdrop-blur-2xl backdrop-saturate-150"
          >
            <button
              type="button"
              aria-label="Закрыть"
              disabled={busy}
              onClick={() => setOpen(false)}
              className="absolute right-4 top-4 grid h-8 w-8 place-items-center rounded-full text-white/45 transition hover:bg-white/[0.10] hover:text-white disabled:opacity-40"
            >
              <X size={15} />
            </button>

            <motion.img
              src={logoUrl}
              alt="XANAX Cinema"
              draggable={false}
              animate={{ y: [0, -4, 0] }}
              transition={{ duration: 2.6, repeat: Infinity, ease: "easeInOut" }}
              className="mx-auto h-[72px] w-[72px] rounded-[20px] shadow-[0_20px_50px_-16px_rgba(0,0,0,0.85)] ring-1 ring-white/10"
            />

            <h2 className="mt-5 text-[18px] font-semibold tracking-[-0.01em] text-white">
              Доступно обновление {info.version}
            </h2>
            <p className="mx-auto mt-2 max-w-[290px] text-[12.5px] leading-relaxed text-white/50">
              Скачаем новую версию, незаметно заменим приложение и
              перезапустим его уже обновлённым.
            </p>

            {error && (
              <p className="mt-3 text-[11.5px] leading-relaxed text-rose-200/85">{error}</p>
            )}

            <div className="mt-6 flex items-center justify-center gap-2">
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>
                Позже
              </Button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void install()}
                className="flex h-10 items-center gap-2 rounded-full border border-white/25 bg-white px-5 text-[13px] font-semibold text-ink-950 shadow-[0_12px_32px_-10px_rgba(255,255,255,0.35)] transition hover:bg-white/90 active:scale-[0.97] disabled:opacity-60"
              >
                {busy ? <Spinner size={14} /> : <Download size={15} />}
                {phase === "downloading"
                  ? "Скачивание…"
                  : phase === "applying"
                    ? "Перезапуск…"
                    : "Обновить сейчас"}
              </button>
            </div>

            {busy && (
              <p className="mt-4 flex items-center justify-center gap-1.5 text-[10.5px] text-white/35">
                <RefreshCw size={11} className="animate-spin" />
                Не закрывайте приложение
              </p>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
