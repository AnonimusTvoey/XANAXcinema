import { useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronLeft,
  ChevronRight,
  Gauge,
  Pause,
  Play,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { clamp } from "../../lib/utils";

/**
 * Netflix/YouTube-style transient HUD shared by the web player and the
 * native dock (which streams this exact object via `dock://state`).
 *
 * - seek: side flash on the tapped/keyed side with a ripple, double
 *   chevrons and the ACCUMULATED delta (rapid taps merge: −10 → −20 …).
 * - play/pause: big center disc, icon morphs, no text label.
 * - volume: center pill with tiered speaker icon, animated bar + %.
 * - speed: small pill near the top.
 *
 * The persistent paused-state play disc is rendered by the parents and
 * MUST be suppressed while any HUD is visible — previously both were
 * centered at once and overlapped into a garbled Pause+Play glyph.
 */
export type PlayerHudData =
  | { kind: "seek"; delta: number; total: number; side: "left" | "right"; nonce: number }
  | { kind: "volume"; level: number; muted: boolean; nonce: number }
  | { kind: "play" | "pause"; nonce: number }
  | { kind: "speed"; speed: number; nonce: number };

export type TapZone = "left" | "center" | "right";

export function tapZoneFromClientX(clientX: number, rect: DOMRect): TapZone {
  if (rect.width <= 0) return "center";
  const frac = (clientX - rect.left) / rect.width;
  if (frac < 0.35) return "left";
  if (frac > 0.65) return "right";
  return "center";
}

interface TapHandlers {
  onSingle: () => void;
  onDoubleSide: (side: "left" | "right") => void;
  onDoubleCenter: () => void;
}

/**
 * YouTube-style tap disambiguation: a click waits briefly so a second
 * click in the same zone can become a double-tap (side seek / center
 * fullscreen) without first toggling play state. Rapid side taps keep
 * seeking (each tap within the window applies another ±10s step).
 */
export function useTapZones(handlers: TapHandlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const stateRef = useRef<{ zone: TapZone | null; at: number; timer: number | null }>({
    zone: null,
    at: 0,
    timer: null,
  });

  useEffect(
    () => () => {
      const state = stateRef.current;
      if (state.timer !== null) window.clearTimeout(state.timer);
      state.timer = null;
    },
    [],
  );

  return (zone: TapZone) => {
    const state = stateRef.current;
    const now = Date.now();
    const isRepeat = state.zone === zone && now - state.at < 320;
    if (isRepeat) {
      if (state.timer !== null) {
        window.clearTimeout(state.timer);
        state.timer = null;
      }
      state.at = now;
      if (zone === "center") {
        state.zone = null;
        handlersRef.current.onDoubleCenter();
      } else {
        handlersRef.current.onDoubleSide(zone);
      }
      return;
    }
    if (state.timer !== null) window.clearTimeout(state.timer);
    state.zone = zone;
    state.at = now;
    state.timer = window.setTimeout(() => {
      state.timer = null;
      state.zone = null;
      handlersRef.current.onSingle();
    }, 260);
  };
}

const DISC =
  "border border-white/25 bg-black/55 shadow-[0_24px_60px_-16px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.18)] backdrop-blur-2xl";

export function PlayerHud({ hud }: { hud: PlayerHudData | null }) {
  return (
    <AnimatePresence>
      {hud?.kind === "seek" && <SeekFlash key={`seek-${hud.side}`} hud={hud} />}
      {hud && hud.kind !== "seek" && hud.kind !== "speed" && (
        <CenterFlash key={hud.kind === "volume" ? "volume" : "playpause"} hud={hud} />
      )}
      {hud?.kind === "speed" && (
        <motion.div
          key="speed"
          initial={{ opacity: 0, y: -8, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.96 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          className="pointer-events-none absolute inset-x-0 top-[68px] z-30 flex justify-center"
        >
          <div
            className={`flex items-center gap-2 rounded-full px-4 py-2 text-white ${DISC}`}
          >
            <Gauge size={15} className="text-white/80" />
            <span className="text-[13px] font-semibold tabular-nums">
              {hud.speed}×
            </span>
            <span className="text-[11px] text-white/50">скорость</span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function SeekFlash({
  hud,
}: {
  hud: Extract<PlayerHudData, { kind: "seek" }>;
}) {
  const left = hud.side === "left";
  const Chevron = left ? ChevronLeft : ChevronRight;
  const dir = left ? -1 : 1;
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
    >
      <div
        className={`absolute inset-y-0 flex flex-col items-center justify-center gap-3 ${
          left
            ? "left-0 w-[38%] bg-gradient-to-r from-white/[0.13] via-white/[0.05] to-transparent"
            : "right-0 w-[38%] bg-gradient-to-l from-white/[0.13] via-white/[0.05] to-transparent"
        }`}
      >
        {/* Expanding ripple, restarted on every tap in the streak. */}
        <motion.span
          key={`ripple-${hud.nonce}`}
          initial={{ scale: 0.45, opacity: 0.55 }}
          animate={{ scale: 2.3, opacity: 0 }}
          transition={{ duration: 0.55, ease: "easeOut" }}
          className="absolute h-36 w-36 rounded-full border border-white/30 bg-white/10"
        />
        <motion.span
          key={`chev-${hud.nonce}`}
          initial={{ opacity: 0, x: dir * 14 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ type: "spring", stiffness: 420, damping: 26 }}
          className="relative flex text-white drop-shadow-[0_2px_10px_rgba(0,0,0,0.7)]"
        >
          {[0, 1].map((index) => (
            <motion.span
              key={index}
              animate={{ x: [0, dir * -5, 0] }}
              transition={{
                duration: 0.42,
                repeat: 1,
                delay: index * 0.08,
                ease: "easeInOut",
              }}
              className={index === 1 ? "-ml-4" : undefined}
            >
              <Chevron size={38} strokeWidth={2.6} />
            </motion.span>
          ))}
        </motion.span>
        <motion.span
          key={`text-${hud.nonce}`}
          initial={{ scale: 1.16 }}
          animate={{ scale: 1 }}
          transition={{ type: "spring", stiffness: 500, damping: 24 }}
          className="relative text-[16px] font-semibold tabular-nums text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]"
        >
          {hud.total < 0 ? "−" : "+"}
          {Math.abs(hud.total)} сек
        </motion.span>
      </div>
    </motion.div>
  );
}

function CenterFlash({ hud }: { hud: PlayerHudData }) {
  if (hud.kind === "volume") {
    const tier =
      hud.muted || hud.level <= 0 ? "muted" : hud.level <= 50 ? "low" : "high";
    const Icon = tier === "muted" ? VolumeX : tier === "low" ? Volume1 : Volume2;
    const pct = hud.muted ? 0 : clamp(hud.level, 0, 100);
    return (
      <motion.div
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 1.08 }}
        transition={{ type: "spring", stiffness: 460, damping: 30 }}
        className="pointer-events-none absolute inset-0 z-30 grid place-items-center"
      >
        <div
          className={`flex items-center gap-4 rounded-[28px] px-7 py-5 ${DISC}`}
        >
          <motion.span
            key={`${tier}-${hud.nonce}`}
            initial={{ scale: 0.65, opacity: 0.4 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: "spring", stiffness: 520, damping: 22 }}
            className="grid h-11 w-11 shrink-0 place-items-center text-white/95"
          >
            <Icon size={34} strokeWidth={2.1} />
          </motion.span>
          <span className="flex flex-col gap-2">
            <span className="h-[6px] w-[176px] overflow-hidden rounded-full bg-white/[0.16]">
              <motion.span
                className="block h-full rounded-full bg-white"
                initial={false}
                animate={{ width: `${pct}%` }}
                transition={{ type: "spring", stiffness: 320, damping: 28 }}
              />
            </span>
            <span className="text-[11px] font-medium tabular-nums text-white/60">
              {hud.muted ? "Без звука" : `Громкость ${Math.round(hud.level)}%`}
            </span>
          </span>
        </div>
      </motion.div>
    );
  }

  const kind = hud.kind === "play" ? "play" : "pause";
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.85 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 1.14 }}
      transition={{ type: "spring", stiffness: 480, damping: 28 }}
      className="pointer-events-none absolute inset-0 z-30 grid place-items-center"
    >
      <div className={`grid h-[86px] w-[86px] place-items-center rounded-full ${DISC}`}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={kind}
            initial={{ opacity: 0, scale: 0.5, rotate: kind === "play" ? -12 : 12 }}
            animate={{ opacity: 1, scale: 1, rotate: 0 }}
            exit={{ opacity: 0, scale: 0.55, rotate: kind === "play" ? 8 : -8 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="grid place-items-center text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)]"
          >
            {kind === "play" ? (
              <Play size={40} className="ml-1 fill-current" />
            ) : (
              <Pause size={38} className="fill-current" />
            )}
          </motion.span>
        </AnimatePresence>
      </div>
    </motion.div>
  );
}
