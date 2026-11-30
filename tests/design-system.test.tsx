// The design-system components (src/web/components/ds/), rendered to static markup: what the user reads and can do,
// never class names or colours.
import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActionWithReason } from "../src/web/components/ds/ActionWithReason.tsx";
import { ApprovalRequests } from "../src/web/components/ds/ApprovalRequests.tsx";
import { Button } from "../src/web/components/ds/Button.tsx";
import { CleanUpConfirmation } from "../src/web/components/ds/CleanUpConfirmation.tsx";
import { ListRow } from "../src/web/components/ds/ListRow.tsx";
import { SectionHeader } from "../src/web/components/ds/SectionHeader.tsx";
import { InstanceSquare, instanceHue } from "../src/web/components/ds/Instance.tsx";
import { Lamp, StatusPill } from "../src/web/components/ds/Status.tsx";
import { TypeMark } from "../src/web/components/ds/WorkItemType.tsx";
import { TooltipProvider } from "../src/web/components/ui/tooltip.tsx";

const render = (node: ReactElement) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);

describe("an action with a reason it's disabled", () => {
  test("shows the reason as text beside it, and is wrapped so its tooltip can still be focused", () => {
    const html = render(
      <ActionWithReason reason="A Run is still going in this Bucket.">
        <button disabled>Retry</button>
      </ActionWithReason>,
    );
    expect(html).toContain("A Run is still going in this Bucket.");
    expect(html).toMatch(/<span[^>]*tabindex="0"[^>]*><button disabled="">Retry<\/button><\/span>/);
  });

  test("an action that isn't disabled shows no reason text and isn't wrapped", () => {
    const html = render(
      <ActionWithReason reason={null} hint="Delete this Bucket">
        <button>Retry</button>
      </ActionWithReason>,
    );
    expect(html).not.toContain("Delete this Bucket");
    expect(html).toMatch(/^<button[^>]*>Retry<\/button>$/);
  });
});

describe("a button", () => {
  test("waiting on the server, says so and can't be pressed again, keeping its name", () => {
    const html = render(<Button pending>Retry</Button>);
    expect(html).toMatch(/^<button[^>]*disabled=""[^>]*>/);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Retry");
  });

  test("not pending, can be pressed and isn't busy", () => {
    const html = render(<Button>Retry</Button>);
    expect(html).not.toContain(" disabled=\"\"");
    expect(html).not.toContain(" aria-busy=");
    expect(html).toContain('type="button"');
  });
});

describe("a status", () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, "");

  test("a pill always says its status in words, so colour is never the only signal", () => {
    expect(text(render(<StatusPill status="run:queued" />))).toBe("waiting");
    expect(text(render(<StatusPill status="run:awaiting_approval" />))).toBe("awaiting approval");
    expect(text(render(<StatusPill status="bucket:disabled" />))).toBe("Disabled");
    expect(text(render(<StatusPill status="connection:signed-out" />))).toBe("Signed out");
  });

  test("a pill can say its status in the screen's own words", () => {
    expect(text(render(<StatusPill status="allowlist:waiting" label="Allowlist to review" />))).toBe("Allowlist to review");
  });

  test("a pill's lamp is hidden from assistive technology, since its word says the same", () => {
    expect(render(<StatusPill status="run:failed" />)).toMatch(/<span[^>]*aria-hidden="true"[^>]*><\/span>failed/);
  });

  test("a lamp on its own, with nothing beside it, is an image named by its status", () => {
    const html = render(<Lamp status="run:running" label />);
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="running"');
  });

  test("a lamp beside its word is decorative", () => {
    expect(render(<Lamp status="run:running" />)).toMatch(/^<span[^>]*aria-hidden="true"/);
  });
});

describe("a section header", () => {
  const heading = (html: string) => html.match(/<(h[1-6])[^>]*>(.*?)<\/\1>/)!;
  const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

  test("is a heading named by its title and count, as the Inbox's groups are found today", () => {
    const [, tag, inner] = heading(render(<SectionHeader status="run:failed" title="Failed" count={3} />));
    expect(tag).toBe("h2");
    expect(text(inner!)).toBe("Failed 3");
  });

  test("can be another heading level, and without a count names only its title", () => {
    const [, tag, inner] = heading(render(<SectionHeader level={3} title="Run History" />));
    expect(tag).toBe("h3");
    expect(text(inner!)).toBe("Run History");
  });

  test("shows its hint beside the heading, outside its name", () => {
    const html = render(<SectionHeader status="run:awaiting_answer" title="Needs you" count={1} hint="Approvals and Questions" />);
    expect(text(heading(html)[2]!)).toBe("Needs you 1");
    expect(text(html)).toContain("Approvals and Questions");
  });
});

