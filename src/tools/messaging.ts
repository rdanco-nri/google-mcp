/**
 * Messaging-domain tool registrars: `send_email`, `draft_email`,
 * `pair_recipient`, `reply_all`. Lands in PR #7 — the final
 * extraction batch before the legacy dispatcher in `src/index.ts`
 * goes away.
 *
 * `send_email` / `draft_email` / `reply_all` all route through
 * `sendOrDraftEmail` (PR #1's `src/email-send.ts`); `reply_all`
 * additionally walks the original message's headers to build the
 * To/Cc/References chain before calling into `sendOrDraftEmail`.
 *
 * `pair_recipient` is a thin wrapper over the
 * `addPairedAddress` / `removePairedAddress` / `readPairedList`
 * functions in `src/recipient-pairing.ts`.
 */

import type { gmail_v1 } from "googleapis";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool, pullToolMeta as pull } from "./_shared.js";
import {
  SendEmailSchema,
  DraftEmailSchema,
  PairRecipientSchema,
  ReplyAllSchema,
  ReplyToEmailSchema,
  ForwardEmailSchema,
} from "../tools.js";
import { sendOrDraftEmail, type EmailSendArgs } from "../email-send.js";
import { extractHeaders, makeHeaderGetter } from "../gmail-headers.js";
import { addPairedAddress, readPairedList, removePairedAddress } from "../recipient-pairing.js";
import {
  addFwdPrefix,
  addRePrefix,
  buildForwardQuotedBody,
  buildForwardQuotedHtml,
  buildReferencesHeader,
  buildReplyAllRecipients,
  parseEmailAddresses,
} from "../reply-all-helpers.js";
import { extractEmailContent } from "../mime-walkers.js";
import { htmlToText } from "../html.js";
import { pickBody } from "../utl.js";

/**
 * The single mailbox a sender-only reply goes to, in RFC 5322 §3.6.2
 * order: Reply-To, then Sender, then From. The chosen header must hold
 * exactly one mailbox; zero or several throws, because a sender-only
 * reply can't guess which one was meant.
 */
function senderOnlyRecipient(get: (name: string) => string): string {
  const replyToAddresses = parseEmailAddresses(get("reply-to"));
  const senderAddresses = parseEmailAddresses(get("sender"));
  const fromAddresses = parseEmailAddresses(get("from"));
  let replyToAddress: string | undefined;
  if (replyToAddresses.length === 1) {
    replyToAddress = replyToAddresses[0];
  } else if (replyToAddresses.length === 0 && senderAddresses.length === 1) {
    replyToAddress = senderAddresses[0];
  } else if (
    replyToAddresses.length === 0 &&
    senderAddresses.length === 0 &&
    fromAddresses.length === 1
  ) {
    replyToAddress = fromAddresses[0];
  }
  if (!replyToAddress) {
    const reason =
      replyToAddresses.length > 1
        ? "source message has multiple Reply-To: mailboxes (a sender-only reply cannot pick one arbitrarily)"
        : senderAddresses.length > 1
          ? "source message has multiple Sender: mailboxes"
          : fromAddresses.length === 0
            ? "source message has no From: / Sender: / Reply-To: header"
            : "source message has multiple From: mailboxes and no single Reply-To: / Sender: disambiguator";
    throw new Error(`Could not determine a unique recipient for reply (${reason})`);
  }
  return replyToAddress;
}

/**
 * Turn a `draft_email` call into send arguments. With
 * `replyToMessageId`, To, Subject, the thread, and the threading
 * headers come from that message, as `reply_to_email` and `reply_all`
 * build them.
 */
async function draftArgs(
  gmail: gmail_v1.Gmail,
  args: import("zod").infer<typeof DraftEmailSchema>,
): Promise<EmailSendArgs> {
  const { replyToMessageId, replyAll, dryRun: _dryRun, ...rest } = args;
  if (!replyToMessageId) {
    if (!rest.to?.length || rest.subject === undefined) {
      throw new Error("draft_email needs `to` and `subject`, or `replyToMessageId` for a reply.");
    }
    return { ...rest, to: rest.to, subject: rest.subject };
  }
  if (rest.to?.length || rest.subject !== undefined) {
    throw new Error(
      "With `replyToMessageId`, To and Subject come from the message. Leave `to` and `subject` out, and use `cc` to add people.",
    );
  }
  const original = await gmail.users.messages.get({
    userId: "me",
    id: replyToMessageId,
    format: "metadata",
    metadataHeaders: [
      "From",
      "To",
      "Cc",
      "Reply-To",
      "Sender",
      "Subject",
      "Message-ID",
      "References",
    ],
  });
  const get = makeHeaderGetter(original.data.payload?.headers || []);
  let to: string[];
  let cc: string[] = [];
  if (replyAll) {
    const profile = await gmail.users.getProfile({ userId: "me" });
    const me = profile.data.emailAddress?.toLowerCase() || "";
    ({ to, cc } = buildReplyAllRecipients(get("from"), get("to"), get("cc"), me));
    if (to.length === 0) throw new Error("Could not determine recipient for reply");
  } else {
    to = [senderOnlyRecipient(get)];
  }
  const extraCc = (rest.cc ?? []).filter((a) => !cc.includes(a));
  return {
    ...rest,
    to,
    cc: [...cc, ...extraCc].length ? [...cc, ...extraCc] : undefined,
    subject: addRePrefix(get("subject")),
    threadId: original.data.threadId || undefined,
    inReplyTo: get("message-id") || undefined,
    references: buildReferencesHeader(get("references"), get("message-id")),
  };
}

