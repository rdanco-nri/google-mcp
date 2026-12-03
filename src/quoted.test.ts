import { describe, expect, it } from "vitest";
import { splitMessageBody, splitQuotedText } from "./quoted.js";
import { HTML_FALLBACK_NOTE } from "./utl.js";

describe("splitQuotedText", () => {
  it("splits a Gmail reply at its 'On ... wrote:' line, keeping both parts", () => {
    const text =
      "Sounds good, see you then.\n\nOn Tue, Dec 1, 2026 at 9:46 AM Matt Emans <matt@x.com>\nwrote:\n> Can we meet Thursday?\n";
    expect(splitQuotedText(text)).toEqual({
      body: "Sounds good, see you then.",
      quoted:
        "On Tue, Dec 1, 2026 at 9:46 AM Matt Emans <matt@x.com>\nwrote:\n> Can we meet Thursday?",
    });
  });

  it("splits an Outlook reply at its From/Sent header", () => {
    const text =
      "Thanks Rob.\n\n________________________________\nFrom: Alex Harmon <alex@x.com>\nSent: Monday, November 30, 2026 4:02 PM\nTo: Rob\nSubject: Laptop\n\nPlease tell me when it ships.";
    const out = splitQuotedText(text);
    expect(out.body).toBe("Thanks Rob.");
    expect(out.quoted).toContain("Please tell me when it ships.");
  });

  it("keeps a forwarded message in the body", () => {
    const text =
      "FYI, see below.\n\n---------- Forwarded message ---------\nFrom: Boostr <hi@boostr.com>\nDate: Mon, Nov 30\n\nOn Mon someone wrote:\n> pitch";
    expect(splitQuotedText(text)).toEqual({ body: text, quoted: "" });
  });

  it("keeps everything in the body when the subject is a forward", () => {
    const text = "See below.\n\nFrom: A <a@x.com>\nSent: Monday\n\nThe pitch.";
    expect(splitQuotedText(text, "FW: pitch")).toEqual({ body: text, quoted: "" });
  });

  it("returns an empty quoted part when there is no chain", () => {
    expect(splitQuotedText("Just a note.")).toEqual({ body: "Just a note.", quoted: "" });
  });
});

describe("splitMessageBody", () => {
  it("splits an HTML reply at Gmail's quote container before converting it", () => {
    const html =
      '<div>New text here</div><div class="gmail_quote"><div>On Tue Matt wrote:</div><blockquote>Old &amp; quoted</blockquote></div>';
    const out = splitMessageBody("", html);
    expect(out.body).toBe(HTML_FALLBACK_NOTE + "New text here");
    expect(out.quoted).toContain("Old & quoted");
    expect(out.quoted).not.toContain("<");
  });

  it("uses the plain-text part when it is the real body", () => {
    const text =
      "Reply text that is long enough to be the real body of this message.\n\nOn Mon, A <a@x> wrote:\n> earlier";
    const out = splitMessageBody(text, `<p>${text}</p>`);
    expect(out.body).toBe("Reply text that is long enough to be the real body of this message.");
    expect(out.quoted).toContain("earlier");
  });
});
