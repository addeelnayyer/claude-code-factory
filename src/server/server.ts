import type { Hono } from "hono";

/** The only host the app ever listens on: nobody else on the network can reach it (it has no auth). */
export const HOSTNAME = "127.0.0.1";

export function startServer(app: Hono, { port }: { port: number }) {
  // Longer than the SSE keep-alive interval, so idle event streams aren't cut off.
  return Bun.serve({ hostname: HOSTNAME, port, fetch: app.fetch, idleTimeout: 60 });
}
