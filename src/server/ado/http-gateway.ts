import { azLoginCommand, createCredentialProvider, type CredentialProvider } from "./credentials.ts";
import {
  isUnblockingState,
  TrackerError,
  type AllowedState,
  type Child,
  type ListedWorkItem,
  type CredentialSource,
  type Predecessor,
  type ProjectRef,
  type TrackerGateway,
  type TrackerRepo,
  type TrackerScope,
  type UnblockingStates,
  type WorkItemRef,
  type WorkItemTypeStates,
} from "../tracker.ts";

const API_VERSION = "7.1";
const WORK_ITEM_TYPES = ["User Story", "Feature", "Bug", "Task"];
// ADO's state categories for states that count as closed, whatever each process names them.
const CLOSED_CATEGORIES = ["Completed", "Removed"];
// A Predecessor in one of these categories no longer holds its Work Item up.
const DONE_CATEGORIES = ["Resolved", ...CLOSED_CATEGORIES];
const BATCH_SIZE = 200; // the workitemsbatch API's limit
const FIELDS = [
  "System.Id",
  "System.Title",
  "System.WorkItemType",
  "System.State",
  "System.Tags",
  "System.TeamProject",
  "System.IterationPath",
  "System.CreatedDate",
];

type Fields = {
  "System.Title": string;
  "System.WorkItemType": string;
  "System.State": string;
  "System.Tags"?: string;
  "System.TeamProject": string;
  "System.IterationPath": string;
  "System.CreatedDate": string;
};

// Agile and CMMI order backlogs by StackRank, Scrum by BacklogPriority.
const ORDER_FIELDS = ["Microsoft.VSTS.Common.StackRank", "Microsoft.VSTS.Common.BacklogPriority"] as const;
// What's read of a linked item (a Child or Predecessor) to show it and tell its State's category.
const LINKED_FIELDS = ["System.Title", "System.WorkItemType", "System.State", "System.TeamProject"];
const CHILD_LINK = "System.LinkTypes.Hierarchy-Forward";
// Dependency links read "Successor" forward and "Predecessor" in reverse.
const PREDECESSOR_LINK = "System.LinkTypes.Dependency-Reverse";

type LinkedFields = Pick<Fields, "System.Title" | "System.WorkItemType" | "System.State" | "System.TeamProject">;
type ChildFields = LinkedFields & Partial<Record<(typeof ORDER_FIELDS)[number], number>>;
type Relation = { rel: string; url: string };

type CallOptions = { body?: unknown; method?: string; contentType?: string; query?: Record<string, string>; host?: string };

type ProcessState = { name: string; category: string };


type TypeStates = Map<string, ProcessState[]>;

const enc = encodeURIComponent;

/** A link to the Work Item in ADO; without its project (when it isn't known), ADO finds the project itself. */
export const workItemUrl = (organization: string, project: string | null, id: number) =>
  `https://dev.azure.com/${enc(organization)}/${project === null ? "" : `${enc(project)}/`}_workitems/edit/${id}`;

