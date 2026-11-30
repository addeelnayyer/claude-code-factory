// The real Chime Player: macOS's afplay playing one of the system sounds. Elsewhere there's no afplay, so no Chime.
import { existsSync } from "node:fs";
import type { ChimePlayer } from "./chime.ts";

const AFPLAY = "/usr/bin/afplay";
const SOUND = "/System/Library/Sounds/Bottle.aiff";

export function createAfplayChimePlayer(): ChimePlayer {
  return {
    available: existsSync(AFPLAY) && existsSync(SOUND),
    /** Plays without waiting for it to end; a sound that fails to play is only logged. */
    play() {
      try {
        const player = Bun.spawn([AFPLAY, SOUND], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
        player.exited.then(
          code => code !== 0 && console.error(`afplay couldn't play the Chime (exit ${code}).`),
          e => console.error("Couldn't play the Chime:", e),
        );
      } catch (e) {
        console.error("Couldn't play the Chime:", e);
      }
    },
  };
}
