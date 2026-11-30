import { afterEach, describe, expect, test } from "bun:test";
import { createPatStore, type PatStore } from "../src/server/pat-store.ts";
import type { PushMessage } from "../src/server/push/sender.ts";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

let h: Harness;
let sse: Awaited<ReturnType<Harness["events"]>> | undefined;
let scratch: ReturnType<typeof createScratch> | undefined;
afterEach(async () => {
  sse?.close();
  sse = undefined;
  await h?.close();
  scratch?.cleanup();
  scratch = undefined;
});

const SUBSCRIPTION = { endpoint: "https://push.example/sub-1", keys: { p256dh: "BKey", auth: "secret" } };
const SIGNED_OUT = "Not signed in to Azure DevOps.";
const PAT_SETUP_COMMAND = "security add-generic-password -U -s claude-code-factory -a ado-pat -w";
const REJECTED = "Azure DevOps rejected the credentials (HTTP 401).";

/** ADO configured with project Web holding Work Item #1, the browser subscribed to push, and the app open on the SSE stream. */
async function setUp({ instanceName, pats }: { instanceName?: string; pats?: PatStore } = {}) {
  h = await createHarness({ instanceName, pats });
  h.ado.add({ id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" });
  await h.configure(["Web"]);
  expect((await h.post("/api/push/subscriptions", SUBSCRIPTION)).status).toBe(201);
  sse = await h.events();
}

const connections = async () => (await h.get("/api/tracker-connections")).body;
const ado = async () => (await connections()).find((c: any) => c.tracker === "ado");
const refresh = () => h.post("/api/backlog/refresh");
const checkAgain = () => h.post("/api/tracker-connections/ado/check");
const sinceStart = (iso: string, start: number) => Date.parse(iso) >= start && Date.parse(iso) <= Date.now();

describe("The Tracker Connection", () => {
  test("is listed only once ADO is configured, and checked as soon as it is", async () => {
    h = await createHarness();
    expect(await connections()).toEqual([]);
    await h.configure(["Web"]);
    expect((await connections()).map((c: any) => c.tracker)).toEqual(["ado"]);
    await pollUntil(1000, "ADO wasn't checked once configured", async () => ((await ado()).condition ? { value: true } : null));
    expect(h.ado.calls).toEqual([{ method: "checkConnection", args: ["contoso"] }]);
  });

  test("is checked as soon as the server starts, once ADO is configured", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "app.sqlite");
    h = await createHarness({ dbPath });
    await h.configure(["Web"]);
    await h.close();

    h = await createHarness({ dbPath });
    const checked = await pollUntil(1000, "ADO wasn't checked on start", async () => {
      const connection = await ado();
      return connection.condition ? { value: connection } : null;
    });
    expect(checked).toMatchObject({ condition: "connected", source: "az" });
    expect(h.ado.calls).toEqual([{ method: "checkConnection", args: ["contoso"] }]);
  });

  test("is Connected through az after a call ADO answers, with when it was checked", async () => {
    await setUp();
    const start = Date.now();
    expect((await refresh()).status).toBe(200);
    const connection = await ado();
    expect(connection).toMatchObject({ condition: "connected", source: "az", error: null, fixes: [] });
    expect(sinceStart(connection.checkedAt, start)).toBe(true);
  });

  test("is Connected through the Keychain PAT when that's what signed the call", async () => {
    await setUp();
    h.ado.source = "pat";
    await refresh();
    expect(await ado()).toMatchObject({ condition: "connected", source: "pat" });
  });

  test("is Signed out when there's neither an az session nor a PAT, with both fixes", async () => {
    await setUp();
    h.ado.failWith(SIGNED_OUT, "signed-out");
    expect((await refresh()).status).toBe(502);
    expect(await ado()).toMatchObject({ condition: "signed-out", source: null, error: SIGNED_OUT, fixes: ["az login", PAT_SETUP_COMMAND] });
  });

  test("on Linux without a Secret Service, is fixed by setting the PAT in the Instance's environment", async () => {
    await setUp({ pats: createPatStore({ run: async () => ({ exitCode: 1, stdout: "" }), platform: "linux", env: {}, has: () => false }) });
    h.ado.failWith(SIGNED_OUT, "signed-out");
    await refresh();
    expect((await ado()).fixes).toEqual(["az login", "export CCF_ADO_PAT=<your token>"]);
  });

  test("is Refused when ADO rejects the az sign-in, fixed by az login", async () => {
    await setUp();
    h.ado.failWith(REJECTED, "rejected");
    await refresh();
    expect(await ado()).toMatchObject({ condition: "refused", source: "az", error: REJECTED, fixes: ["az login"] });
  });

  test("offers an az login into the Instance's own Azure folder when it has one", async () => {
    process.env.AZURE_CONFIG_DIR = "/Users/me/.azure-personal";
    try {
      await setUp();
      h.ado.failWith(REJECTED, "rejected");
      await refresh();
      expect(await ado()).toMatchObject({ condition: "refused", source: "az", fixes: ["AZURE_CONFIG_DIR=/Users/me/.azure-personal az login"] });
    } finally {
      delete process.env.AZURE_CONFIG_DIR;
    }
  });

  test("is Refused when ADO rejects the PAT, fixed by storing a new one", async () => {
    await setUp();
    h.ado.source = "pat";
    h.ado.failWith(REJECTED, "rejected");
    await refresh();
    expect(await ado()).toMatchObject({ condition: "refused", source: "pat", fixes: [PAT_SETUP_COMMAND] });
  });

  test("is Refused when ADO can't be reached, with no command to fix it", async () => {
    await setUp();
    h.ado.failWith("Couldn't reach Azure DevOps: getaddrinfo ENOTFOUND", "unreachable");
    await refresh();
    expect(await ado()).toMatchObject({ condition: "refused", error: "Couldn't reach Azure DevOps: getaddrinfo ENOTFOUND", fixes: [] });
  });

  test("stays Connected when ADO answers but refuses the change itself", async () => {
    await setUp();
    h.ado.failWith("TF401320: Rule Error for field State.");
    await refresh();
    expect(await ado()).toMatchObject({ condition: "connected", error: null });
  });

  test("is updated by every call the board makes to ADO, not only refreshes", async () => {
    await setUp();
    await refresh();
    h.ado.failWith(SIGNED_OUT, "signed-out");
    expect((await h.get("/api/ado/repos?project=Web")).status).toBe(502);
    expect(await ado()).toMatchObject({ condition: "signed-out" });
  });

  test("is pushed through the events stream whenever it's updated", async () => {
    await setUp();
    await refresh();
    expect((await sse!.next("tracker-connection.changed")).data).toMatchObject({ tracker: "ado", condition: "connected", source: "az" });
    h.ado.failWith(REJECTED, "rejected");
    await refresh();
    expect((await sse!.next("tracker-connection.changed")).data).toMatchObject({ tracker: "ado", condition: "refused", error: REJECTED });
  });
});