/** The real ADO gateway, over the Azure DevOps REST API; `send` makes the HTTP requests (swapped only in tests). */
export function createHttpAdoGateway(
  credentials: CredentialProvider = createCredentialProvider(),
  send: (url: URL, init: RequestInit) => Promise<Response> = fetch,
): TrackerGateway {
  let lastSource: CredentialSource | null = null;

  /** Calls ADO with `body` sent as JSON (or `contentType`); the method defaults to GET without a body, POST with one,
   * `query` may set its own api-version, and `host` defaults to dev.azure.com. */
  async function call<T>(
    path: string,
    { body, method = body === undefined ? "GET" : "POST", contentType = "application/json", query = {}, host = "dev.azure.com" }: CallOptions = {},
  ): Promise<T> {
    const { authorization, source } = await credentials.get();
    lastSource = source;
    const url = new URL(`https://${host}/${path}`);
    for (const [key, value] of Object.entries({ "api-version": API_VERSION, ...query })) url.searchParams.set(key, value);
    const init: RequestInit = {
      method,
      headers: { authorization, accept: "application/json", ...(body !== undefined && { "content-type": contentType }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    };
    let res: Response;
    try {
      res = await send(url, init);
    } catch (e) {
      throw new TrackerError(`Couldn't reach Azure DevOps: ${(e as Error).message}`, "unreachable");
    }
    // ADO answers a bad credential with 401, or with a 203 sign-in page instead of JSON.
    if (res.status === 401 || res.status === 203) {
      credentials.invalidate();
      throw new TrackerError(`Azure DevOps rejected the credentials (HTTP ${res.status}). Run \`${azLoginCommand()}\` or update the Keychain PAT.`, "rejected");
    }
    const json = res.headers.get("content-type")?.includes("json") ? ((await res.json()) as T & { message?: string }) : null;
    if (res.status >= 500) throw new TrackerError(`Azure DevOps is unavailable (HTTP ${res.status}).`, "unreachable");
    if (res.status === 403) throw new TrackerError(json?.message ?? "Azure DevOps denied access (HTTP 403).", "rejected");
    if (!res.ok || !json) throw new TrackerError(json?.message ?? `Azure DevOps returned HTTP ${res.status}.`);
    return json;
  }


  // A project's process rarely changes, so its types' states are fetched once per app run.
  const typeStatesCache = new Map<string, Promise<TypeStates>>();

  /** Each Work Item type's states in one project, with their categories, by type name. */
  function typeStates(organization: string, project: string): Promise<TypeStates> {
    const key = `${organization}/${project}`;
    let types = typeStatesCache.get(key);
    if (!types) {
      types = call<{ value: { name: string; states: ProcessState[] }[] }>(
        `${enc(organization)}/${enc(project)}/_apis/wit/workitemtypes`,
      ).then(({ value }) => new Map(value.map(t => [t.name, t.states])));
      types.catch(() => typeStatesCache.delete(key)); // retry next time
      typeStatesCache.set(key, types);
    }
    return types;
  }

  const isClosed = (s: { category: string }) => CLOSED_CATEGORIES.includes(s.category);

  /** Names of the closed states of the board's Work Item types in one project. */
  async function closedStates(organization: string, project: string): Promise<string[]> {
    const types = await typeStates(organization, project);
    const closed = WORK_ITEM_TYPES.flatMap(t => types.get(t) ?? []).filter(isClosed);
    return [...new Set(closed.map(s => s.name))];
  }

  // The organization's fields rarely change, so they're fetched once per app run.
  const fieldsCache = new Map<string, Promise<Set<string>>>();

  /** Reference names of the organization's Work Item fields. */
  function orgFields(organization: string): Promise<Set<string>> {
    let fields = fieldsCache.get(organization);
    if (!fields) {
      fields = call<{ value: { referenceName: string }[] }>(`${enc(organization)}/_apis/wit/fields`).then(
        ({ value }) => new Set(value.map(f => f.referenceName)),
      );
      fields.catch(() => fieldsCache.delete(organization)); // retry next time
      fieldsCache.set(organization, fields);
    }
    return fields;
  }

  /** The given fields of the Work Items with these ids. Ones the user can't read are left out instead of failing the batch. */
  async function fetchBatch<F>(organization: string, ids: number[], fields: string[]): Promise<{ id: number; fields: F }[]> {
    const batches: number[][] = [];
    for (let i = 0; i < ids.length; i += BATCH_SIZE) batches.push(ids.slice(i, i + BATCH_SIZE));
    const results = await Promise.all(
      batches.map(ids =>
        call<{ value: ({ id: number; fields: F } | null)[] }>(`${enc(organization)}/_apis/wit/workitemsbatch`, {
          body: { ids, fields, errorPolicy: "Omit" },
        }),
      ),
    );
    return results.flatMap(r => r.value.filter(v => v !== null));
  }

  /**
   * Each linked item's State as its project's process defines it; undefined for a State the process doesn't list
   * (shouldn't happen), which then counts as open.
   */
  async function statesOf(organization: string, found: { fields: LinkedFields }[]): Promise<(ProcessState | undefined)[]> {
    const projects = [...new Set(found.map(v => v.fields["System.TeamProject"]))];
    const states = new Map(await Promise.all(projects.map(async p => [p, await typeStates(organization, p)] as const)));
    return found.map(({ fields: f }) =>
      states.get(f["System.TeamProject"])?.get(f["System.WorkItemType"])?.find(s => s.name === f["System.State"]),
    );
  }

  /**
   * The open ones among the items with these ids: those neither in a done category nor in one of the Unblocking States for
   * their type. One the user can't read counts as open, without a title, since nothing shows it's done.
   */
  async function openPredecessors(organization: string, ids: number[], unblockingStates: UnblockingStates): Promise<Predecessor[]> {
    if (!ids.length) return [];
    const found = await fetchBatch<LinkedFields>(organization, ids, LINKED_FIELDS);
    const states = await statesOf(organization, found);
    const read = new Set(found.map(v => v.id));
    return [
      ...found
        .filter((_, i) => !DONE_CATEGORIES.includes(states[i]?.category ?? ""))
        .filter(({ fields: f }) => !isUnblockingState(unblockingStates, f["System.WorkItemType"], f["System.State"]))
        .map(({ id, fields: f }) => ({ id, title: f["System.Title"], url: workItemUrl(organization, f["System.TeamProject"], id) })),
      ...ids.filter(id => !read.has(id)).map(id => ({ id, title: null, url: workItemUrl(organization, null, id) })),
    ];
  }

  return {
    async listMyActiveWorkItems({ scope: organization, projects }: TrackerScope, unblockingStates: UnblockingStates = {}): Promise<ListedWorkItem[]> {
      if (!projects.length) return [];
      // Each project can use a different process, so each gets its own set of closed states.
      const perProject = await Promise.all(
        projects.map(async p => {
          const closed = await closedStates(organization, p);
          const inProject = `[Source].[System.TeamProject] = ${wiqlString(p)}`;
          return `(${inProject}` + (closed.length ? ` AND [Source].[System.State] NOT IN (${wiqlList(closed)}))` : ")");
        }),
      );
      // A link query: MayContain returns every matching Work Item, linked or not, along with its Predecessor links, which
      // may lead to items in any project, with any assignee and of any type.
      const query =
        `SELECT [System.Id] FROM WorkItemLinks` +
        ` WHERE [Source].[System.AssignedTo] = @Me` +
        ` AND [Source].[System.WorkItemType] IN (${wiqlList(WORK_ITEM_TYPES)})` +
        ` AND (${perProject.join(" OR ")})` +
        ` AND [System.Links.LinkType] = ${wiqlString(PREDECESSOR_LINK)}` +
        ` ORDER BY [System.Id] MODE (MayContain)`;
      const { workItemRelations } = await call<{ workItemRelations: { source: { id: number } | null; target: { id: number } }[] }>(
        `${enc(organization)}/_apis/wit/wiql`,
        { body: { query } },
      );
      // A Work Item comes without a source; each of its links has it as the source and a Predecessor as the target.
      const ids = workItemRelations.filter(r => !r.source).map(r => r.target.id);
      const links = workItemRelations.filter(r => r.source);
      // Every Predecessor is fetched once, however many Work Items it holds up.
      const [found, open] = await Promise.all([
        fetchBatch<Fields>(organization, ids, FIELDS),
        openPredecessors(organization, [...new Set(links.map(r => r.target.id))], unblockingStates),
      ]);
      const openById = new Map(open.map(p => [p.id, p]));
      const openOf = new Map<number, Predecessor[]>();
      for (const { source, target } of links) {
        const predecessor = openById.get(target.id);
        if (predecessor) openOf.set(source!.id, [...(openOf.get(source!.id) ?? []), predecessor]);
      }
      return found.map(v => toWorkItem(organization, v.id, v.fields, (openOf.get(v.id) ?? []).sort((a, b) => a.id - b.id)));
    },

    async listRepos({ scope: organization, project }: ProjectRef): Promise<TrackerRepo[]> {
      const { value } = await call<{ value: (TrackerRepo & { isDisabled?: boolean })[] }>(
        `${enc(organization)}/${enc(project)}/_apis/git/repositories`,
      );
      return value
        .filter(r => !r.isDisabled)
        .map(({ id, name, remoteUrl, sshUrl }) => ({ id, name, remoteUrl, sshUrl }));
    },

    async listWorkItemStates({ scope: organization, project }: ProjectRef): Promise<WorkItemTypeStates[]> {
      const types = await typeStates(organization, project);
      return WORK_ITEM_TYPES.filter(t => types.has(t)).map(type => {
        const states = types.get(type)!;
        return { type, states: states.map(s => s.name), doneByProcess: states.filter(s => DONE_CATEGORIES.includes(s.category)).map(s => s.name) };
      });
    },

    async listChildren({ scope: organization, number: workItemId }: WorkItemRef): Promise<Child[]> {
      const { relations } = await call<{ relations?: Relation[] }>(`${enc(organization)}/_apis/wit/workitems/${workItemId}`, {
        query: { $expand: "relations" },
      });
      const ids = linkedIds(relations, CHILD_LINK);
      if (!ids.length) return [];
      // Asking for an order field the organization doesn't define would fail the whole batch.
      const known = await orgFields(organization);
      const found = await fetchBatch<ChildFields>(organization, ids, [...LINKED_FIELDS, ...ORDER_FIELDS.filter(f => known.has(f))]);
      const states = await statesOf(organization, found);
      return found.map(({ id, fields: f }, i) => {
        const project = f["System.TeamProject"];
        return {
          id,
          title: f["System.Title"],
          type: f["System.WorkItemType"],
          state: f["System.State"],
          closed: !!states[i] && isClosed(states[i]),
          url: workItemUrl(organization, project, id),
          order: ORDER_FIELDS.map(o => f[o]).find(v => typeof v === "number") ?? null,
        };
      });
    },

    async listStates({ scope: organization, project }: ProjectRef, type: string): Promise<AllowedState[]> {
      const types = await typeStates(organization, project);
      return (types.get(type) ?? []).map(s => ({ name: s.name, closed: isClosed(s) }));
    },

    async setState({ scope: organization, number: workItemId }: WorkItemRef, state: string): Promise<void> {
      await call(`${enc(organization)}/_apis/wit/workitems/${workItemId}`, {
        method: "PATCH",
        contentType: "application/json-patch+json",
        body: [field("System.State", state)],
      });
    },

    async addComment({ scope: organization, project, number: workItemId }: WorkItemRef, markdown: string): Promise<void> {
      // Comments are still a preview API, and only it takes Markdown.
      await call(`${enc(organization)}/${enc(project)}/_apis/wit/workItems/${workItemId}/comments`, {
        body: { text: markdown },
        query: { format: "markdown", "api-version": "7.1-preview.4" },
      });
    },

    async checkConnection(organization: string): Promise<void> {
      await call(`${enc(organization)}/_apis/projects`, { query: { $top: "1" } });
    },

    signedInWith: () => lastSource,
  };
}

/** The patch that sets the Work Item's field `name` to `value`. */
const field = (name: string, value: unknown) => ({ op: "add", path: `/fields/${name}`, value });

const wiqlString = (value: string) => `'${value.replaceAll("'", "''")}'`;
const wiqlList = (values: string[]) => values.map(wiqlString).join(", ");

/** The ids of the items `relations` link to by the link type `rel`. */
const linkedIds = (relations: Relation[] | undefined, rel: string) =>
  (relations ?? []).filter(r => r.rel === rel).map(r => Number(r.url.slice(r.url.lastIndexOf("/") + 1)));

function toWorkItem(organization: string, id: number, f: Fields, predecessors: Predecessor[]): ListedWorkItem {
  const project = f["System.TeamProject"];
  const path = f["System.IterationPath"];
  return {
    tracker: "ado",
    number: id,
    title: f["System.Title"],
    type: f["System.WorkItemType"],
    state: f["System.State"],
    tags: (f["System.Tags"] ?? "").split(";").map(t => t.trim()).filter(Boolean),
    project,
    // An item at the project's root iteration isn't in a sprint.
    sprint: path.includes("\\") ? path.slice(path.lastIndexOf("\\") + 1) : null,
    url: workItemUrl(organization, project, id),
    predecessors,
    createdAt: f["System.CreatedDate"],
  };
}
