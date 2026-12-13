import { forwardRef, type ButtonHTMLAttributes } from "react";
import { motion } from "framer-motion";
import { cn, spring } from "../../lib/utils";

type Variant = "primary" | "glass" | "soft" | "ghost" | "danger" | "aura";
type Size = "sm" | "md" | "lg" | "icon" | "iconSm";

export interface ButtonProps
  extends Omit<
    ButtonHTMLAttributes<HTMLButtonElement>,
    "onAnimationStart" | "onAnimationEnd" | "onDragStart" | "onDragEnd" | "onDrag"
  > {
  variant?: Variant;
  size?: Size;
  active?: boolean;
}

const variants: Record<Variant, string> = {
  primary:
    "bg-white/[0.12] text-white font-semibold shadow-[0_12px_32px_-14px_rgba(0,0,0,.8)] hover:bg-white/[0.18] border border-white/20 backdrop-blur-xl",
  glass:
    "glass text-white/85 hover:text-white hover:border-white/15 hover:bg-white/[0.075]",
  soft:
    "bg-white/[0.055] border border-white/[0.07] text-white/80 hover:bg-white/[0.09] hover:text-white",
  ghost: "text-white/55 hover:text-white hover:bg-white/[0.07]",
  danger:
    "bg-rose-500/12 border border-rose-400/25 text-rose-200 hover:bg-rose-500/20",
  aura:
    "bg-white/[0.08] text-white font-semibold shadow-[0_10px_32px_-14px_rgba(0,0,0,.8)] hover:bg-white/[0.14] border border-white/15 backdrop-blur-xl",
};

const sizes: Record<Size, string> = {
  sm: "h-8 px-3 text-[12px] rounded-xl gap-1.5",
  md: "h-10 px-4 text-[13px] rounded-2xl gap-2",
  lg: "h-12 px-6 text-[14px] rounded-2xl gap-2.5",
  icon: "h-10 w-10 rounded-2xl justify-center",
  iconSm: "h-8 w-8 rounded-xl justify-center",
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = "glass", size = "md", active, children, ...props },
  ref,
) {
  return (
    <motion.button
      ref={ref}
      whileHover={{ scale: props.disabled ? 1 : 1.018 }}
      whileTap={{ scale: props.disabled ? 1 : 0.965 }}
      transition={spring}
      className={cn(
        "relative inline-flex select-none items-center justify-center whitespace-nowrap transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950 disabled:pointer-events-none disabled:opacity-40",
        variants[variant],
        sizes[size],
        active && "ring-1 ring-white/30 text-white",
        className,
      )}
      {...props}
    >
      {children}
    </motion.button>
  );
});
