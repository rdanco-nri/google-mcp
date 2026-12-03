/**
 * Send-or-draft pipeline for `send_email`, `draft_email`, and `reply_all`.
 *
 * Extracted from the legacy `CallToolRequestSchema` switch in
 * `src/index.ts` so the same code path can be exercised by unit tests
 * without spinning the whole MCP dispatcher (which calls main() on
 * module load and depends on environment-driven OAuth state).
 *
 * Three call sites consume `sendOrDraftEmail`:
 *   - `send_email` tool    → action: "send"
 *   - `draft_email` tool   → action: "draft"
 *   - `reply_all` tool     → action: "send" (after rebuilding To/Cc and
 *                            attaching In-Reply-To / References)
 *
 * The `gmail` client is passed in (rather than closed over) so the
 * function is reusable across multiple OAuth identities and trivially
 * mockable in tests.
 */

import type { gmail_v1 } from "googleapis";
import {
  ValidatedEmailArgs,
  createEmailMessage,
  createEmailWithNodemailer,
  resolveMimeType,
} from "./utl.js";
import { resolveDefaultSender } from "./sender-resolver.js";
import { resolveSignature, injectSignature } from "./signature-resolver.js";
import { requirePairedRecipients } from "./recipient-pairing.js";
import { asGmailApiError } from "./gmail-errors.js";
import { htmlToText } from "./html.js";

/** `preview` resolves everything a draft would carry and creates nothing. */
export type EmailAction = "send" | "draft" | "preview";

export interface EmailSendArgs extends ValidatedEmailArgs {
  threadId?: string;
  inReplyTo?: string;
}

export interface EmailSendResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
}

interface GmailMessageRequest {
  raw: string;
  threadId?: string;
}

/** RFC 5322 §2.1.1: a line may run at most 998 octets before its CRLF. */
export const MAX_LINE_OCTETS = 998;

/** Whether any line of `text` runs past `MAX_LINE_OCTETS` as UTF-8. */
function hasOverlongLine(text: string | undefined): boolean {
  if (!text) return false;
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const next = newline === -1 ? text.length : newline;

    // The \r of a CRLF ends the line and isn't part of it.
    const end = next > start && text[next - 1] === "\r" ? next - 1 : next;
    const units = end - start;

    // UTF-8 spends one to three octets per UTF-16 code unit, so only a
    // line between the two bounds needs measuring.
    if (units > MAX_LINE_OCTETS) return true;
    if (
      units * 3 > MAX_LINE_OCTETS &&
      Buffer.byteLength(text.slice(start, end), "utf8") > MAX_LINE_OCTETS
    ) {
      return true;
    }
    start = next + 1;
  }
  return false;
}

/**
 * Shape `args` so Nodemailer emits the same parts `createEmailMessage`
 * would: it sends whichever of `body` and `htmlBody` it is handed and
 * ignores `mimeType`.
 */
function asNodemailerParts(args: EmailSendArgs): EmailSendArgs {
  switch (resolveMimeType(args)) {
    case "multipart/alternative":
      return { ...args, htmlBody: args.htmlBody || args.body };
    case "text/html":
      return { ...args, body: "", htmlBody: args.htmlBody || args.body };
    default:
      return { ...args, htmlBody: undefined };
  }
}

/**
 * Assemble + base64url-encode the RFC 822 representation of a
 * message, the `raw` that `users.messages.send`, `users.drafts.create`,
 * and `users.drafts.update` all take. Picks the Nodemailer pipeline
 * when the message carries attachments (multipart MIME assembly is
 * non-trivial) or a body line too long to send unencoded, and the
 * lighter `createEmailMessage` path otherwise.
 */
export async function buildEncodedRawMessage(args: EmailSendArgs): Promise<string> {
  let message: string;
  if (args.attachments && args.attachments.length > 0) {
    message = await createEmailWithNodemailer(args);
  } else if (hasOverlongLine(args.body) || hasOverlongLine(args.htmlBody)) {
    message = await createEmailWithNodemailer(asNodemailerParts(args));
  } else {
    message = createEmailMessage(args);
  }
  return Buffer.from(message).toString("base64url");
}

/**
 * A note when the body's own sign-off repeats the signature's first
 * line, such as a body ending "Rob" above a signature opening "Rob
 * Danco". Returns null when there is no signature or no repeat.
 */
