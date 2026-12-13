import { useEffect, useState } from "react";
import { HashRouter, useLocation } from "react-router-dom";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { AppShell } from "./components/layout/AppShell";
import { PlayerOverlay } from "./components/player/PlayerOverlay";
import { PlayerOverlayDock } from "./components/player/PlayerOverlayDock";
import { api } from "./lib/api";
import { spring } from "./lib/utils";
import logoUrl from "./assets/logo.png";
import { OnboardingTour } from "./components/ui/OnboardingTour";
import { PillMascot } from "./components/ui/PillMascot";
import { UpdateModal } from "./components/ui/UpdateModal";
import { useUIStore } from "./store/ui";
import { ToastViewport } from "./components/ui/Toast";
import { SettingsProvider, useSettings } from "./store/settings";

export default function App() {
  return (
    <SettingsProvider>
      <HashRouter>
        <AppContent />
      </HashRouter>
    </SettingsProvider>
  );
}

function AppContent() {
  const { ready, getBool, update } = useSettings();
  const location = useLocation();
  const [tourDone, setTourDone] = useState(false);
  // Splash shows for a minimum beat even after settings are ready, so the
  // launch animation reads as a deliberate Apple-style intro, then fades.
  const [splashMinDone, setSplashMinDone] = useState(false);

  // Update check (Discord-style): poll the latest GitHub release; the
  // sidebar badge appears only when it is newer than the running build.
  useEffect(() => {
    if (window.location.hash.includes("player-overlay")) return;
    let disposed = false;
    const compareVersions = (a: string, b: string) => {
      const pa = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
      const pb = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
      for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
        const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (diff !== 0) return diff;
      }
      return 0;
    };
    const check = async () => {
      try {
        const res = await fetch(
          "https://api.github.com/repos/AnonimusTvoey/XANAXcinema/releases/latest",
          { headers: { Accept: "application/vnd.github+json" } },
        );
        if (!res.ok || disposed) return;
        const release = (await res.json()) as {
          tag_name?: string;
          html_url?: string;
          assets?: { name: string; browser_download_url: string }[];
        };
        const latest = String(release.tag_name ?? "").replace(/^v/i, "");
        if (!latest) return;
        const appInfo = await api.appInfo().catch(() => null);
        const current = appInfo?.version ?? "1.0.0";
        if (compareVersions(latest, current) <= 0) return;
        const assets = Array.isArray(release.assets) ? release.assets : [];
        const appAsset = assets.find(
          (asset) => /\.exe$/i.test(asset.name) && !/setup/i.test(asset.name),
        );
        const setupAsset = assets.find((asset) => /setup\.exe$/i.test(asset.name));
        if (!appAsset && !setupAsset) return;
        useUIStore.getState().setUpdateInfo({
          version: latest,
          appAssetUrl: appAsset?.browser_download_url ?? null,
          setupAssetUrl: setupAsset?.browser_download_url ?? null,
          pageUrl:
            release.html_url ??
            "https://github.com/AnonimusTvoey/XANAXcinema/releases",
        });
      } catch {
        /* offline or private repo: no badge, no noise */
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 6 * 60 * 60 * 1000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setSplashMinDone(true), 1150);
    return () => window.clearTimeout(timer);
  }, []);

  const showSplash = !ready || !splashMinDone;
  // First-launch tour (Apple-style spotlights), once per user.
  const showTour =
    ready && splashMinDone && !tourDone && !getBool("onboarded", false);

  // Clean up a stale native surface left by a previous frontend session
  // (e.g. after a webview reload): otherwise its black surface covers the UI.
  useEffect(() => {
    if (location.pathname === "/player-overlay") return;
    void api.playerDestroy().catch(() => undefined);
  }, [location.pathname]);

  // Separate transparent overlay window (native player dock above mpv).
  if (location.pathname === "/player-overlay") {
    return <PlayerOverlayDock />;
  }

  return (
    <>
      <div className="aurora" />
      <div className="noise" />
      <MotionConfig reducedMotion={getBool("reduce_motion") ? "always" : "never"}>
        {ready ? <AppShell /> : <div className="h-full w-full bg-ink-950" />}
        <PillMascot />
        <PlayerOverlay />
        <ToastViewport />
        <AnimatePresence>{showSplash && <Splash />}</AnimatePresence>
        <UpdateModal />
        {showTour && (
          <OnboardingTour
            onDone={() => {
              setTourDone(true);
              void update("onboarded", "true").catch(() => undefined);
            }}
          />
        )}
      </MotionConfig>
    </>
  );
}

function Splash() {
  return (
    <motion.div
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 0.985 }}
      transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
      className="fixed inset-0 z-[300] flex flex-col items-center justify-center bg-ink-950"
    >
      <div className="pointer-events-none absolute left-1/2 top-1/2 h-[420px] w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/[0.05] blur-[100px]" />

      <motion.img
        src={logoUrl}
        alt="XANAX Cinema"
        draggable={false}
        initial={{ opacity: 0, scale: 0.82, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={spring}
        className="relative h-[104px] w-[104px] rounded-[27px] shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] ring-1 ring-white/10"
      />

      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ ...spring, delay: 0.12 }}
        className="relative mt-7 flex items-baseline gap-2.5"
      >
        <span className="text-[24px] font-semibold tracking-[0.26em] text-white/95">
          XANAX
        </span>
        <span className="text-[10px] font-medium uppercase tracking-[0.42em] text-white/40">
          Cinema
        </span>
      </motion.div>

      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.4, delay: 0.3 }}
        className="relative mt-9 flex flex-col items-center gap-3.5"
      >
        <div className="h-[4px] w-[168px] overflow-hidden rounded-full bg-white/[0.10]">
          <motion.div
            initial={{ width: "6%" }}
            animate={{ width: "88%" }}
            transition={{ duration: 1.05, delay: 0.25, ease: [0.22, 1, 0.36, 1] }}
            className="h-full rounded-full bg-white shadow-[0_0_12px_rgba(255,255,255,0.35)]"
          />
        </div>
        <p className="text-[9.5px] uppercase tracking-[0.34em] text-white/25">
          Загрузка медиатеки
        </p>
      </motion.div>
    </motion.div>
  );
}
