// Preflight only the isolated Vercel deployment. Never log response bodies or credentials.
import { ENV } from "../server/_core/env";
import { getDb } from "../server/db";
import { sql } from "drizzle-orm";

async function check() {
  if (
    !ENV.isolated ||
    !ENV.supabaseAnonKey.startsWith("sb_publishable_") ||
    !process.env.JWT_SECRET?.trim() ||
    !ENV.databaseUrl
  )
    throw Error("config");
  const db = await getDb();
  if (!db) throw Error("database");
  const { rows } = await db.execute(sql`
    SELECT current_user = 'studentbkgs_app'
      AND (SELECT count(*) FROM pg_tables WHERE schemaname='studentbkgs' AND rowsecurity) = 21
      AND EXISTS (SELECT 1 FROM studentbkgs.users WHERE role='admin' AND "loginMethod"='supabase')
      AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname IN ('public','auth','storage') AND c.relkind IN ('r','p','v','m','f')
          AND has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE'))
      AS ready`);
  if (rows[0]?.ready !== true) throw Error("isolation");
  await db.execute(sql`SELECT u.id, u."passwordHash", p."teacherCode"
    FROM studentbkgs.teacher_profiles p JOIN studentbkgs.users u ON u.id=p."userId" LIMIT 0`);
  console.info("[StudentBKGS] Database and permissions verified");
  const auth = await fetch(ENV.supabaseUrl + "/auth/v1/settings", {
    headers: { apikey: ENV.supabaseAnonKey },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!auth.ok || !(await auth.json()).external?.email) throw Error("auth");
  console.info("[StudentBKGS] Email authentication service verified");
}
if (
  process.env.VERCEL_ENV &&
  (ENV.isolated ||
    process.env.VERCEL_GIT_COMMIT_REF === "codex/studentbkgs-login-recovery")
) {
  try {
    await check();
  } catch (err) {
    const kind =
      err instanceof Error &&
      ["config", "isolation", "auth"].includes(err.message)
        ? err.message
        : "connection";
    console.error("[StudentBKGS] Preflight failed:", kind);
    process.exitCode = 1;
  }
}
