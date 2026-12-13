import { create } from "zustand";

interface UIStore {
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  setSidebar: (value: boolean) => void;
  sidebarHovered: boolean;
  setSidebarHovered: (value: boolean) => void;
  searchFocusSignal: number;
  focusSearch: () => void;
  /** Picture-in-picture mini-player mode: window shrinks to a corner
      mini player and the app chrome (titlebar/sidebar) hides. */
  pipMode: boolean;
  setPipMode: (value: boolean) => void;
  /** Onboarding tour on screen — the regular edge mascot stays hidden
      so only the guide mascot on the card is visible (no duplicates). */
  tourActive: boolean;
  setTourActive: (value: boolean) => void;
  /** Latest GitHub release newer than the running build, if any. The
      sidebar shows its update badge only while this is set. */
  updateInfo: { version: string; appAssetUrl: string | null; setupAssetUrl: string | null; pageUrl: string } | null;
  setUpdateInfo: (
    value: { version: string; appAssetUrl: string | null; setupAssetUrl: string | null; pageUrl: string } | null,
  ) => void;
  updateModalOpen: boolean;
  setUpdateModalOpen: (value: boolean) => void;
}

export const useUIStore = create<UIStore>((set) => ({
  sidebarCollapsed: true,
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  setSidebar: (value) => set({ sidebarCollapsed: value }),
  sidebarHovered: false,
  setSidebarHovered: (value) => set({ sidebarHovered: value }),
  searchFocusSignal: 0,
  focusSearch: () => set((state) => ({ searchFocusSignal: state.searchFocusSignal + 1 })),
  pipMode: false,
  setPipMode: (value) => set({ pipMode: value }),
  tourActive: false,
  setTourActive: (value) => set({ tourActive: value }),
  updateInfo: null,
  setUpdateInfo: (value) => set({ updateInfo: value }),
  updateModalOpen: false,
  setUpdateModalOpen: (value) => set({ updateModalOpen: value }),
}));

// sidebarHovered drives the hover-expand rail (shared by Sidebar + Titlebar).
