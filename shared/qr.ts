function cleanQrValue(value: unknown) {
  return String(value ?? "")
    .replace(/^[\u0000-\u001f\u007f]+|[\u0000-\u001f\u007f]+$/g, "")
    .trim();
}

const studentKeys = [
  "studentId",
  "student_id",
  "id",
  "studentCode",
  "student_code",
  "code",
] as const;

function parseStudentQr(rawValue: string) {
  const value = cleanQrValue(rawValue);
  const ids = new Set<string>();
  const codes = new Set<string>();

  function add(key: (typeof studentKeys)[number], field: unknown) {
    const target =
      key === "studentCode" || key === "student_code" || key === "code"
        ? codes
        : ids;
    target.add(
      typeof field === "string" || typeof field === "number"
        ? cleanQrValue(field)
        : ""
    );
  }

  function collect(record: unknown, depth = 0) {
    if (!record || typeof record !== "object" || depth > 2) return;
    for (const key of studentKeys) {
      if (key in record) add(key, (record as Record<string, unknown>)[key]);
    }
    for (const key of ["student", "payload", "data"]) {
      collect((record as Record<string, unknown>)[key], depth + 1);
    }
  }

  const start = value.indexOf("{");
  if (start >= 0) {
    try {
      collect(JSON.parse(value.slice(start, value.lastIndexOf("}") + 1)));
    } catch {
      // A partial scan must never be interpreted as a student ID.
    }
  } else if (value.includes("?")) {
    try {
      const url = new URL(value);
      for (const key of studentKeys) {
        for (const field of url.searchParams.getAll(key)) add(key, field);
      }
    } catch {
      // Keep plain text as-is.
    }
  }
  return { value, ids, codes };
}

export function collectQrCandidateValues(rawValue: string): string[] {
  const { value, ids, codes } = parseStudentQr(rawValue);
  return Array.from(
    new Set([value, ...Array.from(ids), ...Array.from(codes)].filter(Boolean))
  );
}

export function collectTeacherQrCandidateValues(rawValue: string): string[] {
  const value = rawValue.trim();
  if (!value) return [];

  const possibleValues = new Set<string>([value]);

  try {
    const parsed = JSON.parse(value);
    if (
      parsed?.type === "teacher-session" ||
      parsed?.type === "teacher" ||
      parsed?.kind === "teacher"
    ) {
      for (const key of ["teacherCode", "code", "teacherId", "id"]) {
        if (parsed?.[key] !== undefined && parsed?.[key] !== null) {
          possibleValues.add(String(parsed[key]));
        }
      }
    }
  } catch {
    // Plain teacher codes are handled below.
  }

  try {
    const url = new URL(value);
    for (const key of ["teacherCode", "code", "teacherId", "id"]) {
      const param = url.searchParams.get(key);
      if (param) possibleValues.add(param);
    }
  } catch {
    // Not a URL, keep the collected plain text value.
  }

  return Array.from(possibleValues);
}

export function findMatchingQrStudent<
  T extends { id: number; studentCode: string },
>(students: T[], rawValue: string): T | null {
  const { value, ids, codes } = parseStudentQr(rawValue);
  if (!value) return null;

  // Printed cards can retain an old database ID after a roster import.
  // Never fall back to that ID when the card supplies a student code.
  if (codes.size) {
    if (codes.size !== 1 || codes.has("")) return null;
    const [code] = Array.from(codes);
    return students.find(student => student.studentCode === code) ?? null;
  }
  if (ids.size) {
    if (ids.size !== 1) return null;
    return students.find(student => ids.has(String(student.id))) ?? null;
  }

  // Legacy scanners can send plain codes with spaces or missing leading zeros.
  const normalize = (code: string) =>
    cleanQrValue(code)
      .replace(/\s+/g, "")
      .toLowerCase()
      .replace(/^0+(?=\d+$)/, "");
  const exact = students.find(student => student.studentCode === value);
  if (exact) return exact;
  const normalized = normalize(value);
  const matches = students.filter(
    student => normalize(student.studentCode) === normalized
  );
  if (matches.length) return matches.length === 1 ? matches[0] : null;
  return students.find(student => String(student.id) === value) ?? null;
}

export function selectQrAttendanceAssignment<T>(options: {
  session?: { id?: number | null; assignment?: T | null } | null;
  timetable?: { id?: number | null; assignment?: T | null } | null;
  device?: { id?: number | null; assignment?: T | null } | null;
}) {
  const candidates = [
    { source: "teacher_session" as const, ...options.session },
    { source: "timetable" as const, ...options.timetable },
    { source: "device_assignment" as const, ...options.device },
  ];

  return (
    candidates.find(
      candidate =>
        Number.isInteger(candidate.id) &&
        Number(candidate.id) > 0 &&
        Boolean(candidate.assignment)
    ) ?? null
  );
}
