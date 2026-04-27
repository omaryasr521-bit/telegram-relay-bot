import { logger } from "../lib/logger";
import {
  startUserbotIfReady,
  getApiCredentials,
  getOwnerIds,
  isUserbotAuthorized,
} from "./userbot";
import { registerHandlers } from "./commands";
import { startTransferLoop } from "./transfer";

let initialized = false;

export async function bootstrapTelegram(): Promise<void> {
  const creds = getApiCredentials();
  const owners = getOwnerIds();
  if (!creds) {
    logger.warn(
      "TELEGRAM_API_ID / TELEGRAM_API_HASH not set — userbot disabled",
    );
    return;
  }
  if (owners.size === 0) {
    logger.warn("TELEGRAM_OWNER_ID not set — userbot disabled");
    return;
  }

  if (initialized) return;
  initialized = true;

  void (async () => {
    while (true) {
      try {
        const ready = await startUserbotIfReady(registerHandlers);
        if (ready) {
          await startTransferLoop();
          logger.info("Telegram subsystem fully started");
          return;
        }
        logger.info("Userbot not authorized yet — waiting for web login");
      } catch (err) {
        logger.error({ err }, "Bootstrap iteration failed");
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
  })();
}

export { isUserbotAuthorized };
