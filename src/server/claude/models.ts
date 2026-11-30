// The Model Source asks the Instance's Claude Code which models it offers. Tests swap it for a scripted fake.
import type { Effort } from "../board.ts";

/** A model Claude Code offers, as a Prompt Bucket can pick it. */
export type ClaudeModel = {
  /** What `--model` gets, such as `opus` or `claude-opus-4-8`; null for Claude Code's own default. */
  value: string | null;
  /** Such as "Opus 5.5". */
  displayName: string;
  description: string;
  /** The efforts it supports, lowest first; none when it has no effort setting. */
  efforts: Effort[];
};

export interface ModelSource {
  /** The models this Instance's Claude Code offers, in its order. Throws ModelListError when it can't tell. */
  listModels(): Promise<ClaudeModel[]>;
}

/** Thrown when Claude Code can't list its models; the message is safe to show the user. */
export class ModelListError extends Error {}
