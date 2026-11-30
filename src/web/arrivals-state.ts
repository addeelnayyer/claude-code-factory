// Shared Arrivals state: the pending Arrivals from the server, and whether the dialog that puts them to the user is open.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, onServerEvent, type ArrivalGroup } from "./api.ts";
import { browserStorage as storage, restoreOrder } from "./backlog-filter.ts";

/** "1 Arrival", "3 Arrivals". */
export const arrivalsLabel = (count: number) => `${count} Arrival${count === 1 ? "" : "s"}`;

/**
 * The pending Arrivals, reloaded whenever the board or the Backlog changes on the server. The dialog opens by itself only
 * for an Arrival this page hasn't shown yet, so on each visit with Arrivals pending and on each new one, never on a check
 * that brings none. Closing it leaves every Arrival pending.
 */
export function useArrivals() {
  const [groups, setGroups] = useState<ArrivalGroup[]>([]);
  const [open, setOpen] = useState(false);
  /** The URL of every Arrival this page has shown: one it hasn't opens the dialog. Not its id, which a later Work Item can reuse. */
  const known = useRef(new Set<string>());
  const latest = useRef(0);

  const load = useCallback(() => {
    const request = ++latest.current;
    api.arrivals({ order: restoreOrder(storage) }).then(
      answer => {
        if (request !== latest.current) return;
        const urls = answer.flatMap(group => group.arrivals.map(a => a.url));
        const opens = urls.some(url => !known.current.has(url));
        urls.forEach(url => known.current.add(url));
        setGroups(answer);
        setOpen(o => answer.length > 0 && (o || opens));
      },
      e => console.error("Arrivals:", e),
    );
  }, []);

  useEffect(() => {
    load();
    const offBacklog = onServerEvent("backlog.refreshed", load); // an Arrival may have come in or left the Backlog
    const offBoard = onServerEvent("board.changed", load); // Arrivals may have been Lined Up or Passed, or Pipelines changed
    return () => {
      offBacklog();
      offBoard();
    };
  }, [load]);

  const count = groups.reduce((n, g) => n + g.arrivals.length, 0);
  return { groups, count, open, show: () => setOpen(true), close: () => setOpen(false) };
}
