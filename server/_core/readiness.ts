import { ENV } from "./env";
import { getDb } from "../db";
import { sql } from "drizzle-orm";

// Read-only checks. Never log credentials, responses or student records.
export async function checkInstallation() {
  if (
    process.env.RENDER === "true" &&
    (process.env.EXCEL_RUNTIME !== "python" ||
      !process.env.EXCEL_SERVICE_SECRET?.trim())
  )
    throw Error("config");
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

// Coalesce concurrent checks and avoid a database round trip per probe.
let pending: Promise<boolean> | undefined;
let expires = 0;
export function installationReady() {
  if (!pending || Date.now() >= expires) {
    expires = Date.now() + 30000;
    pending = checkInstallation().then(
      () => true,
      () => false
    );
  }
  return pending;
}
