import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { getSessionCookieOptions } from "./_core/cookies";
import { canReadDocument } from "./_core/documentAccess";
import { ENV } from "./_core/env";
import { notifyOwner } from "./_core/notification";
import { systemRouter } from "./_core/systemRouter";
import { importStudentsFromWorkbook } from "./_core/studentImport";
import { sdk } from "./_core/sdk";
import { verifyPassword } from "./_core/password";
import {
  adminProcedure,
  editorProcedure,
  protectedProcedure,
  publicProcedure,
  router,
} from "./_core/trpc";
import {
  createAcademicYear,
  invalidateAdminSessions,
  closeAcademicYear,
  createClassroom,
  createExportedDocument,
  createScoreCategory,
  createAssignmentSubmission,
  createStudent,
  createSubject,
  createTeachingAssignment,
  createTeachingScheduleSlot,
  createTeacherAccount,
  deleteClassroom,
  deleteAcademicYear,
  deleteAttendanceForStudentDate,
  deleteScoreCategory,
  deleteStudent,
  deleteSubject,
  deleteTeacherAccount,
  deleteTeachingAssignment,
  deleteTeachingScheduleSlot,
  getAcademicYears,
  getActiveAcademicYear,
  getAllTeachingAssignments,
  getAllTeacherProfiles,
  getAllUsers,
  getAssignmentById,
  getAttendanceByAssignment,
  getAttendanceByAssignmentAndDate,
  getAttendanceDatesByAssignment,
  getAttendanceHistoryForStudent,
  getAttendanceSession,
  getAttendanceSummary,
  getClassroomById,
  getClassrooms,
  getExportedDocuments,
  getPor6ClassroomReports,
  getPor6StudentReport,
  getGradeResults,
  getScoreCategories,
  getScoresByAssignment,
  getAssignmentAnswerKeys,
  getAssignmentSubmissions,
  getStudentById,
  getStudentGradeResults,
  getStudentsByClassroom,
  replaceAttendanceForDate,
  getSubjectById,
  getSubjects,
  getTeacherAssignments,
  getTeacherProfile,
  getSchoolSettings,
  getTeachingScheduleSlotById,
  getTeachingScheduleSlots,
  getQrScanDevices,
  getQrScanDeviceById,
  getQrScanLogs,
  closeActiveQrScanSession,
  setActiveAcademicYear,
  setClassroomHomeroomTeachers,
  setTeacherHomeroomClassrooms,
  updateAcademicYear,
  updateClassroom,
  updateScoreCategory,
  updateStudent,
  updateSubject,
  updateTeachingAssignment,
  updateTeachingScheduleSlot,
  updateTeacherAccount,
  updateQrScanDevice,
  createQrScanDevice,
  deleteQrScanDevice,
  rotateQrScanDeviceToken,
  upsertGradeResult,
  upsertAssignmentAnswerKey,
  upsertUser,
  upsertTeacherProfile,
  updateUserRole,
  resolveLoginUser,
  updateTeacherPassword,
  upsertAttendance,
  upsertScoresBatch,
  updateSchoolSettings,
  upsertPor6Assessment,
  updatePor6ClassroomActivities,
  reviewAssignmentSubmission,
} from "./db";
import { storagePut } from "./storage";
import { invokeLLM } from "./_core/llm";
import { collectQrCandidateValues } from "../shared/qr";

type BoardingPassVisionResult = {
  detectedAnswers: Record<string, string>;
  confidence: number;
  feedback: string;
};

function parseJsonObject(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("AI did not return JSON");
    return JSON.parse(match[0]);
  }
}

async function analyzeBoardingPassImage(
  imageDataUrl: string
): Promise<BoardingPassVisionResult> {
  try {
    const result = await invokeLLM({
      messages: [
        {
          role: "system",
          content:
            "You read Thai student network boarding pass worksheets. Return only JSON.",
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Inspect the worksheet image. Read only the handwritten/filled answers inside the eight boxes labeled Pin 1 through Pin 8. Do not infer answers from the T568B title. If a box is blank or unreadable, return an empty string. Return JSON with detectedAnswers keys pin1..pin8, confidence from 0 to 1, and a short Thai feedback string.",
            },
            {
              type: "image_url",
              image_url: { url: imageDataUrl, detail: "high" },
            },
          ],
        },
      ],
      responseFormat: {
        type: "json_schema",
        json_schema: {
          name: "boarding_pass_detection",
          strict: false,
          schema: {
            type: "object",
            properties: {
              detectedAnswers: {
                type: "object",
                properties: Object.fromEntries(
                  Array.from({ length: 8 }, (_, index) => [
                    `pin${index + 1}`,
                    { type: "string" },
                  ])
                ),
                additionalProperties: false,
              },
              confidence: { type: "number" },
              feedback: { type: "string" },
            },
            required: ["detectedAnswers", "confidence", "feedback"],
          },
        },
      },
    });
    const content = result.choices[0]?.message?.content;
    const parsed =
      typeof content === "string"
        ? parseJsonObject(content)
        : content && "text" in content[0]
          ? parseJsonObject(content[0].text)
          : {};
    const answers = parsed?.detectedAnswers ?? {};
    return {
      detectedAnswers: Object.fromEntries(
        Array.from({ length: 8 }, (_, index) => {
          const key = `pin${index + 1}`;
          return [key, String(answers[key] ?? "")];
        })
      ),
      confidence: Math.max(0, Math.min(1, Number(parsed?.confidence ?? 0))),
      feedback: String(parsed?.feedback ?? ""),
    };
  } catch (error) {
    return {
      detectedAnswers: Object.fromEntries(
        Array.from({ length: 8 }, (_, index) => [`pin${index + 1}`, ""])
      ),
      confidence: 0,
      feedback:
        error instanceof Error
          ? `AI ยังตรวจไม่ได้: ${error.message}`
          : "AI ยังตรวจไม่ได้",
    };
  }
}

