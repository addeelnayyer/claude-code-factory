import { describe, expect, test } from "bun:test";
import type { Credential, CredentialProvider } from "../src/server/ado/credentials.ts";
import { TrackerError } from "../src/server/tracker.ts";
import { createHttpAdoGateway } from "../src/server/ado/http-gateway.ts";

/** Credentials that always sign with `credential`, counting invalidations. */
function credentials(credential: Credential = { authorization: "Bearer tok", source: "az" }) {
  const provider = { invalidated: 0, get: async () => credential, invalidate: () => void provider.invalidated++ };
  return provider satisfies CredentialProvider;
}

/** A gateway whose requests ADO answers with `answer`. */
const gateway = (answer: () => Response | Promise<Response>, creds = credentials()) => createHttpAdoGateway(creds, async () => answer());


describe("The HTTP ADO Gateway classifies failures", () => {
  test("as rejected when ADO answers 401, forgetting the credential", async () => {
    const creds = credentials();
    const error = await gateway(() => new Response("", { status: 401 }), creds).checkConnection("contoso").catch(e => e);
    expect(error).toBeInstanceOf(TrackerError);
    expect(error!.kind).toBe("rejected");
    expect(creds.invalidated).toBe(1);
  });

  test("as rejected when ADO answers with a 203 sign-in page", async () => {
    const error = await gateway(() => new Response("<html>", { status: 203, headers: { "content-type": "text/html" } })).checkConnection("contoso").catch(e => e);
    expect(error!.kind).toBe("rejected");
  });

  test("as rejected when ADO denies access", async () => {
    const error = await gateway(() => Response.json({ message: "Access denied." }, { status: 403 })).checkConnection("contoso").catch(e => e);
    expect(error!.kind).toBe("rejected");
    expect(error!.message).toBe("Access denied.");
  });

  test("as unreachable when the request can't be sent", async () => {
    const error = await gateway(() => Promise.reject(new Error("getaddrinfo ENOTFOUND"))).checkConnection("contoso").catch(e => e);
    expect(error!.kind).toBe("unreachable");
    expect(error!.message).toBe("Couldn't reach Azure DevOps: getaddrinfo ENOTFOUND");
  });

  test("as unreachable when ADO answers with a server error", async () => {
    const error = await gateway(() => new Response("<html>", { status: 503, headers: { "content-type": "text/html" } })).checkConnection("contoso").catch(e => e);
    expect(error!.kind).toBe("unreachable");
    expect(error!.message).toBe("Azure DevOps is unavailable (HTTP 503).");
  });

  test("as nothing to do with the connection when ADO answers with any other error", async () => {
    const error = await gateway(() => Response.json({ message: "TF401320: Rule Error." }, { status: 400 })).checkConnection("contoso").catch(e => e);
    expect(error!.kind).toBeUndefined();
    expect(error!.message).toBe("TF401320: Rule Error.");
  });

  test("and reports which credential signed its calls", async () => {
    const ado = gateway(() => Response.json({ value: [] }), credentials({ authorization: "Basic x", source: "pat" }));
    expect(ado.signedInWith()).toBeNull();
    await ado.checkConnection("contoso");
    expect(ado.signedInWith()).toBe("pat");
  });
});

describe("The HTTP ADO Gateway lists Work Items", () => {
  test("with the fields the board caches, including when each was created", async () => {
    const requests: { path: string; body: any }[] = [];
    const ado = createHttpAdoGateway(credentials(), async (url, init) => {
      const path = decodeURIComponent(url.pathname);
      requests.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (path === "/contoso/Web/_apis/wit/workitemtypes") return Response.json({ value: [] });
      if (path === "/contoso/_apis/wit/wiql") return Response.json({ workItemRelations: [{ source: null, target: { id: 7 } }] });
      if (path === "/contoso/_apis/wit/workitemsbatch") {
        return Response.json({
          value: [
            {
              id: 7,
              fields: {
                "System.Title": "Login page",
                "System.WorkItemType": "User Story",
                "System.State": "Active",
                "System.Tags": "auth; ui",
                "System.TeamProject": "Web",
                "System.IterationPath": "Web\\Sprint 12",
                "System.CreatedDate": "2026-03-01T09:30:00.123Z",
              },
            },
          ],
        });
      }
      return Response.json({ message: `unexpected ${path}` }, { status: 404 });
    });

    expect(await ado.listMyActiveWorkItems({ tracker: "ado", scope: "contoso", projects: ["Web"] })).toEqual([
      {
        tracker: "ado", number: 7, title: "Login page", type: "User Story", state: "Active", tags: ["auth", "ui"], project: "Web",
        sprint: "Sprint 12", url: "https://dev.azure.com/contoso/Web/_workitems/edit/7", predecessors: [],
        createdAt: "2026-03-01T09:30:00.123Z",
      },
    ]);
    expect(requests.find(r => r.path.endsWith("/workitemsbatch"))!.body.fields).toContain("System.CreatedDate");
  });

  test("leaving out Predecessors in a done category or one of the Unblocking States for their type", async () => {
    const types = {
      value: [
        { name: "User Story", states: [{ name: "New", category: "Proposed" }] },
        { name: "Task", states: [{ name: "DEV - Completed", category: "InProgress" }, { name: "Closed", category: "Completed" }] },
        { name: "Bug", states: [{ name: "DEV - Completed", category: "InProgress" }, { name: "DEV - Resolved", category: "Resolved" }] },
      ],
    };
    const fields = (title: string, type: string, state: string) => ({
      "System.Title": title, "System.WorkItemType": type, "System.State": state, "System.TeamProject": "Web",
      "System.IterationPath": "Web", "System.CreatedDate": "2026-03-01T09:30:00Z",
    });
    const items: Record<number, object> = {
      7: fields("Checkout", "User Story", "New"),
      20: fields("Task done enough", "Task", "DEV - Completed"),
      21: fields("Bug, same name", "Bug", "DEV - Completed"),
      22: fields("Bug resolved", "Bug", "DEV - Resolved"),
      23: fields("Task closed", "Task", "Closed"),
    };
    const ado = createHttpAdoGateway(credentials(), async (url, init) => {
      const path = decodeURIComponent(url.pathname);
      if (path === "/contoso/Web/_apis/wit/workitemtypes") return Response.json(types);
      if (path === "/contoso/_apis/wit/wiql") {
        return Response.json({
          workItemRelations: [{ source: null, target: { id: 7 } }, ...[20, 21, 22, 23].map(id => ({ source: { id: 7 }, target: { id } }))],
        });
      }
      if (path === "/contoso/_apis/wit/workitemsbatch") {
        const { ids } = JSON.parse(String(init!.body)) as { ids: number[] };
        return Response.json({ value: ids.map(id => ({ id, fields: items[id] })) });
      }
      return Response.json({ message: `unexpected ${path}` }, { status: 404 });
    });

    const [item] = await ado.listMyActiveWorkItems({ tracker: "ado", scope: "contoso", projects: ["Web"] }, { Task: ["DEV - Completed"] });

    expect(item!.predecessors).toEqual([{ id: 21, title: "Bug, same name", url: "https://dev.azure.com/contoso/Web/_workitems/edit/21" }]);
    expect(await ado.listWorkItemStates({ tracker: "ado", scope: "contoso", project: "Web" })).toEqual([
      { type: "User Story", states: ["New"], doneByProcess: [] },
      { type: "Bug", states: ["DEV - Completed", "DEV - Resolved"], doneByProcess: ["DEV - Resolved"] },
      { type: "Task", states: ["DEV - Completed", "Closed"], doneByProcess: ["Closed"] },
    ]);
  });
});
