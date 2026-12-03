/**
 * Thread-domain tool registrars. PR #3 introduced the file with
 * `modify_thread`. PR #6 extends with `get_thread`,
 * `list_inbox_threads`, and `get_inbox_with_threads`. PR #7 deletes
 * the corresponding switch arms from the legacy dispatcher in
 * `src/index.ts`.
 */

import type { gmail_v1 } from "googleapis";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineTool, pullToolMeta as pull } from "./_shared.js";
import {
  ModifyThreadSchema,
  GetThreadSchema,
  ListInboxThreadsSchema,
  GetInboxWithThreadsSchema,
} from "../tools.js";
import { splitMessageBody } from "../quoted.js";
import { extractEmailContent, collectAttachmentsForThread } from "../mime-walkers.js";

type GmailMessagePart = gmail_v1.Schema$MessagePart;

function getH(headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string): string {
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || "";
}

// Gmail returns snippets with HTML entities still encoded.
const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};
function decodeEntities(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? m);
}

/** Label ID to display name, read once per call. A system label's name is its ID. */
async function labelNames(gmail: gmail_v1.Gmail): Promise<Map<string, string>> {
  const res = await gmail.users.labels.list({ userId: "me" });
  return new Map((res.data.labels ?? []).map((l) => [l.id ?? "", l.name ?? l.id ?? ""]));
}

/**
 * One row of a thread list. Labels sit on messages, not threads, so the
 * row carries the newest message's labels, read state, and sender.
 */
async function summarizeThread(
  gmail: gmail_v1.Gmail,
  thread: gmail_v1.Schema$Thread,
  names: Map<string, string>,
) {
  const detail = await gmail.users.threads.get({
    userId: "me",
    id: thread.id!,
    format: "metadata",
    metadataHeaders: ["Subject", "From", "To", "Cc", "Date"],
  });
  const messages = detail.data.messages || [];
  const latestMessage = messages[messages.length - 1];
  const latestHeaders = latestMessage?.payload?.headers;
  const latestLabels = latestMessage?.labelIds ?? [];
  return {
    threadId: thread.id || "",
    snippet: decodeEntities(latestMessage?.snippet || thread.snippet || ""),
    historyId: thread.historyId || "",
    messageCount: messages.length,
    latestMessage: {
      messageId: latestMessage?.id ?? "",
      from: getH(latestHeaders, "From"),
      to: getH(latestHeaders, "To"),
      cc: getH(latestHeaders, "Cc"),
      subject: getH(latestHeaders, "Subject"),
      date: getH(latestHeaders, "Date"),
      labels: latestLabels.map((id) => names.get(id) ?? id),
      unread: latestLabels.includes("UNREAD"),
      fromMe: latestLabels.includes("SENT"),
    },
  };
}

// Enough of each part to list attachments without fetching bodies.
const PART = "partId,filename,mimeType,body(attachmentId,size)";
const ATTACHMENT_FIELDS = `messages(id,payload(${PART},parts(${PART},parts(${PART},parts(${PART})))))`;

