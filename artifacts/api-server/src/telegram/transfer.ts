import { Api, TelegramClient } from "telegram";
import bigInt from "big-integer";
import { db, transferJobsTable, type TransferJob } from "@workspace/db";
import { eq, and, ne } from "drizzle-orm";
import { logger } from "../lib/logger";
import { ensureConnected, getUserbot } from "./userbot";
import {
  getActiveWorkerBots,
  describeBotError,
  type WorkerBotInstance,
} from "./workers";

const PROGRESS_INTERVAL_MS = 10 * 60 * 1000;

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function toBotApiChatId(value: bigint): string {
  return value.toString();
}

function toBigInt(input: bigint | number | string): bigInt.BigInteger {
  return bigInt(input.toString());
}

const peerCache = new Map<string, Api.TypeInputPeer>();
let dialogsLoaded = false;

async function ensureDialogsLoaded(client: TelegramClient): Promise<void> {
  if (dialogsLoaded) return;
  try {
    await client.getDialogs({ limit: 200 });
    dialogsLoaded = true;
  } catch (err) {
    logger.warn({ err }, "Failed to preload dialogs");
  }
}

async function resolvePeer(
  client: TelegramClient,
  chatId: bigint,
): Promise<Api.TypeInputPeer> {
  const key = chatId.toString();
  const cached = peerCache.get(key);
  if (cached) return cached;

  await ensureDialogsLoaded(client);

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const peer = (await client.getInputEntity(
        key,
      )) as Api.TypeInputPeer;
      peerCache.set(key, peer);
      return peer;
    } catch (err) {
      lastErr = err;
      try {
        await client.getDialogs({ limit: 200 });
      } catch {
        /* ignore */
      }
    }
  }
  throw new Error(
    `Cannot resolve channel ${key}. تأكّد أن حساب الـ userbot عضو في القناة. (${lastErr instanceof Error ? lastErr.message : String(lastErr)})`,
  );
}

async function fetchMessages(
  client: TelegramClient,
  chatId: bigint,
  ids: number[],
): Promise<{ messages: Map<number, Api.Message>; rawTypes: string[] }> {
  const peer = await resolvePeer(client, chatId);
  const result = await client.invoke(
    new Api.channels.GetMessages({
      channel: peer as unknown as Api.TypeInputChannel,
      id: ids.map((id) => new Api.InputMessageID({ id })),
    }),
  );
  const out = new Map<number, Api.Message>();
  const rawTypes: string[] = [];
  if ("messages" in result) {
    for (const m of result.messages) {
      rawTypes.push(m.className);
      if (m instanceof Api.Message) {
        out.set(m.id, m);
      }
    }
  }
  return { messages: out, rawTypes };
}

async function resolveBotUser(
  client: TelegramClient,
  username: string,
): Promise<Api.TypeInputUser> {
  const cleaned = username.replace(/^@/, "");
  const entity = await client.getInputEntity(cleaned);
  return entity as Api.TypeInputUser;
}

async function promoteBotInChannel(
  client: TelegramClient,
  channelPeer: Api.TypeInputPeer,
  botUser: Api.TypeInputUser,
  withPostRights: boolean,
): Promise<void> {
  const channel = channelPeer as unknown as Api.TypeInputChannel;
  const rights = new Api.ChatAdminRights({
    changeInfo: false,
    postMessages: withPostRights,
    editMessages: withPostRights,
    deleteMessages: withPostRights,
    banUsers: false,
    inviteUsers: true,
    pinMessages: false,
    addAdmins: false,
    anonymous: false,
    manageCall: false,
    other: true,
  });
  await client.invoke(
    new Api.channels.EditAdmin({
      channel,
      userId: botUser,
      adminRights: rights,
      rank: "نقل",
    }),
  );
}

