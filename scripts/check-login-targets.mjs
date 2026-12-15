// Only compare destinations on the recovery preview. Never emit URL components,
// exception messages, or credentials. No network requests or database access.
if (
  process.env.VERCEL_ENV === "preview" &&
  process.env.VERCEL_GIT_COMMIT_REF === "codex/studentbkgs-login-recovery"
) {
  const env = process.env;
  const original = "mkrqdutqqjjbeqqydwwk";
  const dashboard = "qceqiasyoufutqnsbbjp";
  const label = ref =>
    !ref ? "unknown" : ref === original ? "original" : ref === dashboard ? "dashboard" : "other";
  let auth, database;
  let pooler = "unknown";
  try {
    const url = new URL(env.SUPABASE_URL ?? env.VITE_SUPABASE_URL);
    auth = /^([a-z]{20})\.supabase\.co$/.exec(url.hostname)?.[1];
  } catch {}
  try {
    const url = new URL(env.DATABASE_URL);
    if (url.hostname.endsWith(".pooler.supabase.com")) {
      database = /\.([a-z]{20})$/.exec(decodeURIComponent(url.username))?.[1];
      pooler = url.hostname === "aws-1-ap-northeast-1.pooler.supabase.com" &&
        url.port === "6543" ? "matches-May" : "different";
    } else {
      database = /^db\.([a-z]{20})\.supabase\.co$/.exec(url.hostname)?.[1];
      if (database) pooler = "direct";
    }
  } catch {}
  const match = !auth || !database ? "unknown" : auth === database ? "yes" : "no";
  console.log(
    `[login-targets] auth=${label(auth)} database=${label(database)} same=${match} pooler=${pooler}`
  );
}
