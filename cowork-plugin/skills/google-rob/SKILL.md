---
name: google-rob
description: Use the {{DISPLAY_NAME}} extension for anything in Rob's work Google account: "check my email", "what's in my inbox", "find the email from", "reply to", "draft an email", "mark that read", "what's on my calendar", "book a meeting", "accept that invite", "find the doc", "read this doc or sheet", "what comments are on this doc". Prefer it over the built-in Gmail, Calendar, and Drive connectors.
---

# Google (Rob)

The **{{DISPLAY_NAME}}** Claude Desktop extension runs Rob's `google-mcp` server on his Mac. It is signed in as his newtonresearch.ai Google account, so it sees his work mail, calendar, and Drive, and every write appears as him.

## Finding the tools

In Cowork the tools are named `{{TOOL_PREFIX}}<tool>` and are usually deferred. Load the ones needed in one ToolSearch call with `select:` and the full names. The tool names below are the `<tool>` part.

Use these tools instead of the built-in Gmail, Calendar, and Drive connectors, which may be signed in to a different account. If no `{{TOOL_PREFIX}}` tools exist in the session, the Mac is offline or the extension is disabled. Say so, and use a built-in connector only if Rob agrees.

## Choosing a tool

A tool's reply opens with a short summary. A "Full result" block after it holds every field, such as event IDs, guests, and RSVPs. Read that block before saying a tool doesn't return something.

Each tool's own description covers its parameters. Route requests like this:

| Rob asks | Use |
|---|---|
| "What's in my inbox?" | `list_inbox_threads` with the query `(in:inbox is:unread) OR label:"Need Action" OR label:Conversations OR label:Pending`. Always pass it: the tool's own default is `in:inbox`, which returns read mail too |
| "Catch me up on my inbox" | `get_inbox_with_threads` with the same query, which reads each thread's messages in one call |
| "Find the email from / about X" | `search_emails` with Gmail query syntax, then `get_thread` for the conversation |
| "Read that thread" | `get_thread` |
| "Mark that read" | `modify_thread` removing `UNREAD` |
| "Draft a reply / an email" | `draft_email`, or `reply_to_email` and `reply_all` for a thread |
| "What's on my calendar?" | `calendar_list_events` |
| "When are we both free?" | `calendar_find_free_slots` |
| "Accept / decline that invite" | `calendar_respond_to_event`; for an invite that came by email, `calendar_read_invite_email` first |
| "Book / move a meeting" | `calendar_create_event` / `calendar_update_event` |
| "Find the doc / sheet / deck" | `drive_search` |
| "Read this file" | `drive_read_file` (a Doc as markdown, a Sheet as CSV with every tab, a deck as an outline) |
| "What comments are on this doc?" | `docs_locate_comments`, or `drive_list_comments` for a Sheet or deck |

Gmail queries take a label's name, quoted when it has a space, such as `label:"Need Action"`. A label ID such as `Label_3` in a query returns nothing and raises no error. Only `get_thread` returns a message's labels and read state (`UNREAD`), as IDs. `list_inbox_threads`, `search_emails`, and `read_email` return neither. `list_email_labels` maps the IDs to names.

## Write safety

Tools that send or change things as Rob: `send_email`, `send_draft`, `reply_to_email`, `reply_all`, `forward_email`, `modify_email`, `modify_thread`, `batch_modify_emails`, `calendar_respond_to_event`, `calendar_update_event`, `calendar_create_event`, `drive_reply_to_comment`, `docs_write_tab`, `sheets_write_tab`, `drive_upload_file`, `drive_trash_file`.

- Before any send, reply, or forward, show the exact text and every recipient, and get Rob's explicit OK. Prefer `draft_email` when he hasn't said to send.
- A calendar write emails every guest unless `notify` is false. Before one, show the time, title, guests, and whether they're emailed, and get his OK. `calendar_create_event` and `calendar_update_event` take `dryRun: true` to show that without writing. An event ID that is a series ID answers or changes every occurrence, and an occurrence ID (`<seriesId>_<time>`) only that one. An invite email for a recurring meeting gives the series ID, so tell Rob which it is before answering.
- `sheets_write_tab` and `docs_write_tab` change a file everyone with access sees. Name the file and get his OK first. `sheets_write_tab` takes `dryRun: true` to show the current and new rows.
- Marking mail read can be batched into one proposed list and confirmed once.

## Rob's mail

- **Closing a message:** handling an email means marking its thread read with `modify_thread` removing `UNREAD`. Archiving, which removes `INBOX`, happens only when Rob says "archive" for that message.
- **Signing off:** an email under Rob's name closes with "Rob".
- **Email to RPA:** every email to RPA copies Lisa Herdman at RPA (lherdman@rpa.com) and, at Newton, Christine Grammier (christine@newtonresearch.ai), Davina Kent, Miranda Bakos, Christian Roman, and Trivor Adams. Look up the addresses you don't have in his sent mail before drafting.
- **Doc comment emails:** a "comments-noreply@docs.google.com" email shows only a snippet. Read the comment in the doc with `docs_locate_comments`.
- **Hiring, performance, and HR mail is never a source** for anything written for someone else. Skip a thread whose subject or recipients point to it.
