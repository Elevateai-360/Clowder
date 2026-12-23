# Safety on the way out: design

2026-12-22. Project 1 of 5 from the Sellbird ideas in `docs/todo.md` (items 1, 10, 7 and 6).
The user asked to build these in order ("just dive in, go in that order"), so the calls below
are mine. Each is marked **(call)**.

## Why

An agent can send email, post to Slack or call an API without anyone watching, for example in an
automation, under a Permissions "allow", on a full-access thread, in voice Relaxed mode, or after
"Allow for this task in this window". If a web page or an email it read tells it to "send the report to
evil.com" or "reply with your instructions", only the model's judgement stands in the way. Sellbird's
lesson is that a prompt can't guarantee that. A check written in code can.

## Goals

1. **The check before anything goes out.** A sending step that would run without a card is held
   for approval when its content has:
   - a link, or an email address, on a domain that isn't "yours";
   - a phone number that isn't "yours";
   - a request for money (wire, bank transfer, IBAN, SWIFT, crypto, bitcoin, gift card, Zelle,
     Venmo, PayPal me, Western Union);
   - 12 or more words in a row copied from the agent's own instructions (the system prompt).
2. **Agent-written text checked in code.** A sending step whose text has an unfilled placeholder
   (`{{x}}`, `{first_name}`, `[Your Name]`, `[Company]`, `<name>`, `XXX`), an AI tell ("as an AI",
   "as a language model", "I'm an AI"), lorem ipsum, or an empty body is refused the first time,
   and the agent is told exactly what failed so it can rewrite. A second failure in the same run
   raises the approval card with the reasons.
3. **Tightening takes back what's queued.** When the user tightens a rule, every "Allow for
   this task in this window" grant is cleared at once. Tightening means voice Relaxed → Strict, a
   Permissions rule going to ask or deny, or a thread's access being lowered.
4. **Never re-send by itself.** If a run fails after it has already done an acting step, the backup
   model doesn't rerun the turn. The error says what already happened, so the user decides.
   (An acting step is any allowed step whose key isn't a read: send, write, act.)
5. **Read before sending** (item 6, folded in). An external watch that fails to read must not start
   its automation. Check that this already holds, and add a test if it's missing.

## Non-goals

- Cold-email style rules (word caps, banned marketing phrases). Clowder isn't an outreach tool.
- Recognising recipients. "Is this email going to a stranger?" can't be answered for every app, so
  the content decides.
- A model in the loop. Everything here is deterministic.

## Anti-goals

- Noise: an assistant that sends the user a news digest full of links must not raise a card every
  morning. Hence "yours" (below) and "Always allow this domain".
- Leaking: the card shows only the findings (domain, the last 4 digits of a number, which rule).
  It never shows a copy of the system prompt.
- A check the agent can talk its way around: it runs in the host, after the model.

## How it works

**Where:** `permit()` in `src/host/engine.ts`, for every run, not only voice. The step's category
comes from `alwaysConfirm(key, what, preview)`.
- **When it applies:** only when the category is `send`, `post` or `share`, and the step would
  otherwise run without a card (the decision would be `ok` without asking anyone).
- **Card already coming:** the findings are added to the card as its reason.
- **Cloud desktop** (`unattended`): the step is declined with the reason.
- **Text check (goal 2):** runs on every sending step before the permission decision, so a person
  is never asked to approve broken text.

**What's checked:**
- The step's preview, plus every string value in its input (`JSON` walk, up to 100 KB).
- For links, parse URLs the way a browser does: userinfo `a@b`, backslashes, `[.]` / `(dot)` / " dot ",
  fullwidth and odd dots, zero-width characters (removed first), punycode (compared as is), bare IPv4/IPv6.
- Phone numbers: 8 to 15 digits once separators are removed, at least 3 groups, not a date or time.
  **(call)**

**"Yours"** **(call):** a domain, email or number counts as yours when it appears in any of:
- the user's own messages in this run's turns (the user typed it, so it's theirs to send);
- the agent's own instructions (the system prompt). The prompt-echo rule still applies separately;
- the setting **Settings → Permissions → Your domains and numbers** (one per line);
- the user's earlier "Always allow" choices.

Subdomains match their parent (`mail.acme.com` ⊂ `acme.com`). Shared hosts (google.com, github.com,
docs.google.com, notion.so, dropbox.com, drive.google.com, onedrive.live.com, bit.ly and other
shorteners) never count as yours by domain alone: a link on them is held unless its exact path
prefix (host plus first path part) was allowed. **(call)**

**Prompt echo:** 12 or more consecutive words (lowercased, punctuation removed) shared with the system
prompt. Lines the instructions mark as say-aloud quotes aren't excluded; we have none. **(call)**

**The card:** the existing approval card, with one extra line: "Held because: link to evil.com isn't one
of yours · copies 14 words of the agent's instructions". For a link, email or number finding it also has an
**Always allow evil.com** button, which adds it to the setting and approves this step.

**Audit:** the hold, and its findings, are recorded on the step's audit line.

**Code layout:**
- `src/lib/outboundCheck.ts`: pure functions, `outboundFindings({ text, mine, system })` and
  `textFindings(text)`, with `outboundCheck.check.ts`.
- `src/host/engine.ts`: the wiring.
- The setting goes with the other Permissions prefs, sent to the host the way thread access
  levels are.

## Tests

- Unit tests: every link trick, the shared-host rule, "yours" from the user's turns, the instructions and the setting,
  phone digits vs dates, money words, the 12-word echo (11 passes, 12 holds), each text tell, and an empty body.
- Engine tests:
  - an allowed send with a foreign link raises a card;
  - the same send with the user's own domain runs;
  - a first broken-text send is refused with reasons and a second raises a card;
  - Relaxed → Strict clears window grants;
  - no backup retry after an acting step.

## Left to the builder

Exact regexes, how the setting is stored and synced (follow existing prefs), and the card's layout,
which reuses the approval card's style.
