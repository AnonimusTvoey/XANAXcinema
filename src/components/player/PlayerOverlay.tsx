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
          key={`${playback.media.mediaType}-${playback.media.id}-${playback.season ?? 0}-${playback.episode ?? 0}-${playback.stream.url}`}
          playback={playback}
        />
      )}
    </AnimatePresence>,
    document.body,
  );
}
