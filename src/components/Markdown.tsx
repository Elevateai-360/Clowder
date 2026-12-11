import { useState, type ReactNode } from "react";
import { AlertTriangle, Check, Copy, Info, Lightbulb, Square, SquareCheck } from "lucide-react";
import { MermaidBlock } from "./Mermaid";

/* --------------------------------------------------------------- inline */

/** **bold**, *italic*, ~~strike~~, `code`, [links](https://…) and bare URLs. */
function inline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern =
    /(\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s)<]+[^\s)<.,;:!?]|\*[^*\s][^*]*\*|(?<![\w])_[^_\s][^_]*_(?![\w]))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let i = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}-i${i++}`;
    if (token.startsWith("**") || token.startsWith("__")) {
      out.push(
        <strong key={key} className="font-semibold text-ink">
          {inline(token.slice(2, -2), key)}
        </strong>,
      );
    } else if (token.startsWith("~~")) {
      out.push(
        <del key={key} className="text-ink-tertiary">
          {token.slice(2, -2)}
        </del>,
      );
    } else if (token.startsWith("`")) {
      out.push(
        <code key={key} className="md-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("[")) {
      const label = token.slice(1, token.indexOf("]"));
      const href = token.slice(token.indexOf("(") + 1, -1);
      out.push(
        <a key={key} href={href} target="_blank" rel="noreferrer" className="md-link">
          {label}
        </a>,
      );
    } else if (token.startsWith("http")) {
      out.push(
        <a key={key} href={token} target="_blank" rel="noreferrer" className="md-link break-all">
          {token.replace(/^https?:\/\/(www\.)?/, "")}
        </a>,
      );
    } else {
      out.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/* --------------------------------------------------------------- blocks */

type ListItem = { text: string; checked?: boolean; children: Block[] };
type Align = "left" | "center" | "right";
type Block =
  | { type: "code"; lang: string; text: string }
  | { type: "heading"; level: number; text: string }
  | { type: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { type: "quote"; text: string; kind?: "note" | "tip" | "warning" }
  | { type: "table"; head: string[]; align: Align[]; rows: string[][] }
  | { type: "rule" }
  | { type: "p"; text: string };

const BULLET = /^(\s*)([-*+•]|\d+[.)])\s+(.*)$/;
const indentOf = (line: string) => line.match(/^\s*/)![0].replace(/\t/g, "    ").length;
const isSeparatorRow = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

function startsBlock(line: string, next?: string): boolean {
  return (
    /^\s*```/.test(line) ||
    /^#{1,6}\s/.test(line) ||
    BULLET.test(line) ||
    /^\s*>/.test(line) ||
    /^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line) ||
    (line.includes("|") && !!next && isSeparatorRow(next))
  );
}

function parseList(lines: string[], start: number): { block: Block; end: number } {
  const first = BULLET.exec(lines[start]!)!;
  const baseIndent = first[1]!.replace(/\t/g, "    ").length;
  const ordered = /\d/.test(first[2]!);
  const items: ListItem[] = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i]!;
    const m = BULLET.exec(line);
    if (m && indentOf(line) === baseIndent && /\d/.test(m[2]!) === ordered) {
      let text = m[3]!;
      let checked: boolean | undefined;
      const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
      if (task) {
        checked = task[1] !== " ";
        text = task[2]!;
      }
      items.push({ text, checked, children: [] });
      i++;
      // continuation lines and nested blocks belong to this item
      const nested: string[] = [];
      while (i < lines.length) {
        const next = lines[i]!;
        if (!next.trim()) {
          const after = lines[i + 1];
          if (after !== undefined && indentOf(after) > baseIndent && after.trim()) {
            nested.push("");
            i++;
            continue;
          }
          break;
        }
        if (indentOf(next) > baseIndent) {
          nested.push(next.slice(Math.min(indentOf(next), baseIndent + 2)));
          i++;
          continue;
        }
        if (!BULLET.test(next) && !startsBlock(next)) {
          // lazy continuation of the item's text
          items.at(-1)!.text += ` ${next.trim()}`;
          i++;
          continue;
        }
        break;
      }
      if (nested.length) items.at(-1)!.children = parse(nested.join("\n"));
      continue;
    }
    break;
  }
  return { block: { type: "list", ordered, start: ordered ? Number.parseInt(first[2]!, 10) || 1 : 1, items }, end: i };
}

function parse(text: string): Block[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^\s*```\s*([\w+-]*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i]!)) body.push(lines[i++]!);
      i++;
      blocks.push({ type: "code", lang: fence[1] ?? "", text: body.join("\n") });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1]!.length, text: heading[2]! });
      i++;
      continue;
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      blocks.push({ type: "rule" });
      i++;
      continue;
    }
    if (line.includes("|") && lines[i + 1] && isSeparatorRow(lines[i + 1]!)) {
      const head = splitRow(line);
      const align: Align[] = splitRow(lines[i + 1]!).map((c) =>
        c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "left",
      );
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) rows.push(splitRow(lines[i++]!));
      blocks.push({ type: "table", head, align, rows });
      continue;
    }
    if (BULLET.test(line)) {
      const { block, end } = parseList(lines, i);
      blocks.push(block);
      i = end;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) quote.push(lines[i++]!.replace(/^\s*>\s?/, ""));
      let body = quote.join("\n");
      let kind: "note" | "tip" | "warning" | undefined;
      const tag = /^\s*(?:\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]|\*\*(Note|Tip|Warning|Important|Caution):?\*\*:?)\s*/i.exec(body);
      if (tag) {
        const word = (tag[1] ?? tag[2] ?? "").toLowerCase();
        kind = word === "tip" ? "tip" : word === "warning" || word === "caution" ? "warning" : "note";
        body = body.slice(tag[0].length);
      }
      blocks.push({ type: "quote", text: body, kind });
      continue;
    }
    const para: string[] = [line];
    i++;
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!, lines[i + 1])) para.push(lines[i++]!);
    blocks.push({ type: "p", text: para.join("\n") });
  }
  return blocks;
}