async function kickBotFromChannel(
  client: TelegramClient,
  channelPeer: Api.TypeInputPeer,
  botUser: Api.TypeInputUser,
): Promise<void> {
  const channel = channelPeer as unknown as Api.TypeInputChannel;
  const noRights = new Api.ChatAdminRights({
    changeInfo: false,
    postMessages: false,
    editMessages: false,
    deleteMessages: false,
    banUsers: false,
    inviteUsers: false,
    pinMessages: false,
    addAdmins: false,
    anonymous: false,
    manageCall: false,
    other: false,
  });
  try {
    await client.invoke(
      new Api.channels.EditAdmin({
        channel,
        userId: botUser,
        adminRights: noRights,
        rank: "",
      }),
    );
  } catch {
    /* ignore — bot may not be admin */
  }
  const banAll = new Api.ChatBannedRights({
    untilDate: 0,
    viewMessages: true,
    sendMessages: true,
    sendMedia: true,
    sendStickers: true,
    sendGifs: true,
    sendGames: true,
    sendInline: true,
    embedLinks: true,
    sendPolls: true,
    changeInfo: true,
    inviteUsers: true,
    pinMessages: true,
  });
  try {
    await client.invoke(
      new Api.channels.EditBanned({
        channel,
        participant: botUser as unknown as Api.TypeInputPeer,
        bannedRights: banAll,
      }),
    );
  } catch (err) {
    logger.warn({ err }, "Failed to ban bot");
    return;
  }
  const unban = new Api.ChatBannedRights({
    untilDate: 0,
    viewMessages: false,
    sendMessages: false,
    sendMedia: false,
    sendStickers: false,
    sendGifs: false,
    sendGames: false,
    sendInline: false,
    embedLinks: false,
    sendPolls: false,
    changeInfo: false,
    inviteUsers: false,
    pinMessages: false,
  });
  try {
    await client.invoke(
      new Api.channels.EditBanned({
        channel,
        participant: botUser as unknown as Api.TypeInputPeer,
        bannedRights: unban,
      }),
    );
  } catch {
    /* ignore */
  }
}

export async function setupBotsForLatestJob(): Promise<{
  ok: string[];
  failed: { username: string; error: string }[];
} | null> {
  const client = await ensureConnected();
  if (!client) return null;
  const job = await getLatestJob();
  if (!job) return null;
  const bots = await getActiveWorkerBots();
  if (bots.length === 0) return { ok: [], failed: [] };
  return ensureBotsInChannels(
    client,
    job.sourceChatId,
    job.targetChatId,
    bots,
  );
}

async function ensureBotsInChannels(
  client: TelegramClient,
  sourceId: bigint,
  targetId: bigint,
  bots: WorkerBotInstance[],
): Promise<{
  ok: string[];
  sourceFailed: { username: string; error: string }[];
  targetFailed: { username: string; error: string }[];
}> {
  const sourcePeer = await resolvePeer(client, sourceId);
  const targetPeer = await resolvePeer(client, targetId);
  const ok: string[] = [];
  const sourceFailed: { username: string; error: string }[] = [];
  const targetFailed: { username: string; error: string }[] = [];
  for (const b of bots) {
    const username = b.record.username ?? `bot${b.record.id}`;
    let botUser: Api.TypeInputUser;
    try {
      botUser = await resolveBotUser(client, username);
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      sourceFailed.push({ username, error: `resolve: ${m}` });
      targetFailed.push({ username, error: `resolve: ${m}` });
      continue;
    }
    let targetOk = false;
    let sourceOk = false;
    try {
      await promoteBotInChannel(client, targetPeer, botUser, true);
      targetOk = true;
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      logger.error({ err, username }, "Failed to promote bot in target");
      targetFailed.push({ username, error: m });
    }
    try {
      await promoteBotInChannel(client, sourcePeer, botUser, false);
      sourceOk = true;
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      logger.error({ err, username }, "Failed to promote bot in source");
      sourceFailed.push({ username, error: m });
    }
    if (targetOk && sourceOk) ok.push(username);
  }
  return { ok, sourceFailed, targetFailed };
}

async function removeBotsFromChannels(
  client: TelegramClient,
  sourceId: bigint,
  targetId: bigint,
  bots: WorkerBotInstance[],
): Promise<{ removed: string[]; failed: { username: string; error: string }[] }> {
  const sourcePeer = await resolvePeer(client, sourceId);
  const targetPeer = await resolvePeer(client, targetId);
  const removed: string[] = [];
  const failed: { username: string; error: string }[] = [];
  for (const b of bots) {
    const username = b.record.username ?? `bot${b.record.id}`;
    try {
      const botUser = await resolveBotUser(client, username);
      await kickBotFromChannel(client, targetPeer, botUser);
      try {
        await kickBotFromChannel(client, sourcePeer, botUser);
      } catch (err) {
        logger.warn({ err, username }, "Failed to kick bot from source");
      }
      removed.push(username);
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      logger.error({ err, username }, "Failed to kick bot");
      failed.push({ username, error: m });
    }
  }
  return { removed, failed };
}

