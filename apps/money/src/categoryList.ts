import { useEffect, useState } from "react";
import { listCategoryOptions, type CategoryOption, type Db } from "@money/db";
import { useAsync } from "./useAsync.ts";

const listeners = new Set<() => void>();

/** A category was added while entering something: every open list of categories reloads. */
export function categoriesChanged(): void {
  for (const l of listeners) l();
}

/** The categories to choose from; loaded again after categoriesChanged and when `version` changes. */
export function useCategoryOptions(db: Db, version = 0): CategoryOption[] | undefined {
  const [added, setAdded] = useState(0);
  useEffect(() => {
    const l = () => setAdded((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return useAsync(() => listCategoryOptions(db), [db, version, added]).data;
}
