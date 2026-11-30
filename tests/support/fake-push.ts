import type { PushMessage, PushSender, PushSubscription } from "../../src/server/push/sender.ts";

/** Records each push instead of sending it. Endpoints marked `gone` answer as a push service does for a dead subscription. */
export class FakePushSender implements PushSender {
  readonly publicKey = "BFakePublicKey";
  readonly sent: { endpoint: string; message: PushMessage }[] = [];
  readonly gone = new Set<string>();

  send(subscription: PushSubscription, message: PushMessage): Promise<"sent" | "gone"> {
    if (this.gone.has(subscription.endpoint)) return Promise.resolve("gone");
    this.sent.push({ endpoint: subscription.endpoint, message });
    return Promise.resolve("sent");
  }

  /** The messages sent so far, and forgets them. */
  take(): PushMessage[] {
    return this.sent.splice(0).map(s => s.message);
  }
}