function signOffNote(body: string, signature: string | undefined): string | null {
  if (!signature) return null;
  const last = body.trimEnd().split("\n").pop()?.trim() ?? "";
  const first = htmlToText(signature).trim().split("\n")[0]?.trim() ?? "";
  if (!last || last.split(/\s+/).length > 3 || !first) return null;
  const name = last.replace(/[,.!-]+$/, "").toLowerCase();
  return name && first.toLowerCase().includes(name)
    ? `The body ends with "${last}" and the signature opens with "${first}", so the name appears twice.`
    : null;
}

/**
 * Send a Gmail message or save it as a draft.
 *
 * Mutates `validatedArgs` in place when:
 *   - `from` is empty/missing → resolved via `resolveDefaultSender(gmail)`
 *   - `threadId` is set but `inReplyTo` is not → both `inReplyTo` and
 *     `references` are populated from the thread's existing messages
 *
 * Throws on:
 *   - recipient-pairing gate violation (when `GOOGLE_MCP_RECIPIENT_PAIRING=true`
 *     and any To/Cc/Bcc address is not in `~/.google-mcp/paired.json`)
 *   - any Gmail API error from `messages.send` / `drafts.create`
 *
 * Thread-header resolution failures are logged to stderr and the send
 * continues without `In-Reply-To` / `References` (degraded but not broken).
 */
