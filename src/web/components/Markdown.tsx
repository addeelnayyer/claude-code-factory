// Claude's Markdown as React elements, on the design system's roles. Everything renders as text nodes, so raw HTML in a
// message shows as written. Used by the Transcript.
import { memo, type ReactNode } from "react";

type Block =
  | { kind: "code"; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; text: string }
  | { kind: "rule" }
  | { kind: "paragraph"; text: string };

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
/** Whether a line starts a block other than a paragraph, ending the paragraph before it. */
const startsBlock = (line: string) => FENCE.test(line) || HEADING.test(line) || BULLET.test(line) || NUMBERED.test(line);

/** The blocks of a Markdown source: fenced code, headings, lists, quotes, rules and paragraphs. */
function blocksOf(source: string): Block[] {
  const lines = source.split("\n");
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence[1]!); i++) code.push(lines[i]!);
      i++;
      blocks.push({ kind: "code", text: code.join("\n") });
    } else if (!line.trim()) {
      i++;
    } else if (HEADING.test(line)) {
      const [, hashes, text] = HEADING.exec(line)!;
      blocks.push({ kind: "heading", level: hashes!.length, text: text! });
      i++;
    } else if (RULE.test(line)) {
      blocks.push({ kind: "rule" });
      i++;
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      const ordered = !BULLET.test(line);
      const item = ordered ? NUMBERED : BULLET;
      const items: string[] = [];
      for (; i < lines.length && lines[i]!.trim(); i++) {
        const m = item.exec(lines[i]!);
        if (m) items.push(m[1]!);
        else if (items.length) items[items.length - 1] += ` ${lines[i]!.trim()}`; // a wrapped item
      }
      blocks.push({ kind: "list", ordered, items });
    } else if (line.trimStart().startsWith(">")) {
      const quote: string[] = [];
      for (; i < lines.length && lines[i]!.trimStart().startsWith(">"); i++) quote.push(lines[i]!.trimStart().replace(/^>\s?/, ""));
      blocks.push({ kind: "quote", text: quote.join("\n") });
    } else {
      const start = i;
      const text: string[] = [];
      for (; i < lines.length && lines[i]!.trim() && (i === start || !startsBlock(lines[i]!)); i++) text.push(lines[i]!);
      blocks.push({ kind: "paragraph", text: text.join("\n") });
    }
  }
  return blocks;
}

/** Inline code, bold, italics and links; anything else reads as written. */
const INLINE = /(`+)([\s\S]+?)\1|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|\*([^*\s][^*]*?)\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  for (let m = INLINE.exec(rest); m; m = INLINE.exec(rest)) {
    if (m.index) out.push(rest.slice(0, m.index));
    const key = out.length;
    if (m[2] !== undefined) out.push(<code key={key} className="rounded-(--corner-tag) bg-(--surface-sunken) px-(--gap-tight) font-(family-name:--typeface-code) text-[0.9em] text-(--text)">{m[2]}</code>);
    else if (m[3] !== undefined || m[4] !== undefined) out.push(<strong key={key} className="font-bold text-(--text)">{inline(m[3] ?? m[4]!)}</strong>);
    else if (m[5] !== undefined) out.push(<em key={key}>{inline(m[5])}</em>);
    else out.push(<a key={key} href={m[7]} target="_blank" rel="noreferrer" className="text-(--text) underline">{inline(m[6]!)}</a>);
    rest = rest.slice(m.index + m[0].length);
  }
  if (rest) out.push(rest);
  return out;
}

/** A Markdown source as prose; parsed again only when the source changes, not on every new event in the Run. */
export const Markdown = memo(function Markdown({ source }: { source: string }) {
  return (
    <div className="flex flex-col gap-(--gap)">
      {blocksOf(source).map((b, i) => {
        switch (b.kind) {
          case "code":
            return <pre key={i} className="overflow-auto rounded-(--corner-tag) bg-(--surface-sunken) px-(--pad-row) py-(--gap) font-(family-name:--typeface-code) text-(length:--type-mono) leading-5 text-(--text)">{b.text}</pre>;
          case "heading":
            return <p key={i} className={`font-bold text-(--text) ${b.level <= 2 ? "text-(length:--type-body)" : ""}`}>{inline(b.text)}</p>;
          case "list": {
            const List = b.ordered ? "ol" : "ul";
            return (
              <List key={i} className={`flex flex-col gap-(--gap-tight) pl-(--indent-list) ${b.ordered ? "list-decimal" : "list-disc"} marker:text-(--text-faint)`}>
                {b.items.map((item, j) => <li key={j}>{inline(item)}</li>)}
              </List>
            );
          }
          case "quote":
            return <blockquote key={i} className="border-l-2 border-(--border-subtle) pl-(--pad-row) whitespace-pre-wrap text-(--text-muted)">{inline(b.text)}</blockquote>;
          case "rule":
            return <hr key={i} className="border-(--border-subtle)" />;
          case "paragraph":
            return <p key={i} className="whitespace-pre-wrap">{inline(b.text)}</p>;
        }
      })}
    </div>
  );
});
