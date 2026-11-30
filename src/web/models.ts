import { useEffect, useState } from "react";
import { EFFORTS, type Effort } from "../server/board.ts";
import { api, type ClaudeModel } from "./api.ts";

// One ask per page load, shared by every Bucket; a failed ask is forgotten, so Retry (or the next editor) asks again.
let asked: Promise<ClaudeModel[]> | null = null;

function ask() {
  asked ??= api.models().then(
    ({ models }) => models,
    e => {
      asked = null;
      throw e;
    },
  );
  return asked;
}

/** The models this Instance's Claude Code offers, null until they've loaded; `retry` asks again after an error. */
export function useModels() {
  const [models, setModels] = useState<ClaudeModel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    ask().then(
      m => live && (setModels(m), setError(null)),
      e => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  return {
    models,
    error,
    retry: () => {
      setError(null);
      setAttempt(a => a + 1);
    },
  };
}

/** The model as offered, if it is; undefined while the models are loading or when it isn't offered. */
export const offeredModel = (models: ClaudeModel[] | null, model: string | null) => models?.find(m => m.value === model);

/** The efforts a Bucket with the model can pick: the model's own, or every one when it isn't offered (or isn't known yet). */
export const effortsFor = (models: ClaudeModel[] | null, model: string | null): readonly Effort[] =>
  offeredModel(models, model)?.efforts ?? EFFORTS;
