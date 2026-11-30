import { EFFORTS } from "../../src/server/board.ts";
import { ModelListError, type ClaudeModel, type ModelSource } from "../../src/server/claude/models.ts";

/** What the fake offers unless a test says otherwise: a default, two aliases, and pinned models with fewer efforts. */
export const MODELS: ClaudeModel[] = [
  { value: null, displayName: "Default (recommended)", description: "Opus 5.5 · Best for everyday, complex tasks", efforts: [...EFFORTS] },
  { value: "opus", displayName: "Opus 5.5", description: "Best for everyday, complex tasks", efforts: [...EFFORTS] },
  { value: "sonnet", displayName: "Sonnet 5.5", description: "Efficient for routine tasks", efforts: [...EFFORTS] },
  { value: "claude-sonnet-4-6", displayName: "Sonnet 4.6", description: "Efficient for routine tasks", efforts: ["low", "medium", "high", "max"] },
  { value: "claude-haiku-4-5-20251001", displayName: "Haiku 4.5", description: "Fastest for quick answers", efforts: [] },
];

/** Scripted Model Source: lists `models`, or fails with `failure` when one is set. Counts how often it was asked. */
export class FakeModelSource implements ModelSource {
  models: ClaudeModel[] = MODELS;
  failure: string | null = null;
  calls = 0;

  async listModels() {
    this.calls++;
    if (this.failure) throw new ModelListError(this.failure);
    return this.models.map(m => ({ ...m, efforts: [...m.efforts] }));
  }
}
