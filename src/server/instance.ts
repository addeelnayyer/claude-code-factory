// The Instance's name, if it was given one, so the user can tell Instances apart.
import { join } from "node:path";

const MANIFEST = join(import.meta.dir, "../web/public/manifest.webmanifest");

/** The PWA manifest, naming the Instance when it has a name, so each installs as its own app. */
export async function manifestFor(instanceName: string | undefined) {
  const manifest = await Bun.file(MANIFEST).json();
  if (!instanceName) return manifest;
  return { ...manifest, name: `${manifest.name} (${instanceName})`, short_name: `${manifest.short_name} ${instanceName}` };
}

/** A Sticky Notification's title, prefixed with the Instance it came from. */
export const titleFor = (instanceName: string | undefined, title: string) => (instanceName ? `[${instanceName}] ${title}` : title);
