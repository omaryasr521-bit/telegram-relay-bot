import {
  pgTable,
  text,
  serial,
  timestamp,
  boolean,
} from "drizzle-orm/pg-core";

export const workerBotsTable = pgTable("worker_bots", {
  id: serial("id").primaryKey(),
  token: text("token").notNull().unique(),
  username: text("username"),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type WorkerBot = typeof workerBotsTable.$inferSelect;
