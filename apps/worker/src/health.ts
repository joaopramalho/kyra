import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";

import { isPilotMode, PILOT_WORKER_HEALTH_PATHS } from "@lobbystack/shared";

export type WorkerHealthState = {
  ready: boolean;
  redis: boolean;
  database: boolean;
  storage: boolean;
  activeJobs: number;
};

export type ExtraRouteHandler = (request: IncomingMessage, response: ServerResponse) => Promise<boolean>;

export function startHealthServer(port: number, state: WorkerHealthState, extraRoutes?: ExtraRouteHandler): Server {
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const path = URL.parse(request.url ?? "/", "http://localhost")?.pathname;
    if (path === undefined) {
      response.writeHead(400);
      response.end();
      return;
    }
    if (isPilotMode(process.env)) {
      // This is the only non-health route exposed in pilot mode. The handler
      // supplied by index.ts is the verified attach wrapper, which checks the
      // internal token, bounded body, tenant/session/call association, and then
      // invokes the existing live-call controller. Never fall through to any
      // other worker controller from the pilot boundary.
      if (path === "/internal/live/attach" && request.method === "POST") {
        if (extraRoutes && await extraRoutes(request, response)) return;
        response.writeHead(404, { "cache-control": "no-store" });
        response.end();
        return;
      }
      // Gate before invoking any legacy controller, including authenticated calls.
      if (!PILOT_WORKER_HEALTH_PATHS.has(path)) {
        response.writeHead(404, { "cache-control": "no-store" });
        response.end();
        return;
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.writeHead(405, { allow: "GET, HEAD", "cache-control": "no-store" });
        response.end();
        return;
      }
    } else if (extraRoutes && await extraRoutes(request, response)) return;
    if (path === "/health/live" || path === "/healthz") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    if (path === "/health/ready" || path === "/readyz") {
      const ok = state.ready && state.redis && state.database && state.storage;
      response.writeHead(ok ? 200 : 503, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok, ...state }));
      return;
    }
    response.writeHead(404);
    response.end();
  };
  // An unhandled rejection would stop the process and every call on it.
  const server = createServer((request, response) => void handle(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }));
  // "::" accepts IPv4 too; Railway private networking reaches the worker over IPv6.
  // A machine without IPv6 can't open it.
  const hasIpv6 = Object.values(networkInterfaces()).flat().some((address) => address?.family === "IPv6");
  server.listen(port, hasIpv6 ? "::" : "0.0.0.0");
  return server;
}
