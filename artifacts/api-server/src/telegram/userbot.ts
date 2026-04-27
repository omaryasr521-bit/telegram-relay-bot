import { TelegramClient, Api } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { LogLevel } from "telegram/extensions/Logger.js";
import { logger } from "../lib/logger";
import { loadSessionString, saveSessionString } from "./session";

let client: TelegramClient | null = null;
let isAuthorized = false;
let handlersRegistered = false;

export function getApiCredentials(): { apiId: number; apiHash: string } | null {
  const apiId = Number(process.env["TELEGRAM_API_ID"]);
  const apiHash = process.env["TELEGRAM_API_HASH"];
  if (!apiId || !apiHash) return null;
  return { apiId, apiHash };
}

export function getOwnerIds(): Set<bigint> {
  const ids = new Set<bigint>();
  const sources = [
    process.env["TELEGRAM_OWNER_ID"],
    process.env["TELEGRAM_OWNER_IDS"],
  ];
  for (const src of sources) {
    if (!src) continue;
    for (const part of src.split(/[,\s]+/)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      try {
        ids.add(BigInt(trimmed));
      } catch {
        /* skip invalid */
      }
    }
  }
  return ids;
}

export function isOwner(id: bigint | null | undefined): boolean {
  if (id === null || id === undefined) return false;
  return getOwnerIds().has(id);
}

export async function getUserbot(): Promise<TelegramClient | null> {
  if (client) return client;
  const creds = getApiCredentials();
  if (!creds) return null;
  const sessionString = await loadSessionString();
  client = new TelegramClient(
    new StringSession(sessionString),
    creds.apiId,
    creds.apiHash,
    {
      connectionRetries: 5,
      autoReconnect: true,
    },
  );
  client.setLogLevel(LogLevel.ERROR);
  return client;
}

export async function ensureConnected(): Promise<TelegramClient | null> {
  const c = await getUserbot();
  if (!c) return null;
  if (!c.connected) {
    await c.connect();
  }
  return c;
}

export async function isUserbotAuthorized(): Promise<boolean> {
  const c = await ensureConnected();
  if (!c) return false;
  try {
    isAuthorized = await c.isUserAuthorized();
    return isAuthorized;
  } catch {
    return false;
  }
}

export async function persistSession(): Promise<void> {
  if (!client) return;
  const session = client.session.save() as unknown as string;
  if (session) await saveSessionString(session);
}

export type RegisterHandlers = (c: TelegramClient) => Promise<void> | void;

export async function startUserbotIfReady(
  registerHandlers: RegisterHandlers,
): Promise<boolean> {
  const ok = await isUserbotAuthorized();
  if (!ok) return false;
  if (!handlersRegistered && client) {
    await registerHandlers(client);
    handlersRegistered = true;
    logger.info("Userbot handlers registered");
  }
  return true;
}

export { Api };
