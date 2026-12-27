import { beforeEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/boundaries", () => ({
  requireAdminAction: vi.fn(async () => undefined),
}));

const serviceMocks = vi.hoisted(() => ({
  createWebsite: vi.fn(),
  updateWebsite: vi.fn(),
  createContact: vi.fn(),
  updateContact: vi.fn(),
  createContentItem: vi.fn(),
  updateContentItem: vi.fn(),
  getContactById: vi.fn(),
}));

vi.mock("@/lib/campaign", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ...serviceMocks };
});

import { registerCampaignTools } from "@/lib/mcp/campaign-tools";
import {
  createContentItemAction,
  createContactAction,
  createWebsiteAction,
  updateContactAction,
  updateWebsiteAction,
} from "@/app/admin/actions";

/**
 * Adapter parity: the Admin Server Actions and the MCP tools must call the same
 * shared services with the same validated arguments and a channel-specific
 * mutation source. No domain rules are duplicated in either adapter.
 */

type RegisteredTool = {
  inputSchema?: { parse?: (value: unknown) => unknown };
  executor: (args: unknown, ctx?: unknown) => Promise<unknown>;
};

function tools(): Record<string, RegisteredTool> {
  const server = new McpServer({ name: "parity-test", version: "1.0.0" });
  registerCampaignTools(server);
  return (server as unknown as { _registeredTools: Record<string, RegisteredTool> })
    ._registeredTools;
}

function parseArgs(tool: RegisteredTool, raw: Record<string, unknown>): Record<string, unknown> {
  if (!tool.inputSchema?.parse) {
    throw new Error("Registered tool has no parsable input schema");
  }
  return tool.inputSchema.parse(raw) as Record<string, unknown>;
}

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    data.set(key, value);
  }
  return data;
}

const websiteDto = {
  id: "web-1",
  name: "Rejectionism HQ",
  domain: "rejectionism.example.org",
  purpose: "Primary site",
  status: "PLANNED",
  repositoryUrl: null,
  deploymentUrl: null,
  notes: null,
  version: 1,
  createdAt: "2026-12-27T00:00:00.000Z",
  updatedAt: "2026-12-27T00:00:00.000Z",
};

const contactSummary = {
  id: "contact-1",
  name: "A. Kommissar",
  organization: "Ministry",
  role: "Liaison",
  status: "PROSPECT",
  version: 1,
  createdAt: "2026-12-27T00:00:00.000Z",
  updatedAt: "2026-12-27T00:00:00.000Z",
};

beforeEach(() => {
  for (const mock of Object.values(serviceMocks)) {
    mock.mockReset();
    mock.mockResolvedValue({ ok: true, data: websiteDto });
  }
});

describe("Website adapter parity", () => {
  it("MCP create forwards the parsed input with source mcp", async () => {
    const registered = tools().campaign_create_website!;
    const args = parseArgs(registered, {
      name: "Rejectionism HQ",
      domain: "rejectionism.example.org",
      purpose: "Primary site",
    });

    // Schema defaults are applied before the adapter sees the arguments.
    expect(args).toMatchObject({ status: "UNKNOWN" });

    const result = (await registered.executor(args)) as {
      isError?: boolean;
      structuredContent?: typeof websiteDto;
    };

    expect(serviceMocks.createWebsite).toHaveBeenCalledTimes(1);
    expect(serviceMocks.createWebsite).toHaveBeenCalledWith(args, "mcp");
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual(websiteDto);
  });

  it("MCP update forwards id, expectedVersion, and changes with source mcp", async () => {
    const registered = tools().campaign_update_website!;
    const args = parseArgs(registered, {
      id: "web-1",
      expectedVersion: 3,
      changes: { status: "LIVE", notes: null },
    });

    await registered.executor(args);

    expect(serviceMocks.updateWebsite).toHaveBeenCalledWith(args, "mcp");
    expect(serviceMocks.updateWebsite.mock.calls[0]![0]).toEqual({
      id: "web-1",
      expectedVersion: 3,
      changes: { status: "LIVE", notes: null },
    });
  });

  it("Admin create forwards the same validated shape with source admin", async () => {
    await createWebsiteAction(
      null,
      formData({
        name: "Rejectionism HQ",
        domain: "rejectionism.example.org",
        purpose: "Primary site",
      }),
    );

    expect(serviceMocks.createWebsite).toHaveBeenCalledTimes(1);
    const [payload, source] = serviceMocks.createWebsite.mock.calls[0]!;
    expect(source).toBe("admin");
    expect(payload).toMatchObject({
      name: "Rejectionism HQ",
      domain: "rejectionism.example.org",
      purpose: "Primary site",
    });
  });

  it("Admin update forwards id, expectedVersion, and changes with source admin", async () => {
    await updateWebsiteAction(
      null,
      formData({
        id: "web-1",
        expectedVersion: "3",
        name: "Rejectionism HQ",
        purpose: "Primary site",
        status: "LIVE",
        repositoryUrl: "",
        deploymentUrl: "",
        notes: "",
      }),
    );

    const [payload, source] = serviceMocks.updateWebsite.mock.calls[0]!;
    expect(source).toBe("admin");
    expect(payload).toMatchObject({ id: "web-1", expectedVersion: 3 });
    expect(payload.changes).toMatchObject({ status: "LIVE" });
  });
});

