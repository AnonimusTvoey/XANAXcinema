import { create } from "zustand";
import { uid } from "../lib/utils";

export type ToastTone = "success" | "error" | "info";

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone: ToastTone;
}

interface ToastStore {
  toasts: ToastItem[];
  push: (title: string, tone?: ToastTone, description?: string) => void;
  dismiss: (id: string) => void;
}

export const useToastStore = create<ToastStore>((set) => ({
  toasts: [],
  push: (title, tone = "info", description) => {
    const id = uid();
    set((state) => ({
      toasts: [...state.toasts.slice(-3), { id, title, description, tone }],
    }));
    window.setTimeout(() => {
      set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
    }, 4600);
  },
  dismiss: (id) =>
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
}));

export function toast(title: string, tone: ToastTone = "info", description?: string) {
  useToastStore.getState().push(title, tone, description);
}
