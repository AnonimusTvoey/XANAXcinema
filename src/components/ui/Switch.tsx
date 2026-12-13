import { motion } from "framer-motion";
import { cn } from "../../lib/utils";

interface SwitchProps {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
}

export function Switch({ checked, onChange, disabled, label, className }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-[24px] w-[42px] shrink-0 rounded-full border transition-colors duration-300 disabled:opacity-40",
        checked
          ? "border-white/30 bg-white/[0.22]"
          : "border-white/[0.12] bg-white/[0.06]",
        className,
      )}
    >
      <motion.span
        animate={{ x: checked ? 20 : 0 }}
        transition={{ duration: 0.18, ease: "easeOut" }}
        className={cn(
          "absolute left-[2px] top-[2px] h-[18px] w-[18px] rounded-full shadow-[0_2px_8px_rgba(0,0,0,.45)]",
          checked
            ? "bg-white"
            : "bg-gradient-to-b from-white/70 to-white/40",
        )}
      />
    </button>
  );
}