export async function cleanupBotsForLatestJob(): Promise<{
  removed: string[];
  failed: { username: string; error: string }[];
} | null> {
  const client = await ensureConnected();
  if (!client) return null;
  const job = await getLatestJob();
  if (!job) return null;
  const bots = await getActiveWorkerBots();
  if (bots.length === 0) return { removed: [], failed: [] };
  return removeBotsFromChannels(
    client,
    job.sourceChatId,
    job.targetChatId,
    bots,
  );
}

async function getMaxMessageId(
  client: TelegramClient,
  chatId: bigint,
): Promise<number> {
  const peer = await resolvePeer(client, chatId);
  const result = await client.invoke(
    new Api.messages.GetHistory({
      peer,
      limit: 1,
      offsetId: 0,
      offsetDate: 0,
      addOffset: 0,
      maxId: 0,
      minId: 0,
      hash: bigInt(0),
    }),
  );
  if ("messages" in result && result.messages[0]) {
    const m = result.messages[0];
    if ("id" in m) return m.id;
  }
  return 0;
}

async function refreshJob(jobId: number): Promise<TransferJob | null> {
  const r = await db
    .select()
    .from(transferJobsTable)
    .where(eq(transferJobsTable.id, jobId))
    .limit(1);
  return r[0] ?? null;
}

async function updateJob(
  jobId: number,
  patch: Partial<typeof transferJobsTable.$inferInsert>,
) {
  await db
    .update(transferJobsTable)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(transferJobsTable.id, jobId));
}

async function sendOwnerMessage(
  client: TelegramClient,
  ownerChatId: bigint,
  text: string,
): Promise<void> {
  try {
    await client.sendMessage(ownerChatId.toString(), {
      message: text,
    });
  } catch (err) {
    logger.error({ err }, "Failed to send owner message");
  }
}

function formatProgress(job: TransferJob, currentId: number, endId: number): string {
  const done = job.copiedCount + job.skippedCount;
  const total = endId - job.startId + 1;
  const pct = total > 0 ? ((currentId - job.startId) / total) * 100 : 0;
  return [
    `📊 تحديث النقل #${job.id}`,
    `الحالة: ${job.status}`,
    `الرسالة الحالية: ${currentId} / ${endId}`,
    `النسبة: ${pct.toFixed(2)}%`,
    `✅ منقولة: ${job.copiedCount}`,
    `⏭️ متجاوزة: ${job.skippedCount}`,
    `❌ أخطاء: ${job.errorCount}`,
    `🤖 البوت الحالي: #${(job.currentBotIndex % Math.max(1, done)) + 1}`,
  ].join("\n");
}

