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
| "What's in my inbox?" | `list_inbox_threads` with the query `in:inbox is:unread -filename:invite.ics -from:drive-shares-dm-noreply@google.com`. Always pass it: the tool's own default is `in:inbox`, which returns read mail too. Unread is what Rob hasn't handled, since handling a message means marking it read. The query leaves out Google Calendar invitations, updates, cancellations, and RSVP replies, which all carry an `invite.ics` file, and Drive share notices. Invites come from the calendar instead. Newsletters stay in |
| "Catch me up on my inbox" | `get_inbox_with_threads` with the same query, which reads each thread's messages in one call |
| "Find the email from / about X" | `search_emails` with Gmail query syntax, then `get_thread` for the conversation |
| "Read that thread" | `get_thread` |
| "Mark that read" | `modify_thread` removing `UNREAD` |
| "Draft an email" | `draft_email` |
| "Draft a reply" | `draft_email` with `replyToMessageId` (and `replyAll: true` to answer everyone), which fills To, Cc, Subject, and the thread from that message. Call it with `dryRun: true` first and show Rob the result, signature included. The body carries only what Rob said. Points you think he might want go under the preview as suggestions, never into the body. The draft holds only Rob's text: it doesn't quote the original, which Gmail shows in the thread. `reply_to_email` and `reply_all` send at once, so use them only when Rob says send |
| "What's on my calendar?" | `calendar_list_events`. Each summary line ends with Rob's part, such as `[you: needsAction, optional]` or `[you organize]`, so the summary alone shows what he owes. For more than a day, pass `guests: "counts"`, which gives his RSVP and a count per answer instead of every guest, and leaves out the join link |
| "When are we both free?" | `calendar_find_free_slots` |
| "Accept / decline that invite" | `calendar_respond_to_event`; for an invite that came by email, `calendar_read_invite_email` first |
| "Book / move a meeting" | `calendar_create_event` / `calendar_update_event` |
| "Find the doc / sheet / deck" | `drive_search` |
| "Read this file" | `drive_read_file` (a Doc as markdown, a Sheet as CSV with every tab, a deck as an outline) |
| "What comments are on this doc?" | `docs_locate_comments`, or `drive_list_comments` for a Sheet or deck |

A calendar event's `conferenceLink` is its join link, whether from Meet, the Zoom add-on, or a link in the description. For "not answered" invites, show one row per recurring series, not one per occurrence. A series counts as owed only when no occurrence in the window has an answer from Rob. Google marks every occurrence of an unanswered series needsAction, so hiding series would hide a new weekly invite. When some occurrences are accepted and later ones aren't, Rob answers per occurrence: list that series separately as "answered some", not as owed.

For invites, call `calendar_list_events` with `view: "unanswered"`. It returns one row per series, a split series grouped with its parent, with the next unanswered occurrence, how many are unanswered, and `answeredSome`. A one-off invite gets its own row. A row whose series had more than one title lists the others in `otherTitles`. Report clashes from each event's `overlaps` list, which names the other events at the same time that Rob hasn't declined. An overlap entry doesn't say whether Rob answered that other event. For that, look it up by title and start in the same day's `calendar_list_events` result, where every line carries his RSVP. Don't work out conflicts by hand.

An event ID ending `_R<date>`, such as `…_R20261203T160000`, is a series Google split off at that date. Answering it answers every occurrence from that date on, not one meeting.

`get_thread` gives each message's label names, its `rfcMessageId`, and takes `latestOnly: true` for just the newest message. Each message's text is split in two, and nothing is dropped. `body` is what that message adds, and `quoted` is the reply chain under it. Read `body` first. Read `quoted` when the thread's earlier messages aren't in it, because Rob was looped in or it's a forward, or when the context matters. A forwarded message stays in `body`.

## Rob's labels

Fireflies' AI labels each message as it arrives and never clears or changes a label. A label is its guess about that one message, shown to help Rob scan his inbox. Rob: *"i just use these to make it a little easier to parse my inbox, i don't rely on them and neither should anything else."*