describe("a list row", () => {
  test("the selected row is marked as the current one", () => {
    const html = render(
      <ListRow selected asChild>
        <button>Login page</button>
      </ListRow>,
    );
    expect(html).toMatch(/^<button[^>]*aria-current="true"[^>]*>Login page<\/button>$/);
  });

  test("a row that isn't selected isn't current", () => {
    expect(render(<ListRow>Login page</ListRow>)).not.toContain("aria-current");
  });
});

describe("approval requests", () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, "");
  const push = { id: 1, runId: 1, toolName: "Bash", input: { command: "git push" }, pattern: "Bash(git push)", decision: null, requestedAt: "" };
  const answers = { busy: null, error: null, onAnswer: () => {} };

  test("each is a group named by its pattern, saying what Claude wants to run, with Allow, Deny and what Allow adds", () => {
    const html = render(<ApprovalRequests approvals={[push]} allowlist="the Review Allowlist" {...answers} />);
    expect(html).toMatch(/role="group"[^>]*aria-label="Approval for Bash\(git push\)"/);
    expect(text(html)).toContain("Claude wants to use Bash");
    expect(text(html)).toContain("git push");
    expect(html).toMatch(/<button[^>]*>Allow<\/button>/);
    expect(html).toMatch(/<button[^>]*>Deny<\/button>/);
    expect(text(html)).toContain("+ Bash(git push)");
  });

  test("while one is being answered, none can be answered again", () => {
    const html = render(<ApprovalRequests approvals={[push, { ...push, id: 2 }]} {...answers} busy={1} />);
    expect(html.match(/<button[^>]*disabled=""[^>]*>(<span[^>]*><\/span>)?(Allow|Deny)<\/button>/g)).toHaveLength(4);
  });

  test("a failed answer shows under the requests", () => {
    expect(text(render(<ApprovalRequests approvals={[push]} {...answers} error="The Run has ended." />))).toContain("The Run has ended.");
  });

  test("with none, shows nothing", () => {
    expect(render(<ApprovalRequests approvals={[]} {...answers} />)).toBe("");
  });
});

describe("a Clean Up confirmation", () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const props = { number: 4, trackerName: "Azure DevOps", outOfScope: false, busy: false, error: null, onConfirm: () => {}, onCancel: () => {} };
  const nothing = { uncommittedFiles: [], unpushedCommits: [], branch: "feature/4", checkout: null };

  test("asks to Clean Up the Work Item, saying where it goes, and can't be confirmed until the losses are read", () => {
    const html = render(<CleanUpConfirmation {...props} losses={null} />);
    expect(html).toMatch(/<h3[^>]*>Clean Up #4\?<\/h3>/);
    expect(text(html)).toContain("it goes back to the Backlog.");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Clean Up<\/button>/);
    expect(html).toMatch(/<button[^>]*>Cancel<\/button>/);
  });

  test("with nothing to lose, Clean Up can be confirmed", () => {
    const html = render(<CleanUpConfirmation {...props} outOfScope losses={nothing} />);
    expect(text(html)).toContain("it leaves the board.");
    expect(html).not.toMatch(/disabled=""[^>]*>Clean Up</);
  });

  test("names the work that would be lost, and the confirm says it's deleted", () => {
    const losses = { ...nothing, uncommittedFiles: ["notes.txt"], unpushedCommits: [{ sha: "abc", subject: "Add the login form" }] };
    const html = text(render(<CleanUpConfirmation {...props} losses={losses} />));
    expect(html).toContain("This work exists nowhere else and will be lost:");
    expect(html).toContain("1 unpushed commit");
    expect(html).toContain("• Add the login form");
    expect(html).toContain("1 uncommitted file");
    expect(html).toContain("• notes.txt");
    expect(html).toContain("Delete it all and Clean Up");
  });
});

