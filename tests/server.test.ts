import { afterEach, expect, test } from "bun:test";
import { networkInterfaces } from "node:os";
import { createApp } from "../src/server/app.ts";
import { openDatabase } from "../src/server/db.ts";
import { createPatStore } from "../src/server/pat-store.ts";
import { startServer } from "../src/server/server.ts";
import { FakeAdoGateway } from "./support/fake-ado.ts";
import { FakeChimePlayer } from "./support/fake-chime.ts";
import { FakeGitHubGateway } from "./support/fake-github.ts";
import { FakeClaudeRunner } from "./support/fake-claude.ts";
import { FakeModelSource } from "./support/fake-models.ts";
import { FakeAllowlistProposer } from "./support/fake-proposer.ts";
import { FakePushSender } from "./support/fake-push.ts";
import { FakeSignInCheck } from "./support/fake-sign-in.ts";

let stop: (() => void) | undefined;
afterEach(() => stop?.());

test("the server listens on 127.0.0.1 only", async () => {
  const app = createApp({
    db: openDatabase(":memory:"),
    trackers: { ado: new FakeAdoGateway(), github: new FakeGitHubGateway() },
    claude: new FakeClaudeRunner(),
    proposer: new FakeAllowlistProposer(),
    models: new FakeModelSource(),
    signIn: new FakeSignInCheck(),
    push: new FakePushSender(),
    chime: new FakeChimePlayer(),
    pats: createPatStore({ run: async () => ({ exitCode: 1, stdout: "" }), platform: "darwin" }),
  });
  const server = startServer(app, { port: 0 });
  stop = () => server.stop(true);

  expect(server.hostname).toBe("127.0.0.1");
  expect((await fetch(`http://127.0.0.1:${server.port}/api/settings`)).status).toBe(200);

  const lanAddress = Object.values(networkInterfaces()).flat().find(a => a && a.family === "IPv4" && !a.internal)?.address;
  if (lanAddress) {
    await expect(fetch(`http://${lanAddress}:${server.port}/api/settings`)).rejects.toThrow();
  }
});
