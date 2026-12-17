import { expect, it, vi } from "vitest";
import { ENV } from "./env";
import { checkInstallation } from "./readiness";
import { parseStudentsWorkbookRemote } from "./remoteExcel";

vi.hoisted(() => {
  vi.stubEnv("RENDER", "true");
  vi.stubEnv("STUDENTBKGS_DATABASE_URL", "");
  vi.stubEnv("STUDENTBKGS_PUBLISHABLE_KEY", "");
  vi.stubEnv("DATABASE_URL", "postgresql://legacy.invalid/postgres");
  vi.stubEnv("SUPABASE_ANON_KEY", "old");
  vi.stubEnv("EXCEL_RUNTIME", "python");
  vi.stubEnv("EXCEL_SERVICE_SECRET", "fixture");
  vi.stubEnv("EXCEL_SERVICE_URL", "https://other.invalid");
});

it("never falls back to legacy settings on Render", async () => {
  expect(ENV.isolated).toBe(true);
  expect(ENV.databaseUrl).toBe("");
  expect(ENV.supabaseAnonKey).toBe("");
  await expect(checkInstallation()).rejects.toThrow("config");
});

it("rejects an unexpected destination before forwarding any workbook", async () => {
  const mock = vi.fn();
  vi.stubGlobal("fetch", mock);
  try {
    await expect(
      parseStudentsWorkbookRemote({
        fileName: "sample.xlsx",
        fileContentBase64: "test",
      })
    ).rejects.toThrow("Unexpected Excel service destination");
    expect(mock).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