describe("a Work Item's type mark", () => {
  test("says its type in a short word", () => {
    expect(render(<TypeMark type="User Story" />).replace(/<[^>]+>/g, "")).toBe("Story");
  });
});

describe("Instance identity", () => {
  test("the same Instance name always gets the same hue, across restarts", () => {
    // Pinned from an FNV-1a hash worked out apart from the app: changing the hash would recolour every running Instance.
    expect(instanceHue("Contoso")).toBe(1);
    expect(instanceHue("work")).toBe(2);
    expect(instanceHue("home")).toBe(6);
  });

  test("names spread over the hues, so side-by-side Instances usually differ", () => {
    const hues = new Set(["work", "home", "Contoso", "Fabrikam", "client-a", "client-b", "oss", "staging"].map(instanceHue));
    expect(hues.size).toBeGreaterThanOrEqual(5);
    for (const hue of hues) expect([0, 1, 2, 3, 4, 5, 6, 7]).toContain(hue!);
  });

  test("an Instance with no name has no hue, so it stays neutral", () => {
    expect(instanceHue(null)).toBeNull();
    expect(instanceHue("")).toBeNull();
  });

  test("the initial square shows the name's initial, decorative beside the name", () => {
    const html = render(<InstanceSquare name="contoso" />);
    expect(html.replace(/<[^>]+>/g, "")).toBe("C");
    expect(html).toContain('aria-hidden="true"');
  });

  test("the initial square on its own, as in the rail, is an image named by the Instance", () => {
    const html = render(<InstanceSquare name="contoso" label />);
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Instance contoso"');
  });
});

describe("a connection's status", () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, "");

  test("says its condition in words, as the connection indicators do", () => {
    expect(text(render(<StatusPill status="connection:connected" />))).toBe("Connected");
    expect(text(render(<StatusPill status="connection:signed-out" />))).toBe("Signed out");
    expect(text(render(<StatusPill status="connection:refused" />))).toBe("Refused");
    expect(text(render(<StatusPill status="connection:unchecked" />))).toBe("Not checked");
  });
});

describe("the tokens' two layers", () => {
  const web = join(import.meta.dir, "../src/web");
  const tokens = readFileSync(join(web, "design/tokens.css"), "utf8");
  const primitives = [
    ...tokens.slice(tokens.indexOf("---------- Primitives"), tokens.indexOf("---------- Semantic roles")).matchAll(/^\s*(--[a-z0-9-]+):/gm),
  ].map(m => m[1]!);

  test("tokens.css has primitives, to tell apart from its roles", () => {
    expect(primitives).toContain("--space-3");
    expect(primitives).toContain("--corner-1");
    expect(primitives).toContain("--size-16");
    expect(primitives).not.toContain("--gap");
  });

  test("nothing outside tokens.css reads a primitive: components read semantic roles only", () => {
    // A read is `var(--x)`, Tailwind's `(--x)` or `(length:--x)`; a primitive's name in a comment or a string isn't one.
    const read = new RegExp(`[(:](${primitives.join("|")})(?![a-z0-9-])`, "g");
    const reads = [...new Glob("**/*.{ts,tsx,css,html}").scanSync(web)]
      .filter(file => file !== "design/tokens.css")
      .flatMap(file => [...readFileSync(join(web, file), "utf8").matchAll(read)].map(m => `${file}: ${m[1]}`));
    expect(reads).toEqual([]);
  });

  test("every custom property the web client reads is defined: a misspelt token falls back silently", () => {
    const files = [...new Glob("**/*.{ts,tsx,css,html}").scanSync(web)].map(file => [file, readFileSync(join(web, file), "utf8")] as const);
    const defined = new Set(files.flatMap(([, s]) => [...s.matchAll(/(--[A-Za-z][A-Za-z0-9-]*)"?\s*:/g)].map(m => m[1]!)));
    const undefinedReads = files.flatMap(([file, s]) =>
      [...s.matchAll(/[(:]\s*(--[A-Za-z][A-Za-z0-9-]*)/g)]
        .map(m => m[1]!)
        .filter(name => !defined.has(name) && !name.startsWith("--radix-"))
        .map(name => `${file}: ${name}`),
    );
    expect(undefinedReads).toEqual([]);
  });
});