async function processJob(job: TransferJob): Promise<void> {
  const client = await ensureConnected();
  if (!client) {
    await updateJob(job.id, {
      status: "error",
      errorMessage: "Userbot غير متصل",
    });
    return;
  }

  const bots = await getActiveWorkerBots();
  if (bots.length === 0) {
    await updateJob(job.id, {
      status: "error",
      errorMessage: "لا يوجد بوتات نقل مضافة. أضف بوت بالأمر /addbot <token>",
    });
    await sendOwnerMessage(
      client,
      job.ownerChatId,
      "❌ النقل توقف: لا يوجد بوتات نقل. أضف بوتات بالأمر:\n/addbot <token>",
    );
    return;
  }

  let currentId = Math.max(job.lastProcessedId + 1, job.startId);
  let endId = job.endId;
  if (!endId) {
    try {
      endId = await getMaxMessageId(client, job.sourceChatId);
      await updateJob(job.id, { endId });
    } catch (err) {
      logger.error({ err }, "Failed to get max message id");
      endId = currentId + 100000;
    }
  }

  let botIndex = job.currentBotIndex;
  let messagesInBatch = 0;
  let lastReportTime = job.lastReportAt
    ? job.lastReportAt.getTime()
    : Date.now();

  await sendOwnerMessage(
    client,
    job.ownerChatId,
    `▶️ بدأ النقل #${job.id}\nمن الرسالة ${currentId} إلى ${endId}\nعدد البوتات: ${bots.length}\n\n⏳ جاري إضافة البوتات كمشرفين...`,
  );

  const setup = await ensureBotsInChannels(
    client,
    job.sourceChatId,
    job.targetChatId,
    bots,
  );
  const setupLines: string[] = [];
  if (setup.ok.length > 0) {
    setupLines.push(
      `✅ بوتات جاهزة في القناتين (${setup.ok.length}): ${setup.ok.map((u) => "@" + u).join(", ")}`,
    );
  }
  if (setup.targetFailed.length > 0) {
    setupLines.push(`⚠️ فشل في الهدف (${setup.targetFailed.length}):`);
    for (const f of setup.targetFailed) {
      setupLines.push(`  • @${f.username}: ${f.error.slice(0, 120)}`);
    }
  }
  if (setup.sourceFailed.length > 0) {
    setupLines.push(`⚠️ فشل في المصدر (${setup.sourceFailed.length}):`);
    for (const f of setup.sourceFailed) {
      setupLines.push(`  • @${f.username}: ${f.error.slice(0, 120)}`);
    }
  }
  if (setup.targetFailed.length > 0 || setup.sourceFailed.length > 0) {
    setupLines.push(
      "تأكد أن حسابك مشرف في القناتين مع صلاحية إضافة المشرفين.",
    );
  }
  if (setupLines.length > 0) {
    await sendOwnerMessage(client, job.ownerChatId, setupLines.join("\n"));
  }
  if (setup.ok.length === 0) {
    await updateJob(job.id, {
      status: "error",
      errorMessage:
        "ما قدرت أضيف أي بوت كمشرف. شيك على صلاحياتك في القناتين.",
    });
    return;
  }

  let lastReportedError = "";
  let consecutiveFailures = 0;
  const FAILURE_THRESHOLD = 5;

  while (currentId <= endId) {
    const fresh = await refreshJob(job.id);
    if (!fresh || fresh.status !== "running") {
      logger.info({ jobId: job.id }, "Job paused or stopped");
      return;
    }

    const botInst = bots[botIndex % bots.length]!;
    const sourceChatStr = toBotApiChatId(job.sourceChatId);
    const targetChatStr = toBotApiChatId(job.targetChatId);

    let messages: Map<number, Api.Message>;
    let rawTypes: string[];
    try {
      const fetched = await fetchMessages(client, job.sourceChatId, [currentId]);
      messages = fetched.messages;
      rawTypes = fetched.rawTypes;
    } catch (err) {
      logger.error({ err, currentId }, "Failed to fetch message");
      await updateJob(job.id, {
        errorCount: fresh.errorCount + 1,
        lastProcessedId: currentId,
      });
      currentId++;
      await sleep(2000);
      continue;
    }

    const msg = messages.get(currentId);

    if (!msg) {
      if (currentId % 50 === 0 || currentId < 20) {
        logger.info(
          { currentId, rawTypes },
          "Skipped: no Api.Message returned",
        );
      }
      await updateJob(job.id, {
        skippedCount: fresh.skippedCount + 1,
        lastProcessedId: currentId,
      });
      currentId++;
      continue;
    }

    if (msg.action) {
      logger.info(
        { currentId, action: msg.action.className },
        "Skipped: service message",
      );
      await updateJob(job.id, {
        skippedCount: fresh.skippedCount + 1,
        lastProcessedId: currentId,
      });
      currentId++;
      continue;
    }

    let processedTo = currentId;
    let copiedNow = 0;
    let success = false;

    if (msg.groupedId) {
      const albumIds: number[] = [currentId];
      const groupedIdStr = msg.groupedId.toString();
      let nextId = currentId + 1;
      const lookahead = Math.min(currentId + 9, endId);
      const lookaheadIds: number[] = [];
      for (let i = nextId; i <= lookahead; i++) lookaheadIds.push(i);
      if (lookaheadIds.length > 0) {
        try {
          const next = (await fetchMessages(
            client,
            job.sourceChatId,
            lookaheadIds,
          )).messages;
          for (const id of lookaheadIds) {
            const m = next.get(id);
            if (m && m.groupedId && m.groupedId.toString() === groupedIdStr) {
              albumIds.push(id);
            } else {
              break;
            }
          }
        } catch (err) {
          logger.error({ err }, "Failed to fetch album lookahead");
        }
      }
      processedTo = albumIds[albumIds.length - 1]!;

      try {
        await botInst.bot.api.copyMessages(
          targetChatStr,
          sourceChatStr,
          albumIds,
        );
        copiedNow = albumIds.length;
        success = true;
      } catch (err) {
        const info = describeBotError(err);
        logger.warn(
          { err: info.message, retryAfter: info.retryAfter, albumIds },
          "Album copy failed",
        );
        if (info.isFloodWait) {
          await sendOwnerMessage(
            client,
            job.ownerChatId,
            `⏸️ FloodWait — استراحة ${info.retryAfter} ثانية`,
          );
          await sleep((info.retryAfter + 2) * 1000);
          continue;
        }
        await updateJob(job.id, {
          errorCount: fresh.errorCount + 1,
          lastProcessedId: processedTo,
        });
        consecutiveFailures++;
        if (info.message !== lastReportedError) {
          lastReportedError = info.message;
          await sendOwnerMessage(
            client,
            job.ownerChatId,
            `⚠️ فشل نسخ ألبوم عند الرسالة ${currentId} عبر @${botInst.record.username ?? botInst.record.id}:\n${info.message}`,
          );
        }
      }
    } else {
      try {
        await botInst.bot.api.copyMessage(
          targetChatStr,
          sourceChatStr,
          currentId,
        );
        copiedNow = 1;
        success = true;
      } catch (err) {
        const info = describeBotError(err);
        if (info.isFloodWait) {
          logger.warn(
            { retryAfter: info.retryAfter },
            "FloodWait on single copy",
          );
          await sendOwnerMessage(
            client,
            job.ownerChatId,
            `⏸️ FloodWait — استراحة ${info.retryAfter} ثانية`,
          );
          await sleep((info.retryAfter + 2) * 1000);
          continue;
        }
        logger.warn(
          { err: info.message, currentId },
          "Single message copy failed",
        );
        const isMissing = /message_id_invalid|MESSAGE_ID_INVALID|message to copy not found|message to forward not found/i.test(
          info.message,
        );
        await updateJob(job.id, {
          skippedCount: fresh.skippedCount + 1,
          lastProcessedId: currentId,
        });
        if (!isMissing) {
          consecutiveFailures++;
          if (info.message !== lastReportedError) {
            lastReportedError = info.message;
            await sendOwnerMessage(
              client,
              job.ownerChatId,
              `⚠️ فشل نسخ الرسالة ${currentId} عبر @${botInst.record.username ?? botInst.record.id}:\n${info.message}`,
            );
          }
        } else {
          consecutiveFailures = 0;
        }
      }
    }

    if (success) consecutiveFailures = 0;
    if (consecutiveFailures >= FAILURE_THRESHOLD) {
      await updateJob(job.id, {
        status: "paused",
        errorMessage: `توقف بعد ${consecutiveFailures} فشل متتالي. آخر خطأ: ${lastReportedError}`,
      });
      await sendOwnerMessage(
        client,
        job.ownerChatId,
        `⏸️ تم إيقاف المهمة بعد ${consecutiveFailures} فشل متتالي.\nآخر خطأ: ${lastReportedError}\n\nصلّح المشكلة ثم أرسل /go للاستئناف.`,
      );
      return;
    }

    if (success) {
      const after = await refreshJob(job.id);
      if (after) {
        await updateJob(job.id, {
          copiedCount: after.copiedCount + copiedNow,
          lastProcessedId: processedTo,
        });
      }
    }

    messagesInBatch += copiedNow || 1;
    currentId = processedTo + 1;

    if (messagesInBatch >= job.messagesPerBatch) {
      botIndex = (botIndex + 1) % bots.length;
      await updateJob(job.id, { currentBotIndex: botIndex });
      messagesInBatch = 0;
      await sleep(2500);
    } else {
      await sleep(job.delayMs);
    }

    if (Date.now() - lastReportTime > PROGRESS_INTERVAL_MS) {
      const snapshot = await refreshJob(job.id);
      if (snapshot) {
        await sendOwnerMessage(
          client,
          job.ownerChatId,
          formatProgress(snapshot, currentId, endId),
        );
        await updateJob(job.id, { lastReportAt: new Date() });
      }
      lastReportTime = Date.now();
    }
  }

  const final = await refreshJob(job.id);
  await updateJob(job.id, { status: "done" });
  if (final) {
    await sendOwnerMessage(
      client,
      job.ownerChatId,
      [
        `✅ اكتمل النقل #${job.id}`,
        `✅ منقولة: ${final.copiedCount}`,
        `⏭️ متجاوزة: ${final.skippedCount}`,
        `❌ أخطاء: ${final.errorCount}`,
        ``,
        `🧹 جاري إخراج البوتات من القناتين...`,
      ].join("\n"),
    );
  }

  try {
    const cleanup = await removeBotsFromChannels(
      client,
      job.sourceChatId,
      job.targetChatId,
      bots,
    );
    const lines: string[] = [];
    if (cleanup.removed.length > 0) {
      lines.push(
        `✅ خرجت البوتات (${cleanup.removed.length}): ${cleanup.removed.map((u) => "@" + u).join(", ")}`,
      );
    }
    if (cleanup.failed.length > 0) {
      lines.push(`⚠️ فشل إخراج بعض البوتات (${cleanup.failed.length}):`);
      for (const f of cleanup.failed) {
        lines.push(`  • @${f.username}: ${f.error.slice(0, 120)}`);
      }
    }
    if (lines.length > 0) {
      await sendOwnerMessage(client, job.ownerChatId, lines.join("\n"));
    }
  } catch (err) {
    logger.error({ err }, "Cleanup failed");
  }
}

