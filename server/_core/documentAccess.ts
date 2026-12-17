import type { User } from "../../drizzle/schema";
import {
  getAssignmentById,
  getClassroomById,
  getStudentById,
  getTeacherAssignments,
} from "../db";

type Target = {
  assignmentId?: number;
  studentId?: number;
  classroomId?: number;
};

export function parseExportTarget(
  query: Record<string, unknown>
): Target | null {
  const { assignmentId, studentId } = query;
  if (
    query.export === undefined &&
    assignmentId === undefined &&
    studentId === undefined
  )
    return {};
  if (query.export !== "1" && query.export !== "true") return null;
  if ((assignmentId === undefined) === (studentId === undefined)) return null;
  const raw = assignmentId ?? studentId;
  if (
    typeof raw !== "string" ||
    !/^[1-9]\d*$/.test(raw) ||
    Number(raw) > 2147483647
  )
    return null;
  return assignmentId !== undefined
    ? { assignmentId: Number(raw) }
    : { studentId: Number(raw) };
}

export async function canReadDocument(
  user: Pick<User, "id" | "role">,
  target: Target
) {
  if (user.role === "admin" || user.role === "reviewer") return true;
  if (user.role !== "teacher") return false;
  if (target.assignmentId !== undefined) {
    const row = await getAssignmentById(target.assignmentId);
    return row?.assignment.teacherId === user.id;
  }
  if (target.studentId === undefined && target.classroomId === undefined)
    return true;
  const classroomId =
    target.studentId !== undefined
      ? (await getStudentById(target.studentId))?.classroomId
      : target.classroomId;
  if (!classroomId) return false;
  const room = await getClassroomById(classroomId);
  if (!room) return false;
  if (room.homeroomTeacherIds?.includes(user.id)) return true;
  const assignments = await getTeacherAssignments(user.id, undefined, true);
  return assignments.some(row => row.assignment.classroomId === classroomId);
}