export const appRouter = router({
  system: systemRouter,
  schoolSettings: router({
    get: protectedProcedure.query(async () => getSchoolSettings()),
    update: adminProcedure
      .input(
        z.object({
          schoolName: z.string().min(1),
          officeName: z.string().optional(),
          schoolLogoUrl: z
            .string()
            .trim()
            .refine(
              value =>
                value === "" ||
                /^https?:\/\//i.test(value) ||
                value.startsWith("data:image/"),
              "กรุณาใช้ URL รูปภาพที่ขึ้นต้นด้วย http://, https:// หรือ data:image/"
            )
            .optional(),
          homeroomTeacherName: z.string().optional(),
          academicHeadName: z.string().optional(),
          directorName: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => updateSchoolSettings(input as any)),
  }),
  auth: router({
    me: publicProcedure.query(({ ctx }) => ctx.user ? { ...ctx.user, passwordHash: null } : null),
    changeAdminPassword: adminProcedure
      .input(z.object({
        currentPassword: z.string().min(1).max(4096),
        newPassword: z.string().min(12).max(128),
      }).strict())
      .mutation(async ({ ctx, input }) => {
        if (input.newPassword.trim() !== input.newPassword || input.currentPassword === input.newPassword) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "ใช้รหัสใหม่ที่ต่างจากเดิมและไม่มีช่องว่างหัวท้าย" });
        }
        const status = await sdk.changeAdminPassword(ctx.user, input.currentPassword, input.newPassword);
        if (status !== "changed") {
          const messages = {
            not_linked: "บัญชีนี้ไม่ได้เชื่อมกับผู้ดูแลระบบใน Supabase",
            invalid_password: "รหัสผ่านปัจจุบันไม่ถูกต้อง",
            rejected: "ระบบไม่รับรหัสผ่านนี้ กรุณาใช้รหัสใหม่ที่เดายากขึ้น",
            unavailable: "ยังยืนยันผลการเปลี่ยนรหัสผ่านไม่ได้ กรุณาลองเข้าสู่ระบบใหม่",
          };
          throw new TRPCError({
            code: status === "unavailable" ? "SERVICE_UNAVAILABLE" : "BAD_REQUEST",
            message: messages[status],
          });
        }
        const sessionsRevoked = await invalidateAdminSessions(ctx.user.openId)
          .then(() => true, () => false);
        ctx.res.clearCookie(COOKIE_NAME, { ...getSessionCookieOptions(ctx.req), maxAge: -1 });
        return { sessionsRevoked };
      }),
    supabaseLogin: publicProcedure
      .input(
        z.object({ email: z.string().email(), password: z.string().min(1) })
      )
      .mutation(async ({ ctx, input }) => {
        if (!ENV.supabaseUrl || !ENV.supabaseAnonKey) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "ยังไม่ได้ตั้งค่า SUPABASE_URL และ SUPABASE_ANON_KEY บน server",
          });
        }

        let result: Awaited<ReturnType<typeof sdk.loginSupabaseWithEmail>>;
        try {
          result = await sdk.loginSupabaseWithEmail(
            input.email,
            input.password
          );
        } catch (error) {
          if (isAuthRetryableFetchError(error)) {
            console.error("[Auth] Supabase sign-in unavailable", {
              status: error.status,
            });
            throw new TRPCError({
              code: "SERVICE_UNAVAILABLE",
              message: "ติดต่อระบบยืนยันตัวตนแอดมินไม่ได้ กรุณาลองใหม่ภายหลัง",
            });
          }
          const message =
            error instanceof Error
              ? error.message
              : "เข้าสู่ระบบ Supabase ไม่สำเร็จ";
          throw new TRPCError({ code: "UNAUTHORIZED", message });
        }

        if (!result?.session) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message:
              "Supabase ไม่ได้ส่ง session กลับมา กรุณาตรวจอีเมลและรหัสผ่าน",
          });
        }

        const user =
          result.user ??
          (await sdk.authenticateSupabaseRequest(
            (result.session as { access_token: string }).access_token
          ));
        if (!user) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message:
              "เข้าสู่ระบบ Supabase สำเร็จ แต่ระบบยังอ่าน/บันทึกผู้ใช้ในฐานข้อมูลไม่ได้ กรุณาตรวจ DATABASE_URL",
          });
        }

        const sessionToken = await sdk.createSessionToken(user.openId, {
          name: user.name || "",
          expiresInMs: ONE_YEAR_MS,
          adminRevision: ENV.isolated ? user.updatedAt.getTime() : undefined,
        });

        const cookieOptions = getSessionCookieOptions(ctx.req);
        ctx.res.cookie(COOKIE_NAME, sessionToken, {
          ...cookieOptions,
          maxAge: ONE_YEAR_MS,
        });

        return { success: true, user: { ...user, passwordHash: null },
          session: ENV.isolated ? null : result.session, sessionToken };
      }),
    localLogin: publicProcedure
      .input(
        z.object({ username: z.string().min(1), password: z.string().min(1) })
      )
      .mutation(async ({ ctx, input }) => {
        if (!ENV.databaseUrl) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "ยังไม่ได้ตั้งค่า DATABASE_URL บน server",
          });
        }

        let user: Awaited<ReturnType<typeof resolveLoginUser>>["user"];
        try {
          ({ user } = await resolveLoginUser(input.username));
        } catch (error) {
          // Drizzle wraps the PostgreSQL error in the cause of its query error.
          const databaseError =
            error instanceof Error ? (error.cause ?? error) : error;
          const code =
            databaseError instanceof Error &&
            "code" in databaseError &&
            typeof databaseError.code === "string" &&
            /^[A-Z0-9_]+$/.test(databaseError.code)
              ? databaseError.code
              : "UNKNOWN";
          const tenantMissing =
            code === "XX000" &&
            databaseError instanceof Error &&
            /tenant(?:\/user| or user)?\b.*not found/i.test(databaseError.message);
          console.error("[Auth] Teacher account lookup failed", {
            code: tenantMissing ? "POOLER_TENANT_NOT_FOUND" : code,
          });
          throw new TRPCError({
            code: "SERVICE_UNAVAILABLE",
            message:
              "ระบบอ่านข้อมูลบัญชีครูไม่ได้ในขณะนี้ กรุณาลองใหม่ภายหลังหรือติดต่อผู้ดูแลระบบ",
          });
        }

        if (!user) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message:
              "ไม่พบบัญชีครู/ผู้ตรวจสอบนี้ กรุณาให้แอดมินสร้างบัญชีในหน้าแอดมินก่อน",
          });
        }

        if (user.role === "admin") {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "กรุณาใช้บัญชีผู้ดูแลระบบสำหรับแอดมิน",
          });
        }

        if (!user.passwordHash) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message:
              "บัญชีนี้ยังไม่มีรหัสผ่าน กรุณาให้แอดมินตั้งรหัสผ่านในหน้าแอดมินก่อน",
          });
        }

        if (!verifyPassword(input.password, user.passwordHash)) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "รหัสครูหรือรหัสผ่านไม่ถูกต้อง",
          });
        }

        const sessionToken = await sdk.createSessionToken(user.openId, {
          name: user.name || "",
          expiresInMs: ONE_YEAR_MS,
        });

        const cookieOptions = getSessionCookieOptions(ctx.req);
        ctx.res.cookie(COOKIE_NAME, sessionToken, {
          ...cookieOptions,
          maxAge: ONE_YEAR_MS,
        });

        return { success: true, user: { ...user, passwordHash: null }, sessionToken };
      }),
    devLogin: publicProcedure
      .input(
        z.object({
          preset: z.enum(["teacher", "admin", "reviewer"]).default("teacher"),
        })
      )
      .mutation(async ({ ctx, input }) => {
        if (ENV.isProduction) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Dev login is disabled in production",
          });
        }

        const preset =
          input.preset === "admin"
            ? {
                openId: "dev-admin",
                name: "Demo Admin",
                email: "admin@demo.local",
                loginMethod: "dev",
                role: "admin" as const,
              }
            : input.preset === "reviewer"
              ? {
                  openId: "dev-reviewer",
                  name: "Demo Reviewer",
                  email: "reviewer@demo.local",
                  loginMethod: "dev",
                  role: "reviewer" as const,
                }
              : {
                  openId: "dev-teacher",
                  name: "Demo Teacher",
                  email: "teacher@demo.local",
                  loginMethod: "dev",
                  role: "teacher" as const,
                };

        try {
          await upsertUser({
            openId: preset.openId,
            name: preset.name,
            email: preset.email,
            loginMethod: preset.loginMethod,
            role: preset.role,
            lastSignedIn: new Date(),
          });
        } catch (error) {
          // Dev login should still work even if the database is temporarily unavailable.
          console.warn("[Auth] Dev login skipped user upsert:", error);
        }

        const sessionToken = await sdk.createSessionToken(preset.openId, {
          name: preset.name,
          expiresInMs: ONE_YEAR_MS,
        });

        const cookieOptions = getSessionCookieOptions(ctx.req);
        ctx.res.cookie(COOKIE_NAME, sessionToken, {
          ...cookieOptions,
          maxAge: ONE_YEAR_MS,
        });

        return { success: true, preset: input.preset } as const;
      }),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),

  // ─── Teacher Profile ───────────────────────────────────────────────────────
  teacher: router({
    myProfile: protectedProcedure.query(async ({ ctx }) => {
      try {
        return await getTeacherProfile(ctx.user.id);
      } catch (error) {
        console.warn(
          "[Teacher] Failed to load profile, falling back to empty state:",
          error
        );
        return null;
      }
    }),
    upsertProfile: protectedProcedure
      .input(
        z.object({
          teacherCode: z.string().optional(),
          prefix: z.string().optional(),
          firstName: z.string().min(1),
          lastName: z.string().min(1),
          phone: z.string().optional(),
          teachingLevel: z.enum(["primary", "secondary", "both"]),
          isHomeroom: z.boolean().default(false),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const isNew = !(await getTeacherProfile(ctx.user.id));
        const id = await upsertTeacherProfile({
          ...input,
          userId: ctx.user.id,
        });
        if (isNew) {
          await notifyOwner({
            title: "ครูใหม่เข้าสู่ระบบ",
            content: `ครู ${input.prefix || ""}${input.firstName} ${input.lastName} ได้สร้างโปรไฟล์ในระบบแล้ว`,
          }).catch(() => {});
        }
        return { id };
      }),
    allProfiles: adminProcedure.query(async () => {
      try {
        return await getAllTeacherProfiles();
      } catch (error) {
        console.warn("[Teacher] Failed to load teacher profiles:", error);
        return [];
      }
    }),
    allUsers: adminProcedure.query(async () => {
      try {
        return await getAllUsers();
      } catch (error) {
        console.warn("[Teacher] Failed to load users:", error);
        return [];
      }
    }),
    updateUserRole: adminProcedure
      .input(
        z.object({
          userId: z.number(),
          role: z.enum(["teacher", "admin", "reviewer"]),
        })
      )
      .mutation(async ({ input }) => {
        await updateUserRole(input.userId, input.role);
        return { success: true };
      }),
    createAccount: adminProcedure
      .input(
        z.object({
          teacherCode: z.string().min(1),
          password: z.string().min(6),
          email: z.string().email().optional().or(z.literal("")),
          prefix: z.string().optional(),
          firstName: z.string().min(1),
          lastName: z.string().min(1),
          phone: z.string().optional(),
          teachingLevel: z.enum(["primary", "secondary", "both"]),
          isHomeroom: z.boolean().default(false),
          homeroomClassroomIds: z.array(z.number()).optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { homeroomClassroomIds, ...teacherInput } = input;
        const result = await createTeacherAccount({
          teacherCode: teacherInput.teacherCode,
          password: teacherInput.password,
          email: teacherInput.email || undefined,
          prefix: teacherInput.prefix,
          firstName: teacherInput.firstName,
          lastName: teacherInput.lastName,
          phone: teacherInput.phone,
          teachingLevel: teacherInput.teachingLevel,
          isHomeroom:
            teacherInput.isHomeroom || Boolean(homeroomClassroomIds?.length),
        });
        if (homeroomClassroomIds !== undefined) {
          await setTeacherHomeroomClassrooms(
            result.userId,
            homeroomClassroomIds
          );
        }
        return result;
      }),
    updateAccount: adminProcedure
      .input(
        z.object({
          userId: z.number(),
          teacherCode: z.string().min(1),
          email: z.string().email().optional().or(z.literal("")),
          prefix: z.string().optional(),
          firstName: z.string().min(1),
          lastName: z.string().min(1),
          phone: z.string().optional(),
          teachingLevel: z.enum(["primary", "secondary", "both"]),
          isHomeroom: z.boolean().default(false),
          homeroomClassroomIds: z.array(z.number()).optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { homeroomClassroomIds, ...teacherInput } = input;
        await updateTeacherAccount(teacherInput.userId, {
          teacherCode: teacherInput.teacherCode,
          email: teacherInput.email || undefined,
          prefix: teacherInput.prefix,
          firstName: teacherInput.firstName,
          lastName: teacherInput.lastName,
          phone: teacherInput.phone,
          teachingLevel: teacherInput.teachingLevel,
          isHomeroom:
            teacherInput.isHomeroom || Boolean(homeroomClassroomIds?.length),
        });
        if (homeroomClassroomIds !== undefined) {
          await setTeacherHomeroomClassrooms(
            teacherInput.userId,
            homeroomClassroomIds
          );
        }
        return { success: true };
      }),
    deleteAccount: adminProcedure
      .input(z.object({ userId: z.number() }))
      .mutation(async ({ input }) => {
        await deleteTeacherAccount(input.userId);
        return { success: true };
      }),
    resetPassword: adminProcedure
      .input(z.object({ userId: z.number(), password: z.string().min(6) }))
      .mutation(async ({ input }) => {
        await updateTeacherPassword(input.userId, input.password);
        return { success: true };
      }),
  }),

  // ─── Academic Years ────────────────────────────────────────────────────────
  academicYear: router({
    list: protectedProcedure
      .input(z.object({ level: z.enum(["primary", "secondary"]).optional() }))
      .query(async ({ input }) => getAcademicYears(input.level)),
    getActive: protectedProcedure
      .input(z.object({ level: z.enum(["primary", "secondary"]) }))
      .query(async ({ input }) => getActiveAcademicYear(input.level)),
    create: adminProcedure
      .input(
        z
          .object({
            year: z.number().int(),
            level: z.enum(["primary", "secondary"]),
            startDate: z.string().optional(),
            endDate: z.string().optional(),
            isActive: z.boolean().default(false),
            semester: z.number().int().optional(),
          })
          .superRefine((value, ctx) => {
            if (
              value.level === "secondary" &&
              ![1, 2].includes(value.semester ?? 0)
            ) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["semester"],
                message: "กรุณาเลือกภาคเรียน 1 หรือ 2 สำหรับมัธยมศึกษา",
              });
            }
          })
      )
      .mutation(async ({ input }) => {
        const semester =
          input.level === "secondary" ? input.semester : undefined;
        const id = await createAcademicYear({
          ...input,
          semester,
          startDate: input.startDate as any,
          endDate: input.endDate as any,
        });
        if (input.isActive) await setActiveAcademicYear(id, input.level);
        return { id };
      }),
    update: adminProcedure
      .input(
        z
          .object({
            id: z.number(),
            year: z.number().int().optional(),
            level: z.enum(["primary", "secondary"]).optional(),
            startDate: z.string().optional(),
            endDate: z.string().optional(),
            isActive: z.boolean().optional(),
            semester: z.number().int().optional(),
          })
          .superRefine((value, ctx) => {
            if (
              value.level === "secondary" &&
              value.semester !== undefined &&
              ![1, 2].includes(value.semester)
            ) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["semester"],
                message: "ภาคเรียนต้องเป็น 1 หรือ 2",
              });
            }
          })
      )
      .mutation(async ({ input }) => {
        const { id, isActive, ...data } = input;
        const semester = data.level === "primary" ? undefined : data.semester;
        await updateAcademicYear(id, {
          ...data,
          semester,
          startDate: data.startDate as any,
          endDate: data.endDate as any,
        });
        if (typeof isActive === "boolean" && data.level) {
          if (isActive) await setActiveAcademicYear(id, data.level);
        }
        return { success: true };
      }),
    setActive: adminProcedure
      .input(
        z.object({ id: z.number(), level: z.enum(["primary", "secondary"]) })
      )
      .mutation(async ({ input }) => {
        await setActiveAcademicYear(input.id, input.level);
        return { success: true };
      }),
    close: adminProcedure
      .input(
        z.object({ id: z.number(), level: z.enum(["primary", "secondary"]) })
      )
      .mutation(async ({ input }) => {
        await closeAcademicYear(input.id, input.level);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await deleteAcademicYear(input.id);
        return { success: true };
      }),
  }),

  // ─── Classrooms ────────────────────────────────────────────────────────────
  classroom: router({
    list: protectedProcedure
      .input(
        z.object({
          academicYearId: z.number().optional(),
          level: z.enum(["primary", "secondary"]).optional(),
        })
      )
      .query(async ({ input }) =>
        getClassrooms(input.academicYearId, input.level)
      ),
    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => getClassroomById(input.id)),
    create: adminProcedure
      .input(
        z.object({
          name: z.string().min(1),
          level: z.enum(["primary", "secondary"]),
          grade: z.number().int().min(1).max(6),
          room: z.number().int().min(1),
          academicYearId: z.number(),
          homeroomTeacherId: z.number().optional(),
          homeroomTeacherIds: z.array(z.number()).optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { homeroomTeacherIds, ...data } = input;
        const ids = homeroomTeacherIds?.length
          ? homeroomTeacherIds
          : data.homeroomTeacherId
            ? [data.homeroomTeacherId]
            : [];
        const id = await createClassroom({
          ...data,
          homeroomTeacherId: ids[0],
        });
        await setClassroomHomeroomTeachers(id, ids);
        return { id };
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().optional(),
          level: z.enum(["primary", "secondary"]).optional(),
          grade: z.number().int().min(1).max(6).optional(),
          room: z.number().int().min(1).optional(),
          academicYearId: z.number().optional(),
          homeroomTeacherId: z.number().optional(),
          homeroomTeacherIds: z.array(z.number()).optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, homeroomTeacherIds, ...data } = input;
        const ids = homeroomTeacherIds?.length
          ? homeroomTeacherIds
          : data.homeroomTeacherId
            ? [data.homeroomTeacherId]
            : [];
        await updateClassroom(id, {
          ...data,
          homeroomTeacherId: ids[0],
        });
        if (
          homeroomTeacherIds !== undefined ||
          data.homeroomTeacherId !== undefined
        ) {
          await setClassroomHomeroomTeachers(id, ids);
        }
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await deleteClassroom(input.id);
        return { success: true };
      }),
  }),

  // ─── Subjects ─────────────────────────────────────────────────────────────
  subject: router({
    list: protectedProcedure
      .input(
        z.object({ level: z.enum(["primary", "secondary", "both"]).optional() })
      )
      .query(async ({ input }) => getSubjects(input.level)),
    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => getSubjectById(input.id)),
    create: adminProcedure
      .input(
        z.object({
          subjectCode: z.string().min(1),
          name: z.string().min(1),
          credits: z.string().optional(),
          level: z.enum(["primary", "secondary", "both"]),
          gradeGroup: z.string().optional(),
          subjectGroup: z.string().optional(),
          subjectType: z.enum(["basic", "additional"]).default("basic"),
          description: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await createSubject(input as any);
        return { id };
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          subjectCode: z.string().optional(),
          name: z.string().optional(),
          credits: z.string().optional(),
          level: z.enum(["primary", "secondary", "both"]).optional(),
          gradeGroup: z.string().optional(),
          subjectGroup: z.string().optional(),
          subjectType: z.enum(["basic", "additional"]).optional(),
          description: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await updateSubject(id, data as any);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await deleteSubject(input.id);
        return { success: true };
      }),
  }),

  // ─── Students ─────────────────────────────────────────────────────────────
  student: router({
    listByClassroom: protectedProcedure
      .input(z.object({ classroomId: z.number() }))
      .query(async ({ input }) => getStudentsByClassroom(input.classroomId)),
    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => getStudentById(input.id)),
    create: editorProcedure
      .input(
        z.object({
          studentCode: z.string().min(1),
          prefix: z.string().optional(),
          firstName: z.string().min(1),
          lastName: z.string().min(1),
          nationalId: z.string().optional(),
          birthDate: z.string().optional(),
          gender: z.enum(["male", "female"]).optional(),
          classroomId: z.number(),
          studentNumber: z.number().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await createStudent(input as any);
        return { id };
      }),
    importFromExcel: editorProcedure
      .input(
        z.object({
          classroomId: z.number(),
          fileName: z.string().min(1),
          fileContentBase64: z.string().min(1),
        })
      )
      .mutation(async ({ input }) => {
        const result = await importStudentsFromWorkbook(input);
        return { success: true, ...result };
      }),
    update: editorProcedure
      .input(
        z.object({
          id: z.number(),
          prefix: z.string().optional(),
          firstName: z.string().optional(),
          lastName: z.string().optional(),
          nationalId: z.string().optional(),
          birthDate: z.string().optional(),
          gender: z.enum(["male", "female"]).optional(),
          studentNumber: z.number().optional(),
          status: z
            .enum(["active", "transferred", "graduated", "dropped"])
            .optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await updateStudent(id, data as any);
        return { success: true };
      }),
    delete: editorProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await deleteStudent(input.id);
        return { success: true };
      }),
    gradeResults: protectedProcedure
      .input(z.object({ studentId: z.number() }))
      .query(async ({ input }) => getStudentGradeResults(input.studentId)),
  }),

  // ─── Teaching Assignments ──────────────────────────────────────────────────
  assignment: router({
    myList: protectedProcedure
      .input(
        z.object({
          academicYearId: z.number().optional(),
          includeClosed: z.boolean().optional(),
        })
      )
      .query(async ({ ctx, input }) =>
        getTeacherAssignments(
          ctx.user.id,
          input.academicYearId,
          input.includeClosed ?? false
        )
      ),
    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => getAssignmentById(input.id)),
    create: adminProcedure
      .input(
        z.object({
          teacherId: z.number(),
          subjectId: z.number(),
          classroomId: z.number(),
          academicYearId: z.number(),
          hoursPerWeek: z.number().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await createTeachingAssignment(input);
        return { id };
      }),
    listAll: adminProcedure.query(async () => getAllTeachingAssignments()),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          teacherId: z.number().optional(),
          subjectId: z.number().optional(),
          classroomId: z.number().optional(),
          academicYearId: z.number().optional(),
          hoursPerWeek: z.number().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await updateTeachingAssignment(id, data);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await deleteTeachingAssignment(input.id);
        return { success: true };
      }),
  }),

  // ─── Timetable ────────────────────────────────────────────────────────────
  timetable: router({
    list: adminProcedure
      .input(
        z.object({
          assignmentId: z.number().optional(),
          classroomId: z.number().optional(),
          activeOnly: z.boolean().optional(),
        })
      )
      .query(async ({ input }) =>
        getTeachingScheduleSlots({
          assignmentId: input.assignmentId,
          classroomId: input.classroomId,
          activeOnly: input.activeOnly,
        })
      ),
    get: adminProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => getTeachingScheduleSlotById(input.id)),
    create: adminProcedure
      .input(
        z.object({
          assignmentId: z.number(),
          dayOfWeek: z.number().int().min(0).max(6),
          startTime: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/),
          endTime: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/),
          label: z.string().optional(),
          isActive: z.boolean().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await createTeachingScheduleSlot({
          assignmentId: input.assignmentId,
          dayOfWeek: input.dayOfWeek,
          startTime: input.startTime,
          endTime: input.endTime,
          label: input.label ?? null,
          isActive: input.isActive ?? true,
        });
        return { id };
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          assignmentId: z.number().optional(),
          dayOfWeek: z.number().int().min(0).max(6).optional(),
          startTime: z
            .string()
            .regex(/^([01]?\d|2[0-3]):[0-5]\d$/)
            .optional(),
          endTime: z
            .string()
            .regex(/^([01]?\d|2[0-3]):[0-5]\d$/)
            .optional(),
          label: z.string().optional(),
          isActive: z.boolean().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await updateTeachingScheduleSlot(id, {
          ...data,
          label: data.label ?? null,
        });
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await deleteTeachingScheduleSlot(input.id);
        return { success: true };
      }),
  }),

  // ─── Attendance ────────────────────────────────────────────────────────────
  attendance: router({
    session: protectedProcedure
      .input(z.object({ assignmentId: z.number(), date: z.string() }))
      .query(async ({ input }) =>
        getAttendanceSession(input.assignmentId, input.date)
      ),
    getByDate: protectedProcedure
      .input(z.object({ assignmentId: z.number(), date: z.string() }))
      .query(async ({ input }) =>
        getAttendanceByAssignmentAndDate(input.assignmentId, input.date)
      ),
    getByAssignment: protectedProcedure
      .input(z.object({ assignmentId: z.number() }))
      .query(async ({ input }) =>
        getAttendanceByAssignment(input.assignmentId)
      ),
    history: protectedProcedure
      .input(z.object({ assignmentId: z.number(), studentId: z.number() }))
      .query(async ({ input }) =>
        getAttendanceHistoryForStudent(input.assignmentId, input.studentId)
      ),
    getDates: protectedProcedure
      .input(z.object({ assignmentId: z.number() }))
      .query(async ({ input }) =>
        getAttendanceDatesByAssignment(input.assignmentId)
      ),
    save: editorProcedure
      .input(
        z.array(
          z.object({
            assignmentId: z.number(),
            studentId: z.number(),
            date: z.string(),
            status: z.enum(["present", "absent", "late", "excused"]),
            note: z.string().optional(),
          })
        )
      )
      .mutation(async ({ ctx, input }) => {
        await replaceAttendanceForDate(
          input.map(item => ({
            ...item,
            date: new Date(`${item.date}T00:00:00.000Z`) as any,
            recordedBy: ctx.user.id,
            createdAt: new Date(),
            updatedAt: new Date(),
          }))
        );
        return { success: true };
      }),
    saveOne: editorProcedure
      .input(
        z.object({
          assignmentId: z.number(),
          studentId: z.number(),
          date: z.string(),
          status: z.enum(["present", "absent", "late", "excused"]),
          note: z.string().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await upsertAttendance({
          ...input,
          date: new Date(`${input.date}T00:00:00.000Z`) as any,
          recordedBy: ctx.user.id,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        return { success: true };
      }),
    deleteOne: editorProcedure
      .input(
        z.object({
          assignmentId: z.number(),
          studentId: z.number(),
          date: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        await deleteAttendanceForStudentDate(
          input.assignmentId,
          input.studentId,
          input.date
        );
        return { success: true };
      }),
    summary: protectedProcedure
      .input(z.object({ assignmentId: z.number(), studentId: z.number() }))
      .query(async ({ input }) =>
        getAttendanceSummary(input.assignmentId, input.studentId)
      ),
  }),

  // ─── QR Scan Boxes ───────────────────────────────────────────────────────
  qrBox: router({
    list: adminProcedure.query(async () => getQrScanDevices()),
    get: adminProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => getQrScanDeviceById(input.id)),
    logs: adminProcedure
      .input(
        z.object({
          deviceId: z.number().optional(),
          limit: z.number().int().min(1).max(200).default(50),
        })
      )
      .query(async ({ input }) =>
        getQrScanLogs({ deviceId: input.deviceId, limit: input.limit })
      ),
    create: adminProcedure
      .input(
        z.object({
          name: z.string().min(1),
          assignmentId: z.number(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const result = await createQrScanDevice({
          name: input.name,
          assignmentId: input.assignmentId,
          createdBy: ctx.user.id,
        });
        return result;
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().min(1).optional(),
          assignmentId: z.number().optional(),
          isActive: z.boolean().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await updateQrScanDevice(id, data);
        return { success: true };
      }),
    rotateToken: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const token = await rotateQrScanDeviceToken(input.id);
        return { token };
      }),
    closeSession: adminProcedure
      .input(z.object({ deviceId: z.number() }))
      .mutation(async ({ input }) => {
        await closeActiveQrScanSession(input.deviceId);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await deleteQrScanDevice(input.id);
        return { success: true };
      }),
  }),

  // ─── Scores ────────────────────────────────────────────────────────────────
  score: router({
    getCategories: protectedProcedure
      .input(z.object({ assignmentId: z.number() }))
      .query(async ({ input }) => getScoreCategories(input.assignmentId)),
    createCategory: editorProcedure
      .input(
        z.object({
          assignmentId: z.number(),
          name: z.string().min(1),
          maxScore: z.string(),
          order: z.number().optional(),
          term: z.enum(["midyear", "endyear"]).optional(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await createScoreCategory(input as any);
        return { id };
      }),
    updateCategory: editorProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().optional(),
          maxScore: z.string().optional(),
          order: z.number().optional(),
          term: z.enum(["midyear", "endyear"]).optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await updateScoreCategory(id, data as any);
        return { success: true };
      }),
    deleteCategory: editorProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await deleteScoreCategory(input.id);
        return { success: true };
      }),
    getByAssignment: protectedProcedure
      .input(z.object({ assignmentId: z.number() }))
      .query(async ({ input }) => getScoresByAssignment(input.assignmentId)),
    save: editorProcedure
      .input(
        z.array(
          z.object({
            categoryId: z.number(),
            studentId: z.number(),
            score: z.string().nullable(),
            note: z.string().optional(),
          })
        )
      )
      .mutation(async ({ ctx, input }) => {
        const result = await upsertScoresBatch(
          input.map(item => ({
            ...item,
            score: item.score as any,
            recordedBy: ctx.user.id,
          }))
        );
        return { success: true, ...result };
      }),
    getGradeResults: protectedProcedure
      .input(z.object({ assignmentId: z.number() }))
      .query(async ({ input }) => getGradeResults(input.assignmentId)),
    saveGradeResult: editorProcedure
      .input(
        z.object({
          assignmentId: z.number(),
          studentId: z.number(),
          totalScore: z.string().nullable().optional(),
          grade: z.string().optional(),
          result: z.enum(["pass", "fail", "incomplete", "exempted"]).optional(),
          attendanceHours: z.number().optional(),
          totalHours: z.number().optional(),
          isFinalized: z.boolean().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await upsertGradeResult({
          ...input,
          totalScore: input.totalScore as any,
          finalizedBy: input.isFinalized ? ctx.user.id : undefined,
          finalizedAt: input.isFinalized ? new Date() : undefined,
        });
        return { success: true };
      }),
  }),

  // ─── Smart Assignment Box ────────────────────────────────────────────────
  assignmentBox: router({
    getAnswerKeys: protectedProcedure
      .input(z.object({ categoryId: z.number() }))
      .query(async ({ input }) => getAssignmentAnswerKeys(input.categoryId)),
    saveAnswerKey: editorProcedure
      .input(
        z.object({
          id: z.number().optional(),
          assignmentId: z.number(),
          categoryId: z.number(),
          title: z.string().min(1),
          maxScore: z.string(),
          template: z.string().default("network_boarding_pass_t568b"),
          autoScoreMinConfidence: z.string().default("0.85"),
          answers: z.object({
            pins: z.array(
              z.object({
                pin: z.number().min(1).max(8),
                accepted: z.array(z.string().min(1)),
                score: z.number().optional(),
              })
            ),
          }),
          isActive: z.boolean().default(true),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const id = await upsertAssignmentAnswerKey({
          ...input,
          createdBy: ctx.user.id,
          maxScore: input.maxScore as any,
          autoScoreMinConfidence: input.autoScoreMinConfidence as any,
          answers: input.answers,
        });
        return { id };
      }),
    getSubmissions: protectedProcedure
      .input(z.object({ categoryId: z.number() }))
      .query(async ({ input }) => getAssignmentSubmissions(input.categoryId)),
    submit: editorProcedure
      .input(
        z.object({
          assignmentId: z.number(),
          categoryId: z.number(),
          answerKeyId: z.number(),
          qrRawValue: z.string().optional(),
          imageDataUrl: z.string().min(100),
        })
      )
      .mutation(async ({ input }) => {
        const assignment = await getAssignmentById(input.assignmentId);
        if (!assignment?.assignment?.classroomId) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "ไม่พบรายวิชาหรือห้องเรียน",
          });
        }

        const candidates = new Set(
          collectQrCandidateValues(input.qrRawValue ?? "")
        );
        const classroomStudents = await getStudentsByClassroom(
          assignment.assignment.classroomId
        );
        const matchedStudent =
          classroomStudents.find(
            student =>
              candidates.has(String(student.id)) ||
              candidates.has(student.studentCode)
          ) ?? null;
        const analysis = await analyzeBoardingPassImage(input.imageDataUrl);
        return createAssignmentSubmission({
          ...input,
          studentId: matchedStudent?.id ?? null,
          qrRawValue: input.qrRawValue ?? null,
          analysis,
        });
      }),
    review: editorProcedure
      .input(
        z.object({
          id: z.number(),
          score: z.string().nullable(),
          status: z.enum(["confirmed", "rejected"]),
          note: z.string().optional(),
        })
      )
      .mutation(async ({ ctx, input }) =>
        reviewAssignmentSubmission({
          ...input,
          reviewedBy: ctx.user.id,
        })
      ),
  }),

  // ─── Documents ─────────────────────────────────────────────────────────────
  por6: router({
    getStudentReport: protectedProcedure
      .input(z.object({ studentId: z.number() }))
      .query(async ({ ctx, input }) => {
        if (!(await canReadDocument(ctx.user, input))) throw new TRPCError({ code: "FORBIDDEN" });
        const report = await getPor6StudentReport(input.studentId);
        if (!report) throw new TRPCError({ code: "NOT_FOUND" });
        return report;
      }),
    getClassroomReports: protectedProcedure
      .input(z.object({ classroomId: z.number() }))
      .query(async ({ ctx, input }) => {
        if (!(await canReadDocument(ctx.user, input))) throw new TRPCError({ code: "FORBIDDEN" });
        return getPor6ClassroomReports(input.classroomId);
      }),
    saveAssessment: editorProcedure
      .input(
        z.object({
          studentId: z.number(),
          academicYearId: z.number(),
          competencies: z.record(z.string(), z.string()).optional(),
          readingThinkingWriting: z.string().optional(),
          attributes: z.record(z.string(), z.string()).optional(),
          activities: z.record(z.string(), z.string()).optional(),
          activityLabels: z.record(z.string(), z.string()).optional(),
        })
      )
      .mutation(async ({ ctx, input }) =>
        upsertPor6Assessment({ ...input, updatedBy: ctx.user.id })
      ),
    saveClassroomActivities: editorProcedure
      .input(
        z.object({
          classroomId: z.number(),
          academicYearId: z.number(),
          activities: z.record(z.string(), z.string()).optional(),
          activityLabels: z.record(z.string(), z.string()).optional(),
        })
      )
      .mutation(async ({ ctx, input }) =>
        updatePor6ClassroomActivities({ ...input, updatedBy: ctx.user.id })
      ),
  }),

  // ─── Documents ─────────────────────────────────────────────────────────────
  document: router({
    list: protectedProcedure
      .input(
        z.object({ documentType: z.enum(["por1", "por5", "por6"]).optional() })
      )
      .query(async ({ ctx, input }) =>
        getExportedDocuments(ctx.user.id, input.documentType)
      ),
    listAll: adminProcedure
      .input(
        z.object({ documentType: z.enum(["por1", "por5", "por6"]).optional() })
      )
      .query(async ({ input }) =>
        getExportedDocuments(undefined, input.documentType)
      ),
    recordExport: editorProcedure
      .input(
        z.object({
          assignmentId: z.number(),
          documentType: z.enum(["por1", "por5", "por6"]).default("por5"),
          fileUrl: z.string(),
          title: z.string().optional(),
          metadata: z.any().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const assignment = await getAssignmentById(input.assignmentId);
        if (!assignment) throw new TRPCError({ code: "NOT_FOUND" });
        const title =
          input.title ??
          `ปพ.5 ${assignment.classroom?.name ?? ""} ${assignment.subject?.name ?? ""}`.trim();
        const id = await createExportedDocument({
          documentType:
            input.documentType === "por5" ? "por6" : input.documentType,
          title,
          classroomId: assignment.assignment.classroomId,
          academicYearId: assignment.assignment.academicYearId,
          fileUrl: input.fileUrl,
          exportedBy: ctx.user.id,
          metadata: {
            documentType: input.documentType,
            assignmentId: input.assignmentId,
            subjectId: assignment.assignment.subjectId,
            subjectName: assignment.subject?.name,
            classroomName: assignment.classroom?.name,
            ...(input.metadata ?? {}),
          },
        });
        return { id };
      }),
    save: editorProcedure
      .input(
        z.object({
          documentType: z.enum(["por1", "por5", "por6"]),
          title: z.string(),
          classroomId: z.number().optional(),
          studentId: z.number().optional(),
          academicYearId: z.number(),
          fileContent: z.string(), // base64 PDF
          fileName: z.string(),
          metadata: z.any().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const { fileContent, fileName, ...rest } = input;
        const buffer = Buffer.from(fileContent, "base64");
        const fileKey = `documents/${ctx.user.id}/${Date.now()}-${fileName}`;
        const { url } = await storagePut(fileKey, buffer, "application/pdf");
        const id = await createExportedDocument({
          ...rest,
          fileUrl: url,
          fileKey,
          fileSize: buffer.length,
          exportedBy: ctx.user.id,
        });
        return { id, fileUrl: url };
      }),
  }),
});

export type AppRouter = typeof appRouter;
