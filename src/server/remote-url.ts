/** A git remote URL as a URL, reading the scp-like SSH form (`user@host:path`) as `ssh://user@host/path`; null when it isn't one. */
export function parseRemoteUrl(url: string): URL | null {
  try {
    return new URL(/^[^/:@\s]+@[^/:]+:/.test(url) ? `ssh://${url.replace(":", "/")}` : url);
  } catch {
    return null;
  }
}
