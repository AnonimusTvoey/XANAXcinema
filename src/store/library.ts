import { create } from "zustand";

interface LibraryStore {
  version: number;
  progressVersion: number;
  bump: () => void;
  bumpProgress: () => void;
}

export const useLibraryStore = create<LibraryStore>((set) => ({
  version: 0,
  progressVersion: 0,
  bump: () => set((state) => ({ version: state.version + 1 })),
  bumpProgress: () => set((state) => ({ progressVersion: state.progressVersion + 1 })),
}));
