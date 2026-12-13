import { create } from "zustand";
import type { Playback } from "../lib/types";

interface PlayerStore {
  playback: Playback | null;
  open: (playback: Playback) => void;
  replace: (playback: Playback) => void;
  close: () => void;
}

export const usePlayerStore = create<PlayerStore>((set) => ({
  playback: null,
  open: (playback) => set({ playback }),
  replace: (playback) => set({ playback }),
  close: () => set({ playback: null }),
}));
