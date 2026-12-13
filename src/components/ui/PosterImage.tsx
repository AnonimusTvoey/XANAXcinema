import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { cn, fallbackGradient, initials, spring } from "../../lib/utils";

interface PosterImageProps {
  src?: string | null;
  title: string;
  className?: string;
  imageClassName?: string;
  rounded?: string;
  eager?: boolean;
}

export function PosterImage({
  src,
  title,
  className,
  imageClassName,
  rounded = "rounded-2xl",
  eager = false,
}: PosterImageProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  return (
    <div
      className={cn(
        "relative overflow-hidden bg-ink-850",
        rounded,
        className,
      )}
      style={{ background: fallbackGradient(title) }}
    >
      <div className="absolute inset-0 flex items-center justify-center">
        <span className="select-none text-[clamp(18px,18%,64px)] font-semibold tracking-[0.18em] text-white/25">
          {initials(title)}
        </span>
      </div>
      {src && !failed && (
        <motion.img
          src={src}
          alt={title}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          initial={{ opacity: 0, scale: 1.04 }}
          animate={{ opacity: loaded ? 1 : 0, scale: loaded ? 1 : 1.04 }}
          transition={{ ...spring, stiffness: 220 }}
          className={cn(
            "relative h-full w-full object-cover",
            imageClassName,
          )}
        />
      )}
      <div className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/[0.07]" />
    </div>
  );
}

export function BackdropImage({
  src,
  title,
  className,
}: {
  src?: string | null;
  title: string;
  className?: string;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div
      className={cn("absolute inset-0 bg-ink-900", className)}
      style={{ background: fallbackGradient(title) }}
    >
      {src && !failed && (
        <motion.img
          src={src}
          alt={title}
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          initial={{ opacity: 0, scale: 1.04 }}
          animate={{ opacity: loaded ? 1 : 0, scale: loaded ? 1 : 1 }}
          transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
          className="h-full w-full object-cover"
        />
      )}
    </div>
  );
}

export function AvatarImage({ src, name }: { src?: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="relative h-12 w-12 overflow-hidden rounded-full border border-white/10 bg-ink-800">
      <div className="absolute inset-0 flex items-center justify-center text-xs font-medium text-white/35">
        {initials(name)}
      </div>
      {src && !failed && (
        <img
          src={src}
          alt={name}
          loading="lazy"
          onError={() => setFailed(true)}
          className="relative h-full w-full object-cover"
        />
      )}
    </div>
  );
}