/* --------------------------------------------------------------- render */

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="md-pre group/code">
      <div className="flex items-center justify-between px-3.5 pt-2 text-[11px] text-ink-tertiary">
        <span className="font-mono">{lang || "text"}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            });
          }}
          className="flex items-center gap-1 rounded-md px-1.5 py-0.5 opacity-70 transition hover:bg-white/[0.06] hover:text-ink hover:opacity-100"
        >
          {copied ? <Check size={11} /> : <Copy size={11} />} {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto px-3.5 pb-3 pt-1.5 font-mono text-[12.5px] leading-[1.65] text-ink">{text}</pre>
    </div>
  );
}

const isNumeric = (cell: string) => /^[\s$€£¥+\-–~≈]*[\d.,]+\s*(%|[kKmMbB]|ms|s|°C|°F|GB|MB|km\/h|mm)?\s*$/.test(cell.replace(/\*\*/g, ""));

function Table({ head, align, rows }: { head: string[]; align: Align[]; rows: string[][] }) {
  // a column of numbers reads best right-aligned, unless the author said otherwise
  const resolved = head.map((_, c) => {
    if (align[c] && align[c] !== "left") return align[c]!;
    const cells = rows.map((r) => r[c] ?? "").filter((x) => x.trim());
    return cells.length && cells.every(isNumeric) ? "right" : "left";
  });
  return (
    <div className="md-table-wrap">
      <table className="md-table">
        <thead>
          <tr>
            {head.map((h, c) => (
              <th key={c} style={{ textAlign: resolved[c] }}>
                {inline(h, `th${c}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {head.map((_, c) => (
                <td key={c} style={{ textAlign: resolved[c] }} className={resolved[c] === "right" ? "tabular-nums" : ""}>
                  {inline(row[c] ?? "", `td${r}-${c}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const CALLOUT = {
  note: { icon: Info, cls: "md-callout-note" },
  tip: { icon: Lightbulb, cls: "md-callout-tip" },
  warning: { icon: AlertTriangle, cls: "md-callout-warning" },
} as const;

function renderBlocks(blocks: Block[], prefix: string): ReactNode[] {
  return blocks.map((block, bi) => {
    const key = `${prefix}${bi}`;
    switch (block.type) {
      case "code":
        return block.lang.toLowerCase() === "mermaid" ? <MermaidBlock key={key} text={block.text} /> : <CodeBlock key={key} lang={block.lang} text={block.text} />;
      case "heading": {
        const cls = block.level <= 1 ? "md-h1" : block.level === 2 ? "md-h2" : block.level === 3 ? "md-h3" : "md-h4";
        return (
          <p key={key} className={cls} role="heading" aria-level={Math.min(block.level + 1, 6)}>
            {inline(block.text, key)}
          </p>
        );
      }
      case "rule":
        return <hr key={key} className="md-hr" />;
      case "table":
        return <Table key={key} head={block.head} align={block.align} rows={block.rows} />;
      case "quote": {
        if (block.kind) {
          const c = CALLOUT[block.kind];
          const Icon = c.icon;
          return (
            <div key={key} className={`md-callout ${c.cls}`}>
              <Icon size={15} className="mt-[3px] shrink-0" />
              <div className="min-w-0">{renderBlocks(parse(block.text), `${key}q`)}</div>
            </div>
          );
        }
        return (
          <blockquote key={key} className="md-quote">
            {renderBlocks(parse(block.text), `${key}q`)}
          </blockquote>
        );
      }
      case "list": {
        const tasks = block.items.some((it) => it.checked !== undefined);
        const items = block.items.map((item, li) => (
          <li key={li} className={item.checked !== undefined ? "md-task" : undefined}>
            {item.checked !== undefined &&
              (item.checked ? (
                <SquareCheck size={15} className="md-task-box text-accent" />
              ) : (
                <Square size={15} className="md-task-box text-ink-tertiary" />
              ))}
            <span className={item.checked ? "text-ink-tertiary line-through decoration-ink-tertiary/50" : undefined}>
              {inline(item.text, `${key}l${li}`)}
            </span>
            {item.children.length > 0 && <div className="md-nested">{renderBlocks(item.children, `${key}l${li}c`)}</div>}
          </li>
        ));
        return block.ordered ? (
          <ol key={key} className="md-ol" start={block.start}>
            {items}
          </ol>
        ) : (
          <ul key={key} className={tasks ? "md-ul md-ul-tasks" : "md-ul"}>
            {items}
          </ul>
        );
      }
      default: {
        const lines = block.text.split("\n");
        return (
          <p key={key} className="md-p">
            {lines.map((line, li) => (
              <span key={li}>
                {li > 0 && <br />}
                {inline(line, `${key}-${li}`)}
              </span>
            ))}
          </p>
        );
      }
    }
  });
}

/** Chat-reply Markdown: GFM tables, nested and task lists, callouts, code. */
export function Markdown({ text, className = "" }: { text: string; className?: string }) {
  return <div className={`md ${className}`}>{renderBlocks(parse(text), "b")}</div>;
}
