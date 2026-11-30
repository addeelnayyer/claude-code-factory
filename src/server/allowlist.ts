// Allowlists: the tool patterns a Prompt Bucket's Runs may use without asking, in Claude Code's `--allowedTools` syntax.
import type { Database } from "bun:sqlite";
import { BUCKET_NOT_FOUND, type ReviewEntry, type ReviewStatus } from "./board.ts";
import { refuse, type ChangeResult } from "./result.ts";
import type { OwnerColumns } from "./run-owner.ts";

/** Which Allowlist: a Prompt Bucket's, by its ID. */
export type AllowlistId = number;


/** What the Allowlist's entries are stored against: its Bucket. */
const storedAgainst = (allowlist: AllowlistId) => ({ bucket: allowlist, shared: null });

/** Picks out the entries of the Allowlist that storedAgainst binds. */
const IN_ALLOWLIST = "bucket_id IS $bucket AND shared_allowlist IS $shared";

/** The Allowlist a Run uses: its Bucket's, or none once its Bucket is deleted. */
export const allowlistOf = (run: OwnerColumns & { bucketId: number | null }): AllowlistId | null => run.bucketId;

/** Every new Prompt Bucket starts with these read-only tools. */
export const BASELINE = ["Read", "Grep", "Glob", "Bash(git status:*)", "Bash(git diff:*)"];

/** Tools a Run always puts to the user, so no Allowlist ever allows them. */
export const ALWAYS_ASK = ["AskUserQuestion", "ExitPlanMode"];

/** Whether the pattern could allow a tool in ALWAYS_ASK. */
export const asksAlways = (pattern: string) => ALWAYS_ASK.some(tool => pattern === tool || pattern.startsWith(`${tool}(`));

/** Leaves out the patterns for tools a Run always puts to the user. */
export const withoutAlwaysAsk = (patterns: string[]) => patterns.filter(p => !asksAlways(p));

/** The exact pattern that allows this one tool call: the command for Bash, the domain for WebFetch, otherwise the tool. */
export function patternFor(toolName: string, input: Record<string, unknown>): string {
  if (toolName === "Bash" && typeof input.command === "string") return `Bash(${input.command})`;
  if (toolName === "WebFetch" && typeof input.url === "string" && URL.canParse(input.url)) {
    return `WebFetch(domain:${new URL(input.url).hostname})`;
  }
  return toolName;
}

/** Trims each pattern and drops repeats, keeping the order. */
export function parseAllowlist(input: unknown): { patterns: string[] } | { error: string } {
  const { patterns } = (input ?? {}) as Record<string, unknown>;
  if (!Array.isArray(patterns)) return { error: "Send the Allowlist as a list of tool patterns." };
  if (patterns.some(p => typeof p !== "string" || !p.trim())) return { error: "Each Allowlist entry needs a tool pattern." };
  return { patterns: tidy(patterns as string[]) };
}

/** Trims each pattern and drops blanks and repeats, keeping the order. */
export const tidy = (patterns: string[]) => [...new Set(patterns.map(p => p.trim()).filter(Boolean))];

/** What a review offers: the baseline, then what's already allowed, then what Claude proposed, each once. */
export function reviewEntries(allowlist: string[], proposal: string[]): ReviewEntry[] {
  const known = new Set([...BASELINE, ...allowlist]);
  return [...new Set([...known, ...proposal])].map(pattern => ({ pattern, proposed: !known.has(pattern) }));
}

/** Starts the Bucket's review over: awaiting a proposal, or none when its Prompt is gone or its Allowlist was reviewed. */
export function resetReview(db: Database, bucketId: number, review: Extract<ReviewStatus, "proposing"> | null) {
  db.query("UPDATE bucket SET review = ?, proposal = NULL, review_error = NULL WHERE id = ?").run(review, bucketId);
}

/** The Allowlist, in the order its entries were added. */
export const readAllowlist = (db: Database, allowlist: AllowlistId) =>
  (db.query(`SELECT pattern FROM allowlist_entry WHERE ${IN_ALLOWLIST} ORDER BY id`).all(storedAgainst(allowlist)) as { pattern: string }[]).map(
    e => e.pattern,
  );

/** Whether the Allowlist has exactly this pattern. */
export const allows = (db: Database, allowlist: AllowlistId, pattern: string) =>
  !!db.query(`SELECT 1 FROM allowlist_entry WHERE ${IN_ALLOWLIST} AND pattern = $pattern`).get({ ...storedAgainst(allowlist), pattern });

/** Why a Status Bucket has no Allowlist. */
export const noAllowlist = (name: string) => `${name} is a Status Bucket. It runs nothing, so it has no Allowlist.`;

/** Replaces a Prompt Bucket's Allowlist. */
export function saveAllowlist(db: Database, bucketId: number, patterns: string[]): ChangeResult {
  return db.transaction((): ChangeResult => {
    const bucket = db.query("SELECT name, state FROM bucket WHERE id = ?").get(bucketId) as { name: string; state: string | null } | null;
    if (!bucket) return refuse(404, BUCKET_NOT_FOUND);
    if (bucket.state !== null) return refuse(409, noAllowlist(bucket.name));
    replaceAllowlist(db, bucketId, patterns);
    return { ok: true };
  })();
}

/** Swaps the Allowlist's entries for these patterns, in this order. */
function replaceAllowlist(db: Database, allowlist: AllowlistId, patterns: string[]) {
  db.query(`DELETE FROM allowlist_entry WHERE ${IN_ALLOWLIST}`).run(storedAgainst(allowlist));
  for (const pattern of patterns) addToAllowlist(db, allowlist, pattern);
}

/** Adds one pattern to the end of the Allowlist, unless it's already there. */
export const addToAllowlist = (db: Database, allowlist: AllowlistId, pattern: string) =>
  db
    .query("INSERT INTO allowlist_entry (bucket_id, shared_allowlist, pattern) VALUES ($bucket, $shared, $pattern) ON CONFLICT DO NOTHING")
    .run({ ...storedAgainst(allowlist), pattern });

/** The tools the Allowlist's Runs may use without asking: its patterns, less the tools a Run always puts to the user. */
export const allowedTools = (db: Database, allowlist: AllowlistId) => withoutAlwaysAsk(readAllowlist(db, allowlist));