describe("Contact adapter parity", () => {
  it("MCP create returns the summary projection forwarded from the service", async () => {
    serviceMocks.createContact.mockResolvedValue({ ok: true, data: contactSummary });
    const registered = tools().campaign_create_contact!;
    const args = parseArgs(registered, {
      name: "A. Kommissar",
      email: "kommissar@example.org",
      notes: "Private channel",
    });

    const result = (await registered.executor(args)) as {
      structuredContent?: Record<string, unknown>;
    };

    expect(serviceMocks.createContact).toHaveBeenCalledWith(args, "mcp");
    expect(result.structuredContent).not.toHaveProperty("email");
    expect(result.structuredContent).not.toHaveProperty("notes");
  });

  it("MCP get defaults includePrivateFields to false", async () => {
    serviceMocks.getContactById.mockResolvedValue({ ok: true, data: contactSummary });
    const registered = tools().campaign_get_contact!;
    const args = parseArgs(registered, { id: "contact-1" });

    expect(args.includePrivateFields).toBe(false);
    await registered.executor(args);

    expect(serviceMocks.getContactById).toHaveBeenCalledWith("contact-1", false);
  });

  it("MCP get passes an explicit private-field request", async () => {
    serviceMocks.getContactById.mockResolvedValue({
      ok: true,
      data: { ...contactSummary, email: "kommissar@example.org", notes: "Private" },
    });
    const registered = tools().campaign_get_contact!;
    const args = parseArgs(registered, { id: "contact-1", includePrivateFields: true });

    await registered.executor(args);

    expect(serviceMocks.getContactById).toHaveBeenCalledWith("contact-1", true);
  });

  it("Admin create and update use the same service with source admin", async () => {
    serviceMocks.createContact.mockResolvedValue({ ok: true, data: contactSummary });
    serviceMocks.updateContact.mockResolvedValue({ ok: true, data: contactSummary });

    await createContactAction(
      null,
      formData({ name: "A. Kommissar", email: "kommissar@example.org", notes: "Private" }),
    );
    await updateContactAction(
      null,
      formData({
        id: "contact-1",
        expectedVersion: "1",
        name: "A. Kommissar",
        organization: "",
        role: "",
        email: "",
        status: "PROSPECT",
        notes: "",
      }),
    );

    expect(serviceMocks.createContact.mock.calls[0]![1]).toBe("admin");
    expect(serviceMocks.createContact.mock.calls[0]![0]).toMatchObject({
      name: "A. Kommissar",
      email: "kommissar@example.org",
    });
    expect(serviceMocks.updateContact.mock.calls[0]![1]).toBe("admin");
    expect(serviceMocks.updateContact.mock.calls[0]![0]).toMatchObject({
      id: "contact-1",
      expectedVersion: 1,
    });
  });
});

describe("Content adapter parity", () => {
  it("MCP update forwards changes with source mcp", async () => {
    serviceMocks.updateContentItem.mockResolvedValue({
      ok: true,
      data: { ...websiteDto, id: "content-1" },
    });
    const registered = tools().campaign_update_content!;
    const args = parseArgs(registered, {
      id: "content-1",
      expectedVersion: 2,
      changes: { status: "SCHEDULED", scheduledFor: "2027-01-01T00:00:00.000Z" },
    });

    await registered.executor(args);

    expect(serviceMocks.updateContentItem).toHaveBeenCalledWith(args, "mcp");
  });

  it("Admin create forwards the same fields with source admin", async () => {
    await createContentItemAction(
      null,
      formData({
        title: "Coronation essay",
        format: "essay",
        channel: "blog",
        status: "DRAFT",
        scheduledFor: "",
        publishedUrl: "",
        notes: "",
      }),
    );

    const [payload, source] = serviceMocks.createContentItem.mock.calls[0]!;
    expect(source).toBe("admin");
    expect(payload).toMatchObject({ title: "Coronation essay", format: "essay", channel: "blog" });
  });
});

describe("Adapter failure paths", () => {
  it("MCP surfaces a domain error as an isError result with its code", async () => {
    serviceMocks.updateWebsite.mockResolvedValue({
      ok: false,
      error: { code: "VERSION_CONFLICT", message: "Version conflict on website web-1." },
    });

    const registered = tools().campaign_update_website!;
    const args = parseArgs(registered, {
      id: "web-1",
      expectedVersion: 1,
      changes: { name: "Renamed" },
    });
    const result = (await registered.executor(args)) as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("[VERSION_CONFLICT]");
  });

  it("Admin converts the same domain error into an ActionResult failure", async () => {
    serviceMocks.updateWebsite.mockResolvedValue({
      ok: false,
      error: { code: "VERSION_CONFLICT", message: "Version conflict on website web-1." },
    });

    const result = await updateWebsiteAction(
      null,
      formData({
        id: "web-1",
        expectedVersion: "1",
        name: "Renamed",
        purpose: "x",
        status: "LIVE",
      }),
    );

    expect(result).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
  });

  it("rejects unexpected fields before reaching any service", async () => {
    const registered = tools().campaign_create_website!;
    expect(() =>
      parseArgs(registered, {
        name: "HQ",
        domain: "hq.example.org",
        purpose: "Site",
        unexpectedField: "nope",
      }),
    ).toThrow();
    expect(serviceMocks.createWebsite).not.toHaveBeenCalled();
  });
});