export function registerMessagingTools(
  server: McpServer,
  gmail: gmail_v1.Gmail,
  authorizedScopes: readonly string[],
): void {
  // send_email — PR #7
  const sendEmail = pull("send_email");
  defineTool(
    server,
    "send_email",
    sendEmail.description,
    SendEmailSchema.shape,
    (args) => sendOrDraftEmail(gmail, "send", args as EmailSendArgs),
    sendEmail.annotations,
    sendEmail.scopes,
    authorizedScopes,
  );

  // draft_email — PR #7 (same schema as send_email, action=draft)
  const draftEmail = pull("draft_email");
  defineTool(
    server,
    "draft_email",
    draftEmail.description,
    DraftEmailSchema.shape,
    async (args) =>
      sendOrDraftEmail(gmail, args.dryRun ? "preview" : "draft", await draftArgs(gmail, args)),
    draftEmail.annotations,
    draftEmail.scopes,
    authorizedScopes,
  );

  // pair_recipient — PR #7. The handler is sync (every dependency in
  // src/recipient-pairing.ts returns synchronously); wrap the return
  // in Promise.resolve so the defineTool signature
  // (args) => Promise<ToolResult> is satisfied without an empty
  // `async` keyword that ESLint would flag as no-await.
  const pairRecipient = pull("pair_recipient");
  function handlePairRecipient(
    args: import("zod").infer<typeof PairRecipientSchema>,
  ): import("./_shared.js").ToolResult {
    const { action, email } = args;
    if (action === "list") {
      const addresses = readPairedList();
      return {
        content: [
          {
            type: "text",
            text: `Paired recipients (${addresses.length}):\n${
              addresses.length > 0 ? addresses.map((a) => `  - ${a}`).join("\n") : "  (none)"
            }`,
          },
        ],
        structuredContent: { addresses, count: addresses.length },
      };
    }
    if (!email || email.trim() === "") {
      return {
        content: [
          {
            type: "text",
            text: `pair_recipient action "${action}" requires an \`email\` argument.`,
          },
        ],
        isError: true,
      };
    }
    if (action === "add") {
      const res = addPairedAddress(email);
      return {
        content: [
          {
            type: "text",
            text: res.added
              ? `Added "${res.address}" to the paired allowlist.`
              : `"${res.address}" was already paired; no change.`,
          },
        ],
        structuredContent: res,
      };
    }
    // action === "remove"
    const res = removePairedAddress(email);
    return {
      content: [
        {
          type: "text",
          text: res.removed
            ? `Removed "${res.address}" from the paired allowlist.`
            : `"${res.address}" was not in the paired allowlist; no change.`,
        },
      ],
      structuredContent: res,
    };
  }
  defineTool(
    server,
    "pair_recipient",
    pairRecipient.description,
    PairRecipientSchema.shape,
    (args) => Promise.resolve(handlePairRecipient(args)),
    pairRecipient.annotations,
    pairRecipient.scopes,
    authorizedScopes,
  );

  // reply_all — PR #7
  const replyAll = pull("reply_all");
  defineTool(
    server,
    "reply_all",
    replyAll.description,
    ReplyAllSchema.shape,
    async (args) => {
      // Fetch the original email to get headers
      const originalEmail = await gmail.users.messages.get({
        userId: "me",
        id: args.messageId,
        format: "full",
      });
      const headers = originalEmail.data.payload?.headers || [];
      const threadId = originalEmail.data.threadId || "";

      const get = makeHeaderGetter(headers);
      const originalFrom = get("from");
      const originalTo = get("to");
      const originalCc = get("cc");
      const originalSubject = get("subject");
      const originalMessageId = get("message-id");
      const originalReferences = get("references");

      const profile = await gmail.users.getProfile({ userId: "me" });
      const myEmail = profile.data.emailAddress?.toLowerCase() || "";

      const { to: replyTo, cc: replyCc } = buildReplyAllRecipients(
        originalFrom,
        originalTo,
        originalCc,
        myEmail,
      );

      if (replyTo.length === 0) {
        throw new Error("Could not determine recipient for reply");
      }

      const replySubject = addRePrefix(originalSubject);
      const references = buildReferencesHeader(originalReferences, originalMessageId);

      const emailArgs: EmailSendArgs = {
        to: replyTo,
        cc: replyCc.length > 0 ? replyCc : undefined,
        subject: replySubject,
        body: args.body,
        htmlBody: args.htmlBody,
        mimeType: args.mimeType,
        threadId,
        inReplyTo: originalMessageId,
        references,
        attachments: args.attachments,
      };

      await sendOrDraftEmail(gmail, "send", emailArgs);

      return {
        content: [
          {
            type: "text",
            text: `Reply-all sent successfully!\nTo: ${replyTo.join(", ")}${
              replyCc.length > 0 ? `\nCC: ${replyCc.join(", ")}` : ""
            }\nSubject: ${replySubject}\nThread ID: ${threadId}`,
          },
        ],
      };
    },
    replyAll.annotations,
    replyAll.scopes,
    authorizedScopes,
  );

  // reply_to_email — sender-only reply (no Cc broadcast). Resolves
  // the reply destination per RFC 5322 §3.6.2 precedence:
  // `Reply-To:` → `Sender:` → `From:`, accepting **exactly one
  // mailbox** at each level. Multi-mailbox or empty headers without
  // a downstream disambiguator → bail with isError so the agent
  // chooses explicitly (a sender-only tool cannot guess which of N
  // co-authors / N reply targets is the intended single recipient).
  // Threading headers (In-Reply-To / References / Subject Re:
  // prefix) are wired the same way `reply_all` does.
  const replyToEmail = pull("reply_to_email");
  defineTool(
    server,
    "reply_to_email",
    replyToEmail.description,
    ReplyToEmailSchema.shape,
    async (args) => {
      const originalEmail = await gmail.users.messages.get({
        userId: "me",
        id: args.messageId,
        format: "full",
      });
      const headers = originalEmail.data.payload?.headers || [];
      const threadId = originalEmail.data.threadId || "";

      const get = makeHeaderGetter(headers);
      const originalSubject = get("subject");
      const originalMessageId = get("message-id");
      const originalReferences = get("references");

      const replyToAddress = senderOnlyRecipient(get);
      const replyTo = [replyToAddress];

      const replySubject = addRePrefix(originalSubject);
      const references = buildReferencesHeader(originalReferences, originalMessageId);

      const emailArgs: EmailSendArgs = {
        to: replyTo,
        subject: replySubject,
        body: args.body,
        htmlBody: args.htmlBody,
        mimeType: args.mimeType,
        threadId,
        inReplyTo: originalMessageId,
        references,
        attachments: args.attachments,
      };

      await sendOrDraftEmail(gmail, "send", emailArgs);

      return {
        content: [
          {
            type: "text",
            text: `Reply sent successfully!\nTo: ${replyTo.join(", ")}\nSubject: ${replySubject}\nThread ID: ${threadId}`,
          },
        ],
      };
    },
    replyToEmail.annotations,
    replyToEmail.scopes,
    authorizedScopes,
  );

  // forward_email — the tool description in `src/tools.ts` is the
  // contract: what is quoted, what is refused, and what is not carried.
  const forwardEmail = pull("forward_email");
  defineTool(
    server,
    "forward_email",
    forwardEmail.description,
    ForwardEmailSchema.shape,
    async (args) => {
      const originalEmail = await gmail.users.messages.get({
        userId: "me",
        id: args.messageId,
        format: "full",
      });
      const originalHeaders = extractHeaders(originalEmail.data.payload ?? undefined);
      const { text, html } = extractEmailContent(originalEmail.data.payload || {});

      // The HTML read as text decides two things: whether the HTML shows
      // a reader anything, and what the plain-text part quotes when the
      // source's own text part is missing or a stub. HTML that reads as
      // empty leaves the source's own text as the quote.
      const htmlAsText = html ? htmlToText(html) : "";
      const picked = pickBody(text, html).source === "text" ? text : htmlAsText;
      const quotedText = picked.trim() !== "" ? picked : text;
      const quoteIsEmpty = quotedText.trim() === "";
      const hasAttachments = (args.attachments?.length ?? 0) > 0;

      if (quoteIsEmpty && !hasAttachments) {
        throw new Error(
          "Forward not sent: the source message has no text or HTML body to quote. " +
            "forward_email does not carry the source's attachments; download them " +
            "with download_attachment and pass their paths in attachments.",
        );
      }

      const forwardSubject = addFwdPrefix(originalHeaders.subject);
      const emailArgs: EmailSendArgs = {
        to: args.to,
        cc: args.cc,
        bcc: args.bcc,
        subject: forwardSubject,
        body: buildForwardQuotedBody(originalHeaders, quotedText, args.body),
        attachments: args.attachments,
        ...(htmlAsText !== "" && {
          htmlBody: buildForwardQuotedHtml(originalHeaders, html, args.body),
          mimeType: "multipart/alternative",
        }),
      };

      await sendOrDraftEmail(gmail, "send", emailArgs);

      return {
        content: [
          {
            type: "text",
            text: `Forward sent successfully!\nTo: ${args.to.join(", ")}${
              args.cc && args.cc.length > 0 ? `\nCC: ${args.cc.join(", ")}` : ""
            }${
              args.bcc && args.bcc.length > 0 ? `\nBCC: ${args.bcc.join(", ")}` : ""
            }\nSubject: ${forwardSubject}${
              quoteIsEmpty
                ? "\nNote: the source message has no body, so the quoted block is empty."
                : ""
            }`,
          },
        ],
      };
    },
    forwardEmail.annotations,
    forwardEmail.scopes,
    authorizedScopes,
  );
}
