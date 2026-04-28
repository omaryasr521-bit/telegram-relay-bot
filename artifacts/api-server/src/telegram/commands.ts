import { TelegramClient, Api } from "telegram";
import { NewMessage, type NewMessageEvent } from "telegram/events/index.js";
import bigInt from "big-integer";
import { logger } from "../lib/logger";
import { getOwnerIds, isOwner } from "./userbot";
import {
  addWorkerBot,
  removeWorkerBot,
  listWorkerBots,
} from "./workers";
import {
  createTransferJob,
  pauseAllJobs,
  resumeLatestJob,
  getLatestJob,
  setLatestJobStartId,
  setupBotsForLatestJob,
  cleanupBotsForLatestJob,
} from "./transfer";

const COMMAND_ALIASES: Record<string, string> = {
  "/h": "/help",
  "/?": "/help",
  "/start": "/help",
  "/a": "/addbot",
  "/add": "/addbot",
  "/r": "/removebot",
  "/rm": "/removebot",
  "/del": "/removebot",
  "/l": "/listbots",
  "/list": "/listbots",
  "/bots": "/listbots",
  "/t": "/transfer",
  "/copy": "/transfer",
  "/c": "/transfer",
  "/p": "/pause",
  "/stop": "/pause",
  "/go": "/resume",
  "/play": "/resume",
  "/s": "/status",
  "/st": "/status",
  "/f": "/from",
  "/u": "/setup",
  "/su": "/setup",
  "/k": "/cleanup",
  "/clean": "/cleanup",
  "/kick": "/cleanup",
};

function parseTransferArgs(args: string[]): {
  source: bigint;
  target: bigint;
  start: number;
} | null {
  const numbers: string[] = [];
  for (const a of args) {
    const cleaned = a.trim().replace(/^[،,]+|[،,]+$/g, "");
    if (/^-?\d+$/.test(cleaned)) numbers.push(cleaned);
  }
  if (numbers.length < 2) return null;
  try {
    const source = BigInt(numbers[0]!);
    const target = BigInt(numbers[1]!);
    const start = numbers[2] ? Number(numbers[2]) : 1;
    if (!Number.isFinite(start) || start < 1) return null;
    return { source, target, start };
  } catch {
    return null;
  }
}

const HELP = `🤖 *أوامر مختصرة (حرف واحد)*

\`/h\` — المساعدة
\`/a\` — إضافة بوت (بعده التوكن)
\`/r\` — حذف بوت (بعده username أو id)
\`/l\` — قائمة البوتات
\`/t\` — بدء النقل
\`/f\` — تغيير رقم بداية المهمة الحالية
\`/p\` — إيقاف
\`/go\` — استئناف
\`/s\` — حالة النقل
\`/u\` — إضافة البوتات كمشرفين في القناتين يدوياً
\`/k\` — إخراج البوتات من القناتين

📥 *إضافة بوت:*
\`/a 123456:ABC...\`

📥 *حذف بوت:*
\`/r @bot_username\`

🔄 *بدء النقل (3 طرق):*

١) من رقم لرقم:
\`/t -100xxxx -100yyyy\`

٢) من رقم لرقم وابدأ من رسالة معينة:
\`/t -100xxxx -100yyyy 500\`

٣) صيغة عربية:
\`/t من -100xxxx الى -100yyyy\`
\`/t من -100xxxx الى -100yyyy ابدأ من 500\`

⏯️ *تغيير نقطة البداية بعد ما بدأ:*
\`/f 1000\`  → ينتقل للرسالة 1000 ويكمل منها

📡 *معرفة الـ ID:*
أرسل كلمة \`id\` في أي قناة أنا فيها.

💡 *مثال كامل:*
1) أرسل \`id\` في القناة المصدر
2) أرسل \`id\` في القناة الهدف
3) أرسل: \`/t -100123 -100456\`
`;

function getChatId(message: Api.Message): bigint | null {
  const peer = message.peerId;
  if (peer instanceof Api.PeerUser) return BigInt(peer.userId.toString());
  if (peer instanceof Api.PeerChat) return -BigInt(peer.chatId.toString());
  if (peer instanceof Api.PeerChannel) {
    return -BigInt("100" + peer.channelId.toString());
  }
  return null;
}

function getSenderId(message: Api.Message): bigint | null {
  if (message.senderId) {
    return BigInt(message.senderId.toString());
  }
  const fromId = message.fromId;
  if (fromId instanceof Api.PeerUser) {
    return BigInt(fromId.userId.toString());
  }
  return null;
}

function isPrivateChat(message: Api.Message): boolean {
  return message.peerId instanceof Api.PeerUser;
}

async function reply(
  client: TelegramClient,
  message: Api.Message,
  text: string,
): Promise<void> {
  try {
    await client.sendMessage(message.peerId, {
      message: text,
      replyTo: message.id,
      parseMode: "markdown",
    });
  } catch (err) {
    logger.error({ err }, "Failed to send reply");
  }
}

