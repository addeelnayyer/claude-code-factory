// The real Chime Player: a sound file played by the machine's own command-line player. On macOS that's afplay with a
// system sound; on Linux paplay (PulseAudio or PipeWire), else pw-play, with the freedesktop sound theme's. Without a
// player or the sound there's no Chime.
import { existsSync } from "node:fs";
import type { ChimePlayer } from "./chime.ts";

const SOUNDS: Partial<Record<NodeJS.Platform, { players: string[]; sound: string }>> = {
  darwin: { players: ["afplay"], sound: "/System/Library/Sounds/Bottle.aiff" },
  linux: { players: ["paplay", "pw-play"], sound: "/usr/share/sounds/freedesktop/stereo/complete.oga" },
};

/** Plays without waiting for it to end; a sound that fails to play is only logged. */
function spawnQuietly(cmd: string[]) {
  try {
    const player = Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    player.exited.then(
      code => code !== 0 && console.error(`${cmd[0]} couldn't play the Chime (exit ${code}).`),
      e => console.error("Couldn't play the Chime:", e),
    );
  } catch (e) {
    console.error("Couldn't play the Chime:", e);
  }
}

export function createSoundChimePlayer({
  platform = process.platform,
  which = (cmd: string) => Bun.which(cmd),
  exists = existsSync,
  spawn = spawnQuietly,
}: {
  platform?: NodeJS.Platform;
  which?: (cmd: string) => string | null;
  exists?: (path: string) => boolean;
  spawn?: (cmd: string[]) => void;
} = {}): ChimePlayer {
  const choice = SOUNDS[platform];
  const player = choice?.players.map(which).find(path => path !== null);
  const sound = choice && exists(choice.sound) ? choice.sound : undefined;
  return {
    available: Boolean(player && sound),
    play: () => player && sound && spawn([player, sound]),
  };
}
