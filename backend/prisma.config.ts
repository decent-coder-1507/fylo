import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "src/lib/db/schema.prisma",
  migrations: { path: "src/lib/db/migrations" },
  datasource: {
    // Only needed when DATABASE_URL goes through a connection pooler
    url: process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL,
  },
});
