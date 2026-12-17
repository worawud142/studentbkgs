import { expect, it, vi } from "vitest";
import { appRouter } from "./routers";
import { sdk } from "./_core/sdk";
import { ENV } from "./_core/env";
import type { TrpcContext } from "./_core/context";
import * as db from "./db";
import { hashPassword } from "./_core/password";
import { loginDestination } from "../shared/roles";

const { auth } = vi.hoisted(() => {
  vi.stubEnv(
    "STUDENTBKGS_DATABASE_URL",
    "postgresql://invalid.example/postgres"
  );
  vi.stubEnv("STUDENTBKGS_PUBLISHABLE_KEY", "fixture");
  vi.stubEnv("SUPABASE_URL", "https://legacy.invalid");
  vi.stubEnv("DB_SCHEMA", "public");
  vi.stubEnv("OWNER_OPEN_ID", "legacy");
  vi.stubEnv("JWT_SECRET", "test-local-only");
  return { auth: { getUser: vi.fn(), signInWithPassword: vi.fn() } };
});
vi.mock("@supabase/supabase-js", async importOriginal => ({
  ...(await importOriginal<typeof import("@supabase/supabase-js")>()),
  createClient: () => ({ auth }),
}));
vi.mock("./db", () => ({
  getUserByOpenId: vi.fn(),
  upsertUser: vi.fn(),
  resolveLoginUser: vi.fn(),
}));
const ctx = {
  user: null,
  req: { protocol: "https", headers: {} },
  res: { cookie: vi.fn() },
} as unknown as TrpcContext;
const caller = appRouter.createCaller(ctx);
const admin = {
  role: "admin",
  name: "Admin",
  openId: "admin-uid",
  loginMethod: "supabase",
} as NonNullable<TrpcContext["user"]>;

it("keeps the old project and its owner out of the isolated database", () => {
  expect(ENV.dbSchema).toBe("studentbkgs");
  expect(ENV.ownerOpenId).toBe("");
  expect(ENV.supabaseUrl).not.toContain("legacy");
});
it("only lets a previously linked Auth UID sign in, even with a matching email", async () => {
  auth.getUser.mockResolvedValue({
    data: { user: { id: "other", email: "admin@example.invalid" } },
  });
  vi.mocked(db.getUserByOpenId).mockResolvedValueOnce(undefined);
  expect(await sdk.authenticateSupabaseRequest("external")).toBeNull();
  expect(db.upsertUser).not.toHaveBeenCalled();
});
it("issues a working app session for the linked admin without sending Supabase tokens", async () => {
  auth.signInWithPassword.mockResolvedValue({
    data: { session: { access_token: "private-supabase" } },
  });
  auth.getUser.mockResolvedValue({ data: { user: { id: admin.openId } } });
  vi.mocked(db.getUserByOpenId).mockResolvedValue(admin);
  const result = await caller.auth.supabaseLogin({
    email: "admin@example.invalid",
    password: "test-only",
  });
  expect(result.session).toBeNull();
  expect(result.user.role).toBe("admin");
  expect(loginDestination(result.user.role)).toBe("/admin");
  expect(await sdk.verifySession(result.sessionToken)).toMatchObject({
    openId: admin.openId,
  });
});
it("issues a working teacher session without exposing the password hash", async () => {
  const user = {
    ...admin,
    openId: "teacher-1",
    role: "teacher" as const,
    loginMethod: "manual",
    passwordHash: hashPassword("test-only"),
  };
  vi.mocked(db.resolveLoginUser).mockResolvedValue({ email: null, user });
  const login = await caller.auth.localLogin({
    username: "T-test",
    password: "test-only",
  });
  expect(login.user.passwordHash).toBeNull();
  expect(loginDestination(login.user.role)).toBe("/dashboard");
  expect(await sdk.verifySession(login.sessionToken)).toMatchObject({
    openId: user.openId,
  });
  expect(
    (await appRouter.createCaller({ ...ctx, user }).auth.me())?.passwordHash
  ).toBeNull();
});
it("keeps reviewers and unrecognized roles on the regular dashboard", () => {
  for (const role of ["reviewer", "user", undefined, "unknown"]) {
    expect(loginDestination(role)).toBe("/dashboard");
  }
});
it("refuses previous app tokens even with the same signing key", async () => {
  const previous = await sdk.signSession({
    openId: admin.openId,
    name: "test",
    appId: "legacy",
  });
  expect(await sdk.verifySession(previous, false)).toBeNull();
});
