// Composition root: the real ADO and GitHub gateways, Claude Runner, Allowlist Proposer, Model Source, sign-in check, Push Sender and
// Chime Player, a SQLite file, and the built PWA, served on 127.0.0.1.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "hono/bun";
import { createCredentialProvider } from "./ado/credentials.ts";
import { createHttpAdoGateway } from "./ado/http-gateway.ts";
import { createSoundChimePlayer } from "./chime-player.ts";
import { createGitHubCredentialProvider } from "./github/credentials.ts";
import { createHttpGitHubGateway } from "./github/http-gateway.ts";
import { createApp } from "./app.ts";
import { createClaudeAllowlistProposer } from "./claude/claude-proposer.ts";
import { createCliModelSource } from "./claude/cli-models.ts";
import { createCliClaudeRunner } from "./claude/cli-runner.ts";
import { createCliSignInCheck } from "./claude/sign-in.ts";
import { runCommand } from "./credentials.ts";
import { openDatabase } from "./db.ts";
import { createPatStore } from "./pat-store.ts";
import { createWebPushSender } from "./push/web-push-sender.ts";
import { startServer } from "./server.ts";

// Native Windows has no SIGINT for Stop to send Claude, among other gaps (ADR 0016); there it runs inside WSL2.
if (process.platform === "win32") {
  console.error("claude-code-factory runs on macOS and Linux. On Windows, run it inside WSL2: see \"Windows (WSL2)\" in README.md.");
  process.exit(1);
}

const instanceName = process.env.CCF_INSTANCE_NAME || undefined;
const repoRoot = join(import.meta.dir, "../..");
const dataDir = process.env.CCF_DATA_DIR ?? join(repoRoot, "data");
mkdirSync(dataDir, { recursive: true });

const db = openDatabase(join(dataDir, "claude-code-factory.sqlite"));
const claude = createCliClaudeRunner();
// One PAT store, so the gateways look where the board's setup commands say to put the PAT.
const pats = createPatStore();
const app = createApp({
  db,
  trackers: {
    ado: createHttpAdoGateway(createCredentialProvider(runCommand, pats)),
    github: createHttpGitHubGateway(createGitHubCredentialProvider(runCommand, pats)),
  },
  claude,
  proposer: createClaudeAllowlistProposer(claude),
  models: createCliModelSource(),
  signIn: createCliSignInCheck(),
  push: createWebPushSender(db),
  chime: createSoundChimePlayer(),
  pats,
  instanceName,
});
const webRoot = join(repoRoot, "dist/web");
app.use("/*", serveStatic({ root: webRoot }));
app.get("*", serveStatic({ path: `${webRoot}/index.html` })); // client-side routes

const server = startServer(app, { port: Number(process.env.PORT ?? 4317) });
console.log(`claude-code-factory${instanceName ? ` (${instanceName})` : ""} listening on http://${server.hostname}:${server.port}`);
