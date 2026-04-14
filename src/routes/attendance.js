import {
  addAttendance,
  createSubjectCatalogEntry,
  createGraceRequest,
  getBlockchainOverview,
  getGraceRequestsForAdmin,
  getMyAttendance,
  getMyGraceRequests,
  getOverllAttendance,
  getStudentsList,
  getStudentStatus,
  getSubjects,
  getTeacherSessionHistory,
  registerStudent,
  reviewGraceRequest,
  startSession,
  submitAttendance,
} from "../controllers/attendance.js";
import { getStudents, verifyAuth, verifyTeacherAuth } from "../controllers/user.js";

export const attendanceRoutes = async (fastify, options) => {
  fastify.get("/get-user", getStudents);
  fastify.post("/register-student", registerStudent);
  fastify.post("/submit-attendance", submitAttendance);
  fastify.get("/subjects", getSubjects);
  fastify.get("/admin/subjects", getSubjects);
  fastify.post("/admin/subjects", createSubjectCatalogEntry);
  fastify.get("/my-attendance/:wallet", getMyAttendance);
  fastify.get("/admin/attendance-ranking", getStudentsList);
  fastify.get("/admin/grace-requests", getGraceRequestsForAdmin);
  fastify.post("/admin/grace-requests/:id/review", reviewGraceRequest);
  fastify.get("/overall-attendance/:wallet", getOverllAttendance);
  fastify.get("/student/:wallet", getStudents);
  fastify.register(
    async (studentFastify) => {
      studentFastify.addHook("preHandler", verifyAuth);

      studentFastify.get("/grace-requests/mine", getMyGraceRequests);
      studentFastify.post("/grace-requests", createGraceRequest);
    },
    { prefix: "" },
  );

  fastify.register(
    async (teacherFastify) => {
      teacherFastify.addHook("preHandler", verifyTeacherAuth);

      teacherFastify.post("/start-session", startSession);
      teacherFastify.get("/teacher/participants", getStudentsList);
      teacherFastify.get("/attendance/:subjectId/:sessionId", addAttendance);
      teacherFastify.get("/student-stats/:subjectId/:wallet", getStudentStatus);
      teacherFastify.get("/teacher/session-history", getTeacherSessionHistory);
      teacherFastify.get("/blockchain/overview", getBlockchainOverview);
    },
    { prefix: "" },
  );
};
