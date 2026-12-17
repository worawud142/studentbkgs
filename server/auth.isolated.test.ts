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
  return {
    auth: {
      getUser: vi.fn(),
      signInWithPassword: vi.fn(),
      updateUser: vi.fn(),
      signOut: vi.fn().mockResolvedValue({ error: null }),
    },
  };
});
vi.mock("@supabase/supabase-js", async importOriginal => ({
  ...(await importOriginal<typeof import("@supabase/supabase-js")>()),
  createClient: () => ({ auth }),
}));
vi.mock("./db", () => ({
  getUserByOpenId: vi.fn(),
  upsertUser: vi.fn(),
  resolveLoginUser: vi.fn(),
  invalidateAdminSessions: vi.fn(),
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
  email: "admin@example.invalid",
  createdAt: new Date(1000),
  updatedAt: new Date(1000),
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

const clearCookie = vi.fn();
const adminCaller = appRouter.createCaller({
  ...ctx,
  user: admin,
  res: { clearCookie } as unknown as TrpcContext["res"],
});
const passwordChange = {
  currentPassword: "test-only",
  newPassword: "different-test-2026",
};
const authenticated = {
  data: { user: { id: admin.openId }, session: {} },
  error: null,
};

it("rejects anonymous, non-admin, and non-Supabase callers and does not accept an account override", async () => {
  auth.signInWithPassword.mockClear();
  for (const user of [
    null,
    { ...admin, role: "teacher" },
    { ...admin, loginMethod: "manual" },
  ]) {
    const other = appRouter.createCaller({ ...ctx, user });
    await expect(
      other.auth.changeAdminPassword(passwordChange)
    ).rejects.toThrow();
  }
  for (const input of [
    { ...passwordChange, email: "other@example.invalid" },
    { ...passwordChange, newPassword: "short" },
    { ...passwordChange, newPassword: " leading-space" },
    { ...passwordChange, currentPassword: passwordChange.newPassword },
  ])
    await expect(adminCaller.auth.changeAdminPassword(input)).rejects.toThrow();
  expect(auth.signInWithPassword).not.toHaveBeenCalled();
});

it("requires a fresh password sign-in for the exact linked UID before changing anything", async () => {
  auth.signInWithPassword
    .mockResolvedValueOnce({ error: { code: "invalid_credentials" } })
    .mockResolvedValueOnce({
      data: { user: { id: "different" }, session: {} },
    });
  await expect(
    adminCaller.auth.changeAdminPassword(passwordChange)
  ).rejects.toThrow("รหัสผ่านปัจจุบันไม่ถูกต้อง");
  await expect(
    adminCaller.auth.changeAdminPassword(passwordChange)
  ).rejects.toThrow("ไม่ได้เชื่อม");
  expect(auth.updateUser).not.toHaveBeenCalled();
  expect(db.invalidateAdminSessions).not.toHaveBeenCalled();
  expect(clearCookie).not.toHaveBeenCalled();
});

it("keeps sessions on a rejected password and hides provider errors", async () => {
  auth.signInWithPassword.mockResolvedValueOnce(authenticated);
  auth.updateUser.mockResolvedValueOnce({
    error: { code: "weak_password", message: "private" },
  });
  await expect(
    adminCaller.auth.changeAdminPassword(passwordChange)
  ).rejects.toThrow("ระบบไม่รับรหัสผ่าน");
  expect(db.invalidateAdminSessions).not.toHaveBeenCalled();
  expect(clearCookie).not.toHaveBeenCalled();
});

it("changes only the current admin password, clears the cookie and closes the temporary login", async () => {
  auth.signInWithPassword.mockResolvedValueOnce(authenticated);
  auth.updateUser.mockResolvedValueOnce({
    data: { user: { id: admin.openId } },
  });
  vi.mocked(db.invalidateAdminSessions).mockResolvedValueOnce(undefined);
  expect(await adminCaller.auth.changeAdminPassword(passwordChange)).toEqual({
    sessionsRevoked: true,
  });
  expect(auth.signInWithPassword).toHaveBeenLastCalledWith({
    email: admin.email,
    password: passwordChange.currentPassword,
  });
  expect(auth.updateUser).toHaveBeenLastCalledWith({
    password: passwordChange.newPassword,
  });
  expect(auth.signOut).toHaveBeenLastCalledWith({ scope: "local" });
  expect(db.invalidateAdminSessions).toHaveBeenCalledWith(admin.openId);
  expect(clearCookie).toHaveBeenCalledTimes(1);
});

it("rejects both old bearer and cookie sessions after a change and allows a new login", async () => {
  const old = await sdk.createSessionToken(admin.openId, {
    name: admin.name,
    adminRevision: 1000,
  });
  const legacy = await sdk.createSessionToken(admin.openId, {
    name: admin.name,
  });
  const fresh = await sdk.createSessionToken(admin.openId, {
    name: admin.name,
    adminRevision: 2000,
  });
  vi.mocked(db.getUserByOpenId).mockResolvedValue({
    ...admin,
    updatedAt: new Date(2000),
  });
  for (const token of [old, legacy, fresh]) {
    for (const headers of [
      { authorization: "Bearer " + token },
      { cookie: "app_session_id=" + token },
    ]) {
      const request = sdk.authenticateRequest({
        headers,
      } as TrpcContext["req"]);
      if (token === fresh)
        await expect(request).resolves.toMatchObject({ openId: admin.openId });
      else await expect(request).rejects.toThrow("Please sign in again");
    }
  }
});
