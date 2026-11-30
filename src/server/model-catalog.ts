import type { ClaudeModel, ModelSource } from "./claude/models.ts";

/** The models this Instance's Claude Code offers, or why they couldn't be listed (safe to show the user). */
export type ModelList = { ok: true; models: ClaudeModel[] } | { ok: false; error: string };

export type ModelCatalog = { list(): Promise<ModelList> };

/**
 * Asks Claude Code for its models once, straight away, and keeps the answer until the server restarts: they rarely
 * change, and a restart picks up a newly signed-in account. A list that failed is asked for again the next time it's
 * wanted; callers meanwhile share one ask.
 */
export function createModelCatalog(source: ModelSource): ModelCatalog {
  let failed = false;
  const load = (): Promise<ModelList> =>
    source.listModels().then(
      models => ({ ok: true, models }),
      (e: Error) => {
        failed = true;
        return { ok: false, error: `Couldn't load models from Claude Code: ${e.message}` };
      },
    );
  let latest = load();
  return {
    list() {
      if (failed) {
        failed = false;
        latest = load();
      }
      return latest;
    },
  };
}
