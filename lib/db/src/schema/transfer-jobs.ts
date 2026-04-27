import {
  pgTable,
  text,
  integer,
  bigint,
  serial,
  timestamp,
  varchar,
} from "drizzle-orm/pg-core";

export const transferJobsTable = pgTable("transfer_jobs", {
  id: serial("id").primaryKey(),
  sourceChatId: bigint("source_chat_id", { mode: "bigint" }).notNull(),
  sourceTitle: text("source_title"),
  targetChatId: bigint("target_chat_id", { mode: "bigint" }).notNull(),
  targetTitle: text("target_title"),
  startId: integer("start_id").default(1).notNull(),
  endId: integer("end_id"),
  lastProcessedId: integer("last_processed_id").default(0).notNull(),
  status: varchar("status", { length: 20 }).default("idle").notNull(),
  copiedCount: integer("copied_count").default(0).notNull(),
  skippedCount: integer("skipped_count").default(0).notNull(),
  errorCount: integer("error_count").default(0).notNull(),
  currentBotIndex: integer("current_bot_index").default(0).notNull(),
  messagesPerBatch: integer("messages_per_batch").default(50).notNull(),
  delayMs: integer("delay_ms").default(3000).notNull(),
  ownerChatId: bigint("owner_chat_id", { mode: "bigint" }).notNull(),
  errorMessage: text("error_message"),
  lastReportAt: timestamp("last_report_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export type TransferJob = typeof transferJobsTable.$inferSelect;
