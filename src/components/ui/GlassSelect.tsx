import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronDown } from "lucide-react";
import { cn, spring } from "../../lib/utils";

export interface SelectOption {
  value: string;
  label: string;
  hint?: string;
  icon?: ReactNode;
}

interface GlassSelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  buttonClassName?: string;
  menuClassName?: string;
  direction?: "up" | "down";
  disabled?: boolean;
  icon?: ReactNode;
  minimal?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function GlassSelect({
  value,
  options,
  onChange,
  placeholder = "Выбрать",
  className,
  buttonClassName,
  menuClassName,
  direction = "down",
  disabled,
  icon,
  minimal,
  onOpenChange,
}: GlassSelectProps) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.value === value);
  const notifyRef = useRef(onOpenChange);
  notifyRef.current = onOpenChange;
  const setOpenState = (next: boolean) => {
    setOpen(next);
    notifyRef.current?.(next);
  };

  // A select that unmounts while its menu is open (episode remount, PiP
  // switch, panel swap) must release the parent's "menu open" flag —
  // otherwise the player keeps treating a long-gone menu as open: dim
  // overlay stuck, controls never auto-hide, Esc swallowed forever.
  useEffect(() => {
    return () => notifyRef.current?.(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpenState(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenState(false);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={wrapper} className={cn("relative", className)}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpenState(!open)}
        className={cn(
          "flex h-9 w-full items-center justify-between gap-2 rounded-2xl border px-3.5 text-[12.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25 disabled:opacity-40",
          minimal
            ? "border-transparent bg-transparent text-white/65 hover:bg-white/[0.07] hover:text-white"
            : "border-white/[0.08] bg-white/[0.045] text-white/80 hover:border-white/[0.14] hover:bg-white/[0.07]",
          open && "border-white/[0.16] bg-white/[0.07] text-white",
          buttonClassName,
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          {icon && <span className="text-white/45">{icon}</span>}
          <span className={cn("truncate", !selected && "text-white/35")}>
            {selected?.label ?? placeholder}
          </span>
        </span>
        <ChevronDown
          size={14}
          className={cn("shrink-0 text-white/35 transition-transform", open && "rotate-180")}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: direction === "up" ? 6 : -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: direction === "up" ? 4 : -4, scale: 0.98 }}
            transition={spring}
            data-no-toggle
            className={cn(
              "absolute z-[80] max-h-[300px] w-full min-w-[190px] overflow-y-auto rounded-2xl border border-white/[0.10] bg-ink-950/70 p-1.5 shadow-[0_18px_50px_-20px_rgba(0,0,0,0.85)] backdrop-blur-2xl backdrop-saturate-150",
              direction === "up" ? "bottom-full mb-2" : "top-full mt-2",
              menuClassName,
            )}
          >
            {options.map((option) => {
              const isSelected = option.value === value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => {
                    onChange(option.value);
                    setOpenState(false);
                  }}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[12.5px] transition-colors",
                    isSelected
                      ? "bg-white/[0.08] text-white"
                      : "text-white/65 hover:bg-white/[0.07] hover:text-white",
                  )}
                >
                  {option.icon && <span className="shrink-0">{option.icon}</span>}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{option.label}</span>
                    {option.hint && (
                      <span className="mt-0.5 block truncate text-[10px] text-white/30">
                        {option.hint}
                      </span>
                    )}
                  </span>
                  {isSelected && <Check size={13} className="shrink-0 text-white/70" />}
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
