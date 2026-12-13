import { useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useLocation, useRoutes } from "react-router-dom";
import { Titlebar } from "./Titlebar";
import { Sidebar } from "./Sidebar";
import { Home } from "../../pages/Home";
import { Catalog } from "../../pages/Catalog";
import { Details } from "../../pages/Details";
import { Library } from "../../pages/Library";
import { Settings } from "../../pages/Settings";
import { NotFound } from "../../pages/NotFound";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { softSpring } from "../../lib/utils";
import { useUIStore } from "../../store/ui";

const PIP_EDGES: { dir: Parameters<ReturnType<typeof getCurrentWindow>["startResizeDragging"]>[0]; className: string }[] = [
  { dir: "East", className: "right-0 top-3 bottom-3 w-[10px] cursor-ew-resize" },
  { dir: "West", className: "left-0 top-3 bottom-3 w-[10px] cursor-ew-resize" },
  { dir: "North", className: "top-0 left-3 right-3 h-[10px] cursor-ns-resize" },
  { dir: "South", className: "bottom-0 left-3 right-3 h-[10px] cursor-ns-resize" },
  { dir: "NorthEast", className: "right-0 top-0 h-4 w-4 cursor-nesw-resize" },
  { dir: "NorthWest", className: "left-0 top-0 h-4 w-4 cursor-nwse-resize" },
  { dir: "SouthEast", className: "right-0 bottom-0 h-4 w-4 cursor-nwse-resize" },
  { dir: "SouthWest", className: "left-0 bottom-0 h-4 w-4 cursor-nesw-resize" },
];

export function AppShell() {
  const location = useLocation();
  const pipMode = useUIStore((state) => state.pipMode);
  const scroller = useRef<HTMLElement>(null);

  const routes = useRoutes(
    [
      { path: "/", element: <Home /> },
      { path: "/catalog", element: <Catalog /> },
      { path: "/title/:mediaType/:id", element: <Details /> },
      { path: "/library", element: <Library /> },
      { path: "/settings", element: <Settings /> },
      { path: "*", element: <NotFound /> },
    ],
    location,
  );

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0, behavior: "auto" });
  }, [location.pathname]);

  return (
    <div className="relative z-10 flex h-full w-full flex-col overflow-hidden">
      {!pipMode && <Titlebar />}

      <div className="relative flex min-h-0 flex-1">
        {!pipMode && <Sidebar />}

        <main
          ref={scroller}
          className="relative min-w-0 flex-1 overflow-y-auto overflow-x-hidden"
        >
          <div className="pointer-events-none absolute inset-x-0 top-0 h-[460px] bg-[radial-gradient(ellipse_at_50%_-20%,rgba(120,229,185,.075),transparent_62%)]" />
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={location.pathname}
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={softSpring}
              className="relative z-10 min-h-full"
            >
              {routes}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      {/* PiP resize handles: undecorated windows have no native grips,
          so invisible edge strips start a Tauri resize drag. */}
      {pipMode &&
        PIP_EDGES.map((edge) => (
          <div
            key={edge.dir}
            className={`fixed z-[290] touch-none ${edge.className}`}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              void getCurrentWindow()
                .startResizeDragging(edge.dir)
                .catch(() => undefined);
            }}
          />
        ))}
    </div>
  );
}
