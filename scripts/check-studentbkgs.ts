import { ENV } from "../server/_core/env";
import { checkInstallation } from "../server/_core/readiness";

if (
  process.env.VERCEL_ENV &&
  (ENV.isolated ||
    process.env.VERCEL_GIT_COMMIT_REF === "codex/studentbkgs-login-recovery")
) {
  try {
    await checkInstallation();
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
