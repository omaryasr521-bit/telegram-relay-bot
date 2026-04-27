import { Bot, GrammyError, HttpError } from "grammy";
import { db, workerBotsTable, type WorkerBot } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "../lib/logger";

export interface WorkerBotInstance {
  record: WorkerBot;
  bot: Bot;
}

const cache = new Map<number, Bot>();

function makeBot(token: string): Bot {
  return new Bot(token);
}

export async function getActiveWorkerBots(): Promise<WorkerBotInstance[]> {
  const records = await db
    .select()
    .from(workerBotsTable)
    .where(eq(workerBotsTable.isActive, true))
    .orderBy(workerBotsTable.id);

  const result: WorkerBotInstance[] = [];
  for (const record of records) {
    let bot = cache.get(record.id);
    if (!bot) {
      bot = makeBot(record.token);
      cache.set(record.id, bot);
    }
    result.push({ record, bot });
  }
  return result;
}

export async function addWorkerBot(
  token: string,
): Promise<{ ok: true; bot: WorkerBot } | { ok: false; error: string }> {
  const trimmed = token.trim();
  if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(trimmed)) {
    return { ok: false, error: "صيغة التوكن غير صحيحة" };
  }
  const existing = await db
    .select()
    .from(workerBotsTable)
    .where(eq(workerBotsTable.token, trimmed))
    .limit(1);
  if (existing[0]) {
    return { ok: false, error: "هذا البوت مضاف مسبقاً" };
  }

  let username: string | null = null;
  try {
    const bot = makeBot(trimmed);
    const me = await bot.api.getMe();
    username = me.username ?? null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `فشل التحقق من البوت: ${msg}` };
  }

  const inserted = await db
    .insert(workerBotsTable)
    .values({ token: trimmed, username })
    .returning();
  return { ok: true, bot: inserted[0]! };
}

export async function removeWorkerBot(idOrUsername: string): Promise<boolean> {
  const cleaned = idOrUsername.replace(/^@/, "").trim();
  const isNum = /^\d+$/.test(cleaned);
  let deleted: WorkerBot[] = [];
  if (isNum) {
    deleted = await db
      .delete(workerBotsTable)
      .where(eq(workerBotsTable.id, Number(cleaned)))
      .returning();
  } else {
    deleted = await db
      .delete(workerBotsTable)
      .where(eq(workerBotsTable.username, cleaned))
      .returning();
  }
  for (const d of deleted) cache.delete(d.id);
  return deleted.length > 0;
}

export async function listWorkerBots(): Promise<WorkerBot[]> {
  return db
    .select()
    .from(workerBotsTable)
    .orderBy(workerBotsTable.id);
}

export function describeBotError(err: unknown): {
  isFloodWait: boolean;
  retryAfter: number;
  message: string;
} {
  if (err instanceof GrammyError) {
    const params = err.parameters as { retry_after?: number } | undefined;
    if (params?.retry_after) {
      return {
        isFloodWait: true,
        retryAfter: params.retry_after,
        message: err.description,
      };
    }
    return { isFloodWait: false, retryAfter: 0, message: err.description };
  }
  if (err instanceof HttpError) {
    return { isFloodWait: false, retryAfter: 0, message: err.message };
  }
  return {
    isFloodWait: false,
    retryAfter: 0,
    message: err instanceof Error ? err.message : String(err),
  };
}
