import { aiChat } from "../controllers/ai.js";
import { verifyAuth } from "../controllers/user.js";

export const aiRoutes = async (fastify) => {
  fastify.register(
    async (protectedFastify) => {
      protectedFastify.addHook("preHandler", verifyAuth);
      protectedFastify.post("/ai/chat", aiChat);
    },
    { prefix: "" },
  );
};
