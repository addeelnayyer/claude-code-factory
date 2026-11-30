import { describe, expect, test } from "bun:test";
import { createSoundChimePlayer } from "../src/server/chime-player.ts";

const FREEDESKTOP = "/usr/share/sounds/freedesktop/stereo/complete.oga";

/** A machine on `platform` with the given programs on its PATH and files on disk, recording what the Chime ran. */
function machine(platform: NodeJS.Platform, { programs = [] as string[], files = [] as string[] } = {}) {
  const ran: string[][] = [];
  const player = createSoundChimePlayer({
    platform,
    which: cmd => (programs.includes(cmd) ? `/usr/bin/${cmd}` : null),
    exists: path => files.includes(path) || programs.some(p => path === `/usr/bin/${p}`),
    spawn: cmd => void ran.push(cmd),
  });
  return { player, ran };
}

describe("The Chime's sound", () => {
  test("on macOS, is a system sound played by afplay", () => {
    const { player, ran } = machine("darwin", { programs: ["afplay"], files: ["/System/Library/Sounds/Bottle.aiff"] });
    expect(player.available).toBe(true);
    player.play();
    expect(ran).toEqual([["/usr/bin/afplay", "/System/Library/Sounds/Bottle.aiff"]]);
  });

  test("on Linux, is the freedesktop sound played by paplay", () => {
    const { player, ran } = machine("linux", { programs: ["paplay", "pw-play"], files: [FREEDESKTOP] });
    player.play();
    expect(ran).toEqual([["/usr/bin/paplay", FREEDESKTOP]]);
  });

  test("on Linux without paplay, is played by pw-play", () => {
    const { player, ran } = machine("linux", { programs: ["pw-play"], files: [FREEDESKTOP] });
    player.play();
    expect(ran).toEqual([["/usr/bin/pw-play", FREEDESKTOP]]);
  });

  test("is unavailable on Linux without a player or without the sound", () => {
    expect(machine("linux", { files: [FREEDESKTOP] }).player.available).toBe(false);
    expect(machine("linux", { programs: ["paplay"] }).player.available).toBe(false);
  });
});
