import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setNodeEnv } from "./helpers/node-env";

const VALID_PASSWORD = "Abcd1234Efgh5678Ijkl9012Mnop3456";
const TRUSTED_ORIGIN = "https://campaignos.example.org";

const handlerSpy = vi.fn(async () => {
  return new Response(JSON.stringify({ ok: true, reached: "mcp-handler" }), { status: 200 });
});

vi.mock("mcp-handler", () => ({
  createMcpHandler: vi.fn(() => handlerSpy),
}));

vi.mock("@/lib/mcp/bootstrap-tools", () => ({
  registerBootstrapTools: vi.fn(),
}));

vi.mock("@/lib/mcp/campaign-tools", () => ({
  registerCampaignTools: vi.fn(),
}));

vi.mock("next/server", () => {
  class NextResponse {
    private readonly _body: unknown;
    private readonly _status: number;
    private readonly _headers: Record<string, string>;
    constructor(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
      this._body = body;
      this._status = init?.status ?? 200;
      this._headers = init?.headers ?? {};
    }
    get status() {
      return this._status;
    }
    get headers() {
      return {
        get: (name: string) => {
          const lower = name.toLowerCase();
          const match = Object.entries(this._headers).find(([key]) => key.toLowerCase() === lower);
          return match?.[1] ?? null;
        },
      };
    }
    async json() {
      return this._body;
    }
    static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
      return new NextResponse(body, init);
    }
  }
  return { NextResponse };
});

type RouteModule = {
  GET: (request: unknown) => Promise<unknown>;
  POST: (request: unknown) => Promise<unknown>;
  DELETE: (request: unknown) => Promise<unknown>;
};

const ROUTE_PATHS = [
  { label: "/api/mcp", modulePath: "../../app/api/mcp/route" },
  { label: "/mcp", modulePath: "../../app/mcp/route" },
];

const METHODS = ["GET", "POST", "DELETE"] as const;

function requestWith(headers: Record<string, string>) {
  return {
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
    },
  };
}

async function loadRoute(modulePath: string): Promise<RouteModule> {
  vi.resetModules();
  const routeModule = (await import(modulePath)) as RouteModule;
  return routeModule;
}

