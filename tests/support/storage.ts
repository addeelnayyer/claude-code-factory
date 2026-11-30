// Stand-ins for localStorage, for the modules that remember settings on this machine.
import type { FilterStorage } from "../../src/web/backlog-filter.ts";

/** An in-memory stand-in for localStorage. */
export function memoryStorage(): FilterStorage & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
  };
}

/** Storage holding one raw saved value under whatever key the module uses. */
export function storageWith(raw: string): FilterStorage {
  return { getItem: () => raw, setItem: () => {} };
}

/** Storage a browser has blocked: every read and write throws. */
export const throwing: FilterStorage = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};
