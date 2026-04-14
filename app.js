import Fastify from "fastify";
import cors from "@fastify/cors";
import "dotenv/config";
import { registerRoutes } from "./src/routes/index.js";

const app = Fastify({
  logger: true,
});

await app.register(cors, {
  origin: true,
  allowedHeaders: ["Content-Type", "Authorization"],
});

await registerRoutes(app);

const start = async () => {
  try {
    await app.listen({
      port: 4000,
      host: "0.0.0.0",
    });
    console.log(`Server running on http://localhost:4000`);
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
};

start();
