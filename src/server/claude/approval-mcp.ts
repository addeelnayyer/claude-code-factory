// The local MCP server that serves Claude's permission prompt tool (`--permission-prompt-tool`). It speaks just enough of
// MCP's Streamable HTTP transport for one tool. A tool call is answered as a server-sent event stream, so Claude's client
// gets headers and keep-alives straight away however long the user takes; everything else is answered with plain JSON.
import { HOSTNAME } from "../server.ts";
import type { PermissionDecision, PermissionRequest } from "./runner.ts";

export const SERVER_NAME = "claude-code-factory";
const TOOL = "approve";
/** How Claude names the tool. */
export const PERMISSION_TOOL = `mcp__${SERVER_NAME}__${TOOL}`;

type Ask = (request: PermissionRequest) => Promise<PermissionDecision>;
type Message = { jsonrpc: "2.0"; id?: string | number; method?: string; params?: Record<string, unknown> };

const TOOL_SPEC = {
  name: TOOL,
  description: "Asks the user whether Claude may make a tool call that isn't on the Allowlist.",
  inputSchema: {
    type: "object",
    properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
    required: ["tool_name", "input"],
  },
};

/** Starts the server on first use, on a free port on 127.0.0.1. Each Run gets its own URL, which reaches its `ask`. */
export function createApprovalServer() {
  const asks = new Map<string, Ask>();
  let server: ReturnType<typeof Bun.serve> | null = null;

  async function handle(req: Request): Promise<Response> {
    const ask = asks.get(new URL(req.url).pathname.slice(1));
    if (!ask) return new Response(null, { status: 404 });
    if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } }); // no server-sent stream
    const message = (await req.json().catch(() => null)) as Message | null;
    if (!message?.method) return reply(null, { error: { code: -32700, message: "Expected one JSON-RPC message." } });
    if (message.id === undefined) return new Response(null, { status: 202 }); // a notification
    if (message.method === "tools/call" && req.headers.get("accept")?.includes("text/event-stream")) return stream(message.id, answer(ask, message));
    return reply(message.id, await answer(ask, message));
  }

  return {
    /** Serves `ask` until `close()`; `url` is the MCP endpoint to give Claude. */
    open(ask: Ask): { url: string; close: () => void } {
      server ??= Bun.serve({ hostname: HOSTNAME, port: 0, idleTimeout: 0, fetch: handle }); // the user may take a while to answer
      server.unref();
      const token = crypto.randomUUID();
      asks.set(token, ask);
      return { url: `http://${HOSTNAME}:${server.port}/${token}`, close: () => asks.delete(token) };
    },
  };
}

async function answer(ask: Ask, { method, params = {} }: Message): Promise<{ result: unknown } | { error: { code: number; message: string } }> {
  switch (method) {
    case "initialize":
      return {
        result: {
          protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: "1.0.0" },
        },
      };
    case "ping":
      return { result: {} };
    case "tools/list":
      return { result: { tools: [TOOL_SPEC] } };
    case "tools/call": {
      const { name, arguments: args = {} } = params as { name?: string; arguments?: { tool_name?: unknown; input?: unknown } };
      if (name !== TOOL || typeof args.tool_name !== "string") return { error: { code: -32602, message: `Unknown tool call ${name}.` } };
      const input = (args.input ?? {}) as Record<string, unknown>;
      const decision = await ask({ toolName: args.tool_name, input });
      // Claude expects the input back with an allow, so it runs the call as asked unless the orchestrator supplied its own.
      const text = JSON.stringify(decision.behavior === "allow" ? { ...decision, updatedInput: decision.updatedInput ?? input } : decision);
      return { result: { content: [{ type: "text", text }] } };
    }
    default:
      return { error: { code: -32601, message: `${method} isn't supported.` } };
  }
}

const reply = (id: Message["id"] | null, body: object) => Response.json({ jsonrpc: "2.0", id, ...body });

/** Answers with an event stream: a comment at once and every 15 seconds, then the one JSON-RPC response. */
function stream(id: NonNullable<Message["id"]>, body: Promise<object>) {
  const encoder = new TextEncoder();
  let ping: ReturnType<typeof setInterval>;
  let closed = false;
  return new Response(
    new ReadableStream({
      async start(controller) {
        const send = (text: string) => {
          if (!closed) controller.enqueue(encoder.encode(text));
        };
        send(": waiting for the user\n\n");
        ping = setInterval(() => send(": ping\n\n"), 15_000);
        try {
          send(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, ...(await body) })}\n\n`);
          controller.close();
        } finally {
          clearInterval(ping);
        }
      },
      cancel() {
        closed = true; // Claude went away
        clearInterval(ping);
      },
    }),
    { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
  );
}
