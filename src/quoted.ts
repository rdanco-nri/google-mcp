/**
 * Splits a message body into the new text and the reply chain under it.
 *
 * Nothing is discarded: a reader looped in mid-thread has only the
 * quoted chain as the earlier messages, so both parts are returned. A
 * forward is the content itself, so a body that forwards keeps its
 * forwarded block in `body`.
 */

import { htmlToText } from "./html.js";
import { pickBody, HTML_FALLBACK_NOTE } from "./utl.js";

export interface SplitBody {
  /** The text this message adds. */
  body: string;
  /** The reply chain quoted below it, or "" when there is none. */
  quoted: string;
}

const FORWARD_MARKER = /^(?:-{5,}\s*Forwarded message\s*-{5,}|Begin forwarded message:)/im;
const FORWARD_SUBJECT = /^\s*(?:fwd?|fw)\s*:/i;

// Each marks the first line of a quoted reply chain in plain text.
const QUOTE_MARKERS = [
  // Gmail and Apple: "On Tue, Dec 1, 2026 at 9:46 AM Matt <m@x> wrote:", sometimes wrapped.
  /^On\s[^\n]{0,300}(?:\n[^\n]{0,200})?\swrote:[ \t]*$/m,
  /^-{2,}\s*Original Message\s*-{2,}/im,
  // Outlook: a From: line followed by Sent: or Date:, optionally bold or under a rule.
  /^(?:_{10,}\n)?\*?From:\*?[^\n]+\n\*?(?:Sent|Date):\*?[^\n]+/m,
  /^>/m,
];

// Outlook and Gmail wrap the chain in these containers in HTML.
const HTML_QUOTE_STARTS = [
  /<div[^>]*class="[^"]*gmail_quote[^"]*"/i,
  /<div[^>]*id="(?:appendonsend|divRplyFwdMsg|mail-editor-reference-message-container)"/i,
  /<blockquote[^>]*type="cite"/i,
];

function firstIndex(text: string, patterns: RegExp[]): number {
  let best = -1;
  for (const re of patterns) {
    const m = re.exec(text);
    if (m && (best === -1 || m.index < best)) best = m.index;
  }
  return best;
}

/** Split plain text at the first quote marker that isn't inside a forward. */
export function splitQuotedText(text: string, subject = ""): SplitBody {
  const cut = firstIndex(text, QUOTE_MARKERS);
  if (cut <= 0) return { body: text, quoted: "" };
  const forward = text.search(FORWARD_MARKER);
  if (FORWARD_SUBJECT.test(subject) || (forward !== -1 && forward < cut)) {
    return { body: text, quoted: "" };
  }
  return { body: text.slice(0, cut).trimEnd(), quoted: text.slice(cut).trim() };
}

/**
 * Pick the readable body of a message and split off its reply chain.
 * An HTML pick splits at the chain's container before conversion, then
 * falls back to the plain-text markers.
 */
export function splitMessageBody(text: string, html: string, subject = ""): SplitBody {
  const picked = pickBody(text, html);
  if (picked.source !== "html") return splitQuotedText(picked.body, subject);

  const cut = firstIndex(html, HTML_QUOTE_STARTS);
  const forwarding = FORWARD_SUBJECT.test(subject);
  const split =
    cut > 0 && !forwarding
      ? (() => {
          const head = htmlToText(html.slice(0, cut));
          const forward = head.search(FORWARD_MARKER);
          return forward === -1
            ? { body: head.trimEnd(), quoted: htmlToText(html.slice(cut)).trim() }
            : splitQuotedText(htmlToText(html), subject);
        })()
      : splitQuotedText(htmlToText(html), subject);
  return { ...split, body: HTML_FALLBACK_NOTE + split.body };
}
