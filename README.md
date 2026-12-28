# Night-shift handover

Turns a hotel's structured front-desk events and free-text night log into a handover the morning manager can act on in 60 seconds. Every item links to the log entries behind it.

- **Browser view:** https://night-shift-handover-one.vercel.app
- **API:** `POST https://night-shift-handover-one.vercel.app/handover`

## Try it

This takes the sample input from the server and asks for the 30 May handover:

```bash
HOST=https://night-shift-handover-one.vercel.app
curl -s $HOST/sample | jq '{hotel, events, proseText, morningDate: "2026-05-30"}' |
  curl -sS -X POST $HOST/handover -H 'content-type: application/json' --data-binary @-
```

A new log takes two model calls: 20 to 70 seconds in my runs. A repeat takes under a second when it reaches a copy of the server that has seen the log. The host runs several copies, and in my test half of the repeats had to read the log again.

## Run it locally

Needs Node 22.18 or newer. There is no build step.

```bash
npm install
npm start                 # http://localhost:3000
npm test                  # never calls the model
npm run typecheck
```

Reading a free-text log needs an [OpenRouter](https://openrouter.ai/keys) key. Put it in a file named `.env`, which git ignores:

```
OPENROUTER_API_KEY=your-key
```

| Variable | Default |
|---|---|
| `OPENROUTER_API_KEY` | none; without it a request with `proseText` gets a `502` |
| `OPENROUTER_MODELS` | a comma-separated list, tried in order; defaults to the free models listed in `src/llm.ts` |
| `PORT` | `3000` |

Requests without `proseText` work without a key, using the logged text as wording.

## How it works

```
request -> validate -> read prose (model) -> check every quote -> cut off at 07:00
        -> join entries into threads -> state, priority, flags -> word it (model) -> check every sentence
```

| File | Role |
|---|---|
| `src/server.ts` | Starts the server |
| `src/http.ts` | Routes, limits, error codes, logging |
| `src/schema.ts` | Request and response shapes |
| `src/shift.ts` | Shift window and hotel time |
| `src/entries.ts` | Turns an event into the common entry shape |
| `src/prose.ts` | Reads the free-text log and verifies the result |
| `src/threads.ts` | Joins entries, decides state, priority and flags |
| `src/compose.ts` | Words the items and checks the wording |
| `src/llm.ts` | Model client: fallback models, time budget, cache |

## Responses

| Status | Meaning |
|---|---|
| `200` | A handover. Read `warnings`: an empty feed or a night without entries is reported there |
| `400` | Malformed JSON, invalid date or timestamp, wrong field type |
| `413`, `429` | Body over 512 KB; more than 20 requests a minute |
| `502` | The written log could not be read within 110 seconds, or at all. No handover is returned |

## Debugging a bad handover

Logs are JSON lines. Filter by `hotelId` and `morningDate`, then follow one `reqId`:

| Message | Tells you |
|---|---|
| `prose.read`, `wording.written` | Model used, tokens, duration, whether it came from the cache |
| `prose.verified` | Notes accepted, rejected (and why), undated, rooms the log mentions that no note covers, and passages left over |
| `wording.checked` | Items whose sentence was refused, with the reason |
| `handover.generated` | Item counts per priority, entries dropped by the 07:00 cutoff, warnings |
| `handover.failed` | Error code behind a `502` |

Guest names and log text are never logged.

The typeface is Atkinson Hyperlegible Next, under the [SIL Open Font License](web/fonts/OFL.txt).

Decisions and known limits are in [DECISIONS.md](DECISIONS.md).
