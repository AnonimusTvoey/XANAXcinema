import { create } from "zustand";

interface UIStore {
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  setSidebar: (value: boolean) => void;
  sidebarHovered: boolean;
  setSidebarHovered: (value: boolean) => void;
  searchFocusSignal: number;
  focusSearch: () => void;
}

export const useUIStore = create<UIStore>((set) => ({
  sidebarCollapsed: true,
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  setSidebar: (value) => set({ sidebarCollapsed: value }),
  sidebarHovered: false,
  setSidebarHovered: (value) => set({ sidebarHovered: value }),
  searchFocusSignal: 0,
  focusSearch: () => set((state) => ({ searchFocusSignal: state.searchFocusSignal + 1 })),
}));

// sidebarHovered drives the hover-expand rail (shared by Sidebar + Titlebar).
