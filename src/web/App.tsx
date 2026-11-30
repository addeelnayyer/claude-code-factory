import { useCallback, useEffect, useState } from "react";
import { api } from "./api.ts";
import { useArrivals } from "./arrivals-state.ts";
import { usePipelines } from "./board-state.ts";
import { ArrivalsDialog } from "./components/ArrivalsDialog.tsx";
import { InboxView, inboxCount } from "./components/InboxView.tsx";
import { Nav, VIEWS, type View } from "./components/Nav.tsx";
import { PipelineBoard } from "./components/PipelineBoard.tsx";
import { QuestionDialog } from "./components/QuestionDialog.tsx";
import { RepoBindingsView } from "./components/RepoBindingsView.tsx";
import { SettingsView } from "./components/SettingsView.tsx";

type Route = { view: View; workItemId?: number; pipelineId?: number; newRepoBinding?: { project: string; repo: string } };

/**
 * `#/<view>`; `#/work-item/<id>` (where a Sticky Notification leads): the board with that Work Item open;
 * `#/pipeline/<id>` (where the navigation's Pipelines lead): the board scrolled to that Pipeline; or
 * `#/repo-bindings/new/<project>/<repo>`: a new Repo Binding for that repo.
 */
function routeFromHash(): Route {
  const path = location.hash.replace(/^#\/?/, "");
  const workItem = /^work-item\/(\d+)$/.exec(path);
  if (workItem) return { view: "backlog", workItemId: Number(workItem[1]) };
  const pipeline = /^pipeline\/(\d+)$/.exec(path);
  if (pipeline) return { view: "backlog", pipelineId: Number(pipeline[1]) };
  const binding = /^repo-bindings\/new\/([^/]+)\/([^/]+)$/.exec(path);
  if (binding) return { view: "repo-bindings", newRepoBinding: { project: decodeURIComponent(binding[1]!), repo: decodeURIComponent(binding[2]!) } };
  return { view: VIEWS.find(view => view === path) ?? "inbox" };
}

export function App() {
  const [{ view, workItemId, pipelineId, newRepoBinding }, setRoute] = useState<Route>(routeFromHash);
  const { questions, ...board } = usePipelines();
  const arrivals = useArrivals();
  const instanceName = useInstanceName();
  /** Once the Work Item is open or the Pipeline jumped to, the address goes back to the board, so the same link works again later. */
  const opened = useCallback(() => {
    history.replaceState(null, "", "#/backlog");
    setRoute({ view: "backlog" });
  }, []);
  useEffect(() => {
    const onHash = () => setRoute(routeFromHash());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  return (
    <>
      <div className="flex h-full">
        <Nav instanceName={instanceName} view={view} inboxCount={inboxCount(board.pipelines ?? [])} pipelines={board.pipelines ?? []} />
        <main className="flex min-w-0 flex-1">
          {view === "inbox" && <InboxView {...board} />}
          {view === "backlog" && <PipelineBoard {...board} open={workItemId} jumpTo={pipelineId} onOpened={opened} arrivalCount={arrivals.count} onShowArrivals={arrivals.show} />}
          {view === "repo-bindings" && <RepoBindingsView key={JSON.stringify(newRepoBinding)} prefill={newRepoBinding} />}
          {view === "settings" && <SettingsView />}
        </main>
      </div>
      {arrivals.open && <ArrivalsDialog groups={arrivals.groups} total={arrivals.count} held={questions.length > 0} onClose={arrivals.close} />}
      <QuestionDialog questions={questions} />
    </>
  );
}

/** The Instance's name, if it has one, also shown in the window title. */
function useInstanceName(): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    api.instance().then(
      ({ name }) => {
        setName(name);
        if (name) document.title = `claude-code-factory (${name})`;
      },
      e => console.error("Instance:", e),
    );
  }, []);
  return name;
}
