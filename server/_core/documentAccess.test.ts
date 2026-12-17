import { beforeEach, expect, it, vi } from "vitest";
import { canReadDocument, parseExportTarget } from "./documentAccess";
import * as db from "../db";

vi.mock("../db", () => ({
  getAssignmentById: vi.fn(),
  getStudentById: vi.fn(),
  getClassroomById: vi.fn(),
  getTeacherAssignments: vi.fn(),
}));
const teacher = { id: 10, role: "teacher" } as const;
beforeEach(() => vi.resetAllMocks());

it("requires exactly one positive ID for a workbook export", () => {
  expect(parseExportTarget({ level: "primary" })).toEqual({});
  expect(parseExportTarget({ export: "true", studentId: "2" })).toEqual({
    studentId: 2,
  });
  expect(parseExportTarget({ export: "1", assignmentId: "2" })).toEqual({
    assignmentId: 2,
  });
  for (const assignmentId of [
    [],
    ["1", "2"],
    "0",
    "-1",
    "1.5",
    "2147483648",
    undefined,
  ]) {
    expect(parseExportTarget({ export: "1", assignmentId })).toBeNull();
  }
  expect(
    parseExportTarget({ export: "1", studentId: "1", assignmentId: "2" })
  ).toBeNull();
  expect(parseExportTarget({ export: ["1", "0"], studentId: "1" })).toBeNull();
});

it("restricts workbooks to the assigned teacher or school-wide readers", async () => {
  vi.mocked(db.getAssignmentById).mockResolvedValue({
    assignment: { teacherId: 10 },
  } as any);
  for (const role of ["teacher", "reviewer", "admin"] as const) {
    expect(await canReadDocument({ id: 10, role }, { assignmentId: 1 })).toBe(
      true
    );
  }
  expect(
    await canReadDocument({ ...teacher, id: 11 }, { assignmentId: 1 })
  ).toBe(false);
  expect(await canReadDocument({ ...teacher, role: "user" }, {})).toBe(false);
});

it("checks the student's classroom and homeroom links", async () => {
  vi.mocked(db.getStudentById).mockResolvedValue({ classroomId: 5 } as any);
  vi.mocked(db.getClassroomById).mockResolvedValue({
    homeroomTeacherIds: [12],
  });
  vi.mocked(db.getTeacherAssignments).mockResolvedValue([
    { assignment: { classroomId: 6 } },
  ] as any);
  expect(await canReadDocument(teacher, { studentId: 2 })).toBe(false);
  expect(await canReadDocument(teacher, { classroomId: 6 })).toBe(true);
  expect(await canReadDocument({ ...teacher, id: 12 }, { studentId: 2 })).toBe(
    true
  );
  vi.mocked(db.getStudentById).mockResolvedValue(null);
  expect(await canReadDocument(teacher, { studentId: 2 })).toBe(false);
});
