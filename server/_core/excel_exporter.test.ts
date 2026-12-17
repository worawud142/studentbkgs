import { por5WeeklyHours } from "../../shared/por5";
import { spawn } from "child_process";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";

let tmpDirs: string[] = [];

async function makeTmpDir() {
  const tmpDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "studentbkgs-excel-export-test-")
  );
  tmpDirs.push(tmpDir);
  return tmpDir;
}

afterEach(async () => {
  await Promise.all(
    tmpDirs.map(tmpDir => fs.rm(tmpDir, { recursive: true, force: true }))
  );
  tmpDirs = [];
});

async function runPythonExporter(templatePath: string, payload: any) {
  const tmpDir = await makeTmpDir();
  const outputPath = path.join(tmpDir, "output.xlsx");
  const scriptPath = path.resolve(process.cwd(), "server/_core/excel_exporter.py");

  await new Promise<void>((resolve, reject) => {
    const child = spawn("python3", [scriptPath, templatePath, outputPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stderr = "";
    child.stderr.on("data", chunk => {
      stderr += chunk.toString();
    });

    child.on("error", reject);
    child.on("close", code => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `python exporter exited with code ${code}`));
    });

    child.stdin.end(JSON.stringify(payload), "utf8");
  });
  return { outputPath };
}

async function readCells(
  outputPath: string,
  sheetName: string,
  cells: string[]
) {
  const script = `
import json
import sys
from openpyxl import load_workbook

path = sys.argv[1]
sheet_name = sys.argv[2]
cells = json.loads(sys.argv[3])
wb = load_workbook(path)
ws = wb[sheet_name]
print(json.dumps({cell: ws[cell].value for cell in cells}, ensure_ascii=False))
`;

  const result = await new Promise<string>((resolve, reject) => {
    const child = spawn("python3", ["-c", script, outputPath, sheetName, JSON.stringify(cells)], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", chunk => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", code => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `cell reader exited with code ${code}`));
    });
  });

  return JSON.parse(result) as Record<string, any>;
}

async function readCellBorder(outputPath: string, sheetName: string, cell: string) {
  const script = `
import json
import sys
from openpyxl import load_workbook

wb = load_workbook(sys.argv[1])
border = wb[sys.argv[2]][sys.argv[3]].border
print(json.dumps({"left": border.left.style, "right": border.right.style}))
`;
  const result = await new Promise<string>((resolve, reject) => {
    const child = spawn("python3", ["-c", script, outputPath, sheetName, cell], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => (stdout += chunk.toString()));
    child.stderr.on("data", chunk => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", code => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `border reader exited with code ${code}`));
    });
  });
  return JSON.parse(result) as { left: string | null; right: string | null };
}

async function readImageCount(outputPath: string, sheetName: string) {
  const script = `
import sys
from openpyxl import load_workbook

wb = load_workbook(sys.argv[1])
print(len(wb[sys.argv[2]]._images))
`;
  const result = await new Promise<string>((resolve, reject) => {
    const child = spawn("python3", ["-c", script, outputPath, sheetName], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => (stdout += chunk.toString()));
    child.stderr.on("data", chunk => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", code => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `image reader exited with code ${code}`));
    });
  });
  return Number(result);
}

