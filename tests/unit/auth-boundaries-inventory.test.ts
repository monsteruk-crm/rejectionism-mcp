import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Source-level boundary inventory.
 *
 * Layout protection alone is insufficient (RSC layouts and pages render in
 * parallel), so each page and each exported Server Action is guarded
 * independently. These assertions fail when a new operational entry point is
 * added without its own guard, and they prove the retired runtime test-mode
 * switch has not crept back in.
 */

const repoRoot = path.resolve(__dirname, "../..");

function walk(directory: string, predicate: (file: string) => boolean): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) {
      results.push(...walk(full, predicate));
    } else if (predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

function relative(file: string): string {
  return path.relative(repoRoot, file).split(path.sep).join("/");
}

const adminRoot = path.join(repoRoot, "app/admin");

describe("admin page boundaries", () => {
  const pageFiles = [
    path.join(repoRoot, "app/admin/layout.tsx"),
    ...walk(adminRoot, (file) => file.endsWith("page.tsx")),
  ];

  it("discovers every admin layout and page", () => {
    const names = pageFiles.map(relative);
    expect(names).toContain("app/admin/layout.tsx");
    expect(names).toContain("app/admin/page.tsx");
    expect(names).toContain("app/admin/assets/page.tsx");
    expect(names).toContain("app/admin/assets/[id]/page.tsx");
    expect(names).toContain("app/admin/search/page.tsx");
    expect(names.length).toBeGreaterThanOrEqual(16);
  });

  it("calls requireAdminPage in every admin page and layout", () => {
    const missing = pageFiles
      .filter((file) => !readFileSync(file, "utf8").includes("await requireAdminPage()"))
      .map(relative);

    expect(missing).toEqual([]);
  });
});

describe("admin Server Action boundaries", () => {
  const actionFiles = [
    path.join(repoRoot, "app/admin/actions.ts"),
    ...walk(adminRoot, (file) => file.endsWith("actions.ts")),
  ];

  it("discovers the action modules", () => {
    const names = actionFiles.map(relative);
    expect(names).toContain("app/admin/actions.ts");
    expect(names).toContain("app/admin/assets/actions.ts");
    expect(names).toContain("app/admin/upload-links/actions.ts");
    expect(names).toContain("app/admin/entity-actions.ts");
  });

  it("guards every exported action before work begins", () => {
    const problems: string[] = [];

    for (const file of actionFiles) {
      const source = readFileSync(file, "utf8");
      const exported = source.match(/export async function/g)?.length ?? 0;
      const guards =
        (source.match(/await requireAdminAction\(\)/g)?.length ?? 0) +
        (source.match(/await requireDestructiveAdminAction\(\)/g)?.length ?? 0);
      if (guards < exported) {
        problems.push(`${relative(file)}: ${exported} exported actions, ${guards} guards`);
      }

      // The first guard in each module must precede its first non-guard await
      // that touches params, cookies, headers, or form data.
      const firstGuard = source.match(/await require(?:Destructive)?AdminAction\(\)/)?.index ?? -1;
      const riskyAwait = source.indexOf("await extractWhitelistedFormFields");
      if (firstGuard === -1 || (riskyAwait !== -1 && riskyAwait < firstGuard)) {
        problems.push(`${relative(file)}: guard does not precede input parsing`);
      }
    }

    expect(problems).toEqual([]);
  });
});

describe("retired runtime test mode", () => {
  it("has no remaining test-mode switch in application or script code", () => {
    const roots = ["app", "lib", "scripts"].map((dir) => path.join(repoRoot, dir));
    const files = roots.flatMap((root) =>
      walk(root, (file) => /\.(ts|tsx|mjs)$/.test(file) && !file.includes("app/generated")),
    );

    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      if (
        source.includes("UNAUTHENTICATED_TEST_MODE") ||
        source.includes("CAMPAIGNOS_TEST_MODE") ||
        source.includes("TEST_MODE_DISABLED")
      ) {
        offenders.push(relative(file));
      }
    }

    expect(offenders).toEqual([]);
  });

  it("no longer ships the retired test-mode module or banner", () => {
    const retired = [
      path.join(repoRoot, "lib/campaign/test-mode.ts"),
      path.join(repoRoot, "app/admin/_components/test-mode-banner.tsx"),
    ];
    for (const file of retired) {
      expect(() => statSync(file), `${relative(file)} should be deleted`).toThrow();
    }
  });
});

describe("permanent-deletion boundary", () => {
  it("guards every deletion action with the stricter destructive guard", () => {
    const source = readFileSync(path.join(adminRoot, "deletion-actions.ts"), "utf8");
    const exported = source.match(/export async function/g)?.length ?? 0;
    const guards = source.match(/await requireDestructiveAdminAction\(\)/g)?.length ?? 0;

    expect(exported).toBeGreaterThan(0);
    expect(guards).toBe(exported);
  });

  it("exposes no deletion tool through the MCP tool registry", () => {
    const source = readFileSync(path.join(repoRoot, "lib/mcp/campaign-tools.ts"), "utf8");
    const toolNames = [...source.matchAll(/server\.registerTool\(\s*"([^"]+)"/g)].map((m) => m[1]);

    expect(toolNames.length).toBeGreaterThan(0);
    expect(toolNames.filter((name) => /delet|purge|destroy|hard-?delete/i.test(name))).toEqual([]);
  });
});
