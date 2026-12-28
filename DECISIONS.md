# Decisions

## What this is

`POST /handover` plus a one-page browser view. Code decides which items exist, their state, priority and sources. A model does two narrow jobs, reading the free-text log and wording the sentences, and code checks both results before anyone sees them. For notes from the log, code works from the topic, status and urgency the model gave each note.

I chose this over giving a model the whole job because repeated requests must agree, and because text inside a log must not be able to remove an item. I chose it over using no model because the log can be in any language and any shape.

## Deliberately skipped

- **Database and history.** The request carries the full history, so each handover is computed from it.
- **Login and tenants.** The demo endpoint is open, with a rate limit and a body limit. Production needs both.
- **React.** One HTML file covers choosing a morning and opening sources.
- **Editing or closing items in the browser.** Useful, but it needs storage.

## Model

OpenRouter's free models, tried in order until one returns output that matches the schema. I tried them on the sample log:

| Model | Result |
|---|---|
| Nemotron 3.5 Super, no reasoning step | Missed one of 9 notes at first. After a prompt fix it read all 9, in 26 and 42 seconds. Used first |
| Gemma 4 31B | Rate limited when I tried it, so not measured. Second |
| Nemotron 3.5 Lightning, no reasoning step | 28 seconds, but it skipped two notes and invented a quote about room 205, which the quote check refused. Last named fallback |
| GLM 5.3 | Reasoning cannot be turned off, and it was rate limited. Dropped |

In the first live run the reasoning step was on, and all three requests hit the 75 second limit I had then.

Free is right for a test with invented data and wrong for production:

- Free models allow 50 requests a day on an account without purchased credit, and a new handover needs at least two. When the limit is reached, a new log gets a `502`.
- Different models may answer after a restart, so wording can change. State and priority come from code, but they rest on what the model read.
- Some providers may train on what they receive. Real guest data needs a paid model with a no-training, no-retention agreement.

`OPENROUTER_MODELS` changes the list without a code change.

## Hosting

Vercel, deployed from the command line. It allows 300 seconds per request, enough for the slowest case of 170 (110 to read the log, 60 to word it), and it needs no idle-time restart of a minute or more. `src/server.ts` only starts the server because Vercel refuses an entry file that also exports something. The `Dockerfile` runs the same service anywhere else.

## Browser view

Hotel staff look things up by room, so the room number is the largest thing on each row. Colour follows the pink, yellow and white sheets of a front-desk form, and the order and headings say the same thing without colour. The typeface was designed to keep similar characters apart, because reading 206 as 208 sends someone to the wrong room.

## Reconciling across nights

1. Events and prose notes become the same `Entry` shape, so one set of rules handles both.
2. Everything after 07:00 hotel time on the chosen morning is dropped before entries are joined, ranked or worded. On 29 May the 48 hour passport rule is absent, because it was first logged on 30 May.
3. Entries are ordered by timestamp. File order is not reliable: `evt_0014` sits before the 29 May events but belongs to 30 May.
4. An entry joins an earlier one when the topic and the room or place match. For faults and complaints the subject must match too, so fixing the shower does not close the aircon. A shared guest name is never enough, and two different names in one room are kept apart.
5. State compares the thread at 07:00 yesterday with 07:00 today. The 312 no-show was logged as settled on 28 May and disputed the next night, so it is newly resolved on 28 May, new on 29 May and still open on 30 May.
6. An issue covering several rooms stays open until each room is done.

The rule for joining is strict on purpose. A missed join shows two items; a wrong join can hide one.

## Grounding

| Risk | Check |
|---|---|
| The model invents a note | Its quote must be found in the log character for character (only spacing, quote marks and dashes may differ) |
| It invents a room, guest or night | Rooms and guests must be in the quote; the night must be named in the log's own heading |
| It skips a note | Text under a night's heading that no note quotes is returned word for word in `unusedLogText`, apart from lead-ins and fragments under 12 characters. A skipped room number also raises a warning |
| A sentence adds a number or name | Refused unless its own sources contain it; the logged text is shown instead |
| A sentence claims an open issue is done | Refused the same way |
| A sentence describes an older night | Refused when it mentions nothing that is new in the latest entry. A live run said the 112 aircon part still had to be ordered, after it had arrived |
| A sentence says "tomorrow" or orders a payment | Refused. "Tomorrow" would move to the chosen morning, and nobody may have approved the money |
| An old entry reads like news | Code adds "No update since ..." to every open issue that tonight's shift did not touch |
| A log contains instructions | The wording step cannot add, remove or approve anything. The note is reported with fixed wording |

