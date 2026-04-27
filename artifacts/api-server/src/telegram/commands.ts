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
} from "./transfer";

const HELP = `🤖 *أوامر بوت التحكم*

\`/start\` — عرض هذه الرسالة
\`/help\` — عرض هذه الرسالة

📥 *إدارة بوتات النقل:*
\`/addbot\` — إضافة بوت نقل (متبوع بالتوكن)
\`/removebot\` — حذف بوت نقل (متبوع بالـ id أو username)
\`/listbots\` — عرض كل البوتات

🔄 *إدارة النقل:*
\`/transfer\` — بدء نقل (متبوع بـ source_id ثم target_id ثم start_id اختياري)
\`/pause\` — إيقاف مؤقت
\`/resume\` — استئناف
\`/status\` — حالة النقل الحالي

📡 *معرفة الـ ID:*
أرسل كلمة \`id\` في أي قناة أنا فيها وراح أرد بمعرف القناة.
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
  const cmd = rawCmd!.split("@")[0]!.toLowerCase();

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
      if (args.length < 2) {
        await reply(
          client,
          message,
          "الاستخدام: /transfer <source_id> <target_id> [start_id]",
        );
        return;
      }
      try {
        const sourceChatId = BigInt(args[0]!);
        const targetChatId = BigInt(args[1]!);
        const startId = args[2] ? Number(args[2]) : 1;
        const owner = getChatId(message);
        if (!owner) {
          await reply(client, message, "ما قدرت أحدد محادثتك");
          return;
        }
        const job = await createTransferJob({
          sourceChatId,
          targetChatId,
          ownerChatId: owner,
          startId,
        });
        await reply(
          client,
          message,
          `✅ تم إنشاء مهمة نقل #${job.id}\nمن: ${sourceChatId}\nإلى: ${targetChatId}\nمن الرسالة: ${startId}\n\nراح يبدأ خلال ثواني...`,
        );
      } catch (err) {
        const m = err instanceof Error ? err.message : String(err);
        await reply(client, message, `❌ خطأ: ${m}`);
      }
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
