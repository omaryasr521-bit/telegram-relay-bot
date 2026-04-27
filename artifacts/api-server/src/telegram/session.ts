import { db, appSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

const SESSION_KEY = "userbot_session";

export async function loadSessionString(): Promise<string> {
  const result = await db
    .select()
    .from(appSettingsTable)
    .where(eq(appSettingsTable.key, SESSION_KEY))
    .limit(1);
  return result[0]?.value ?? "";
}

export async function saveSessionString(value: string): Promise<void> {
  await db
    .insert(appSettingsTable)
    .values({ key: SESSION_KEY, value })
    .onConflictDoUpdate({
      target: appSettingsTable.key,
      set: { value, updatedAt: new Date() },
    });
}

export async function clearSessionString(): Promise<void> {
  await db
    .delete(appSettingsTable)
    .where(eq(appSettingsTable.key, SESSION_KEY));
}
