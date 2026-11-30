// The real Push Sender: signs with this machine's VAPID keys and posts encrypted messages to the browser's push service.
import type { Database } from "bun:sqlite";
import webpush from "web-push";
import { readSetting, writeSetting } from "../settings.ts";
import type { PushSender } from "./sender.ts";

type VapidKeys = { publicKey: string; privateKey: string };

/** The VAPID keys, made on first use and kept, since every subscription is tied to the public key. */
function vapidKeys(db: Database): VapidKeys {
  const saved = readSetting<VapidKeys>(db, "vapid");
  if (saved) return saved;
  const keys = webpush.generateVAPIDKeys();
  writeSetting(db, "vapid", keys);
  return keys;
}

export function createWebPushSender(db: Database): PushSender {
  const { publicKey, privateKey } = vapidKeys(db);
  // Push services want a contact; nobody can reach a local app, so this only says what sent it.
  const vapidDetails = { subject: "mailto:claude-code-factory@localhost", publicKey, privateKey };
  return {
    publicKey,
    async send(subscription, message) {
      try {
        await webpush.sendNotification(subscription, JSON.stringify(message), { vapidDetails, TTL: 24 * 60 * 60 });
        return "sent";
      } catch (e) {
        if (e instanceof webpush.WebPushError && (e.statusCode === 404 || e.statusCode === 410)) return "gone";
        throw e;
      }
    },
  };
}