describe("excel exporter", () => {
  const basePayload = {
    mode: "class",
    assignment: {
      subjectCode: "ท11101",
      subjectName: "ภาษาไทย",
      subjectCredits: "1.0",
      hoursPerWeek: por5WeeklyHours("1.0", 1),
      teacherName: "ครูผู้สอนตัวอย่าง",
      homeroomTeacherName: "นางสมหญิง ใจดี",
      homeroomTeacherNames: ["นางสมหญิง ใจดี"],
      classroomName: "ป.5/1",
      classroomLevel: "primary",
      classroomGrade: 5,
      classroomRoom: 1,
      academicYear: {
        year: 2569,
        semester: 1,
        level: "primary",
      },
    },
    students: [
      {
        id: 1,
        studentNumber: 1,
        studentCode: "1001",
        prefix: "เด็กหญิง",
        firstName: "สมใจ",
        lastName: "รักเรียน",
      },
    ],
    categories: Array.from({ length: 8 }, (_, index) => ({
      id: index + 1,
      name: `หน่วย ${index + 1}`,
      maxScore: index === 0 || index === 7 ? 100 : 0,
      order: index + 1,
      term: "midyear",
    })),
    scores: Array.from({ length: 8 }, (_, index) => ({
      studentId: 1,
      categoryId: index + 1,
      score: index === 0 || index === 7 ? 72 : 0,
    })),
    gradeResults: [
      {
        studentId: 1,
        totalScore: "72",
        grade: "3",
        result: "pass",
        attendanceHours: 0,
        totalHours: 0,
        isFinalized: true,
      },
    ],
    attendance: [],
  };

  it(
    "writes homeroom teacher and preserves assessment formulas for the primary template",
    async () => {
      const { outputPath } = await runPythonExporter(
        path.resolve(process.cwd(), "templates/academic/ปพ.5-ป.1.xlsx"),
        basePayload
      );

      const cover = await readCells(outputPath, "ปก (1)", [
        "G9",
        "E11",
        "C12",
        "E12",
        "C13",
        "E13",
      ]);
      const summary = await readCells(outputPath, "สรุปผลรวม (10)", ["C8", "Q8"]);
      const sheet = await readCells(outputPath, "คุณลักษณะ -อ่าน -สมรรถนะ(11)", [
        "C5",
        "K5",
        "M5",
        "R5",
        "T5",
        "Y5",
      ]);

      expect(cover.C12).toBe("ครูผู้สอน");
      expect(cover.G9).toBe(5);
      expect(cover.E11).toBe(2);
      expect(await readImageCount(outputPath, "ปก (1)")).toBeGreaterThan(0);
      expect(cover.E12).toBe("ครูผู้สอนตัวอย่าง");
      expect(cover.C13).toBe("ครูประจำชั้น");
      expect(cover.E13).toBe("นางสมหญิง ใจดี");
      expect(summary.C8).toBe(72);
      expect(summary.Q8).toBe("=SUM(C8:P8)");
      expect(sheet.C5).toBe("=K5");
      expect(sheet.K5).toContain("'สรุปผลรวม (10)'!Q8");
      expect(sheet.M5).toBe("=R5");
      expect(sheet.R5).toContain("'สรุปผลรวม (10)'!Q8");
      expect(sheet.T5).toBe("=Y5");
      expect(sheet.Y5).toContain("'สรุปผลรวม (10)'!Q8");
    },
    20000
  );

  it(
    "writes homeroom teacher and preserves assessment formulas for the secondary template",
    async () => {
      const payload = {
        ...basePayload,
        assignment: {
          ...basePayload.assignment,
          classroomLevel: "secondary",
          classroomName: "ม.2/1",
          classroomGrade: 2,
          subjectCode: "ท22101",
          subjectName: "ภาษาไทย",
          homeroomTeacherName: "นางสาวกาญจนา คำดี",
          homeroomTeacherNames: [
            "นางสาวกาญจนา คำดี",
            "นายปรีชา ใจดี",
            "นางสาวมาลี สอนดี",
          ],
        },
      };

      const { outputPath } = await runPythonExporter(
        path.resolve(process.cwd(), "templates/academic/ปพ.5-ม2.xlsx"),
        payload
      );

      const cover = await readCells(outputPath, "ปก (1)", [
        "G9",
        "E11",
        "C12",
        "E12",
        "C13",
        "E13",
        "C14",
        "E14",
        "J13",
        "L13",
      ]);
      const summary = await readCells(outputPath, "สรุปผลรวม (8)", ["J7", "Q7"]);
      const sheet = await readCells(outputPath, "คุณลักษณะ อ่าน สมรรถนะ (9)", [
        "C5",
        "K5",
        "M5",
        "R5",
        "T5",
        "Y5",
      ]);

      expect(cover.C12).toBe("ครูผู้สอน");
      expect(cover.G9).toBe(2);
      expect(cover.E11).toBe(2);
      expect(await readImageCount(outputPath, "ปก (1)")).toBeGreaterThan(0);
      expect(cover.E12).toBe("ครูผู้สอนตัวอย่าง");
      expect(cover.C13).toBe("ครูที่ปรึกษา");
      expect(cover.E13).toBe("นางสาวกาญจนา คำดี");
      expect(cover.C14).toBe("ครูที่ปรึกษา");
      expect(cover.E14).toBe("นายปรีชา ใจดี");
      expect(cover.J13).toBe("ครูที่ปรึกษา");
      expect(cover.L13).toBe("นางสาวมาลี สอนดี");
      expect(summary.J7).toBe(72);
      expect(summary.Q7).toBe("=SUM(C7:P7)");
      expect(sheet.C5).toBe("=K5");
      expect(sheet.K5).toContain("'สรุปผลรวม (8)'!Q7");
      expect(sheet.K5).not.toContain("'สรุปผลรวม (8)'!J7");
      expect(sheet.M5).toBe("=R5");
      expect(sheet.R5).toContain("'สรุปผลรวม (8)'!Q7");
      expect(sheet.T5).toBe("=R5");
      expect(sheet.Y5).toBe("=_xlfn.MODE.MULT(T5:X5)");
    },
    20000
  );

  it.each([
    {
      name: "primary",
      template: path.resolve(process.cwd(), "templates/academic/ปพ.5-ป.1.xlsx"),
      assignment: basePayload.assignment,
    },
    {
      name: "secondary",
      template: path.resolve(process.cwd(), "templates/academic/ปพ.5-ม2.xlsx"),
      assignment: {
        ...basePayload.assignment,
        classroomLevel: "secondary",
        classroomName: "ม.2/1",
        classroomGrade: 2,
        subjectCode: "ท22101",
      },
    },
  ])(
    "maps consecutive attendance sheets to the correct month for $name templates",
    async ({ template, assignment }) => {
      const { outputPath } = await runPythonExporter(template, {
        ...basePayload,
        assignment,
        attendance: [
          {
            studentId: 1,
            date: "2026-06-10",
            status: "present",
          },
          {
            studentId: 1,
            date: "2026-07-10",
            status: "absent",
          },
        ],
      });

      const earlierSheet = await readCells(outputPath, "เวลาเรียน (2)", ["AE6"]);
      const laterSheet = await readCells(outputPath, "เวลาเรียน (3)", ["L6"]);
      const totalSheet = await readCells(outputPath, "เวลาเรียน (4)", ["AX6"]);

      if (assignment.classroomLevel === "primary") {
        const second = await readCells(outputPath, "เวลาเรียน (7)", ["AX6", "AY6"]);
        expect(second.AX6).toContain("*'ปก (1)'!E11");
        expect(second.AY6).toContain("AX6");
        expect(second.AY6).not.toContain("E11");
      }
      expect(earlierSheet.AE6).toBe("/");
      expect(laterSheet.L6).toBe("ข");
      expect(totalSheet.AX6).toContain("*'ปก (1)'!E11");
    },
    20000
  );

  it.each([
    {
      name: "primary",
      template: path.resolve(process.cwd(), "templates/academic/ปพ.5-ป.1.xlsx"),
      assignment: basePayload.assignment,
      unitSheet: "ภาค1(8)",
      unitCell: "F42",
      summarySheet: "สรุปผลรวม (10)",
      summaryCell: "Q43",
      assessmentSheet: "คุณลักษณะ -อ่าน -สมรรถนะ(11)",
    },
    {
      name: "secondary",
      template: path.resolve(process.cwd(), "templates/academic/ปพ.5-ม2.xlsx"),
      assignment: {
        ...basePayload.assignment,
        classroomLevel: "secondary",
        classroomName: "ม.2/1",
        classroomGrade: 2,
        subjectCode: "ท22101",
      },
      unitSheet: "หน่วย 1,4 (5)",
      unitCell: "H41",
      summarySheet: "สรุปผลรวม (8)",
      summaryCell: "Q42",
      assessmentSheet: "คุณลักษณะ อ่าน สมรรถนะ (9)",
    },
  ])(
    "extends formulas through the last student row for $name templates",
    async ({
      template,
      assignment,
      unitSheet,
      unitCell,
      summarySheet,
      summaryCell,
      assessmentSheet,
    }) => {
      const students = Array.from({ length: 36 }, (_, index) => ({
        ...basePayload.students[0],
        id: index + 1,
        studentNumber: index + 1,
        studentCode: `${1001 + index}`,
        firstName: `นักเรียน${index + 1}`,
      }));
      const { outputPath } = await runPythonExporter(template, {
        ...basePayload,
        assignment,
        students,
        scores: [],
        attendance: [],
      });

      const attendance = await readCells(outputPath, "เวลาเรียน (4)", ["AX41"]);
      const attendanceBorder = await readCellBorder(
        outputPath,
        "เวลาเรียน (4)",
        "AX41"
      );
      const unit = await readCells(outputPath, unitSheet, [unitCell]);
      const summary = await readCells(outputPath, summarySheet, [summaryCell]);
      const assessment = await readCells(outputPath, assessmentSheet, ["K40"]);
      const result = await readCells(outputPath, "ผลการเรียน", ["C44"]);

      expect(attendance.AX41).toContain("41");
      expect(attendanceBorder.left).toBeTruthy();
      expect(unit[unitCell]).toContain(unitCell.replace(/^[A-Z]+/, ""));
      expect(summary[summaryCell]).toContain(summaryCell.replace(/^[A-Z]+/, ""));
      expect(assessment.K40).toContain(summaryCell);
      expect(result.C44).toContain("B41");
    },
    30000
  );
});
