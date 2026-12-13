import { createPortal } from "react-dom";
import { AnimatePresence } from "framer-motion";
import { usePlayerStore } from "../../store/player";
import { PlayerSession } from "./PlayerSession";

export function PlayerOverlay() {
  const playback = usePlayerStore((state) => state.playback);

  return createPortal(
    <AnimatePresence mode="wait">
      {playback && (
        <PlayerSession
          // No stream.url in the key: quality/voice switches reload into
          // the same mpv instance instead of a destroy+init remount (which
          // flickered the dock and raced its teardown with the new init).
          key={`${playback.media.mediaType}-${playback.media.id}-${playback.season ?? 0}-${playback.episode ?? 0}`}
          playback={playback}
        />
      )}
    </AnimatePresence>,
    document.body,
  );
}
