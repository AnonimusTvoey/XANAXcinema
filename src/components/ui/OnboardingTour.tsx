import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, Check, X } from "lucide-react";
import { cn, spring } from "../../lib/utils";
import { useUIStore } from "../../store/ui";
import { PillCharacter } from "./PillMascot";

interface TourStep {
  id: string;
  title: string;
  text: string;
  target?: string; // CSS selector with [data-tour="…"]
  keys?: { key: string; label: string }[];
}

const STEPS: TourStep[] = [
  {
    id: "search",
    title: "Поиск где угодно",
    text: "Привет! Я Пилюля, покажу, где что лежит. Нажмите Ctrl+K и начните печатать — под поиском появятся подсказки с обложками. Стрелки ↑/↓ выбирают, Enter открывает карточку.",
    target: '[data-tour="search"]',
  },
  {
    id: "sidebar",
    title: "Навигация слева",
    text: "Главная, фильмы, сериалы, аниме и библиотека. Панель сама сворачивается в узкую рельсу — просто наведи курсор, чтобы раскрыть.",
    target: '[data-tour="sidebar"]',
  },
  {
    id: "hero-play",
    title: "Смотреть в один клик",
    text: "Большая кнопка сразу запускает просмотр: сериалы — всегда с первой серии, а если вы уже смотрели, то с места остановки.",
    target: '[data-tour="hero-play"]',
  },
  {
    id: "keys",
    title: "Горячие клавиши плеера",
    text: "Всё управление — с клавиатуры, ничего кликать не нужно.",
    keys: [
      { key: "Space", label: "Пауза / играть" },
      { key: "← →", label: "Перемотка ±10 сек" },
      { key: "↑ ↓", label: "Громкость" },
      { key: "M", label: "Без звука" },
      { key: "F", label: "Полный экран" },
      { key: "N", label: "Следующая серия" },
      { key: "S", label: "Пропустить интро" },
      { key: "Esc", label: "Назад / выход" },
    ],
  },
  {
    id: "mascot",
    title: "Пилюля-хранитель",
    text: "У правого края экрана прячется наш маскот. Загляни к нему и нажми — он покажет трюк. Во время фильма он тихо спит и не мешает.",
    target: '[data-tour="mascot"]',
  },
];

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function OnboardingTour({ onDone }: { onDone: () => void }) {
  // Hide the regular edge mascot for the whole tour (no duplicates);
  // it hops back in when the tour finishes.
  useEffect(() => {
    useUIStore.getState().setTourActive(true);
    return () => useUIStore.getState().setTourActive(false);
  }, []);

  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [leaving, setLeaving] = useState(false);
  const step = STEPS[index];
  const doneRef = useRef(false);

  // Mascot says goodbye and slides back to its place at the right edge
  // before the tour unmounts.
  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    setLeaving(true);
    window.setTimeout(onDone, 960);
  }, [onDone]);

  const measure = useCallback(() => {
    if (!step.target) {
      setRect(null);
      return;
    }
    const el = document.querySelector<HTMLElement>(step.target);
    if (!el) {
      setRect(null);
      return;
    }
    const box = el.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) {
      setRect(null);
      return;
    }
    setRect({ left: box.left, top: box.top, width: box.width, height: box.height });
  }, [step]);

  useEffect(() => {
    measure();
    const raf = window.requestAnimationFrame(measure);
    const onResize = () => measure();
    window.addEventListener("resize", onResize);
    document.addEventListener("scroll", onResize, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("scroll", onResize, true);
    };
  }, [measure]);

  // Skip steps whose target is not on this page.
  useEffect(() => {
    if (!step.target) return;
    if (rect) return;
    const timer = window.setTimeout(() => {
      if (!document.querySelector(step.target as string)) {
        if (index < STEPS.length - 1) setIndex((v) => v + 1);
        else finish();
      }
    }, 450);
    return () => window.clearTimeout(timer);
  }, [step, rect, index, finish]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        finish();
        return;
      }
      // Let focused buttons handle Enter themselves (no double-advance).
      if ((event.target as HTMLElement | null)?.closest?.("button")) return;
      if (event.key === "Enter" || event.key === "ArrowRight") {
        if (index < STEPS.length - 1) setIndex((v) => v + 1);
        else finish();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, finish]);

  const isLast = index === STEPS.length - 1;
  const cardWidth = 340;
  const cardHeightEst = 230;
  // Placement: below if there is room, else above, else beside the target
  // (tall targets like the sidebar have neither — the card goes right).
  let below = true;
  let cardLeft = window.innerWidth / 2 - cardWidth / 2;
  let cardTop = Math.max(16, window.innerHeight / 2 - cardHeightEst / 2);
  if (rect) {
    const rectBottom = rect.top + rect.height;
    const spaceBelow = window.innerHeight - rectBottom;
    const clampLeft = (value: number) =>
      Math.min(Math.max(16, value), Math.max(16, window.innerWidth - cardWidth - 16));
    const centeredLeft = clampLeft(rect.left + rect.width / 2 - cardWidth / 2);
    if (spaceBelow >= cardHeightEst + 24) {
      below = true;
      cardLeft = centeredLeft;
      cardTop = rectBottom + 18;
    } else if (rect.top >= cardHeightEst + 24) {
      below = false;
      cardLeft = centeredLeft;
      cardTop = Math.max(16, rect.top - cardHeightEst - 18);
    } else {
      below = true;
      const rightX = rect.left + rect.width + 18;
      cardLeft =
        rightX + cardWidth <= window.innerWidth - 16
          ? rightX
          : clampLeft(rect.left - cardWidth - 18);
      cardTop = Math.min(
        Math.max(16, rect.top + rect.height / 2 - cardHeightEst / 2),
        Math.max(16, window.innerHeight - cardHeightEst - 16),
      );
    }
  }

  return (
    <div className="fixed inset-0 z-[250]">
      {/* Dim layer / spotlight hole */}
      {rect ? (
        <>
          <motion.div
            key={`spot-${step.id}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.3 }}
            className="pointer-events-none absolute rounded-[20px] border-[1.5px] border-white/60"
            style={{
              left: rect.left - 8,
              top: rect.top - 8,
              width: rect.width + 16,
              height: rect.height + 16,
              boxShadow: "0 0 0 9999px rgba(2,4,8,0.72)",
            }}
          />
          <motion.div
            animate={{ scale: [1, 1.035, 1], opacity: [0.5, 0.12, 0.5] }}
            transition={{ duration: 2.2, repeat: Infinity, ease: "easeInOut" }}
            className="pointer-events-none absolute rounded-[20px] border border-white/40"
            style={{
              left: rect.left - 8,
              top: rect.top - 8,
              width: rect.width + 16,
              height: rect.height + 16,
            }}
          />
        </>
      ) : (
        <div className="absolute inset-0 bg-ink-950/70 backdrop-blur-[2px]" />
      )}

      <AnimatePresence mode="wait">
        <motion.div
          key={step.id}
          initial={{ opacity: 0, y: below ? -8 : 8, scale: 0.98 }}
          animate={{
            opacity: leaving ? 0 : 1,
            y: leaving ? (below ? -6 : 6) : 0,
            scale: leaving ? 0.97 : 1,
          }}
          exit={{ opacity: 0, y: below ? -6 : 6, scale: 0.98 }}
          transition={spring}
          className={cn(
            "absolute w-[340px] rounded-[24px] border border-white/[0.14] bg-[rgba(20,22,30,0.85)] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_30px_80px_-20px_rgba(0,0,0,0.9)] backdrop-blur-2xl backdrop-saturate-150",
            leaving && "pointer-events-none",
          )}
          style={{
            left: cardLeft,
            top: cardTop,
          }}
        >
          {/* The mascot hosts the tour, sitting on top of the card so it
              never covers the card's buttons. */}
          <motion.div
            key={`mascot-${step.id}`}
            initial={{ y: 10, rotate: -7 }}
            animate={{ y: 0, rotate: 3 }}
            transition={spring}
            className="pointer-events-none absolute -top-14 right-6 z-10 w-[104px] origin-bottom-right scale-[0.5]"
          >
            <PillCharacter
              winking={false}
              waving={step.id === "mascot"}
              sleeping={false}
            />
          </motion.div>
          <div className="mb-3 flex items-center justify-between">
            <div className="flex gap-1.5">
              {STEPS.map((s, i) => (
                <span
                  key={s.id}
                  className={cn(
                    "h-1.5 rounded-full transition-all duration-300",
                    i === index ? "w-5 bg-white" : "w-1.5 bg-white/25",
                  )}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={finish}
              aria-label="Пропустить знакомство"
              className="grid h-7 w-7 place-items-center rounded-full text-white/45 transition hover:bg-white/[0.10] hover:text-white"
            >
              <X size={14} />
            </button>
          </div>

          <h3 className="text-[16px] font-semibold tracking-[-0.01em] text-white">
            {step.title}
          </h3>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-white/55">{step.text}</p>

          {step.keys && (
            <div className="mt-3.5 grid grid-cols-2 gap-1.5">
              {step.keys.map((item) => (
                <div
                  key={item.key}
                  className="flex items-center gap-2 rounded-xl border border-white/[0.07] bg-white/[0.04] px-2.5 py-1.5"
                >
                  <kbd className="rounded-md border border-white/[0.14] bg-white/[0.09] px-1.5 py-0.5 font-sans text-[10px] font-semibold text-white/85">
                    {item.key}
                  </kbd>
                  <span className="text-[10.5px] text-white/50">{item.label}</span>
                </div>
              ))}
            </div>
          )}

          <div className="mt-4 flex items-center justify-between">
            <button
              type="button"
              onClick={finish}
              className="text-[12px] font-medium text-white/40 transition hover:text-white/75"
            >
              Пропустить
            </button>
            <button
              type="button"
              onClick={() => (isLast ? finish() : setIndex((v) => v + 1))}
              className="flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-[12px] font-semibold text-ink-950 shadow-[0_8px_24px_-8px_rgba(255,255,255,0.35)] transition hover:bg-white/90 active:scale-[0.97]"
            >
              {isLast ? (
                <>
                  <Check size={13} strokeWidth={3} />
                  Начать смотреть
                </>
              ) : (
                <>
                  Далее
                  <ArrowRight size={13} />
                </>
              )}
            </button>
          </div>
        </motion.div>
      </AnimatePresence>

      {/* Goodbye: the mascot slides back to its place at the right edge. */}
      <AnimatePresence>
        {leaving && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="pointer-events-none absolute inset-0 grid place-items-center"
          >
            <motion.div
              initial={{ x: 0, y: 0, rotate: 0, opacity: 0 }}
              animate={{
                x: [0, 70, window.innerWidth * 0.42],
                y: [0, -52, 0],
                rotate: [0, -10, 8],
                opacity: [0, 1, 0],
              }}
              transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
              className="flex items-end gap-3"
            >
              <div className="rounded-2xl rounded-br-md border border-white/[0.14] bg-[rgba(22,22,28,0.82)] px-4 py-2.5 text-[12.5px] font-medium text-white/85 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_16px_40px_-12px_rgba(0,0,0,0.8)] backdrop-blur-2xl">
                Я пока побуду тут, не буду мешать. Приятного просмотра!
              </div>
              <div className="w-[104px] shrink-0 scale-90">
                <PillCharacter winking={false} waving sleeping={false} />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
