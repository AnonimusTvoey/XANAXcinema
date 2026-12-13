import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { useToastStore, type ToastTone } from "../../store/toast";
import { cn, spring } from "../../lib/utils";

const icons: Record<ToastTone, typeof Info> = {
  success: CheckCircle2,
  error: AlertTriangle,
  info: Info,
};

const tones: Record<ToastTone, string> = {
  success: "text-white/85",
  error: "text-rose-300",
  info: "text-white/60",
};

export function ToastViewport() {
  const toasts = useToastStore((state) => state.toasts);
  const dismiss = useToastStore((state) => state.dismiss);

  return (
    <div className="pointer-events-none fixed bottom-6 right-6 z-[220] flex w-[340px] flex-col gap-2.5">
      <AnimatePresence initial={false}>
        {toasts.map((toast) => {
          const Icon = icons[toast.tone];
          return (
            <motion.div
              key={toast.id}
              layout
              initial={{ opacity: 0, x: 40, scale: 0.96 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 24, scale: 0.97 }}
              transition={spring}
              className="glass-strong pointer-events-auto flex items-start gap-3 rounded-2xl p-3.5"
            >
              <Icon size={17} className={cn("mt-0.5 shrink-0", tones[toast.tone])} />
              <div className="min-w-0 flex-1">
                <p className="text-[12.5px] font-medium leading-snug text-white/90">
                  {toast.title}
                </p>
                {toast.description && (
                  <p className="mt-0.5 text-[11px] leading-relaxed text-white/40">
                    {toast.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismiss(toast.id)}
                className="text-white/25 transition hover:text-white/70"
              >
                <X size={13} />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
