import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useMotionValue, useSpring, useTransform } from "framer-motion";
import { useNavigate } from "react-router-dom";
import {
  AudioLines,

  Check,
  ChevronRight,
  Info,
  Play,
  Plus,
  Sparkles,
  Star,
} from "lucide-react";
import type { MediaItem } from "../../lib/types";
import { cn, fallbackGradient, softSpring, spring } from "../../lib/utils";
import { BackdropImage } from "../ui/PosterImage";
import { Button } from "../ui/Button";

interface HeroProps {
  items: MediaItem[];
  isSaved: (item: MediaItem) => boolean;
  onQuickAdd: (item: MediaItem) => void;
  eyebrow?: string;
}

export function Hero({ items, isSaved, onQuickAdd, eyebrow = "В тренде недели" }: HeroProps) {
  const navigate = useNavigate();
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const px = useMotionValue(0);
  const py = useMotionValue(0);
  const x = useSpring(px, { stiffness: 90, damping: 22, mass: 0.6 });
  const y = useSpring(py, { stiffness: 90, damping: 22, mass: 0.6 });
  const imageX = useTransform(x, [-0.5, 0.5], [18, -18]);
  const imageY = useTransform(y, [-0.5, 0.5], [12, -12]);
  const glowX = useTransform(x, [-0.5, 0.5], [-26, 26]);
  const glowY = useTransform(y, [-0.5, 0.5], [-16, 16]);

  const item = items[index];

  useEffect(() => {
    if (index >= items.length) setIndex(0);
  }, [items.length, index]);

  useEffect(() => {
    if (hovered || items.length < 2) return;
    const timer = window.setInterval(() => {
      setIndex((current) => (current + 1) % items.length);
    }, 13000);
    return () => window.clearInterval(timer);
  }, [hovered, items.length]);

  if (!item) return null;

  const move = (event: React.MouseEvent<HTMLDivElement>) => {
    const rect = container.current?.getBoundingClientRect();
    if (!rect) return;
    px.set((event.clientX - rect.left) / rect.width - 0.5);
    py.set((event.clientY - rect.top) / rect.height - 0.5);
  };

  const reset = () => {
    px.set(0);
    py.set(0);
  };

  const saved = isSaved(item);
  const open = (play = false) =>
    navigate(`/title/${item.isAnime ? "tv" : item.mediaType}/${item.id}${play ? "?play=1" : ""}`);

  return (
    <motion.div
      ref={container}
      onMouseMove={move}
      onMouseLeave={() => {
        reset();
        setHovered(false);
      }}
      onMouseEnter={() => setHovered(true)}
      initial={{ opacity: 0, scale: 0.985, y: 16 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ ...softSpring, delay: 0.04 }}
      className="relative h-[552px] w-full overflow-hidden rounded-[30px] border border-white/[0.08] bg-ink-900 shadow-[0_50px_120px_-60px_rgba(0,0,0,1)]"
      style={{ background: fallbackGradient(item.title) }}
    >
      <AnimatePresence mode="popLayout">
        <motion.div
          key={item.id}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
          className="absolute inset-0"
        >
          <motion.div style={{ x: imageX, y: imageY }} className="absolute -inset-8">
            <BackdropImage src={item.backdrop} title={item.title} />
          </motion.div>
        </motion.div>
      </AnimatePresence>

      <div className="absolute inset-0 bg-gradient-to-r from-ink-950 via-ink-950/78 to-ink-950/10" />
      <div className="absolute inset-0 bg-gradient-to-t from-ink-950 via-ink-950/10 to-ink-950/25" />
      <motion.div
        style={{ x: glowX, y: glowY }}
        className="pointer-events-none absolute -right-24 top-10 h-[440px] w-[440px] rounded-full bg-white/[0.04] blur-[110px]"
      />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_78%_38%,rgba(255,255,255,.05),transparent_45%)]" />

      <div className="relative flex h-full flex-col justify-between p-9 pb-8">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-ink-950/45 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-white/70 backdrop-blur-md">
            <Sparkles size={10} />
            {eyebrow}
          </span>
          <span className="rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-1 text-[10px] font-medium text-white/50 backdrop-blur-md">
            #{index + 1} сегодня
          </span>
        </div>

        <AnimatePresence mode="wait">
          <motion.div
            key={item.id}
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ ...softSpring, delay: 0.05 }}
            className="max-w-[680px]"
          >
            {item.isAnime && (
              <div className="mb-3 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.26em] text-aura-300">
                <span className="h-px w-8 bg-aura-300/50" />
                Аниме
              </div>
            )}
            <h1 className="text-balance font-display text-[clamp(38px,4.4vw,64px)] font-semibold leading-[0.94] tracking-[-0.045em] text-white">
              <span className="metal-text">{item.title}</span>
            </h1>
            {item.originalTitle && item.originalTitle !== item.title && (
              <p className="mt-2 text-[12.5px] tracking-wide text-white/35">
                {item.originalTitle}
              </p>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-[11.5px] text-white/50">
              {item.year && <span>{item.year}</span>}
              {item.rating > 0 && (
                <span className="inline-flex items-center gap-1 font-semibold text-white/80">
                  <Star size={11} className="fill-white/60 text-white/60" />
                  {item.rating.toFixed(1)}
                </span>
              )}
              <span className="inline-flex items-center gap-1 text-white/40">
                <AudioLines size={11} />
                UA • RU • ENG
              </span>
            </div>

            <p className="mt-4 line-clamp-3 max-w-[590px] text-[13px] leading-relaxed text-white/52">
              {item.overview || "Описание появится после загрузки метаданных TMDB."}
            </p>

            <div className="mt-7 flex items-center gap-2.5">
              <Button size="lg" variant="primary" data-tour="hero-play" onClick={() => open(true)} className="px-7">
                <Play size={16} className="fill-current" />
                Смотреть
              </Button>
              <Button
                size="lg"
                variant="glass"
                onClick={() => onQuickAdd(item)}
                className="px-5"
              >
                {saved ? <Check size={15} /> : <Plus size={15} />}
                {saved ? "В библиотеке" : "В библиотеку"}
              </Button>
              <Button size="lg" variant="ghost" onClick={() => open(false)} className="px-4">
                <Info size={15} />
                Подробнее
              </Button>
            </div>
          </motion.div>
        </AnimatePresence>

        <div className="flex items-end justify-between gap-6">
          <div className="flex items-center gap-1.5">
            {items.slice(0, 6).map((entry, dotIndex) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => setIndex(dotIndex)}
                aria-label={`Слайд ${dotIndex + 1}`}
                className={cn(
                  "relative h-1 overflow-hidden rounded-full transition-all duration-500",
                  dotIndex === index
                    ? "w-8 bg-white/20"
                    : "w-3 bg-white/12 hover:bg-white/25",
                )}
              >
                {dotIndex === index && (
                  <motion.span
                    key={`${entry.id}-${index}`}
                    initial={{ width: 0 }}
                    animate={{ width: "100%" }}
                    transition={{ duration: hovered ? 0.4 : 13, ease: "linear" }}
                    className="absolute inset-y-0 left-0 rounded-full bg-white/65"
                  />
                )}
              </button>
            ))}
          </div>

          <div className="hidden items-center gap-3 xl:flex">
            <div className="glass flex items-center gap-3 rounded-2xl px-4 py-3">
              <div className="text-right">
                <p className="text-[9px] font-semibold uppercase tracking-[0.18em] text-white/30">
                  Рейтинг TMDB
                </p>
                <p className="mt-0.5 text-[18px] font-semibold leading-none tracking-tight text-white">
                  {item.rating > 0 ? item.rating.toFixed(1) : "—"}
                  <span className="text-[10px] font-normal text-white/30"> / 10</span>
                </p>
              </div>
              <div className="h-8 w-px bg-white/10" />
              <div className="grid h-9 w-9 place-items-center rounded-xl border border-white/[0.08] bg-white/[0.05] text-white/60">
                <Star size={15} className="fill-white/50" />
              </div>
            </div>
            <button
              type="button"
              onClick={() => open(false)}
              className="grid h-[62px] w-[62px] place-items-center rounded-2xl border border-white/10 bg-white/[0.045] text-white/50 backdrop-blur-xl transition hover:bg-white/10 hover:text-white"
            >
              <ChevronRight size={20} />
            </button>
          </div>
        </div>
      </div>

      <div className="pointer-events-none absolute inset-0 rounded-[30px] ring-1 ring-inset ring-white/[0.08]" />
    </motion.div>
  );
}