describe("MCP transport boundaries on both route paths", () => {
  const originalPassword = process.env.CAMPAIGNOS_PASSWORD;
  const originalBaseUrl = process.env.CAMPAIGNOS_BASE_URL;
  const originalEnv = process.env.NODE_ENV;

  beforeEach(() => {
    handlerSpy.mockClear();
    setNodeEnv("development");
    process.env.CAMPAIGNOS_PASSWORD = VALID_PASSWORD;
    process.env.CAMPAIGNOS_BASE_URL = TRUSTED_ORIGIN;
  });

  afterEach(() => {
    if (originalPassword === undefined) {
      delete process.env.CAMPAIGNOS_PASSWORD;
    } else {
      process.env.CAMPAIGNOS_PASSWORD = originalPassword;
    }
    if (originalBaseUrl === undefined) {
      delete process.env.CAMPAIGNOS_BASE_URL;
    } else {
      process.env.CAMPAIGNOS_BASE_URL = originalBaseUrl;
    }
    setNodeEnv(originalEnv);
  });

  for (const route of ROUTE_PATHS) {
    for (const method of METHODS) {
      describe(`${method} ${route.label}`, () => {
        it("rejects a missing credential before the MCP handler runs", async () => {
          const loaded = await loadRoute(route.modulePath);
          const response = (await loaded[method](requestWith({}))) as {
            status: number;
            headers: { get(name: string): string | null };
            json(): Promise<{ error: { code: string; message: string } }>;
          };

          expect(response.status).toBe(401);
          expect(response.headers.get("WWW-Authenticate")).toBe('Bearer realm="CampaignOS"');
          expect(response.headers.get("Cache-Control")).toBe("no-store");
          const body = await response.json();
          expect(body.error.code).toBe("AUTH_REQUIRED");
          expect(body.error.message).not.toContain(VALID_PASSWORD);
          expect(handlerSpy).not.toHaveBeenCalled();
        });

        it("rejects an incorrect Bearer credential", async () => {
          const loaded = await loadRoute(route.modulePath);
          const response = (await loaded[method](
            requestWith({ authorization: "Bearer wrong-credential-wrong-credential-xx" }),
          )) as { status: number };

          expect(response.status).toBe(401);
          expect(handlerSpy).not.toHaveBeenCalled();
        });

        it("rejects a session cookie presented without a Bearer credential", async () => {
          const { createSessionToken } = await import("@/lib/auth/session");
          const sessionToken = createSessionToken() as string;
          const loaded = await loadRoute(route.modulePath);
          const response = (await loaded[method](
            requestWith({ cookie: `campaignos_session=${sessionToken}` }),
          )) as { status: number };

          expect(response.status).toBe(401);
          expect(handlerSpy).not.toHaveBeenCalled();
        });

        it("rejects a session cookie value supplied as the Bearer credential", async () => {
          const { createSessionToken } = await import("@/lib/auth/session");
          const sessionToken = createSessionToken() as string;
          const loaded = await loadRoute(route.modulePath);
          const response = (await loaded[method](
            requestWith({ authorization: `Bearer ${sessionToken}` }),
          )) as { status: number };

          expect(response.status).toBe(401);
          expect(handlerSpy).not.toHaveBeenCalled();
        });

        it("rejects an upload capability token as an MCP credential", async () => {
          const uploadCapability = "A".repeat(43);
          const loaded = await loadRoute(route.modulePath);
          const response = (await loaded[method](
            requestWith({ authorization: `Bearer ${uploadCapability}` }),
          )) as { status: number };

          expect(response.status).toBe(401);
          expect(handlerSpy).not.toHaveBeenCalled();
        });

        it("rejects a supplied cross-origin request even with a valid credential", async () => {
          const loaded = await loadRoute(route.modulePath);
          const response = (await loaded[method](
            requestWith({
              authorization: `Bearer ${VALID_PASSWORD}`,
              origin: "https://evil.example.net",
            }),
          )) as { status: number };

          expect(response.status).toBe(401);
          expect(handlerSpy).not.toHaveBeenCalled();
        });

        it("forwards a valid nonbrowser request to the MCP handler", async () => {
          const loaded = await loadRoute(route.modulePath);
          const request = requestWith({ authorization: `Bearer ${VALID_PASSWORD}` });
          const response = (await loaded[method](request)) as { status: number };

          expect(handlerSpy).toHaveBeenCalledTimes(1);
          expect(handlerSpy).toHaveBeenCalledWith(request);
          expect(response.status).toBe(200);
        });

        it("forwards a request whose supplied Origin matches the configured base", async () => {
          const loaded = await loadRoute(route.modulePath);
          await loaded[method](
            requestWith({
              authorization: `Bearer ${VALID_PASSWORD}`,
              origin: TRUSTED_ORIGIN,
            }),
          );

          expect(handlerSpy).toHaveBeenCalledTimes(1);
        });
      });
    }
  }

  it("fails closed when the credential is not configured", async () => {
    delete process.env.CAMPAIGNOS_PASSWORD;
    const loaded = await loadRoute(ROUTE_PATHS[0]!.modulePath);
    const response = (await loaded.POST(
      requestWith({ authorization: `Bearer ${VALID_PASSWORD}` }),
    )) as { status: number };

    expect(response.status).toBe(401);
    expect(handlerSpy).not.toHaveBeenCalled();
  });

  it("fails closed when the configured origin is invalid", async () => {
    setNodeEnv("production");
    process.env.CAMPAIGNOS_BASE_URL = "http://insecure.example.org";
    const loaded = await loadRoute(ROUTE_PATHS[1]!.modulePath);
    const response = (await loaded.GET(
      requestWith({ authorization: `Bearer ${VALID_PASSWORD}` }),
    )) as { status: number };

    expect(response.status).toBe(401);
    expect(handlerSpy).not.toHaveBeenCalled();
  });
});
