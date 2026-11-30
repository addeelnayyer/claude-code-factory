// Shared board state: the Pipelines from the server, and what the user is dragging or has selected.
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api, onServerEvent, type PendingQuestion, type Pipeline, type WorkItem } from "./api.ts";

/** The Pipelines and the pending Questions, reloaded whenever the board or the Backlog changes on the server. */
export function usePipelines() {
  const [pipelines, setPipelines] = useState<Pipeline[] | null>(null);
  const [questions, setQuestions] = useState<PendingQuestion[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      api.board().then(
        b => {
          setPipelines(b.pipelines);
          setQuestions(b.questions);
          setError(null);
        },
        e => setError((e as Error).message),
      ),
    [],
  );
  useEffect(() => {
    void load();
    const offBoard = onServerEvent("board.changed", () => void load());
    const offBacklog = onServerEvent("backlog.refreshed", () => void load()); // refreshed titles and states
    return () => {
      offBoard();
      offBacklog();
    };
  }, [load]);
  return { pipelines, questions, error };
}

export type BoardInteraction = {
  /** The Work Item being dragged, if any. */
  dragging: WorkItem | null;
  setDragging: (item: WorkItem | null) => void;
  /** The Work Item open in the Detail panel. */
  selected: WorkItem | null;
  select: (item: WorkItem | null) => void;
};

export const BoardContext = createContext<BoardInteraction | null>(null);

/** The board's drag and selection state, or null outside the board (cards are then static). */
export const useBoardInteraction = () => useContext(BoardContext);