describe("Check again", () => {
  test("tests ADO straight away and answers with the updated connection", async () => {
    await setUp();
    h.ado.failWith(SIGNED_OUT, "signed-out");
    const failed = await checkAgain();
    expect(failed.status).toBe(200);
    expect(failed.body).toMatchObject({ tracker: "ado", condition: "signed-out", error: SIGNED_OUT });
    expect(h.ado.calls.at(-1)).toEqual({ method: "checkConnection", args: ["contoso"] });

    h.ado.failWith(null);
    expect((await checkAgain()).body).toMatchObject({ condition: "connected", source: "az", error: null });
    expect(await ado()).toMatchObject({ condition: "connected" });
  });

  test("is refused until ADO is configured", async () => {
    h = await createHarness();
    expect((await checkAgain()).status).toBe(409);
  });
});

describe("Losing the Tracker Connection", () => {
  const lost = (title: string, body: string): PushMessage => ({
    title,
    options: { tag: "tracker-ado", body, requireInteraction: true, data: { url: "/" } },
  });

  test("raises one Sticky Notification naming ADO, however many failures follow", async () => {
    await setUp();
    await refresh();
    h.ado.failWith(SIGNED_OUT, "signed-out");
    await refresh();
    await checkAgain();
    h.ado.failWith(REJECTED, "rejected");
    await refresh();
    expect(h.push.take()).toEqual([lost("Azure DevOps", `Signed out: ${SIGNED_OUT}`)]);
  });

  test("names the Instance it came from", async () => {
    await setUp({ instanceName: "personal" });
    await refresh();
    h.ado.failWith(REJECTED, "rejected");
    await refresh();
    expect(h.push.take()).toEqual([lost("[personal] Azure DevOps", `Refused: ${REJECTED}`)]);
  });

  test("raises one when the first call since the server started finds it lost", async () => {
    await setUp();
    h.ado.failWith(SIGNED_OUT, "signed-out");
    await refresh();
    await checkAgain();
    expect(h.push.take()).toEqual([lost("Azure DevOps", `Signed out: ${SIGNED_OUT}`)]);
  });

  test("is cleared once Connected again, and can be raised again after that", async () => {
    await setUp();
    await refresh();
    h.ado.failWith(SIGNED_OUT, "signed-out");
    await refresh();
    h.ado.failWith(null);
    await checkAgain();
    expect((await sse!.next("notification.cleared")).data).toEqual({ tag: "tracker-ado" });
    expect(await sse!.take("notification.cleared")).toEqual([]);

    h.ado.failWith(SIGNED_OUT, "signed-out");
    await refresh();
    expect(h.push.take()).toHaveLength(2);
  });
});
