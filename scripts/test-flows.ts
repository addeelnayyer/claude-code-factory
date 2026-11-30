// Runs the flow smoke tests (tests/flows/**/*.flow.ts): installs Playwright's Chromium if it's missing, builds the web
// app into dist/web, then runs the flow files with `bun test`. Run: bun run test:flows [file ...] [bun test options]
//
//   bun run test:flows                                   every flow test
//   bun run test:flows tests/flows/board.flow.ts         one file (any path naming a .flow.ts file)
//   bun run test:flows tests/flows/board.flow.ts -t Nav  bun test's own options pass through
//   FLOWS_NO_BUILD=1 bun run test:flows ...              reuse dist/web as it was last built
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { chromium } from "@playwright/test";

const repoRoot = join(import.meta.dir, "..");

function run(cmd: string[]) {
  const p = Bun.spawnSync(cmd, { cwd: repoRoot, stdio: ["inherit", "inherit", "inherit"] });
  if (!p.success) process.exit(p.exitCode ?? 1);
}

if (!existsSync(chromium.executablePath())) {
  console.log("Installing Playwright's Chromium (once per machine)…");
  run(["bun", "run", "flows:install"]);
}

if (!process.env.FLOWS_NO_BUILD) run(["bun", "run", "build"]);

// bun test only finds *.test.ts files by itself, which is how the unit suite leaves these out; a path starting with
// "./" makes it run a file whatever its name.
const args = process.argv.slice(2);
const files = args.filter(a => a.endsWith(".flow.ts")).map(a => `./${relative(repoRoot, resolve(a))}`);
const options = args.filter(a => !a.endsWith(".flow.ts"));
if (!files.length) {
  for (const file of new Bun.Glob("tests/flows/**/*.flow.ts").scanSync(repoRoot)) files.push(`./${file}`);
}

run(["bun", "test", "--timeout", "30000", ...options, ...files.sort()]);
