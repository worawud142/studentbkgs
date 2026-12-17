// The admin's subject credits are authoritative for Por.5. Preserve the
// assignment's manual hours for activities without a positive credit value.
export function por5WeeklyHours(
  credits: string | number | null | undefined,
  manualHours?: number | null
): number | null {
  const units = Number(credits);
  if (Number.isFinite(units) && units > 0) return units * 2;
  return manualHours ?? null;
}
