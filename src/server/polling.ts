// Polling: the board checking its Trackers on its own every Poll Interval, without any request.

// The longest delay a timer takes; anything longer fires straight away, so it's capped (at about 24 days).
const MAX_DELAY_MS = 2 ** 31 - 1;

/**
 * Calls `tick` every `intervalMs()` until `stop` aborts. `restart` starts the wait over with the interval as it is now,
 * for when the user changes it. The timer never keeps the process alive on its own.
 */
export function createPoller({ intervalMs, tick, stop }: { intervalMs: () => number; tick: () => void; stop?: AbortSignal }) {
  let timer: ReturnType<typeof setInterval> | undefined;

  function restart() {
    clearInterval(timer);
    if (stop?.aborted) return;
    timer = setInterval(tick, Math.min(intervalMs(), MAX_DELAY_MS));
    timer.unref();
  }

  stop?.addEventListener("abort", () => clearInterval(timer), { once: true });
  restart();
  return { restart };
}
