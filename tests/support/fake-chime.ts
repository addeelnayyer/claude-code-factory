import type { ChimePlayer } from "../../src/server/chime.ts";

/** Counts each Chime instead of playing it. `available` is false to stand for a machine that can't play sound. */
export class FakeChimePlayer implements ChimePlayer {
  plays = 0;

  constructor(readonly available = true) {}

  play() {
    if (!this.available) throw new Error("Played a Chime on a machine that can't play sound.");
    this.plays++;
  }
}
