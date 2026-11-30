import { useRef, type Dispatch, type SetStateAction } from "react";

/**
 * `ticks` after a click on `clicked`, in a list running in `order`. The clicked strip flips, and every strip from `anchor`
 * to it takes the same state. With no anchor, or one not in `order`, only the clicked strip changes.
 */
export function rangeTicked(order: number[], ticks: ReadonlySet<number>, anchor: number | null, clicked: number): ReadonlySet<number> {
  const on = !ticks.has(clicked);
  const anchorAt = anchor === null ? -1 : order.indexOf(anchor);
  const clickedAt = order.indexOf(clicked);
  const range = anchorAt < 0 ? [clicked] : order.slice(Math.min(anchorAt, clickedAt), Math.max(anchorAt, clickedAt) + 1);
  const next = new Set(ticks);
  for (const id of range) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
}

/** Applies clicks to `setTicks`, remembering the last strip clicked as the anchor of the next Shift-click. */
export function useRangeTicking(setTicks: Dispatch<SetStateAction<ReadonlySet<number>>>) {
  const anchor = useRef<number | null>(null);
  return (order: number[], clicked: number, shift: boolean) => {
    const from = shift ? anchor.current : null;
    anchor.current = clicked;
    setTicks(ticks => rangeTicked(order, ticks, from, clicked));
  };
}
