import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { sdk } from "./_core/sdk";
import * as db from "./db";
import { appRouter } from "./routers";

vi.hoisted(() => {
  vi.stubEnv(
    "DATABASE_URL",
    "postgresql://postgres.fixture@aws-1-test.pooler.supabase.com:6543/postgres"
  );
  vi.stubEnv("SUPABASE_URL", "https://fixture.invalid");
  vi.stubEnv("SUPABASE_ANON_KEY", "fixture");
  vi.stubEnv("JWT_SECRET", "fixture-secret");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("auth.localLogin", () => {
  it.each([
    ["ENOTFOUND", "Name lookup failed", "ENOTFOUND"],
    [
      "XX000",
      "(ENOTFOUND) tenant/user postgres.fixture not found",
      "POOLER_TENANT_NOT_FOUND",
    ],
    ["XX000", "Internal error", "XX000"],
  ])(
    "reports %s safely when the lookup fails with %s",
    async (code, message, expectedCode) => {
      const databaseError = Object.assign(new Error(message), { code });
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
        code: expectedCode,
      });
      expect(cookie).not.toHaveBeenCalled();
    }
  );
});

it("verifies teacher sessions locally and reads the current user from PostgreSQL", async () => {
  const token = await sdk.createSessionToken("fixture-id", { name: "Teacher" });
  const remote = vi
    .spyOn(sdk, "authenticateSupabaseRequest")
    .mockResolvedValue(null);
  const teacher = { openId: "fixture-id", role: "teacher" };
  vi.spyOn(db, "getUserByOpenId").mockResolvedValue(teacher);
  vi.spyOn(db, "upsertUser").mockResolvedValue(undefined);
  const req = {
    headers: { authorization: `Bearer ${token}` },
  } as TrpcContext["req"];
  expect(await sdk.authenticateRequest(req)).toEqual(teacher);
  expect(remote).not.toHaveBeenCalled();
});

it("still verifies Supabase bearer tokens with Supabase Auth", async () => {
  const admin = { openId: "admin-id", role: "admin" };
  const remote = vi
    .spyOn(sdk, "authenticateSupabaseRequest")
    .mockResolvedValue(admin);
  vi.spyOn(db, "upsertUser").mockResolvedValue(undefined);
  const req = {
    headers: { authorization: "Bearer external-token" },
  } as TrpcContext["req"];
  expect(await sdk.authenticateRequest(req)).toEqual(admin);
  expect(remote).toHaveBeenCalledWith("external-token");
});

it("distinguishes an admin authentication outage from a rejected password", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(sdk, "loginSupabaseWithEmail")
    .mockRejectedValueOnce(new AuthRetryableFetchError("fetch failed", 0))
    .mockRejectedValueOnce(new Error("Invalid login credentials"));
  const cookie = vi.fn();
  const caller = appRouter.createCaller({
    user: null,
    req: { protocol: "http", headers: {} } as TrpcContext["req"],
    res: { cookie } as unknown as TrpcContext["res"],
  });
  const input = { email: "user@example.invalid", password: "fixture" };
  await expect(caller.auth.supabaseLogin(input)).rejects.toMatchObject({
    code: "SERVICE_UNAVAILABLE",
  });
  await expect(caller.auth.supabaseLogin(input)).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  expect(cookie).not.toHaveBeenCalled();
});
