import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, isTauri } from "../lib/api";
import type { AppInfo } from "../lib/types";

const FALLBACK_SETTINGS: Record<string, string> = {
  tmdb_key: "",
  metadata_language: "uk-UA",
  default_quality: "1080p",
  prefer_native: "true",
  autoplay_next: "true",
  auto_skip_intro: "true",
  close_to_tray: "true",
  doh_enabled: "true",
  player_volume: "90",
  reduce_motion: "false",
  hwdec: "auto-safe",
  provided_defaults: "true",
};

interface SettingsContextValue {
  settings: Record<string, string>;
  info: AppInfo | null;
  ready: boolean;
  native: boolean;
  get: (key: string, fallback?: string) => string;
  getBool: (key: string, fallback?: boolean) => boolean;
  update: (key: string, value: string) => Promise<void>;
  updateMany: (values: Record<string, string>) => Promise<void>;
  refresh: () => Promise<void>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Record<string, string>>(FALLBACK_SETTINGS);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [ready, setReady] = useState(false);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    if (!isTauri()) {
      setReady(true);
      return;
    }
    try {
      const [values, appInfo] = await Promise.all([
        api.settingsAll(),
        api.appInfo().catch(() => null),
      ]);
      if (!mounted.current) return;
      setSettings((previous) => ({ ...FALLBACK_SETTINGS, ...previous, ...values }));
      setInfo(appInfo);
    } catch (error) {
      console.error("settings load failed", error);
    } finally {
      if (mounted.current) setReady(true);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  const update = useCallback(async (key: string, value: string) => {
    setSettings((previous) => ({ ...previous, [key]: value }));
    if (!isTauri()) return;
    try {
      await api.settingsSet(key, value);
    } catch (error) {
      console.error(error);
      // Roll back the optimistic value from the DB truth — previously a
      // failed save kept showing the new value for the whole session
      // while the persisted setting stayed unchanged (lost on restart).
      void refresh();
      throw error;
    }
  }, [refresh]);

  const updateMany = useCallback(async (values: Record<string, string>) => {
    setSettings((previous) => ({ ...previous, ...values }));
    if (!isTauri()) return;
    try {
      await api.settingsSetMany(values);
    } catch (error) {
      console.error(error);
      void refresh();
      throw error;
    }
  }, [refresh]);

  const value = useMemo<SettingsContextValue>(
    () => ({
      settings,
      info,
      ready,
      native: isTauri(),
      get: (key, fallback = "") => settings[key] ?? fallback,
      getBool: (key, fallback = false) => {
        const raw = settings[key];
        if (raw === undefined) return fallback;
        return raw !== "false" && raw !== "0";
      },
      update,
      updateMany,
      refresh,
    }),
    [settings, info, ready, update, updateMany, refresh],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const context = useContext(SettingsContext);
  if (!context) throw new Error("useSettings must be used inside SettingsProvider");
  return context;
}
