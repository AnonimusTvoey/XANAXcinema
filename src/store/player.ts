import { create } from "zustand";
import type { Playback } from "../lib/types";

/** The dub the user last chose (in Details or inside the player).
    Episode builders (next/prev/jump) consult it at call time so a
    voice switch survives episode changes instead of reverting to the
    translation captured when the player first opened. */
export interface VoicePreference {
  providerId: string;
  /** Stream voice as stored on StreamLink (raw translation name or
      the formatted voiceLabel, depending on the originating path —
      matching tries both forms). */
  voice: string;
}

interface PlayerStore {
  playback: Playback | null;
  voicePreference: VoicePreference | null;
  setVoicePreference: (pref: VoicePreference) => void;
  open: (playback: Playback) => void;
  replace: (playback: Playback) => void;
  close: () => void;
}

export const usePlayerStore = create<PlayerStore>((set) => ({
  playback: null,
  voicePreference: null,
  setVoicePreference: (voicePreference) => set({ voicePreference }),
  open: (playback) =>
    set({
      playback,
      voicePreference: {
        providerId: playback.stream.provider,
        voice: playback.stream.voice ?? "",
      },
    }),
  // replace() deliberately keeps the preference: voice switches set it
  // explicitly, episode advances must inherit it, and involuntary
  // stream fallbacks must not overwrite the user's choice.
  replace: (playback) => set({ playback }),
  close: () => set({ playback: null, voicePreference: null }),
}));
