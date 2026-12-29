import { Fragment, type ReactNode } from "react";
import { cx } from "./cx";
import { RichText } from "./links";

const HEADING = /^\s*#{1,6}\s/;
const BULLET = /^\s*[-*] /;

/** Paragraphs, each heading in one apart from the lines under it. */
function blocksOf(text: string): string[][] {
  const blocks: string[][] = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    let open: string[] = [];
    for (const line of paragraph.split("\n"))
      if (!open.some((one) => one.trim()) && HEADING.test(line)) {
        blocks.push([line]);
        open = [];
      } else open.push(line);
    if (open.some((line) => line.trim())) blocks.push(open);
  }
  return blocks;
}

function blockOf(lines: readonly string[]): ReactNode {
  const first = lines[0] ?? "";
  if (HEADING.test(first))
    return (
      <h4 className="pt-1 text-sm font-extrabold">
        <RichText text={first.replace(/^\s*#{1,6}\s+/, "")} />
      </h4>
    );
  if (BULLET.test(first)) {
    const items: string[] = [];
    for (const line of lines) {
      if (BULLET.test(line)) items.push(line.replace(BULLET, ""));
      else items[items.length - 1] += ` ${line.trim()}`;
    }
    return (
      <ul className="flex list-disc flex-col gap-1 ps-5 marker:text-ui-soft">
        {items.map((item, at) => (
          <li key={at}>
            <RichText text={item} />
          </li>
        ))}
      </ul>
    );
  }
  if (lines.every((line) => /^\s*>/.test(line)))
    return (
      <blockquote className="border-s-2 border-ui-line ps-3 text-ui-soft italic">
        <RichText
          text={lines.map((line) => line.replace(/^\s*>\s?/, "")).join(" ")}
        />
      </blockquote>
    );
  return (
    <p>
      <RichText text={lines.map((line) => line.trim()).join(" ")} />
    </p>
  );
}

/**
 * The little Markdown pages use: paragraphs, bulleted lists (a wrapped bullet
 * goes on), quotes and emphasis, with `[[links]]` live. Lines a source wraps
 * join up.
 */
export function Prose({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return (
    <div
      className={cx(
        "flex flex-col gap-3 text-[0.9375rem] leading-[1.65] text-pretty",
        className,
      )}
    >
      {blocksOf(text).map((lines, index) => (
        <Fragment key={index}>{blockOf(lines)}</Fragment>
      ))}
    </div>
  );
}
