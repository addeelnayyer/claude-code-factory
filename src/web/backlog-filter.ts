import type { BacklogFilter, BacklogOrder } from "./api.ts";

/** The get/set subset of the Web Storage interface. */
export type FilterStorage = Pick<Storage, "getItem" | "setItem">;

/**
 * `localStorage`, reached only when called: a browser that blocks storage throws on touching the global, which must
 * happen inside restore and remember so they can ignore it.
 */
export const browserStorage: FilterStorage = {
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
};

const STORAGE_KEY = "backlog-filter:v1";
type ListField = "types" | "state";
type TextField = Exclude<keyof BacklogFilter, ListField>;
// Keyed by field, so the compiler flags a text field added to BacklogFilter but missing here.
const TEXT_FIELDS = Object.keys({ q: 1, project: 1, tag: 1, sprint: 1, linedUp: 1 } satisfies Record<TextField, 1>) as TextField[];
const LIST_FIELDS = Object.keys({ types: 1, state: 1 } satisfies Record<ListField, 1>) as ListField[];

/** The Backlog Filter remembered on this machine, or an empty filter when none can be read. */
export function restore(storage: FilterStorage): BacklogFilter {
  try {
    const saved: unknown = JSON.parse(storage.getItem(STORAGE_KEY) ?? "{}");
    if (typeof saved !== "object" || saved === null) return {};
    // Before types could be several, a single type was remembered as `type`.
    const { type, ...rest } = saved as Record<string, unknown>;
    return clean({ types: [type], ...rest });
  } catch {
    return {};
  }
}

/** Remembers the Backlog Filter on this machine. Blank values are stored as absent; storage errors are ignored. */
export function remember(storage: FilterStorage, filter: BacklogFilter): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(clean(filter)));
  } catch {
    // Storage blocked or full: the filter just isn't remembered.
  }
}

const ORDER_KEY = "backlog-order:v1";

/** The Backlog order remembered on this machine, or oldest first when none can be read. Not part of the filter. */
export function restoreOrder(storage: FilterStorage): BacklogOrder {
  try {
    return storage.getItem(ORDER_KEY) === "newest" ? "newest" : "oldest";
  } catch {
    return "oldest";
  }
}

/** Remembers the Backlog order on this machine; storage errors are ignored. */
export function rememberOrder(storage: FilterStorage, order: BacklogOrder): void {
  try {
    storage.setItem(ORDER_KEY, order);
  } catch {
    // Storage blocked or full: the order just isn't remembered.
  }
}

/** Whether any field narrows the Backlog; "" and an empty list don't. */
export function isActive(filter: BacklogFilter): boolean {
  return Object.keys(clean(filter)).length > 0;
}

/** Keeps the well-typed, non-blank fields, and the non-blank strings of each list. */
function clean(value: Record<string, unknown>): BacklogFilter {
  const filter: BacklogFilter = {};
  for (const field of TEXT_FIELDS) {
    const v = value[field];
    if (typeof v === "string" && v) filter[field] = v;
  }
  for (const field of LIST_FIELDS) {
    const v = value[field];
    const kept = Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && s !== "") : [];
    if (kept.length) filter[field] = kept;
  }
  return filter;
}