let loopRunning = false;

export async function startTransferLoop(): Promise<void> {
  if (loopRunning) return;
  loopRunning = true;
  logger.info("Transfer loop started");
  void (async () => {
    while (loopRunning) {
      try {
        const jobs = await db
          .select()
          .from(transferJobsTable)
          .where(eq(transferJobsTable.status, "running"))
          .limit(1);
        const job = jobs[0];
        if (job) {
          await processJob(job);
        } else {
          await sleep(4000);
        }
      } catch (err) {
        logger.error({ err }, "Transfer loop iteration failed");
        await sleep(5000);
      }
    }
  })();
}

export async function createTransferJob(params: {
  sourceChatId: bigint;
  targetChatId: bigint;
  ownerChatId: bigint;
  startId?: number;
  endId?: number | null;
  messagesPerBatch?: number;
  delayMs?: number;
  sourceTitle?: string | null;
  targetTitle?: string | null;
}): Promise<TransferJob> {
  await db
    .update(transferJobsTable)
    .set({ status: "paused", updatedAt: new Date() })
    .where(
      and(
        eq(transferJobsTable.status, "running"),
        ne(transferJobsTable.id, -1),
      ),
    );
  const inserted = await db
    .insert(transferJobsTable)
    .values({
      sourceChatId: params.sourceChatId,
      targetChatId: params.targetChatId,
      ownerChatId: params.ownerChatId,
      startId: params.startId ?? 1,
      endId: params.endId ?? null,
      messagesPerBatch: params.messagesPerBatch ?? 50,
      delayMs: params.delayMs ?? 3000,
      sourceTitle: params.sourceTitle ?? null,
      targetTitle: params.targetTitle ?? null,
      status: "running",
    })
    .returning();
  return inserted[0]!;
}