async function handleIdCommand(
  client: TelegramClient,
  message: Api.Message,
): Promise<void> {
  const text = (message.message || "").trim().toLowerCase();
  if (text !== "id" && text !== "/id" && text !== "آيدي" && text !== "ايدي") return;
  const chatId = getChatId(message);
  if (!chatId) return;
  let title = "";
  try {
    const chat = await message.getChat();
    if (chat && "title" in chat && chat.title) {
      title = String(chat.title);
    }
  } catch {
    /* ignore */
  }
  const text2 = title
    ? `📡 معرف القناة:\n\`${chatId}\`\n\nالاسم: ${title}`
    : `📡 معرف الدردشة:\n\`${chatId}\``;
  try {
    await client.sendMessage(message.peerId, {
      message: text2,
      replyTo: message.id,
      parseMode: "markdown",
    });
  } catch (err) {
    logger.error({ err }, "Failed to send id reply");
  }
}

async function handleOwnerCommand(
  client: TelegramClient,
  message: Api.Message,
): Promise<void> {
  const text = (message.message || "").trim();
  if (!text.startsWith("/")) return;

  const [rawCmd, ...args] = text.split(/\s+/);
  const rawLower = rawCmd!.split("@")[0]!.toLowerCase();
  const cmd = COMMAND_ALIASES[rawLower] ?? rawLower;

  switch (cmd) {
    case "/start":
    case "/help":
      await reply(client, message, HELP);
      return;

    case "/addbot": {
      const token = args.join(" ").trim();
      if (!token) {
        await reply(client, message, "الاستخدام: /addbot <token>");
        return;
      }
      const result = await addWorkerBot(token);
      if (result.ok) {
        await reply(
          client,
          message,
          `✅ تمت إضافة البوت @${result.bot.username ?? "?"} (#${result.bot.id})`,
        );
      } else {
        await reply(client, message, `❌ ${result.error}`);
      }
      return;
    }

    case "/removebot": {
      const arg = args[0]?.trim();
      if (!arg) {
        await reply(client, message, "الاستخدام: /removebot <id_or_username>");
        return;
      }
      const ok = await removeWorkerBot(arg);
      await reply(
        client,
        message,
        ok ? "✅ تم الحذف" : "❌ ما لقيت بوت بهذا المعرف",
      );
      return;
    }

    case "/listbots": {
      const bots = await listWorkerBots();
      if (bots.length === 0) {
        await reply(client, message, "ما فيه أي بوت مضاف. استخدم /addbot");
        return;
      }
      const lines = bots.map(
        (b) =>
          `#${b.id} — @${b.username ?? "?"} — ${b.isActive ? "✅" : "⏸️"}`,
      );
      await reply(
        client,
        message,
        `🤖 البوتات (${bots.length}):\n${lines.join("\n")}`,
      );
      return;
    }

    case "/transfer": {
      const parsed = parseTransferArgs(args);
      if (!parsed) {
        await reply(
          client,
          message,
          "❌ ما فهمت الأرقام. أرسل:\n`/t -100xxxx -100yyyy`\nأو:\n`/t من -100xxxx الى -100yyyy ابدأ من 500`",
        );
        return;
      }
      try {
        const owner = getChatId(message);
        if (!owner) {
          await reply(client, message, "ما قدرت أحدد محادثتك");
          return;
        }
        const job = await createTransferJob({
          sourceChatId: parsed.source,
          targetChatId: parsed.target,
          ownerChatId: owner,
          startId: parsed.start,
        });
        await reply(
          client,
          message,
          `✅ تم إنشاء مهمة نقل #${job.id}\nمن: \`${parsed.source}\`\nإلى: \`${parsed.target}\`\nيبدأ من الرسالة: ${parsed.start}\n\nراح يبدأ خلال ثواني...`,
        );
      } catch (err) {
        const m = err instanceof Error ? err.message : String(err);
        await reply(client, message, `❌ خطأ: ${m}`);
      }
      return;
    }

    case "/from": {
      const arg = args.find((a) => /^\d+$/.test(a.trim()));
      if (!arg) {
        await reply(
          client,
          message,
          "الاستخدام: `/f 500` — يغيّر بداية المهمة الحالية للرسالة 500",
        );
        return;
      }
      const startId = Number(arg);
      const job = await setLatestJobStartId(startId);
      if (!job) {
        await reply(client, message, "ما فيه أي مهمة لتعديلها");
        return;
      }
      await reply(
        client,
        message,
        `✅ المهمة #${job.id} راح تبدأ من الرسالة ${startId}`,
      );
      return;
    }

    case "/pause": {
      const n = await pauseAllJobs();
      await reply(client, message, `⏸️ تم إيقاف ${n} مهمة`);
      return;
    }

    case "/resume": {
      const job = await resumeLatestJob();
      if (!job) {
        await reply(client, message, "ما فيه مهمة موقوفة");
        return;
      }
      await reply(
        client,
        message,
        `▶️ تم استئناف المهمة #${job.id} من الرسالة ${job.lastProcessedId + 1}`,
      );
      return;
    }

    case "/setup": {
      const job = await getLatestJob();
      if (!job) {
        await reply(
          client,
          message,
          "❌ ما فيه مهمة بعد. أنشئ مهمة بـ /t الأول ثم استخدم /u",
        );
        return;
      }
      await reply(client, message, "⏳ جاري إضافة البوتات كمشرفين...");
      try {
        const result = await setupBotsForLatestJob();
        if (!result) {
          await reply(client, message, "❌ ما قدرت أتصل بالـ userbot");
          return;
        }
        const lines: string[] = [];
        if (result.ok.length > 0) {
          lines.push(
            `✅ بوتات جاهزة (${result.ok.length}): ${result.ok.map((u) => "@" + u).join(", ")}`,
          );
        }
        if (result.failed.length > 0) {
          lines.push(`⚠️ بوتات فشلت (${result.failed.length}):`);
          for (const f of result.failed) {
            lines.push(`  • @${f.username}: ${f.error.slice(0, 200)}`);
          }
          lines.push(
            "تأكد أن حسابك مشرف في القناتين مع صلاحية إضافة المشرفين.",
          );
        }
        if (lines.length === 0) lines.push("ما فيه أي بوت لإضافته");
        await reply(client, message, lines.join("\n"));
      } catch (err) {
        const m = err instanceof Error ? err.message : String(err);
        await reply(client, message, `❌ خطأ: ${m}`);
      }
      return;
    }

    case "/cleanup": {
      const job = await getLatestJob();
      if (!job) {
        await reply(client, message, "❌ ما فيه مهمة بعد");
        return;
      }
      await reply(client, message, "⏳ جاري إخراج البوتات من القناتين...");
      try {
        const result = await cleanupBotsForLatestJob();
        if (!result) {
          await reply(client, message, "❌ ما قدرت أتصل بالـ userbot");
          return;
        }
        const lines: string[] = [];
        if (result.removed.length > 0) {
          lines.push(
            `✅ خرجت البوتات (${result.removed.length}): ${result.removed.map((u) => "@" + u).join(", ")}`,
          );
        }
        if (result.failed.length > 0) {
          lines.push(`⚠️ بوتات فشلت (${result.failed.length}):`);
          for (const f of result.failed) {
            lines.push(`  • @${f.username}: ${f.error.slice(0, 200)}`);
          }
        }
        if (lines.length === 0) lines.push("ما فيه أي بوت لإخراجه");
        await reply(client, message, lines.join("\n"));
      } catch (err) {
        const m = err instanceof Error ? err.message : String(err);
        await reply(client, message, `❌ خطأ: ${m}`);
      }
      return;
    }

    case "/status": {
      const job = await getLatestJob();
      if (!job) {
        await reply(client, message, "ما فيه أي مهمة");
        return;
      }
      const total =
        job.endId != null ? job.endId - job.startId + 1 : null;
      const progress =
        total != null
          ? `${(((job.lastProcessedId - job.startId) / total) * 100).toFixed(2)}%`
          : "غير معروف";
      await reply(
        client,
        message,
        [
          `📊 المهمة #${job.id}`,
          `الحالة: ${job.status}`,
          `المصدر: ${job.sourceChatId}`,
          `الهدف: ${job.targetChatId}`,
          `الرسالة الحالية: ${job.lastProcessedId} / ${job.endId ?? "?"}`,
          `النسبة: ${progress}`,
          `✅ منقولة: ${job.copiedCount}`,
          `⏭️ متجاوزة: ${job.skippedCount}`,
          `❌ أخطاء: ${job.errorCount}`,
        ].join("\n"),
      );
      return;
    }

    default:
      await reply(client, message, `أمر غير معروف: ${cmd}\n\n${HELP}`);
  }
}

export async function registerHandlers(client: TelegramClient): Promise<void> {
  const ownerIds = getOwnerIds();

  client.addEventHandler(async (event: NewMessageEvent) => {
    const message = event.message;
    if (!message) return;

    try {
      const text = (message.message || "").trim();
      const senderId = getSenderId(message);
      const isOwnerMsg =
        isOwner(senderId) && isPrivateChat(message);

      if (isOwnerMsg && text.startsWith("/")) {
        await handleOwnerCommand(client, message);
        return;
      }

      if (text.length <= 6) {
        await handleIdCommand(client, message);
      }
    } catch (err) {
      logger.error({ err }, "Handler error");
    }
  }, new NewMessage({ incoming: true, outgoing: true }));

  logger.info(
    { ownerIds: Array.from(ownerIds).map((x) => x.toString()) },
    "Userbot handlers registered",
  );
}
