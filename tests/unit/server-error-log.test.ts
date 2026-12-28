import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { handleServiceError } from "@/lib/campaign/results";

describe("service error logging", () => {
  it("logs a caught database failure without exposing driver details or credentials", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const error = Object.assign(new Error("Cannot connect to postgres://user:secret@host/db"), {
        code: "P1001",
      });
      expect(handleServiceError(error)).toEqual({
        ok: false,
        error: { code: "DATABASE_UNAVAILABLE", message: "The database is currently unreachable." },
      });
      expect(log).toHaveBeenCalledExactlyOnceWith(
        '{"event":"service_error","code":"DATABASE_UNAVAILABLE","errorCode":"P1001"}',
      );
    } finally {
      log.mockRestore();
    }
  });

  it("keeps routine validation failures out of error logs", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const parsed = z.string().safeParse(123);
      if (parsed.success) throw new Error("Expected invalid input");
      expect(handleServiceError(parsed.error)).toMatchObject({
        ok: false,
        error: { code: "VALIDATION_ERROR" },
      });
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