export async function pauseAllJobs(): Promise<number> {
  const updated = await db
    .update(transferJobsTable)
    .set({ status: "paused", updatedAt: new Date() })
    .where(eq(transferJobsTable.status, "running"))
    .returning();
  return updated.length;
}

export async function resumeLatestJob(): Promise<TransferJob | null> {
  const paused = await db
    .select()
    .from(transferJobsTable)
    .where(eq(transferJobsTable.status, "paused"))
    .orderBy(transferJobsTable.id);
  const latest = paused[paused.length - 1];
  if (!latest) return null;
  await updateJob(latest.id, { status: "running" });
  return { ...latest, status: "running" };
}

export async function setLatestJobStartId(
  startId: number,
): Promise<TransferJob | null> {
  const latest = await getLatestJob();
  if (!latest) return null;
  await updateJob(latest.id, {
    startId,
    lastProcessedId: startId - 1,
  });
  return { ...latest, startId, lastProcessedId: startId - 1 };
}

export async function getLatestJob(): Promise<TransferJob | null> {
  const all = await db
    .select()
    .from(transferJobsTable)
    .orderBy(transferJobsTable.id);
  return all[all.length - 1] ?? null;
}

export async function stopTransferLoop(): Promise<void> {
  loopRunning = false;
}

export { getUserbot };