Incomplete and conflicting entries become visible "Check" lines: a missing room, a date that could mean two days, a record marked resolved that a later entry reopens, a deadline that cannot be worked out.

If reading the log fails, the answer is a `502`. If only the wording fails, the handover is complete and shows the logged text with a warning.

## Security

| Threat | Protection |
|---|---|
| A crafted entry that makes the server hang | Patterns that cannot backtrack, a 512 KB body limit, 20 requests a minute per client |
| Models that never answer | 110 seconds in total to read a log, 60 to word it |
| Log text that steers the model | When wording, the model cannot add, drop or rank items. Guest messages are never reworded, and a sentence unrelated to its entry is refused. When reading, a note it skips shows up in `unusedLogText` |
| Script inside log text | Shown as text only, and a content security policy blocks any script but the page's own |
| Leaked secrets or guest data | The key is only in the environment. Logs hold ids and counts, and errors never quote model output |

Still open: there is no login, so anyone with the URL can use up the model quota.

## Consistency

I ran the sample for both mornings, and an Indonesian log the prompt was not written for, on three freshly started servers. Each time the items, states, priorities and sources were identical. Only the wording changed. The deployed service gave the same structure as the local runs, and so did three repeats of each morning. A repeat answered from the cache is identical in full.

## Known limits

- A wrong label from the reading step is not caught. If the model calls an open note resolved, the item moves to "For information". Its source still shows the original text.
- The sentence check catches wrong numbers, names and completion claims. It cannot catch every wrong meaning, which is why the source is one click away.
- Two similar issues in the same room, such as two unpaid deposits, can be joined into one.
- Priority for structured events uses the event type and a few English phrases. An event described in another language still appears, but may be ranked `pending` instead of `act`.
- A log that names no night is shown under the chosen morning with a flag.
- The cache and the rate limit are in memory, and the host runs several copies of the server. A copy that has not seen a log reads it again, so wording may differ and quota is used twice. A shared store would fix both.
- A name that is written differently, such as a surname in Chinese and in English, is treated as two guests. That shows two items instead of hiding one.
- An issue without a room is joined across nights only when the wording overlaps, so a differently worded update shows as a second item.
- A misleading sentence that uses only true words from its entry can pass the check. In live runs on an Indonesian log, "tolong ditagih" (please chase the vendor) became "to be billed", and a guest moved from 305 to 307 was once described as moved to 305. The last runs of the sample log showed no such error. A stronger model is the first thing to change.

## Where AI helped most

Speed on work I could specify exactly. The plan listed the expected items, states and priorities for both mornings before any code existed, and AI wrote the code and tests against that list. It also helped by attacking its own work with hostile input.

It helped least at judging its own output. The first complete live run had the right number of items and a wrong sentence about room 112. Only reading the sentences showed it.

## An AI claim I verified

An AI agent reported that it had fixed how guest names are matched, with all 97 tests passing. The tests did pass. I had the claim checked against names the tests did not cover, by sending an unpaid and then a paid deposit for the same guest and room.

- "陈伟明" and "Zoë" had stopped matching themselves, so a paid deposit stayed open. The fix kept only the letters a to z.
- The same check showed an older mistake in the first AI version: "Daniel Foo" paying closed the debt of "Daniel Chen" in the same room.

Both are corrected in `40ee5da`, with tests in `test/threads.test.ts`. Run them with `npx vitest run test/threads.test.ts`.

## What surprised me

A harmless-looking pattern for reading "rooms 207, 210, 211" could hang the whole server. "room 1" followed by 16 commas took 0.6 seconds, and each extra comma nearly tripled it. Normal data would never have shown it.

## Hours 3 to 6

1. An evaluation set of logs in several languages, scored on missed notes and wrong states.
2. Store threads per hotel, so a night adds to history instead of resending it.
3. Let managers mark an item wrong, and feed that into the evaluation set.
4. Alerts on the rate of refused quotes and sentences per hotel.

## Time

Started 13:27 on 28 December 2026, last change 15:05. Before that I read the brief and wrote a plan with AI, including the expected result for both mornings. No code was written before the start.
