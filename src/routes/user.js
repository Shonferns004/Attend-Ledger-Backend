import {
  checkStudent,
  me,
  requestTeacherChallenge,
  verifyTeacherWallet,
} from "../controllers/user.js";


export const userRoutes = async (fastify, options) => {
  fastify.post("/login", checkStudent);
  fastify.post("/teacher/auth/challenge", requestTeacherChallenge);
  fastify.post("/teacher/auth/verify", verifyTeacherWallet);
};

userRoutes.meHandler = me;
