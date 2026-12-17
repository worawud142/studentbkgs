function envValue(name: string) {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

// The new installation has independent settings. Never combine the legacy
// project's connection, owner or Auth credentials with this database.
const isolated = Boolean(process.env.RENDER === "true" || process.env.STUDENTBKGS_DATABASE_URL || process.env.STUDENTBKGS_PUBLISHABLE_KEY);
export const ENV = {
  isolated,
  appId: isolated ? "studentbkgs-bkgs" : envValue("VITE_APP_ID") ?? "studentbkgs",
  cookieSecret: envValue("JWT_SECRET") ?? (process.env.NODE_ENV === "production" ? "" : "studentbkgs-local-dev-secret"),
  databaseUrl: isolated ? envValue("STUDENTBKGS_DATABASE_URL") ?? "" : process.env.DATABASE_URL ?? "",
  dbSchema: isolated ? "studentbkgs" : process.env.DB_SCHEMA ?? "studentbkgs",
  supabaseUrl: isolated ? "https://qceqiasyoufutqnsbbjp.supabase.co" : process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? "",
  supabaseAnonKey: isolated ? envValue("STUDENTBKGS_PUBLISHABLE_KEY") ?? "" : process.env.SUPABASE_ANON_KEY ?? process.env.VITE_SUPABASE_ANON_KEY ?? "",
  oAuthServerUrl: process.env.OAUTH_SERVER_URL ?? "",
  ownerOpenId: isolated ? "" : process.env.OWNER_OPEN_ID ?? "",
  isProduction: process.env.NODE_ENV === "production",
  forgeApiUrl: process.env.BUILT_IN_FORGE_API_URL ?? "",
  forgeApiKey: process.env.BUILT_IN_FORGE_API_KEY ?? "",
  telegramBotToken: envValue("TELEGRAM_BOT_TOKEN") ?? "",
  telegramChatId: envValue("TELEGRAM_CHAT_ID") ?? "",
};
