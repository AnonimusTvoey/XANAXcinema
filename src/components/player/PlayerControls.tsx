import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AudioLines,
  Captions,
  Check,
  Gauge,
  ListVideo,
  Maximize,
  Minimize,
  Minus,
  MoonStar,
  Pause,
  PictureInPicture2,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Settings2,
  SkipBack,
  SkipForward,
  Subtitles,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { Episode, SeasonSummary, StreamLink } from "../../lib/types";
import {
  clamp,
  cn,
  formatRuntime,
  formatTime,
  percent,
  qualityRank,
  spring,
} from "../../lib/utils";
import { GlassSelect } from "../ui/GlassSelect";
import { Spinner } from "../ui/Spinner";
import { Button } from "../ui/Button";

export interface TrackOption {
  value: string;
  label: string;
  hint?: string;
}

/** Subtitle appearance (native mpv properties + web ::cue styling). */
export interface SubStyle {
  size: "s" | "m" | "l" | "xl";
  color: string;
  bg: boolean;
  delay: number;
}

export const SUB_NATIVE_SIZE: Record<SubStyle["size"], number> = {
  s: 38,
  m: 52,
  l: 68,
  xl: 86,
};

export const SUB_CUE_SIZE: Record<SubStyle["size"], string> = {
  s: "85%",
  m: "100%",
  l: "122%",
  xl: "148%",
};

export const SUB_COLORS = ["#FFFFFF", "#FFE14D", "#4DD8FF", "#7DFF9E", "#FF9EC6"];

interface PlayerControlsProps {
  time: number;
  duration: number;
  /** Absolute buffered-ahead position in seconds (for the buffer rail). */
  buffered?: number;
  paused: boolean;
  buffering: boolean;
  ready: boolean;
  volume: number;
  muted: boolean;
  speed: number;
  maxVolume: number;
  engine: "native" | "web";
  qualityOptions: TrackOption[];
  qualityValue: string;
  audioOptions: TrackOption[];
  audioValue: string;
  subOptions: TrackOption[];
  subValue: string;
  canNext: boolean;
  fullscreen: boolean;
  upscaleValue: string;
  nightOn: boolean;
  voiceOptions?: TrackOption[];
  voiceValue?: string;
  onVoice?: (value: string) => void;
  banner?: React.ReactNode;
  canPrev?: boolean;
  onPrev?: () => void;
  onToggle: () => void;
  onSeek: (value: number) => void;
  onSkip: (delta: number) => void;
  onVolume: (value: number) => void;
  onMute: () => void;
  onSpeed: (value: number) => void;
  onAudio: (value: string) => void;
  onSub: (value: string) => void;
  onQuality: (value: string) => void;
  onNext: () => void;
  onFullscreen: () => void;
  onUpscale: (value: string) => void;
  onNight: () => void;
  onMenuOpenChange?: (open: boolean) => void;
  /** Compact layout for the PiP mini player (hides upscale/night). */
  compact?: boolean;
  pipOn?: boolean;
  onPip?: () => void;
  subStyle?: SubStyle;
  onSubStyle?: (patch: Partial<SubStyle>) => void;
  /** Load custom subtitles from a local .srt/.vtt file (also offered as a
      pseudo-option in the subtitle select, even with zero embedded tracks). */
  onSubLoadFile?: () => void;
  /** Load custom subtitles from a URL (rendered inside the style popover). */
  onSubLoadUrl?: (url: string) => void;
  /** PiP only: close the player entirely back to the main app. */
  onClose?: () => void;
  /** Player settings popover: auto-skip intro / autoplay next. */
  autoSkipIntro?: boolean;
  autoplayNext?: boolean;
  onAutoSkipChange?: (value: boolean) => void;
  onAutoplayChange?: (value: boolean) => void;
}

const speeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export function PlayerControls({
  time,
  duration,
  buffered,
  paused,
  buffering,
  ready,
  volume,
  muted,
  speed,
  maxVolume,
  engine,
  qualityOptions,
  qualityValue,
  audioOptions,
  audioValue,
  subOptions,
  subValue,
  canNext,
  fullscreen,
  upscaleValue,
  nightOn,
  voiceOptions,
  voiceValue,
  onVoice,
  banner,
  canPrev,
  onPrev,
  onToggle,
  onSeek,
  onSkip,
  onVolume,
  onMute,
  onSpeed,
  onAudio,
  onSub,
  onQuality,
  onNext,
  onFullscreen,
  onUpscale,
  onNight,
  onMenuOpenChange,
  compact,
  pipOn,
  onPip,
  subStyle,
  onSubStyle,
  onSubLoadFile,
  onSubLoadUrl,
  onClose,
  autoSkipIntro,
  autoplayNext,
  onAutoSkipChange,
  onAutoplayChange,
}: PlayerControlsProps) {
  const [drag, setDrag] = useState<number | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const seekRef = useRef<HTMLInputElement>(null);
  // Ref mirror of the drag position, updated SYNCHRONOUSLY in pointer
  // handlers. Committing from React state on pointerup landed seeks at
  // stale positions (verified live: releasing at 12:12 seeked to 2:18)
  // and fast clicks never committed at all (state still null at up).
  const dragRef = useRef<number | null>(null);
  const lastCommitAt = useRef(0);
  const value = drag ?? time;
  const progress = percent(value, duration);
  const bufferedPct = percent(Math.max(buffered ?? 0, value), duration);

  const seekValueFromClientX = useCallback(
    (clientX: number) => {
      const el = seekRef.current;
      if (!el || duration <= 0) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return null;
      return clamp((clientX - rect.left) / rect.width, 0, 1) * duration;
    },
    [duration],
  );

  const updateDrag = useCallback((next: number | null) => {
    dragRef.current = next;
    setDrag(next);
  }, []);

  /** Single commit path: prefer the release pointer's own coordinate,
      fall back to the synchronously tracked drag position. Clearing
      the ref BEFORE seeking makes double-commits (input handler +
      window fallback) impossible. */
  const commitDrag = useCallback(
    (clientX?: number) => {
      const fromEvent = clientX !== undefined ? seekValueFromClientX(clientX) : null;
      const target = fromEvent ?? dragRef.current;
      dragRef.current = null;
      lastCommitAt.current = Date.now();
      setDrag(null);
      if (target !== null && Number.isFinite(target)) onSeek(target);
    },
    [onSeek, seekValueFromClientX],
  );

  // Safety net for releases outside the input when pointer capture
  // failed: reads the REF (always current), never stale state. The
  // timestamp guard stops a second commit when the native range
  // `change` event (fired after pointerup) re-arms dragRef via
  // onChange — observed live as a bogus second seek + HUD delta.
  useEffect(() => {
    const onUp = (event: PointerEvent) => {
      if (dragRef.current === null) return;
      if (Date.now() - lastCommitAt.current < 400) return;
      commitDrag(event.clientX);
    };
    window.addEventListener("pointerup", onUp);
    return () => window.removeEventListener("pointerup", onUp);
  }, [commitDrag]);

  return (
    <div
      // Clicks anywhere inside the control card (padding, time labels,
      // empty space between buttons) must never reach the video surface:
      // they used to be treated as a "tap" and toggled pause right after
      // a seek-bar click. data-no-toggle also covers the shared handlers.
      data-no-toggle
      onClick={(event) => event.stopPropagation()}
      className="relative z-20 shrink-0 px-2 pb-2 pt-1"
    >
      <div className="rounded-[22px] border border-white/[0.12] bg-ink-950/40 px-3 py-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.10),0_18px_50px_-20px_rgba(0,0,0,0.85)] backdrop-blur-2xl backdrop-saturate-150">
        {banner && <div className="mb-2">{banner}</div>}

        <div className="flex items-center gap-2">
          <span className="w-[44px] shrink-0 text-right text-[11px] font-medium tabular-nums text-white/55">
            {formatTime(value)}
          </span>

          <div className="relative flex-1">
            {hoverTime !== null && duration > 0 && (
              <span
                className="pointer-events-none absolute -top-1 z-10 -translate-x-1/2 -translate-y-full rounded-full border border-white/[0.14] bg-[rgba(22,22,28,0.82)] px-2.5 py-1 text-[10.5px] font-medium tabular-nums text-white/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] backdrop-blur-xl"
                style={{
                  left: `clamp(30px, ${percent(hoverTime, duration)}%, calc(100% - 30px))`,
                }}
              >
                {formatTime(hoverTime)}
              </span>
            )}
            <input
              ref={seekRef}
              type="range"
              min={0}
              max={Math.max(duration, 0.1)}
              step={0.1}
              value={clamp(value, 0, Math.max(duration, 0.1))}
              onChange={(event) => {
                // Ignore the native change event that trails a pointerup
                // commit (see lastCommitAt guard): it would re-arm the
                // ref and let the window fallback seek a second time.
                if (Date.now() - lastCommitAt.current < 400) return;
                updateDrag(Number(event.target.value));
              }}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                try {
                  event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                  /* capture is a progressive enhancement */
                }
                const next = seekValueFromClientX(event.clientX);
                if (next !== null) updateDrag(next);
              }}
              onPointerMove={(event) => {
                const next = seekValueFromClientX(event.clientX);
                if (next !== null) setHoverTime(next);
                if (dragRef.current !== null && next !== null && (event.buttons & 1) === 1) {
                  updateDrag(next);
                }
              }}
              onPointerLeave={() => setHoverTime(null)}
              onPointerUp={(event) => commitDrag(event.clientX)}
              onPointerCancel={() => updateDrag(null)}
              onKeyUp={() => commitDrag()}
              className="player-range w-full cursor-pointer touch-none"
              style={
                {
                  "--progress": `${progress}%`,
                  "--buffered": `${bufferedPct}%`,
                } as React.CSSProperties
              }
            />
          </div>

          <span className="w-[44px] shrink-0 text-[11px] font-medium tabular-nums text-white/40">
            {formatTime(duration)}
          </span>
        </div>

        <div className="mt-1.5 flex items-center gap-1">
          <button
            type="button"
            onClick={onToggle}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-white/20 bg-white/[0.12] text-white backdrop-blur transition hover:bg-white/[0.20] active:scale-95"
            title={paused ? "Играть (Space)" : "Пауза (Space)"}
          >
            {buffering && !paused ? (
              <Spinner size={16} className="border-white/30 border-t-white" />
            ) : paused ? (
              <Play size={16} className="ml-0.5 fill-current" />
            ) : (
              <Pause size={16} className="fill-current" />
            )}
          </button>

          <ControlButton title="Назад 10 секунд (←)" onClick={() => onSkip(-10)}>
            <RotateCcw size={15} />
            <span className="absolute text-[7px] font-bold">10</span>
          </ControlButton>
          <ControlButton title="Вперёд 10 секунд (→)" onClick={() => onSkip(10)}>
            <RotateCw size={15} />
            <span className="absolute text-[7px] font-bold">10</span>
          </ControlButton>
          {/* PiP is transport-only: episode navigation lives in the full player. */}
          {!compact && (
            <>
              <ControlButton
                title="Предыдущая серия"
                onClick={() => onPrev?.()}
                disabled={!canPrev || !onPrev}
                className={cn((!canPrev || !onPrev) && "opacity-30")}
              >
                <SkipBack size={16} />
              </ControlButton>
              <ControlButton
                title="Следующая серия (N)"
                onClick={onNext}
                disabled={!canNext}
                className={cn(!canNext && "opacity-30")}
              >
                <SkipForward size={16} />
              </ControlButton>
            </>
          )}

          <div className="mx-1 h-6 w-px bg-white/[0.08]" />

          <ControlButton title={muted ? "Включить звук (M)" : "Выключить звук (M)"} onClick={onMute}>
            {muted || volume <= 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </ControlButton>
          {/* The mini player (PiP) is narrower than `sm` — without this
              branch its only volume affordance was the mute toggle. */}
          <div className={compact ? "w-[64px]" : "hidden w-[78px] sm:block"}>
            <input
              type="range"
              min={0}
              max={maxVolume}
              step={1}
              value={muted ? 0 : volume}
              onChange={(event) => onVolume(Number(event.target.value))}
              className="player-range player-range-sm w-full cursor-pointer py-2"
              style={
                {
                  "--progress": `${percent(muted ? 0 : volume, maxVolume)}%`,
                } as React.CSSProperties
              }
              title={`Громкость ${Math.round(volume)}%`}
            />
          </div>

          <div className="ml-auto flex items-center gap-1.5">
            {!ready && (
              <span className="mr-1 hidden items-center gap-1.5 text-[10px] text-white/35 sm:flex">
                <Spinner size={10} />
                {engine === "native" ? "mpv" : "поток"}
              </span>
            )}

            {!compact && (
              <GlassSelect
                direction="up" onOpenChange={onMenuOpenChange}
                menuClassName="right-0"
                minimal
                className="hidden w-[96px] md:block"
                value={String(speed)}
                options={speeds.map((item) => ({
                  value: String(item),
                  label: `${item}×`,
                }))}
                onChange={(next) => onSpeed(Number(next))}
                icon={<Gauge size={13} />}
              />
            )}

            {!compact && (
              <GlassSelect
                direction="up" onOpenChange={onMenuOpenChange}
                menuClassName="right-0"
                minimal
                className="hidden w-[118px] lg:block"
                value={upscaleValue}
                options={[
                  { value: "off", label: "Off" },
                  { value: "enhanced", label: "Улучшение" },
                  { value: "anime4k", label: "Anime4K" },
                  { value: "fsr", label: "FSR" },
                ]}
                onChange={onUpscale}
              />
            )}

            {!compact && qualityOptions.length > 1 && (
              <GlassSelect
                direction="up" onOpenChange={onMenuOpenChange}
                menuClassName="right-0"
                minimal
                className="w-[104px]"
                value={qualityValue}
                options={qualityOptions}
                onChange={onQuality}
              />
            )}

            {/* One unified dub selector: cross-source voices (other
                files/providers) AND audio tracks inside the current file
                live in a single menu — two separate "dub" dropdowns side
                by side confused everyone. Voice entries keep their
                stream quality in the hint; in-file tracks are prefixed. */}
            {!compact && voiceOptions && voiceOptions.length > 1 && onVoice ? (
              <GlassSelect
                direction="up" onOpenChange={onMenuOpenChange}
                menuClassName="right-0"
                minimal
                className="hidden w-[168px] sm:block"
                value={
                  voiceValue &&
                  voiceOptions.some((option) => option.value === voiceValue)
                    ? `v:${voiceValue}`
                    : audioOptions.length > 1
                      ? `a:${audioValue}`
                      : `v:${voiceValue || ""}`
                }
                options={[
                  ...voiceOptions.map((option) => ({
                    value: `v:${option.value}`,
                    label: option.label,
                    hint: option.hint,
                  })),
                  ...(audioOptions.length > 1
                    ? audioOptions.map((option) => ({
                        value: `a:${option.value}`,
                        label: `В файле: ${option.label}`,
                        hint: option.hint,
                      }))
                    : []),
                ]}
                onChange={(next) => {
                  if (next.startsWith("v:")) onVoice(next.slice(2));
                  else if (next.startsWith("a:")) onAudio(next.slice(2));
                }}
                icon={<AudioLines size={13} />}
              />
            ) : (
              !compact &&
              audioOptions.length > 0 && (
                <GlassSelect
                  direction="up" onOpenChange={onMenuOpenChange}
                  menuClassName="right-0"
                  minimal
                  className="hidden w-[150px] sm:block"
                  value={audioValue}
                  options={audioOptions}
                  onChange={onAudio}
                  icon={<AudioLines size={13} />}
                />
              )
            )}

            {/* Subtitles are always reachable: embedded/external tracks when
                the stream has them, custom file/URL loading when it does not. */}
            {!compact && (
              <GlassSelect
                direction="up" onOpenChange={onMenuOpenChange}
                menuClassName="right-0"
                minimal
                className="w-[124px]"
                value={subValue}
                options={[
                  ...(subOptions.length > 0
                    ? subOptions
                    : [{ value: "0", label: "Выкл" }]),
                  ...(onSubLoadFile
                    ? [
                        {
                          value: "__sub_file__",
                          label: "Свои субтитры — файл…",
                        },
                      ]
                    : []),
                ]}
                onChange={(next) => {
                  if (next === "__sub_file__") {
                    onSubLoadFile?.();
                    return;
                  }
                  onSub(next);
                }}
                icon={<Subtitles size={13} />}
                disabled={subOptions.length === 0 && !onSubLoadFile}
              />
            )}

            {!compact && subStyle && onSubStyle && (
              <SubStyleButton
                value={subStyle}
                onChange={onSubStyle}
                onMenuOpenChange={onMenuOpenChange}
                onSubLoadFile={onSubLoadFile}
                onSubLoadUrl={onSubLoadUrl}
              />
            )}

            {!compact && (
            <button
              type="button"
              onClick={onNight}
              title={
                nightOn
                  ? "Выравнивание громкости: вкл — тихий диалог громче, взрывы тише"
                  : "Выравнивание громкости: выкл — включить ночной режим звука"
              }
              aria-label="Выравнивание громкости (ночной режим)"
              className={cn(
                "hidden h-8 w-8 shrink-0 place-items-center rounded-xl transition hover:bg-white/[0.07] hover:text-white md:grid",
                nightOn ? "bg-white/[0.10] text-white" : "text-white/55",
              )}
            >
              <MoonStar size={15} className={nightOn ? "fill-current" : undefined} />
            </button>
            )}

            {compact && onClose && (
              <button
                type="button"
                onClick={onClose}
                title="Закрыть мини-плеер и вернуться в приложение"
                aria-label="Закрыть мини-плеер"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-xl text-white/55 transition hover:bg-white/[0.07] hover:text-white active:scale-95"
              >
                <X size={15} />
              </button>
            )}

            {onPip && (
              <button
                type="button"
                onClick={onPip}
                title={
                  pipOn
                    ? "Вернуться к полному просмотру"
                    : "Мини-плеер (картинка в картинке)"
                }
                aria-label={pipOn ? "Вернуться к полному просмотру" : "Мини-плеер"}
                className={cn(
                  "grid h-8 w-8 shrink-0 place-items-center rounded-xl transition hover:bg-white/[0.07] hover:text-white active:scale-95",
                  pipOn ? "bg-white/[0.12] text-white" : "text-white/55",
                )}
              >
                <PictureInPicture2 size={15} />
              </button>
            )}

            {!compact && onAutoSkipChange && (
              <PlayerSettingsButton
                autoSkipIntro={Boolean(autoSkipIntro)}
                autoplayNext={Boolean(autoplayNext)}
                onAutoSkipChange={onAutoSkipChange}
                onAutoplayChange={onAutoplayChange}
                onMenuOpenChange={onMenuOpenChange}
              />
            )}

            {!compact && (
              <Button
                size="iconSm"
                variant="ghost"
                className="h-9 w-9 rounded-xl"
                onClick={onFullscreen}
                title="Полный экран (F)"
              >
                {fullscreen ? <Minimize size={15} /> : <Maximize size={15} />}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const SUB_SIZE_OPTIONS: { value: SubStyle["size"]; label: string }[] = [
  { value: "s", label: "Мелкий" },
  { value: "m", label: "Обычный" },
  { value: "l", label: "Крупный" },
  { value: "xl", label: "Огромный" },
];

/** Subtitle appearance popover: size, colour, backdrop, sync delay and
    loading custom subtitle files/URLs for streams without built-in tracks. */
function SubStyleButton({
  value,
  onChange,
  onMenuOpenChange,
  onSubLoadFile,
  onSubLoadUrl,
}: {
  value: SubStyle;
  onChange: (patch: Partial<SubStyle>) => void;
  onMenuOpenChange?: (open: boolean) => void;
  onSubLoadFile?: () => void;
  onSubLoadUrl?: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [subUrl, setSubUrl] = useState("");
  const wrapper = useRef<HTMLDivElement>(null);
  const notifyRef = useRef(onMenuOpenChange);
  notifyRef.current = onMenuOpenChange;

  useEffect(() => {
    notifyRef.current?.(open);
  }, [open]);

  useEffect(() => {
    return () => notifyRef.current?.(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const segClass = (active: boolean) =>
    cn(
      "flex-1 rounded-full px-2 py-1.5 text-center text-[10px] font-medium transition active:scale-[0.96]",
      active
        ? "bg-white font-semibold text-ink-950"
        : "bg-white/[0.06] text-white/55 hover:bg-white/[0.11] hover:text-white",
    );

  return (
    <div ref={wrapper} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Оформление субтитров"
        aria-label="Оформление субтитров"
        className={cn(
          "grid h-8 w-8 place-items-center rounded-xl transition hover:bg-white/[0.07] hover:text-white active:scale-95",
          open ? "bg-white/[0.12] text-white" : "text-white/55",
        )}
      >
        <Captions size={15} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={spring}
            data-no-toggle
            className="absolute bottom-full right-0 z-[90] mb-2 max-h-[min(340px,calc(100dvh-110px))] w-[252px] overflow-y-auto rounded-[24px] border border-white/[0.14] bg-[rgba(22,22,28,0.82)] p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_24px_60px_-16px_rgba(0,0,0,0.85)] backdrop-blur-2xl backdrop-saturate-150"
          >
            <p className="mb-2 text-[9.5px] font-semibold uppercase tracking-[0.18em] text-white/40">
              Размер
            </p>
            <div className="flex gap-1">
              {SUB_SIZE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => onChange({ size: option.value })}
                  className={segClass(value.size === option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <p className="mb-2 mt-3.5 text-[9.5px] font-semibold uppercase tracking-[0.18em] text-white/40">
              Цвет текста
            </p>
            <div className="flex gap-2">
              {SUB_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  title={color}
                  aria-label={`Цвет субтитров ${color}`}
                  onClick={() => onChange({ color })}
                  className={cn(
                    "h-6 w-6 rounded-full border transition active:scale-90",
                    value.color === color
                      ? "border-white shadow-[0_0_0_2px_rgba(255,255,255,0.35)]"
                      : "border-white/25 hover:scale-110",
                  )}
                  style={{ backgroundColor: color }}
                />
              ))}
            </div>

            <p className="mb-2 mt-3.5 text-[9.5px] font-semibold uppercase tracking-[0.18em] text-white/40">
              Подложка
            </p>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => onChange({ bg: false })}
                className={segClass(!value.bg)}
              >
                Прозрачная
              </button>
              <button
                type="button"
                onClick={() => onChange({ bg: true })}
                className={segClass(value.bg)}
              >
                Тёмная
              </button>
            </div>

            <p className="mb-2 mt-3.5 text-[9.5px] font-semibold uppercase tracking-[0.18em] text-white/40">
              Синхронизация
            </p>
            <div className="flex items-center justify-between rounded-full border border-white/[0.10] bg-white/[0.05] px-1.5 py-1">
              <button
                type="button"
                aria-label="Субтитры раньше"
                onClick={() =>
                  onChange({ delay: Math.max(-2, Math.round((value.delay - 0.5) * 10) / 10) })
                }
                className="grid h-7 w-7 place-items-center rounded-full text-white/60 transition hover:bg-white/[0.10] hover:text-white active:scale-90"
              >
                <Minus size={13} />
              </button>
              <span className="text-[11px] font-medium tabular-nums text-white/80">
                {value.delay > 0 ? "+" : ""}
                {value.delay.toFixed(1)} сек
              </span>
              <button
                type="button"
                aria-label="Субтитры позже"
                onClick={() =>
                  onChange({ delay: Math.min(2, Math.round((value.delay + 0.5) * 10) / 10) })
                }
                className="grid h-7 w-7 place-items-center rounded-full text-white/60 transition hover:bg-white/[0.10] hover:text-white active:scale-90"
              >
                <Plus size={13} />
              </button>
            </div>

            {(onSubLoadFile || onSubLoadUrl) && (
              <>
                <p className="mb-2 mt-3.5 text-[9.5px] font-semibold uppercase tracking-[0.18em] text-white/40">
                  Свои субтитры
                </p>
                {onSubLoadFile && (
                  <button
                    type="button"
                    onClick={() => onSubLoadFile()}
                    className="w-full rounded-full border border-white/[0.10] bg-white/[0.06] px-3 py-2 text-[11px] font-medium text-white/75 transition hover:bg-white/[0.11] hover:text-white active:scale-[0.98]"
                  >
                    Выбрать файл .srt / .vtt / .ass
                  </button>
                )}
                {onSubLoadUrl && (
                  <div className="mt-1.5 flex gap-1.5">
                    <input
                      value={subUrl}
                      onChange={(event) => setSubUrl(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && subUrl.trim()) {
                          onSubLoadUrl(subUrl.trim());
                          setSubUrl("");
                          setOpen(false);
                        }
                      }}
                      placeholder="https://…/subs.srt"
                      spellCheck={false}
                      className="min-w-0 flex-1 rounded-full border border-white/[0.12] bg-white/[0.06] px-3 py-1.5 text-[11px] text-white/85 outline-none placeholder:text-white/30"
                    />
                    <button
                      type="button"
                      disabled={!subUrl.trim()}
                      onClick={() => {
                        onSubLoadUrl(subUrl.trim());
                        setSubUrl("");
                        setOpen(false);
                      }}
                      className="shrink-0 rounded-full bg-white px-3 py-1.5 text-[11px] font-semibold text-ink-950 transition active:scale-95 disabled:opacity-40"
                    >
                      Загрузить
                    </button>
                  </div>
                )}
                <p className="mt-1.5 text-[10px] leading-relaxed text-white/35">
                  Для потоков без встроенных субтитров. Новая дорожка
                  выберется автоматически.
                </p>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function ControlButton({
  children,
  title,
  onClick,
  disabled,
  className,
}: {
  children: React.ReactNode;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "relative grid h-8 w-8 shrink-0 place-items-center rounded-xl text-white/55 transition hover:bg-white/[0.07] hover:text-white disabled:pointer-events-none",
        className,
      )}
    >
      {children}
    </button>
  );
}

/* Exported helper for the ended banner, kept here so both players share styling. */
export function EndedBanner({
  title,
  countdown,
  advancing,
  canNext,
  onNext,
  onRepeat,
  onClose,
  qualityRanking,
}: {
  title: string;
  countdown: number | null;
  advancing: boolean;
  canNext: boolean;
  onNext: () => void;
  onRepeat: () => void;
  onClose: () => void;
  qualityRanking?: StreamLink[];
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.035] px-3.5 py-2.5">
      <span className="grid h-8 w-8 place-items-center rounded-xl bg-white/[0.06] text-white/75">
        <Play size={13} className="fill-current" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12px] font-medium text-white/85">{title}</p>
        <p className="text-[10px] text-white/35">
          {canNext
            ? countdown !== null
              ? `Следующая серия через ${countdown} с`
              : "Можно перейти к следующей серии"
            : "Воспроизведение завершено"}
          {qualityRanking && qualityRanking.length > 1
            ? ` • ${qualityRanking.length} качеств`
            : ""}
        </p>
      </div>
      {canNext && (
        <Button size="sm" variant="primary" onClick={onNext} disabled={advancing}>
          {advancing ? <Spinner size={12} /> : <SkipForward size={12} />}
          Далее
        </Button>
      )}
      <Button size="sm" variant="soft" onClick={onRepeat}>
        <RotateCcw size={12} />
        Повторить
      </Button>
      <Button size="sm" variant="ghost" onClick={onClose}>
        Закрыть
      </Button>
    </div>
  );
}

export interface UpNextEpisode {
  season: number;
  episode: number;
  title?: string;
  still?: string;
}

/** Netflix-style "up next" card shown at the end of an episode. Replaces
    the old centered modal: the finished episode stays visible behind a
    cinematic scrim, while the next episode (cover, number, title) and a
    countdown sit in the corner with one-tap actions. */
export function UpNextCard({
  showTitle,
  episodeLabel,
  next,
  cover,
  countdown,
  countdownTotal = 7,
  advancing,
  canNext,
  onNext,
  onRepeat,
  onClose,
  compact,
  className,
}: {
  showTitle: string;
  episodeLabel?: string;
  next: UpNextEpisode | null;
  cover?: string | null;
  countdown: number | null;
  countdownTotal?: number;
  advancing: boolean;
  canNext: boolean;
  onNext: () => void;
  onRepeat: () => void;
  onClose: () => void;
  /** Mini-player sizing: the card must not swallow the whole video. */
  compact?: boolean;
  className?: string;
}) {
  const fraction =
    countdown !== null && countdownTotal > 0
      ? Math.max(0, Math.min(1, 1 - countdown / countdownTotal))
      : 0;
  const radius = 13;
  const circumference = 2 * Math.PI * radius;
  return (
    <motion.div
      initial={{ opacity: 0, y: 26, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 18, scale: 0.98 }}
      transition={spring}
      data-no-toggle
      className={cn(
        "pointer-events-auto max-w-[calc(100vw-24px)] overflow-hidden rounded-[26px] border border-white/[0.14] bg-[rgba(13,13,17,0.88)] shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_30px_80px_-20px_rgba(0,0,0,0.95)] backdrop-blur-2xl backdrop-saturate-150",
        compact ? "w-[352px] rounded-[20px]" : "w-[430px]",
        className,
      )}
    >
      <div className={cn("relative w-full overflow-hidden", compact ? "h-[104px]" : "h-[142px]")}>
        {cover ? (
          <img
            src={cover}
            alt=""
            className="h-full w-full object-cover"
            draggable={false}
          />
        ) : (
          <div className="h-full w-full bg-gradient-to-br from-indigo-500/25 via-ink-950 to-ink-950" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[rgba(13,13,17,0.97)] via-[rgba(13,13,17,0.35)] to-transparent" />
        <div className="absolute left-4 top-3 flex items-center gap-2">
          <span className="rounded-full border border-white/20 bg-white/[0.12] px-2.5 py-1 text-[9px] font-semibold uppercase tracking-[0.18em] text-white/85 backdrop-blur-xl">
            Далее
          </span>
          {episodeLabel && (
            <span className="rounded-full bg-black/35 px-2 py-1 text-[9.5px] font-medium tabular-nums text-white/65 backdrop-blur-xl">
              {episodeLabel}
            </span>
          )}
        </div>
        <div className="absolute inset-x-4 bottom-3">
          <p className="truncate text-[10px] font-medium uppercase tracking-[0.16em] text-white/45">
            {showTitle}
          </p>
          <h3 className={cn("mt-0.5 truncate font-semibold tracking-[-0.02em] text-white", compact ? "text-[15px]" : "text-[17px]")}>
            {canNext
              ? next?.title || "Следующая серия"
              : "Воспроизведение завершено"}
          </h3>
        </div>
      </div>

      <div className={cn("flex items-center gap-3 px-4 pt-3", compact ? "pb-3" : "pb-4")}>
        <span className="relative grid h-11 w-11 shrink-0 place-items-center rounded-full border border-white/[0.14] bg-white/[0.07] text-white">
          {canNext && countdown !== null ? (
            <>
              <svg
                viewBox="0 0 30 30"
                className="absolute inset-0 -rotate-90"
                aria-hidden="true"
              >
                <circle
                  cx="15"
                  cy="15"
                  r={radius}
                  fill="none"
                  stroke="rgba(255,255,255,0.16)"
                  strokeWidth="2"
                />
                <circle
                  cx="15"
                  cy="15"
                  r={radius}
                  fill="none"
                  stroke="white"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={circumference * (1 - fraction)}
                  className="transition-[stroke-dashoffset] duration-300 ease-linear"
                />
              </svg>
              <span className="text-[12px] font-semibold tabular-nums">
                {countdown}
              </span>
            </>
          ) : (
            <SkipForward size={16} />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-medium text-white/90">
            {canNext
              ? countdown !== null
                ? "Следующая серия"
                : "Автопереход выключен"
              : "Что дальше?"}
          </p>
          <p className="text-[10.5px] text-white/40">
            {canNext
              ? countdown !== null
                ? `Начнётся через ${countdown} с`
                : "Нажмите «Смотреть», чтобы продолжить"
              : "Повторите серию или закройте плеер"}
          </p>
        </div>
        {canNext && (
          <Button
            size="sm"
            variant="primary"
            onClick={onNext}
            disabled={advancing}
            className="h-9 shrink-0 rounded-xl px-4"
          >
            {advancing ? (
              <Spinner size={12} />
            ) : (
              <Play size={12} className="fill-current" />
            )}
            Смотреть
          </Button>
        )}
        <button
          type="button"
          onClick={onRepeat}
          title="Повторить серию"
          aria-label="Повторить серию"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-white/[0.10] bg-white/[0.05] text-white/65 transition hover:bg-white/[0.11] hover:text-white active:scale-95"
        >
          <RotateCcw size={14} />
        </button>
        <button
          type="button"
          onClick={onClose}
          title="Закрыть плеер"
          aria-label="Закрыть плеер"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-white/[0.10] bg-white/[0.05] text-white/65 transition hover:bg-white/[0.11] hover:text-white active:scale-95"
        >
          <X size={14} />
        </button>
      </div>
    </motion.div>
  );
}

/** Player settings popover (gear). Kept inside PlayerControls so the dock
    and the web player share one implementation; every switch persists via
    the settings store in the main window. */
function PlayerSettingsButton({
  autoSkipIntro,
  autoplayNext,
  onAutoSkipChange,
  onAutoplayChange,
  onMenuOpenChange,
}: {
  autoSkipIntro: boolean;
  autoplayNext: boolean;
  onAutoSkipChange: (value: boolean) => void;
  onAutoplayChange?: (value: boolean) => void;
  onMenuOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const notifyRef = useRef(onMenuOpenChange);
  notifyRef.current = onMenuOpenChange;

  useEffect(() => {
    notifyRef.current?.(open);
  }, [open]);

  useEffect(() => {
    return () => notifyRef.current?.(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.code === "Escape" || event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={wrapper} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        title="Настройки плеера"
        aria-label="Настройки плеера"
        className={cn(
          "grid h-8 w-8 place-items-center rounded-xl transition hover:bg-white/[0.07] hover:text-white active:scale-95",
          open ? "bg-white/[0.12] text-white" : "text-white/55",
        )}
      >
        <Settings2 size={15} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={spring}
            data-no-toggle
            className="absolute bottom-full right-0 z-[90] mb-2 w-[292px] rounded-[24px] border border-white/[0.14] bg-[rgba(22,22,28,0.86)] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_24px_60px_-16px_rgba(0,0,0,0.85)] backdrop-blur-2xl backdrop-saturate-150"
          >
            <p className="mb-2.5 text-[9.5px] font-semibold uppercase tracking-[0.18em] text-white/40">
              Воспроизведение
            </p>
            <SettingsSwitch
              label="Автопропуск интро"
              hint="Через 6 секунд, если не нажать кнопку"
              checked={autoSkipIntro}
              onChange={onAutoSkipChange}
            />
            {onAutoplayChange && (
              <SettingsSwitch
                label="Автопереход серий"
                hint="Следующая серия в конце эпизода"
                checked={autoplayNext}
                onChange={onAutoplayChange}
              />
            )}
            <p className="mt-3 border-t border-white/[0.08] pt-2.5 text-[10px] leading-relaxed text-white/35">
              Тайминги интро и эндинга берутся из IntroDB, AniSkip и глав
              файла и проверяются по длительности видео.
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function SettingsSwitch({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="mb-1.5 flex w-full items-center gap-3 rounded-2xl px-1.5 py-2 text-left transition hover:bg-white/[0.05]"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[12px] font-medium text-white/85">
          {label}
        </span>
        <span className="block text-[10px] leading-snug text-white/35">
          {hint}
        </span>
      </span>
      <span
        className={cn(
          "relative h-[22px] w-[38px] shrink-0 rounded-full border transition-colors",
          checked
            ? "border-white/30 bg-white/85"
            : "border-white/15 bg-white/[0.10]",
        )}
      >
        <span
          className={cn(
            "absolute top-1/2 h-[16px] w-[16px] -translate-y-1/2 rounded-full transition-all",
            checked
              ? "left-[18px] bg-ink-950"
              : "left-[3px] bg-white/60",
          )}
        />
      </span>
    </button>
  );
}

/* Animated wrapper used for web overlays. */
export function PlayerOverlayMessage({
  open,
  children,
}: {
  open: boolean;
  children: React.ReactNode;
}) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0, scale: 0.97 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.98 }}
          className="pointer-events-none absolute inset-0 z-10 grid place-items-center bg-ink-950/45 backdrop-blur-[2px]"
        >
          <div className="pointer-events-auto">{children}</div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* Quality preference helper shared by the session. */
export function preferredStream(list: StreamLink[], preferred: string): StreamLink {
  return (
    list.find((stream) => stream.quality === preferred && stream.hdr) ??
    list.find((stream) => stream.quality === preferred) ??
    [...list].sort(
      (a, b) => (qualityRank[b.quality] ?? 0) - (qualityRank[a.quality] ?? 0),
    )[0]
  );
}

export function useTimelineLabel(time: number, duration: number) {
  return useMemo(() => `${formatTime(time)} / ${formatTime(duration)}`, [time, duration]);
}

/* -------------------------------------------------- episode picker (header corner)
   Liquid-glass pill in the top-right of the player chrome; opens a frosted
   panel with a season dropdown and a spring-animated episode list. Pure
   monochrome — white glass over the video, no accent colours. */

export interface EpisodePickerProps {
  seasons: SeasonSummary[];
  currentSeason?: number;
  currentEpisode?: number;
  pickerSeason?: number;
  pickerEpisodes?: Episode[];
  pickerLoading?: boolean;
  jumpLoading?: boolean;
  /** "season:episode" → watched percent (0..100). */
  episodePercents?: Record<string, number>;
  onPickerSeasonChange?: (season: number) => void;
  onJumpEpisode?: (season: number, episode: number) => void;
  onClose?: () => void;
  onMenuOpenChange?: (open: boolean) => void;
}

export function EpisodePickerMenu({
  seasons,
  currentSeason,
  currentEpisode,
  pickerSeason,
  pickerEpisodes,
  pickerLoading,
  jumpLoading,
  episodePercents,
  onPickerSeasonChange,
  onJumpEpisode,
  onClose,
}: EpisodePickerProps) {
  const effectiveSeason =
    pickerSeason ?? currentSeason ?? seasons[0]?.seasonNumber ?? 1;
  const pillsRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [pillsDragging, setPillsDragging] = useState(false);
  const pillsDrag = useRef<{ startX: number; startScroll: number; dragged: boolean } | null>(
    null,
  );
  const pillsSuppressClick = useRef(false);
  const wheelTarget = useRef<number | null>(null);
  const wheelRaf = useRef<number | null>(null);

  // Keep the active season pill in view (manual scrollTo so the wheel/drag
  // target stays in sync with the animated position).
  useEffect(() => {
    const el = pillsRef.current;
    const pill = el?.querySelector<HTMLElement>('[data-active-season="true"]');
    if (!el || !pill) return;
    const max = Math.max(0, el.scrollWidth - el.clientWidth);
    const left = clamp(pill.offsetLeft - (el.clientWidth - pill.clientWidth) / 2, 0, max);
    wheelTarget.current = left;
    el.scrollTo({ left, behavior: "smooth" });
  }, [effectiveSeason]);

  // Vertical wheel over the pills row scrolls it horizontally, smoothly
  // eased toward the target instead of jumping per notch.
  useEffect(() => {
    const el = pillsRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) < Math.abs(event.deltaX)) return;
      event.preventDefault();
      const max = Math.max(0, el.scrollWidth - el.clientWidth);
      const base = wheelTarget.current ?? el.scrollLeft;
      wheelTarget.current = clamp(base + event.deltaY, 0, max);
      if (wheelRaf.current !== null) return;
      const step = () => {
        const target = wheelTarget.current;
        if (target === null) {
          wheelRaf.current = null;
          return;
        }
        const next = el.scrollLeft + (target - el.scrollLeft) * 0.18;
        el.scrollLeft = Math.abs(target - next) < 0.5 ? target : next;
        if (el.scrollLeft === target) {
          wheelTarget.current = null;
          wheelRaf.current = null;
          return;
        }
        wheelRaf.current = window.requestAnimationFrame(step);
      };
      wheelRaf.current = window.requestAnimationFrame(step);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      if (wheelRaf.current !== null) window.cancelAnimationFrame(wheelRaf.current);
      wheelRaf.current = null;
    };
  }, []);

  // Center the playing episode using ONLY the list scroller. The old
  // scrollIntoView also scrolled every ancestor (panel + window), which
  // shoved the whole panel up and clipped the season pills row.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[data-current-episode="true"]');
    if (!list || !row) return;
    const max = Math.max(0, list.scrollHeight - list.clientHeight);
    list.scrollTop = clamp(
      row.offsetTop - (list.clientHeight - row.clientHeight) / 2,
      0,
      max,
    );
    // Only on mount — the panel remounts every time it is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <div className="mb-2 flex shrink-0 items-center justify-between gap-2 px-1">
        <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-white/45">
          Сезон и серия
        </p>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="grid h-6 w-6 place-items-center rounded-full text-white/45 transition hover:bg-white/[0.10] hover:text-white"
            title="Закрыть выбор серий"
          >
            <X size={13} />
          </button>
        )}
      </div>

      {/* Season pills (Apple segmented style) — horizontally scrollable,
          never an overlay dropdown, so the episode list stays put. */}
      <div
        ref={pillsRef}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          const el = pillsRef.current;
          if (!el) return;
          pillsDrag.current = {
            startX: event.clientX,
            startScroll: el.scrollLeft,
            dragged: false,
          };
          wheelTarget.current = null;
          setPillsDragging(true);
          // Note: no setPointerCapture — it would retarget the follow-up
          // click to the container and break plain pill clicks.
        }}
        onPointerMove={(event) => {
          const drag = pillsDrag.current;
          const el = pillsRef.current;
          if (!drag || !el) return;
          const dx = event.clientX - drag.startX;
          if (Math.abs(dx) > 6) drag.dragged = true;
          el.scrollLeft = drag.startScroll - dx;
        }}
        onPointerUp={() => {
          if (pillsDrag.current?.dragged) pillsSuppressClick.current = true;
          pillsDrag.current = null;
          setPillsDragging(false);
        }}
        onPointerCancel={() => {
          pillsDrag.current = null;
          setPillsDragging(false);
        }}
        onClickCapture={(event) => {
          if (pillsSuppressClick.current) {
            event.preventDefault();
            event.stopPropagation();
            pillsSuppressClick.current = false;
          }
        }}
        className={cn(
          "no-scrollbar relative -mx-0.5 flex shrink-0 touch-none select-none gap-1.5 overflow-x-auto px-0.5 pb-2.5 pt-0.5",
          pillsDragging ? "cursor-grabbing" : "cursor-grab",
        )}
      >
        {seasons.map((item) => {
          const active = item.seasonNumber === effectiveSeason;
          return (
            <button
              key={item.seasonNumber}
              type="button"
              data-active-season={active}
              title={[
                item.name && item.name !== `Сезон ${item.seasonNumber}`
                  ? item.name
                  : null,
                `${item.episodeCount} серий`,
              ]
                .filter(Boolean)
                .join(" • ")}
              onClick={() => onPickerSeasonChange?.(item.seasonNumber)}
              className={cn(
                "relative shrink-0 rounded-full px-3 py-1.5 text-[11px] transition active:scale-[0.96]",
                !active &&
                  "border border-white/[0.10] bg-white/[0.06] font-medium text-white/55 shadow-[inset_0_1px_0_rgba(255,255,255,0.10)] backdrop-blur hover:bg-white/[0.11] hover:text-white",
              )}
            >
              {active && (
                <motion.span
                  layoutId="picker-season-active"
                  transition={spring}
                  className="absolute inset-0 rounded-full bg-white shadow-[0_2px_12px_rgba(0,0,0,0.35)]"
                />
              )}
              <span
                className={cn(
                  "relative z-10",
                  active ? "font-semibold text-ink-950" : "font-medium text-white/55",
                )}
              >
                Сезон {item.seasonNumber}
              </span>
            </button>
          );
        })}
      </div>

      <div
        ref={listRef}
        className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5"
      >
        {pickerLoading && !pickerEpisodes?.length ? (
          <div className="flex items-center justify-center gap-2 py-8 text-[11px] text-white/45">
            <Spinner size={13} />
            Загружаем серии…
          </div>
        ) : !pickerEpisodes?.length ? (
          <p className="py-8 text-center text-[11px] text-white/35">
            В этом сезоне нет серий.
          </p>
        ) : (
          pickerEpisodes.map((item) => {
            const isCurrent =
              item.seasonNumber === currentSeason &&
              item.episodeNumber === currentEpisode;
            const watched =
              episodePercents?.[`${item.seasonNumber}:${item.episodeNumber}`];
            const meta = [
              item.runtime ? formatRuntime(item.runtime) : null,
              watched !== undefined && watched >= 1
                ? `${Math.round(watched)}%`
                : null,
            ]
              .filter(Boolean)
              .join(" • ");
            return (
              <button
                key={`${item.seasonNumber}-${item.episodeNumber}`}
                type="button"
                data-current-episode={isCurrent || undefined}
                disabled={jumpLoading}
                onClick={() => {
                  if (!isCurrent) {
                    onJumpEpisode?.(item.seasonNumber, item.episodeNumber);
                  }
                  onClose?.();
                }}
                className={cn(
                  "group relative flex w-full items-center gap-2.5 overflow-hidden rounded-full border px-2 py-1.5 text-left transition disabled:opacity-50",
                  isCurrent
                    ? "border-white/[0.14] bg-white/[0.12] text-white"
                    : "border-transparent text-white/65 hover:border-white/[0.08] hover:bg-white/[0.07] hover:text-white",
                )}
              >
                <span
                  className={cn(
                    "grid h-7 w-7 shrink-0 place-items-center rounded-full text-[10px] font-semibold tabular-nums transition",
                    isCurrent
                      ? "bg-white text-ink-950"
                      : "bg-white/[0.08] text-white/55 group-hover:text-white/85",
                  )}
                >
                  {item.episodeNumber}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-medium leading-tight">
                    {item.name || `Серия ${item.episodeNumber}`}
                  </span>
                  {meta && (
                    <span className="mt-0.5 block text-[9.5px] text-white/35">
                      {meta}
                    </span>
                  )}
                </span>
                {isCurrent ? (
                  <span className="flex shrink-0 items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[8px] font-bold uppercase tracking-wider text-ink-950">
                    <Play size={8} className="fill-current" />
                    сейчас
                  </span>
                ) : watched !== undefined && watched >= 97 ? (
                  <Check size={13} className="shrink-0 text-white/35" />
                ) : (
                  <Play
                    size={12}
                    className="shrink-0 text-white/30 opacity-0 transition group-hover:opacity-100"
                  />
                )}
                {watched !== undefined && watched > 0 && watched < 97 && (
                  <span className="absolute inset-x-3 bottom-0 h-[2px] rounded-full bg-white/[0.08]">
                    <span
                      className="block h-full rounded-full bg-white/45"
                      style={{ width: `${watched}%` }}
                    />
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    </>
  );
}

export function EpisodePickerButton({
  seasons,
  currentSeason,
  currentEpisode,
  jumpLoading,
  onMenuOpenChange,
  ...rest
}: EpisodePickerProps) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const notifyRef = useRef(onMenuOpenChange);
  notifyRef.current = onMenuOpenChange;

  useEffect(() => {
    notifyRef.current?.(open);
  }, [open]);

  useEffect(() => {
    return () => notifyRef.current?.(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!seasons?.length) return null;

  return (
    <div ref={wrapper} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        title="Сезон и серия"
        className={cn(
          "flex h-8 items-center gap-1.5 rounded-full border px-3.5 text-[11.5px] font-medium shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_4px_16px_-6px_rgba(0,0,0,0.6)] backdrop-blur-xl backdrop-saturate-150 transition active:scale-[0.96]",
          open
            ? "border-white/25 bg-white/[0.16] text-white"
            : "border-white/[0.16] bg-white/[0.09] text-white/75 hover:bg-white/[0.14] hover:text-white",
        )}
      >
        {jumpLoading ? <Spinner size={12} /> : <ListVideo size={15} />}
        Серии
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.97 }}
            transition={spring}
            data-no-toggle
            className="absolute right-0 top-full z-[90] mt-2.5 flex max-h-[min(440px,62vh)] w-[330px] flex-col rounded-[28px] border border-white/[0.14] bg-[rgba(22,22,28,0.68)] p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_24px_60px_-16px_rgba(0,0,0,0.8)] backdrop-blur-2xl backdrop-saturate-150"
          >
            <EpisodePickerMenu
              {...rest}
              seasons={seasons}
              currentSeason={currentSeason}
              currentEpisode={currentEpisode}
              jumpLoading={jumpLoading}
              onClose={() => setOpen(false)}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
