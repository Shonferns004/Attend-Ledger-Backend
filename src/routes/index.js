import { verifyAuth } from "../controllers/user.js";
import { aiRoutes } from "./ai.js";
import { attendanceRoutes } from "./attendance.js";
import { noticeRoutes } from "./notice.js";
import { userRoutes } from "./user.js";

const prefix = "/api";

export const registerRoutes = async (fastify) => {
  fastify.register(attendanceRoutes, { prefix });
  fastify.register(aiRoutes, { prefix });
  fastify.register(noticeRoutes, { prefix });
  fastify.register(userRoutes, { prefix });

  fastify.register(
    async (protectedFastify) => {
      protectedFastify.addHook("preHandler", verifyAuth);

      protectedFastify.get("/me", userRoutes.meHandler);
    },
    { prefix },
  );
};
