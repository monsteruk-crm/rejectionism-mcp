import { describe, expect, it } from "vitest";
import { parseUiScope, selectionScopeKey } from "@/lib/admin/scope";

describe("admin scope parsing", () => {
  it("accepts only the three known scopes", () => {
    expect(parseUiScope("current")).toBe("current");
    expect(parseUiScope("archived")).toBe("archived");
    expect(parseUiScope("all")).toBe("all");
  });

  it("fails closed to current for absent or unknown values", () => {
    expect(parseUiScope(undefined)).toBe("current");
    expect(parseUiScope("")).toBe("current");
    expect(parseUiScope("ARCHIVED")).toBe("current");
    expect(parseUiScope("deleted")).toBe("current");
  });
});

describe("selection identity", () => {
  it("survives pagination of the same register, query, filters and scope", () => {
    const first = selectionScopeKey("assets", { q: "logo", scope: "archived", offset: "0" });
    const second = selectionScopeKey("assets", { scope: "archived", q: "logo", offset: "40" });
    expect(first).toBe(second);
  });

  it("changes when the register, query, filter or scope changes", () => {
    const base = selectionScopeKey("assets", { q: "logo", scope: "current" });
    expect(base).not.toBe(selectionScopeKey("assets", { q: "logo", scope: "archived" }));
    expect(base).not.toBe(selectionScopeKey("assets", { q: "mark", scope: "current" }));
    expect(base).not.toBe(selectionScopeKey("work-items", { q: "logo", scope: "current" }));
    expect(base).not.toBe(
      selectionScopeKey("assets", { q: "logo", scope: "current", status: "DONE" }),
    );
  });

  it("ignores empty parameters and has a deterministic order", () => {
    expect(selectionScopeKey("canon", { q: "", kind: undefined, scope: "all" })).toBe(
      selectionScopeKey("canon", { scope: "all" }),
    );
    expect(selectionScopeKey("canon", { a: "1", b: "2" })).toBe(
      selectionScopeKey("canon", { b: "2", a: "1" }),
    );
  });
});
