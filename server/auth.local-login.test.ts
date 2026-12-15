import { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://mock@localhost:1/mock");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("auth.localLogin", () => {
  it("reports the database failure without returning the query or creating a session", async () => {
    const databaseError = Object.assign(new Error("Name lookup failed"), {
      code: "ENOTFOUND",
    });
    const query = vi
      .spyOn(Pool.prototype, "query")
      .mockRejectedValueOnce(databaseError);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const cookie = vi.fn();
    const caller = appRouter.createCaller({
      user: null,
      req: { protocol: "http", headers: {} } as TrpcContext["req"],
      res: { cookie } as unknown as TrpcContext["res"],
    });

    await expect(
      caller.auth.localLogin({
        username: "TEST-TEACHER",
        password: "test-only",
      })
    ).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message:
        "ระบบอ่านข้อมูลบัญชีครูไม่ได้ในขณะนี้ กรุณาลองใหม่ภายหลังหรือติดต่อผู้ดูแลระบบ",
    });

    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[0]).toMatchObject({
      text: expect.stringMatching(/^select .*teacher_profiles/i),
    });
    expect(log).toHaveBeenCalledWith("[Auth] Teacher account lookup failed", {
      code: "ENOTFOUND",
    });
    expect(cookie).not.toHaveBeenCalled();
  });
});
