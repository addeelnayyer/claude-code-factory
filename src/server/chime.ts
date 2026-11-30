// The Chime: a sound played on this machine when a Run starts waiting on the user with a Question or an Approval, and
// again every Chime Interval while any is still pending.
import { createPoller } from "./polling.ts";

/** Plays the Chime's sound. `available` is false on a machine that can't play it; `play` is then never called. */
export interface ChimePlayer {
  readonly available: boolean;
  play(): void;
}

/**
 * `waiting` says whether any Question or Approval is still pending; `enabled` whether the Chime is turned on in Settings, and
 * `intervalMs` the Chime Interval, as they are now. The timer stops when `stop` aborts.
 */
export function createChime({
  player,
  waiting,
  enabled,
  intervalMs,
  stop,
}: {
  player: ChimePlayer;
  waiting: () => boolean;
  enabled: () => boolean;
  intervalMs: () => number;
  stop?: AbortSignal;
}) {
  const play = () => player.available && enabled() && player.play();
  // One timer for all pending waits, so each tick chimes once however many there are; with none, a tick does nothing.
  const repeater = createPoller({ intervalMs, tick: () => waiting() && play(), stop });

  return {
    /** A Run asked the user a Question or for an Approval: it chimes straight away and starts the interval over. */
    asked() {
      play();
      repeater.restart();
    },

    /** Starts the wait for the next Chime over, with the Chime Interval as it is now. */
    restart: repeater.restart,
  };
}
