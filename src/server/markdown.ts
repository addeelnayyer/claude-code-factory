// Text put into Markdown so it shows as written.

/** `text` as a code span, fenced with more backticks than it holds in a row. */
export function codeSpan(text: string): string {
  const fence = "`".repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map(run => run.length)) + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** Where something is in a repository, `file:line` or the file alone, as a code span. */
export const codeLocation = (file: string, line: number | null) => codeSpan(line === null ? file : `${file}:${line}`);

/** Plain text that can go between a link's brackets: its brackets and backslashes escaped. */
export const plainLinkText = (text: string) => text.replace(/[\\[\]]/g, "\\$&");

/** A link to `url` showing the Markdown `text`, or `text` alone with no url. */
export const markdownLink = (text: string, url: string | null) => (url ? `[${text}](${url})` : text);