export async function sendOrDraftEmail(
  gmail: gmail_v1.Gmail,
  action: EmailAction,
  validatedArgs: EmailSendArgs,
): Promise<EmailSendResult> {
  try {
    // Recipient pairing gate — no-op unless
    // GOOGLE_MCP_RECIPIENT_PAIRING=true. When enabled, every
    // To/Cc/Bcc address must appear in ~/.google-mcp/paired.json
    // (manage via the `pair_recipient` tool). Caps the blast
    // radius of a prompt-injection-driven send.
    requirePairedRecipients([
      ...(validatedArgs.to ?? []),
      ...(validatedArgs.cc ?? []),
      ...(validatedArgs.bcc ?? []),
    ]);

    // Resolve `from` from the user's default send-as alias (with
    // displayName) when the caller didn't specify one. Using the
    // literal "me" works for the envelope but renders a bare
    // email address in the recipient's `From:` header — see
    // GongRzhe/Gmail-MCP-Server#77. Scope-degraded: on
    // `gmail.send`-only tokens the sendAs/getProfile calls fail
    // and we fall back to "me" (original behaviour).
    if (!validatedArgs.from || validatedArgs.from.trim() === "") {
      validatedArgs.from = await resolveDefaultSender(gmail);
    }

    // Auto-append the Gmail-configured HTML signature for the resolved
    // From: alias. Gmail's API does not inject signatures into
    // programmatically created drafts/sends — only the web UI does
    // that — so without this step every outgoing message ships
    // unsigned. injectSignature is idempotent (no-op if the marker is
    // already present in htmlBody) and safe when no signature is
    // configured (resolveSignature returns undefined and the helper
    // bails). When invoked on a plain-text-only body, it promotes the
    // message to multipart/alternative so the signature's HTML
    // (logos, links, custom styling) renders correctly while keeping
    // the original plain text as a fallback alternative.
    const signature = await resolveSignature(gmail, validatedArgs.from);
    injectSignature(validatedArgs, signature);

    // Auto-resolve threading headers when threadId is provided but inReplyTo is missing
    if (validatedArgs.threadId && !validatedArgs.inReplyTo) {
      try {
        const threadResponse = await gmail.users.threads.get({
          userId: "me",
          id: validatedArgs.threadId,
          format: "metadata",
          metadataHeaders: ["Message-ID"],
        });

        const threadMessages = threadResponse.data.messages || [];
        if (threadMessages.length > 0) {
          // Collect all Message-ID values for the References chain
          const allMessageIds: string[] = [];
          for (const msg of threadMessages) {
            const msgHeaders = msg.payload?.headers || [];
            const messageIdHeader = msgHeaders.find((h) => h.name?.toLowerCase() === "message-id");
            if (messageIdHeader?.value) {
              allMessageIds.push(messageIdHeader.value);
            }
          }

          // Last message's Message-ID becomes In-Reply-To.
          // threadMessages.length > 0 is guaranteed by the outer if;
          // the `?.` keeps the compiler happy under noUncheckedIndexedAccess.
          const lastMessage = threadMessages[threadMessages.length - 1];
          const lastHeaders = lastMessage?.payload?.headers || [];
          const lastMessageId = lastHeaders.find(
            (h) => h.name?.toLowerCase() === "message-id",
          )?.value;

          if (lastMessageId) {
            validatedArgs.inReplyTo = lastMessageId;
          }
          if (allMessageIds.length > 0) {
            validatedArgs.references = allMessageIds.join(" ");
          }
        }
      } catch (threadError: unknown) {
        const msg = threadError instanceof Error ? threadError.message : String(threadError);
        console.warn(
          `Warning: Could not fetch thread ${validatedArgs.threadId} for header resolution: ${msg}`,
        );
        // Continue without threading headers - degraded but not broken
      }
    }

    if (action === "preview") {
      const preview = {
        dryRun: true,
        from: validatedArgs.from ?? null,
        to: validatedArgs.to ?? [],
        cc: validatedArgs.cc ?? [],
        bcc: validatedArgs.bcc ?? [],
        subject: validatedArgs.subject,
        threadId: validatedArgs.threadId ?? null,
        inReplyTo: validatedArgs.inReplyTo ?? null,
        references: validatedArgs.references ?? null,
        body: validatedArgs.body,
        signatureAdded: Boolean(signature),
        signature: signature ? htmlToText(signature).trim() : null,
        signOff: signOffNote(validatedArgs.body, signature),
        originalQuoted: false,
        attachments: validatedArgs.attachments ?? [],
      };
      const line = (label: string, list: string[]) =>
        list.length ? [`${label}: ${list.join(", ")}`] : [];
      return {
        content: [
          {
            type: "text",
            text: [
              "DRY RUN — no draft was created. The draft would be:",
              `From: ${preview.from ?? "(default)"}`,
              ...line("To", preview.to),
              ...line("Cc", preview.cc),
              ...line("Bcc", preview.bcc),
              `Subject: ${preview.subject}`,
              ...(preview.threadId
                ? [`Thread: ${preview.threadId}, replying to ${preview.inReplyTo ?? "?"}`]
                : []),
              "Original quoted below: no.",
              "",
              preview.body,
              ...(preview.signature
                ? [
                    "--",
                    preview.signature,
                    "",
                    "The signature goes below the body after a -- line, in the HTML version only.",
                    ...(preview.signOff ? [preview.signOff] : []),
                  ]
                : ["", "No signature is added."]),
            ].join("\n"),
          },
        ],
        structuredContent: preview,
      };
    }

    // CR finding (PR #100): single-source the RFC 822 + base64url
    // assembly via `buildEncodedRawMessage` so the create / send /
    // update paths cannot drift apart over future edits. The helper
    // routes attachments through Nodemailer and the no-attachment
    // path through the lighter `createEmailMessage` builder, then
    // applies the same base64url encoding either way. Previously
    // the four `Buffer.from(message).toString("base64").replace(...)`
    // call sites were copy-pasted across the send-with-attachments,
    // draft-with-attachments, send-without, draft-without branches.
    const encodedMessage = await buildEncodedRawMessage(validatedArgs);

    const messageRequest: GmailMessageRequest = { raw: encodedMessage };
    if (validatedArgs.threadId) {
      messageRequest.threadId = validatedArgs.threadId;
    }

    if (action === "send") {
      const response = await gmail.users.messages.send({
        userId: "me",
        requestBody: messageRequest,
      });
      return {
        content: [
          {
            type: "text",
            text: `Email sent successfully with ID: ${response.data.id}`,
          },
        ],
      };
    }

    const response = await gmail.users.drafts.create({
      userId: "me",
      requestBody: { message: messageRequest },
    });
    return {
      content: [
        {
          type: "text",
          text: `Email draft created successfully with ID: ${response.data.id}`,
        },
      ],
    };
  } catch (error: unknown) {
    // Log attachment-related errors for debugging
    if (validatedArgs.attachments && validatedArgs.attachments.length > 0) {
      const { code, message } = asGmailApiError(error);
      const codeTag = code !== undefined ? ` (HTTP ${code})` : "";
      console.error(
        `Failed to send email with ${validatedArgs.attachments.length} attachments${codeTag}:`,
        message,
      );
    }
    throw error;
  }
}
