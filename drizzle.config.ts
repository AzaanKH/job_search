import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/lib/db-schema.ts",
  out: "./drizzle",
  dialect: "sqlite",
  dbCredentials: {
    url: process.env.JOB_SEARCH_DB_PATH ?? "./data/job-search.sqlite",
  },
  strict: true,
  verbose: true,
});
