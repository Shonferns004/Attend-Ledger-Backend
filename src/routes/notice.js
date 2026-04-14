import { createNotice, listNotices } from "../controllers/notice.js";

export const noticeRoutes = async (fastify) => {
  fastify.get("/notices", listNotices);
  fastify.post("/notices", createNotice);
};