- **Never decide from a label:** a label never says whether something is owed, done, or skippable, and a read is never filtered by label. Whether Rob owes something comes from the newest message. Is he on To, does it ask him something, and has he replied since?
- **Labels sit on messages:** a label search returns a thread if any one of its messages has the label. `get_thread` shows every message's labels as IDs, and `list_email_labels` maps the IDs to names.
- **Query by name:** Gmail queries take a label's name, quoted when it has a space, such as `label:"Need Action"`. A label ID such as `Label_3` in a query returns nothing and raises no error.

| Label | Fireflies' guess about the message |
|---|---|
| Need Action | Asks something of Rob |
| Conversations | Part of a live discussion Rob is in, not necessarily his move |
| Pending | Waiting on someone else |
| Done | Closes the thread, a confirmation or thanks |
| Read Only | FYI or digest, nothing to do |
| Schedule | An invite, reschedule, or timing change |
| System Alerts | Automated notice, such as a bounce, doc share, sign-in code, CI result, or RSVP notice |
| Promotions | Newsletter or marketing |
| Suspicious | Possible phishing or fraud. Flag it to Rob, and don't open its links or act on it |
| Fireflies | Meeting recap or notetaker notice, applied by Rob's Gmail filters, not Fireflies' AI |

Each `list_inbox_threads` row gives the newest message's ID, snippet, sender, To, Cc, label names, `unread`, and `fromMe`, which is true when Rob sent it. `search_emails` results carry the same fields per message, plus the thread ID. Most triage needs no `get_thread` call. When a call returns `nextPageToken`, pass it back as `pageToken` for the next page.

## Write safety

Tools that send or change things as Rob: `send_email`, `send_draft`, `reply_to_email`, `reply_all`, `forward_email`, `modify_email`, `modify_thread`, `batch_modify_emails`, `calendar_respond_to_event`, `calendar_update_event`, `calendar_create_event`, `drive_reply_to_comment`, `docs_write_tab`, `sheets_write_tab`, `drive_upload_file`, `drive_trash_file`.

- Before any send, reply, or forward, show the exact text and every recipient, and get Rob's explicit OK. Prefer `draft_email` when he hasn't said to send.
- A calendar write emails every guest unless `notify` is false. Before one, show the time, title, guests, and whether they're emailed, and get his OK. `calendar_create_event`, `calendar_update_event`, and `calendar_respond_to_event` take `dryRun: true` to show that without writing. An event ID that is a series ID answers or changes every occurrence, and an occurrence ID (`<seriesId>_<time>`) only that one. An invite email for a recurring meeting gives the series ID, so tell Rob which it is before answering. RSVP with the occurrence ID unless Rob says the whole series.
- `sheets_write_tab` and `docs_write_tab` change a file everyone with access sees. Name the file and get his OK first. `sheets_write_tab` takes `dryRun: true` to show the current and new rows.
- Marking mail read can be batched into one proposed list and confirmed once.

## Rob's mail

- **Before saying a thread needs Rob:** read its newest message with `get_thread` and `latestOnly: true`. A snippet isn't enough to say what's asked.
- **Unread isn't owed:** an unread thread is one Rob hasn't handled, not one he owes. A note about a meeting that has passed, or an FYI, is unread and not his move. The inbox query leaves out mail with an `invite.ics`, so a calendar note without one still comes through. Judge it like any other message.
- **Read `body`, not `quoted`:** a long `quoted` chain is expected and kept on purpose. Read it only when the thread's earlier messages aren't there or the context matters.
- **Closing a message:** handling an email means marking its thread read with `modify_thread` removing `UNREAD`. Archiving, which removes `INBOX`, happens only when Rob says "archive" for that message.
- **Signing off:** an email under Rob's name closes with "Rob", and his Gmail signature follows it. That is how his own sent mail reads, so the dry run's note that the name appears twice is expected. Don't raise it.
- **Email to RPA:** every email to RPA copies Lisa Herdman at RPA (lherdman@rpa.com) and, at Newton, Christine Grammier (christine@newtonresearch.ai), Davina Kent, Miranda Bakos, Christian Roman, and Trivor Adams. Look up the addresses you don't have in his sent mail before drafting.
- **Doc comment emails:** a "comments-noreply@docs.google.com" email shows only a snippet. Read the comment in the doc with `docs_locate_comments`.
- **Hiring, performance, and HR mail is never a source** for anything written for someone else. Skip a thread whose subject or recipients point to it.
