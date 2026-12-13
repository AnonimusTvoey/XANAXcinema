import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { spring } from "../../lib/utils";
import { usePlayerStore } from "../../store/player";
import { useUIStore } from "../../store/ui";

type ActionId = "jump" | "spin" | "wink" | "dance" | "ninja" | "love" | "sleep";

interface Particle {
  id: number;
  x: number;
  delay: number;
  kind: "pill" | "heart" | "z";
}

const PHRASES = [
  "Доза кино принята!",
  "Ещё серию? Ещё!",
  "Тихий час окончен",
  "1 таблетка = 1 фильм",
  "Сегодня без рекламы!",
  "Вы моргнули — я тоже!",
  "Смотрим до утра?",
  "Пропустил опенинг? Не беда",
  "Главное — не передозировать",
  "Я тут с тобой, не скучно",
];

const ACTIONS: ActionId[] = [
  "jump",
  "spin",
  "wink",
  "dance",
  "ninja",
  "love",
  "sleep",
];

function shuffled<T>(list: T[]): T[] {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * XANAX pill mascot peeking from behind the right-edge scrollbar.
 * Mostly hidden; periodically peeks out, blinks and looks around.
 * Clicking it triggers a random trick and a phrase — never the same
 * twice in a row, phrases cycle through a shuffled bag.
 */
export function PillMascot() {
  // Never over a movie, and never duplicated during the onboarding
  // tour (the guide mascot on the tour card is the star there).
  const playback = usePlayerStore((state) => state.playback);
  const tourActive = useUIStore((state) => state.tourActive);
  const [peekCycle, setPeekCycle] = useState(false);
  const [hover, setHover] = useState(false);
  const [action, setAction] = useState<{ id: ActionId; nonce: number } | null>(null);
  const [phrase, setPhrase] = useState<string | null>(null);
  const [particles, setParticles] = useState<Particle[]>([]);
  const [vpos, setVpos] = useState(42);
  const phraseBag = useRef<string[]>([]);
  const lastAction = useRef<ActionId | null>(null);
  const timers = useRef<number[]>([]);

  const peeking = peekCycle || hover || action !== null || phrase !== null;

  const later = useCallback((fn: () => void, ms: number) => {
    const timer = window.setTimeout(fn, ms);
    timers.current.push(timer);
    return timer;
  }, []);

  useEffect(() => {
    let cancelled = false;
    let showTimer = 0;
    let hideTimer = 0;
    const cycle = () => {
      if (cancelled) return;
      const wait = 3500 + Math.random() * 3500;
      showTimer = window.setTimeout(() => {
        if (cancelled) return;
        setPeekCycle(true);
        hideTimer = window.setTimeout(() => {
          if (cancelled) return;
          setPeekCycle(false);
          cycle();
        }, 2400 + Math.random() * 1400);
      }, wait);
    };
    const first = window.setTimeout(() => {
      if (cancelled) return;
      setPeekCycle(true);
      hideTimer = window.setTimeout(() => {
        if (!cancelled) {
          setPeekCycle(false);
          cycle();
        }
      }, 2800);
    }, 1800);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearTimeout(showTimer);
      window.clearTimeout(hideTimer);
    };
  }, []);

  useEffect(() => {
    const stash = timers.current;
    return () => stash.forEach((timer) => window.clearTimeout(timer));
  }, []);

  const nextPhrase = useCallback(() => {
    if (!phraseBag.current.length) phraseBag.current = shuffled(PHRASES);
    return phraseBag.current.pop() ?? PHRASES[0];
  }, []);

  const spawnParticles = useCallback(
    (kind: Particle["kind"]) => {
      const burst: Particle[] = Array.from({ length: 6 }, (_, index) => ({
        id: Date.now() + index,
        x: -10 + Math.random() * 60,
        delay: index * 0.07,
        kind,
      }));
      setParticles((current) => [...current, ...burst]);
      later(() => {
        setParticles((current) =>
          current.filter((p) => !burst.some((b) => b.id === p.id)),
        );
      }, 1600);
    },
    [later],
  );

  const onPillClick = useCallback(() => {
    const pool = ACTIONS.filter((id) => id !== lastAction.current);
    const next = pool[Math.floor(Math.random() * pool.length)];
    lastAction.current = next;
    setAction({ id: next, nonce: Date.now() });

    if (next === "ninja") {
      setVpos(26 + Math.random() * 44);
    }
    if (next === "love") {
      spawnParticles("pill");
      later(() => spawnParticles("heart"), 180);
    }
    if (next === "sleep") {
      later(() => spawnParticles("z"), 120);
    }

    const saySomething =
      next === "love" || next === "sleep" || Math.random() < 0.65;
    if (saySomething) {
      setPhrase(nextPhrase());
      later(() => setPhrase(null), 2400);
    }
    later(() => setAction(null), next === "sleep" ? 1800 : 1050);
  }, [later, nextPhrase, spawnParticles]);

  if (playback || tourActive) return null;

  return (
    <motion.div
      initial={false}
      animate={{ top: `${vpos}%` }}
      transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
      className="fixed right-0 z-40 w-[104px] -translate-y-1/2 select-none"
      style={{ top: `${vpos}%` }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      {/* Speech bubble */}
      <AnimatePresence>
        {phrase && (
          <motion.div
            key={phrase}
            initial={{ opacity: 0, scale: 0.85, x: 8 }}
            animate={{ opacity: 1, scale: 1, x: 0 }}
            exit={{ opacity: 0, scale: 0.9 }}
            transition={spring}
            className="absolute right-[86%] top-2 w-max max-w-[170px] rounded-2xl rounded-br-md border border-white/[0.14] bg-[rgba(22,22,28,0.82)] px-3 py-2 text-[11px] font-medium leading-snug text-white/85 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_16px_40px_-12px_rgba(0,0,0,0.8)] backdrop-blur-2xl backdrop-saturate-150"
          >
            {phrase}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Particles */}
      {particles.map((particle) => (
        <motion.span
          key={particle.id}
          initial={{ opacity: 0, y: 6, scale: 0.6 }}
          animate={{ opacity: [0, 1, 0], y: -64, scale: 1 }}
          transition={{ duration: 1.25, delay: particle.delay, ease: "easeOut" }}
          className="pointer-events-none absolute left-6 top-6 z-10"
          style={{ marginLeft: particle.x }}
        >
          {particle.kind === "pill" ? (
            <span className="block h-[9px] w-[22px] rotate-[-24deg] overflow-hidden rounded-full border border-white/40 shadow-[0_2px_8px_rgba(0,0,0,0.45)]">
              <span className="block h-full w-1/2 bg-white" />
              <span className="block h-full w-1/2 bg-[#e8a7bd]" />
            </span>
          ) : particle.kind === "heart" ? (
            <svg width="13" height="12" viewBox="0 0 13 12" aria-hidden>
              <path
                d="M6.5 11C3 8.2 0.8 5.9 0.8 3.6 0.8 1.8 2.1 0.6 3.8 0.6 5 0.6 6.1 1.3 6.5 2.2 6.9 1.3 8 0.6 9.2 0.6 10.9 0.6 12.2 1.8 12.2 3.6 12.2 5.9 10 8.2 6.5 11Z"
                fill="#f3b8c9"
              />
            </svg>
          ) : (
            <span className="text-[13px] font-bold text-white/70">Z</span>
          )}
        </motion.span>
      ))}

      <motion.button
        type="button"
        data-tour="mascot"
        aria-label="Пилюля XANAX — маскот"
        title="Пилюля XANAX"
        onClick={onPillClick}
        initial={{ x: "130%", y: 0 }}
        animate={{
          x: peeking ? "4%" : "74%",
          y: [0, -16, 0],
        }}
        transition={spring}
        className="relative block w-[104px] cursor-pointer bg-transparent p-0 outline-none"
      >
        <motion.span
          key={action?.nonce ?? 0}
          className="block"
          initial={false}
          animate={
            action?.id === "jump"
              ? { y: [0, -36, 0], scaleY: [1, 0.94, 1.07, 1] }
              : action?.id === "spin"
                ? { rotate: [0, 360] }
                : action?.id === "dance"
                  ? { rotate: [0, -9, 9, -9, 6, 0] }
                  : action?.id === "ninja"
                    ? { scaleX: [1, 0.2, 1] }
                    : action?.id === "sleep"
                      ? { rotate: [0, -7, -4] }
                      : { y: 0, scaleY: 1, rotate: 0, scaleX: 1 }
          }
          transition={
            action?.id === "spin"
              ? { duration: 0.7, ease: [0.3, 0.7, 0.4, 1] }
              : { duration: 0.65, ease: "easeOut" }
          }
          style={{ transformOrigin: "50% 85%" }}
        >
          <PillCharacter
            winking={action?.id === "wink"}
            waving={action?.id === "dance" || hover}
            sleeping={action?.id === "sleep"}
          />
        </motion.span>
      </motion.button>
    </motion.div>
  );
}

export function PillCharacter({
  winking,
  waving,
  sleeping,
}: {
  winking: boolean;
  waving: boolean;
  sleeping: boolean;
}) {
  return (
    <svg
      viewBox="0 0 120 150"
      className="mascot-bob h-[132px] w-[104px] drop-shadow-[0_10px_24px_rgba(0,0,0,0.55)]"
      aria-hidden
    >
      <defs>
        <linearGradient id="pillBody" x1="0" y1="0" x2="0.7" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="55%" stopColor="#eef3f8" />
          <stop offset="100%" stopColor="#c9d4e2" />
        </linearGradient>
        <clipPath id="pillClip">
          <rect x="34" y="14" width="52" height="108" rx="26" />
        </clipPath>
      </defs>

      {/* little feet */}
      <ellipse cx="50" cy="132" rx="10" ry="5" fill="#aebccb" />
      <ellipse cx="72" cy="132" rx="10" ry="5" fill="#aebccb" />

      {/* waving arm (behind body on the left) */}
      <g
        className={waving ? "mascot-wave-arm" : undefined}
        style={{ transformBox: "fill-box", transformOrigin: "85% 90%" }}
      >
        <path
          d="M38 92 C26 88 20 78 22 66"
          fill="none"
          stroke="#d7e0ea"
          strokeWidth="8"
          strokeLinecap="round"
        />
        <circle cx="22" cy="63" r="6" fill="#e8eff6" />
      </g>

      {/* capsule body */}
      <rect x="34" y="14" width="52" height="108" rx="26" fill="url(#pillBody)" />
      <g clipPath="url(#pillClip)">
        <polygon points="34,14 86,14 86,40 34,122" fill="#f0b9ca" opacity="0.85" />
        <ellipse cx="50" cy="34" rx="17" ry="26" fill="#ffffff" opacity="0.55" />
      </g>
      <rect
        x="34"
        y="14"
        width="52"
        height="108"
        rx="26"
        fill="none"
        stroke="#ffffff"
        strokeOpacity="0.75"
        strokeWidth="2.5"
      />

      {/* arms */}
      <path
        d="M84 94 C96 92 102 84 100 74"
        fill="none"
        stroke="#d7e0ea"
        strokeWidth="8"
        strokeLinecap="round"
      />
      <circle cx="100" cy="71" r="6" fill="#e8eff6" />

      {/* face */}
      <g>
        {/* brows */}
        <path d="M44 56 Q50 52 56 56" fill="none" stroke="#5b6a7a" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M66 56 Q72 52 78 56" fill="none" stroke="#5b6a7a" strokeWidth="2.4" strokeLinecap="round" />

        {sleeping ? (
          <>
            <path d="M44 68 Q50 73 56 68" fill="none" stroke="#232a34" strokeWidth="2.6" strokeLinecap="round" />
            <path d="M66 68 Q72 73 78 68" fill="none" stroke="#232a34" strokeWidth="2.6" strokeLinecap="round" />
          </>
        ) : (
          <g className="mascot-eyes">
            <g className="mascot-pupils">
              <ellipse cx="50" cy="68" rx="6.4" ry="10" fill="#141a22" />
              <ellipse cx="72" cy="68" rx="6.4" ry="10" fill="#141a22" />
              <circle cx="52.4" cy="63.6" r="2.6" fill="#ffffff" />
              <circle cx="74.4" cy="63.6" r="2.6" fill="#ffffff" />
              <circle cx="47.8" cy="72.4" r="1.3" fill="#ffffff" opacity="0.85" />
              <circle cx="69.8" cy="72.4" r="1.3" fill="#ffffff" opacity="0.85" />
            </g>
            {winking && (
              <ellipse
                cx="72"
                cy="68"
                rx="7"
                ry="10"
                fill="#eef3f8"
                opacity="0.92"
              />
            )}
          </g>
        )}

        {/* lashes */}
        <path d="M43 60 L40 57" stroke="#232a34" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M79 60 L82 57" stroke="#232a34" strokeWidth="1.8" strokeLinecap="round" />

        {/* blush */}
        <ellipse cx="43" cy="82" rx="7" ry="3.6" fill="#f5a9c0" opacity="0.65" />
        <ellipse cx="79" cy="82" rx="7" ry="3.6" fill="#f5a9c0" opacity="0.65" />

        {/* mouth */}
        {sleeping ? (
          <ellipse cx="61" cy="86" rx="3.4" ry="4.4" fill="#7c4a5a" />
        ) : (
          <path
            d="M56 84 Q61 90 66 84"
            fill="none"
            stroke="#7c4a5a"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        )}
      </g>

      {/* mini pill on head like a tiny hat */}
      <g transform="rotate(-24 78 16)">
        <rect x="66" y="9" width="24" height="12" rx="6" fill="#ffffff" stroke="#d7e0ea" strokeWidth="1.4" />
        <path d="M78 9 L78 21 L84 21 A6 6 0 0 0 84 9 Z" fill="#f0b9ca" />
      </g>
    </svg>
  );
}
