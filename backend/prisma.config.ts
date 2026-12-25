import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "src/lib/db/schema.prisma",
  migrations: { path: "src/lib/db/migrations" },
  datasource: {
    url: env("DIRECT_DATABASE_URL"),
  },
});