export function registerThreadTools(
  server: McpServer,
  gmail: gmail_v1.Gmail,
  authorizedScopes: readonly string[],
): void {
  // modify_thread — PR #3
  const modifyThread = pull("modify_thread");
  defineTool(
    server,
    "modify_thread",
    modifyThread.description,
    ModifyThreadSchema.shape,
    async (args) => {
      const requestBody: Record<string, unknown> = {};
      if (args.addLabelIds) requestBody.addLabelIds = args.addLabelIds;
      if (args.removeLabelIds) requestBody.removeLabelIds = args.removeLabelIds;
      await gmail.users.threads.modify({
        userId: "me",
        id: args.threadId,
        requestBody,
      });
      return {
        content: [
          {
            type: "text",
            text: `Thread ${args.threadId} labels updated successfully (all messages in thread modified)`,
          },
        ],
      };
    },
    modifyThread.annotations,
    modifyThread.scopes,
    authorizedScopes,
  );

  // get_thread — PR #6
  const getThread = pull("get_thread");
  defineTool(
    server,
    "get_thread",
    getThread.description,
    GetThreadSchema.shape,
    async (args) => {
      const threadResponse = await gmail.users.threads.get({
        userId: "me",
        id: args.threadId,
        format: args.format || "full",
      });
      const allMessages = threadResponse.data.messages || [];
      const names = allMessages.length ? await labelNames(gmail) : new Map<string, string>();
      const threadMessages = args.latestOnly ? allMessages.slice(-1) : allMessages;

      // Metadata and minimal reads carry no MIME parts, so attachment
      // names come from a second read limited to the part headers.
      const partsById = new Map<string, GmailMessagePart>();
      if (args.format === "metadata" || args.format === "minimal") {
        const parts = await gmail.users.threads.get({
          userId: "me",
          id: args.threadId,
          format: "full",
          fields: ATTACHMENT_FIELDS,
        });
        for (const m of parts.data.messages ?? []) {
          if (m.id && m.payload) partsById.set(m.id, m.payload);
        }
      }

      const messagesOutput = threadMessages.map((msg) => {
        const headers = msg.payload?.headers;
        const subject = getH(headers, "subject");
        const from = getH(headers, "from");
        const to = getH(headers, "to");
        const cc = getH(headers, "cc");
        const bcc = getH(headers, "bcc");
        const date = getH(headers, "date");

        let body = "";
        let quoted = "";
        if (args.format !== "minimal") {
          const { text, html } = extractEmailContent((msg.payload as GmailMessagePart) || {});
          ({ body, quoted } = splitMessageBody(text, html, subject));
        }

        const partsPayload = partsById.get(msg.id ?? "") ?? msg.payload;
        const attachments = partsPayload
          ? collectAttachmentsForThread(partsPayload, "get_thread.processAttachmentParts")
          : [];

        return {
          messageId: msg.id || "",
          threadId: msg.threadId || "",
          rfcMessageId: getH(headers, "message-id") || null,
          from,
          to,
          cc,
          bcc,
          subject,
          date,
          listUnsubscribe: getH(headers, "list-unsubscribe") || null,
          listId: getH(headers, "list-id") || null,
          precedence: getH(headers, "precedence") || null,
          body,
          quoted,
          labelIds: msg.labelIds || [],
          labels: (msg.labelIds || []).map((id) => names.get(id) ?? id),
          attachments: attachments.map((a) => ({
            filename: a.filename,
            mimeType: a.mimeType,
            size: a.size,
          })),
        };
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                threadId: args.threadId,
                messageCount: allMessages.length,
                messages: messagesOutput,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
    getThread.annotations,
    getThread.scopes,
    authorizedScopes,
  );

  // list_inbox_threads — PR #6
  const listInboxThreads = pull("list_inbox_threads");
  defineTool(
    server,
    "list_inbox_threads",
    listInboxThreads.description,
    ListInboxThreadsSchema.shape,
    async (args) => {
      const threadsResponse = await gmail.users.threads.list({
        userId: "me",
        q: args.query || "in:inbox",
        maxResults: args.maxResults || 50,
        pageToken: args.pageToken,
      });
      const threads = threadsResponse.data.threads || [];
      const names = threads.length ? await labelNames(gmail) : new Map<string, string>();
      const threadDetails = await Promise.all(
        threads.map((thread) => summarizeThread(gmail, thread, names)),
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                resultCount: threadDetails.length,
                nextPageToken: threadsResponse.data.nextPageToken ?? null,
                threads: threadDetails,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
    listInboxThreads.annotations,
    listInboxThreads.scopes,
    authorizedScopes,
  );

  // get_inbox_with_threads — PR #6
  const getInboxWithThreads = pull("get_inbox_with_threads");
  defineTool(
    server,
    "get_inbox_with_threads",
    getInboxWithThreads.description,
    GetInboxWithThreadsSchema.shape,
    async (args) => {
      const threadsResponse = await gmail.users.threads.list({
        userId: "me",
        q: args.query || "in:inbox",
        maxResults: args.maxResults || 50,
        pageToken: args.pageToken,
      });
      const threads = threadsResponse.data.threads || [];
      const nextPageToken = threadsResponse.data.nextPageToken ?? null;

      if (!args.expandThreads) {
        const names = threads.length ? await labelNames(gmail) : new Map<string, string>();
        const threadSummaries = await Promise.all(
          threads.map((thread) => summarizeThread(gmail, thread, names)),
        );
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { resultCount: threadSummaries.length, nextPageToken, threads: threadSummaries },
                null,
                2,
              ),
            },
          ],
        };
      }

      // Expand each thread with full message content (parallel fetch)
      const expandedThreads = await Promise.all(
        threads.map(async (thread) => {
          const threadDetail = await gmail.users.threads.get({
            userId: "me",
            id: thread.id!,
            format: "full",
          });
          const threadMessages = threadDetail.data.messages || [];
          const messages = threadMessages.map((msg) => {
            const headers = msg.payload?.headers;
            const subject = getH(headers, "subject");
            const from = getH(headers, "from");
            const to = getH(headers, "to");
            const cc = getH(headers, "cc");
            const bcc = getH(headers, "bcc");
            const date = getH(headers, "date");

            const { text, html } = extractEmailContent((msg.payload as GmailMessagePart) || {});
            const { body, quoted } = splitMessageBody(text, html, subject);

            const attachments = msg.payload
              ? collectAttachmentsForThread(
                  msg.payload,
                  "get_inbox_with_threads.processAttachmentParts",
                )
              : [];

            return {
              messageId: msg.id || "",
              threadId: msg.threadId || "",
              from,
              to,
              cc,
              bcc,
              subject,
              date,
              listUnsubscribe: getH(headers, "list-unsubscribe") || null,
              listId: getH(headers, "list-id") || null,
              precedence: getH(headers, "precedence") || null,
              body,
              quoted,
              labelIds: msg.labelIds || [],
              attachments: attachments.map((a) => ({
                filename: a.filename,
                mimeType: a.mimeType,
                size: a.size,
              })),
            };
          });
          return {
            threadId: thread.id || "",
            messageCount: messages.length,
            messages,
          };
        }),
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { resultCount: expandedThreads.length, nextPageToken, threads: expandedThreads },
              null,
              2,
            ),
          },
        ],
      };
    },
    getInboxWithThreads.annotations,
    getInboxWithThreads.scopes,
    authorizedScopes,
  );
}
