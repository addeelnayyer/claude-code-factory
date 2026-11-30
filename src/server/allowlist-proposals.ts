// Allowlist proposals: saving a Prompt asks the Allowlist Proposer for the tools its Runs will need, and the Bucket
// accepts no Work Items until the user has reviewed the proposal.
import type { Database } from "bun:sqlite";
import { noAllowlist, resetReview, saveAllowlist, tidy, withoutAlwaysAsk } from "./allowlist.ts";
import { BUCKET_NOT_FOUND, type ReviewStatus } from "./board.ts";
import { ProposalError, type AllowlistProposer } from "./claude/proposer.ts";
import type { EventBus } from "./events.ts";
import { refuse, type ChangeResult } from "./result.ts";

export const RESTARTED = "The app restarted before Claude proposed an Allowlist. Ask again, or review it by hand.";

type BucketRow = { name: string; prompt: string | null; state: string | null; review: ReviewStatus | null; cwd: string };

export function createProposals({ db, proposer, events }: { db: Database; proposer: AllowlistProposer; events: EventBus }) {
  // A proposal under way when the app stopped never comes back.
  db.query("UPDATE bucket SET review = 'failed', review_error = ? WHERE review = 'proposing'").run(RESTARTED);
  /** `bucketId:prompt` of each proposal under way, so saving the same Prompt again doesn't ask twice. */
  const underWay = new Set<string>();

  const findBucket = (id: number) =>
    db
      .query(
        `SELECT b.name, b.prompt, b.state, b.review, r.local_path AS cwd
         FROM bucket b JOIN pipeline p ON p.id = b.pipeline_id JOIN repo_binding r ON r.id = p.repo_binding_id WHERE b.id = ?`,
      )
      .get(id) as BucketRow | null;

  /** The Prompt Bucket with a Prompt, or why it isn't one. */
  function findPromptBucket(id: number): ChangeResult<{ bucket: BucketRow & { prompt: string } }> {
    const bucket = findBucket(id);
    if (!bucket) return refuse(404, BUCKET_NOT_FOUND);
    if (bucket.state !== null) return refuse(409, noAllowlist(bucket.name));
    if (bucket.prompt === null) return refuse(409, `${bucket.name} has no Prompt yet. Write one, then review its Allowlist.`);
    return { ok: true, bucket: bucket as BucketRow & { prompt: string } };
  }

  /** Records the outcome, unless the Prompt changed or the review was done meanwhile. */
  function settle(id: number, prompt: string, outcome: { proposal: string[] } | { error: string }) {
    const [review, proposal, error] = "error" in outcome ? ["failed", null, outcome.error] : ["proposed", JSON.stringify(outcome.proposal), null];
    const { changes } = db
      .query("UPDATE bucket SET review = ?, proposal = ?, review_error = ? WHERE id = ? AND prompt = ? AND review = 'proposing'")
      .run(review, proposal, error, id, prompt);
    if (changes) events.publish({ type: "board.changed", data: {} });
  }

  /** Asks for a proposal when the Bucket awaits one; the answer arrives later, announced as board.changed. */
  function propose(id: number) {
    const bucket = findBucket(id);
    if (bucket?.review !== "proposing" || bucket.prompt === null) return;
    const { prompt } = bucket;
    const key = `${id}:${prompt}`;
    if (underWay.has(key)) return;
    underWay.add(key);
    proposer
      .propose({ prompt, cwd: bucket.cwd })
      .then(
        proposal => settle(id, prompt, { proposal: withoutAlwaysAsk(tidy(proposal)) }),
        e => settle(id, prompt, { error: e instanceof ProposalError ? e.message : `Couldn't propose an Allowlist: ${(e as Error).message}` }),
      )
      .finally(() => underWay.delete(key));
  }

  return {
    propose,

    /** Asks Claude again, for instance after it couldn't propose. The Bucket waits for a new review. */
    proposeAgain(id: number): ChangeResult {
      const found = findPromptBucket(id);
      if (!found.ok) return found;
      resetReview(db, id, "proposing");
      propose(id);
      return { ok: true };
    },

    /** Saves the reviewed Allowlist, which enables the Bucket. A proposal still under way is then dropped. */
    review(id: number, patterns: string[]): ChangeResult {
      return db.transaction((): ChangeResult => {
        const found = findPromptBucket(id);
        if (!found.ok) return found;
        const saved = saveAllowlist(db, id, patterns);
        if (!saved.ok) return saved;
        resetReview(db, id, null);
        return { ok: true };
      })();
    },
  };
}
