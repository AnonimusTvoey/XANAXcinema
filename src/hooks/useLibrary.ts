import { useCallback, useEffect, useMemo, useState } from "react";
import { api, isTauri } from "../lib/api";
import type { LibraryEntry, MediaItem } from "../lib/types";
import { useLibraryStore } from "../store/library";
import { toast } from "../store/toast";

export function useLibraryIndex() {
  const version = useLibraryStore((state) => state.version);
  const bump = useLibraryStore((state) => state.bump);
  const [entries, setEntries] = useState<LibraryEntry[]>([]);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    api
      .libraryList()
      .then((list) => active && setEntries(list))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [version]);

  const byKey = useMemo(() => {
    const map = new Map<string, LibraryEntry>();
    for (const entry of entries) {
      map.set(`${entry.mediaType}-${entry.tmdbId}`, entry);
    }
    return map;
  }, [entries]);

  const isSaved = useCallback(
    (item: { id: number; mediaType: string }) =>
      byKey.has(`${item.mediaType}-${item.id}`),
    [byKey],
  );

  const quickToggle = useCallback(
    async (item: MediaItem) => {
      if (!isTauri()) {
        toast("Доступно в приложении", "info", "Библиотека хранится локально в XANAX Cinema.");
        return;
      }
      const key = `${item.mediaType}-${item.id}`;
      const existing = byKey.get(key);
      try {
        if (existing) {
          await api.libraryRemove(item.id, item.mediaType);
          toast(`Удалено из библиотеки`, "info", item.title);
        } else {
          await api.libraryUpsert({
            tmdbId: item.id,
            mediaType: item.mediaType,
            title: item.title,
            poster: item.poster,
            backdrop: item.backdrop,
            year: item.year,
            rating: item.rating,
            status: "planned",
            favorite: false,
          });
          toast("Добавлено в библиотеку", "success", item.title);
        }
        bump();
      } catch (error) {
        toast("Не удалось обновить библиотеку", "error", String(error));
      }
    },
    [byKey, bump],
  );

  return { entries, isSaved, quickToggle };
}
