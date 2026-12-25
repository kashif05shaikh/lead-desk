# Lead Desk — Incident write-ups

Six reported problems, investigated against the production notes in the
README (API on AWS Lambda in ap-south-1, several instances running at once,
hosted SQLite at ~10 ms per query round trip, digest scheduled 9:00 AM IST,
enquiry form embedded on client sites, migrations 001–003 already applied).

For each problem I wrote a failing test first (`test/incidents.test.js`),
confirmed it failed against the original code, then fixed the cause. All
tests pass with `npm test`.

---

## 1. "Leads that come in late at night are missing from the next morning's summary"

**How I found it.** Read `server/lib/digest.js`. The window's end was built
with an explicit IST offset, but the start was not:

```js
const start = new Date(`${ymd}T00:00:00`);            // server-local time
const end   = new Date(`${ymd}T23:59:59.999+05:30`);  // IST
```

The comment claimed local midnight is IST midnight because the server runs
in the Mumbai region. That is the trap: Lambda's clock is UTC regardless of
region. So in production the window actually started at 00:00 UTC, i.e.
05:30 IST, silently dropping every lead created between 00:00 and 05:30 IST
— exactly the "late at night" leads. On a developer laptop set to IST the
bug does not reproduce, which is why it survived.

**Fix.** Compute both bounds with an explicit `+05:30` offset, as a half-open
window `[start, end)`. I factored this into a shared `istDayWindow(now,
dayOffset)` helper in `digest.js` (also used for the stats counter in
problem 2), and changed the digest query to `created_at >= start AND
created_at < end`.

**Test.** `digest includes a lead created at 1am IST yesterday` — with the
clock fixed at 9:00 AM IST on 25 Dec, leads created 01:00 IST and 23:30 IST
on 24 Dec are included, and one at 00:30 IST on 25 Dec is not. Before the
fix the count was 1 instead of 2.

## 2. "The Leads today counter sometimes drops back to zero on the live site"

**How I found it.** `GET /api/stats` returned a counter held in process
memory (`let leadsToday = 0` in `server/app.js`), incremented on each POST
that process happened to handle. The README says Lambda runs several copies
of the API and freezes/shuts down idle ones. Every fresh instance starts at
zero, and each instance only counts the submissions routed to it — so the
dashboard number depends on which instance answers and resets whenever one
recycles. It "works fine on the developer's laptop" because there is exactly
one long-lived process there.

**Fix.** Deleted the in-memory counter. `/api/stats` now counts leads in the
database whose `created_at` falls in today's IST window (the
`istDayWindow` helper from problem 1), so every instance gives the same,
correct answer.

**Test.** `stats counts leads already in the database for today (IST)` —
inserts a lead directly into the database (simulating one created by another
instance, or before a restart) with the clock fixed at IST noon, and expects
`leadsToday` to be 1. Before the fix it was 0.

## 3. "The leads list takes several seconds to load now that we have a few hundred leads"

**How I found it.** `GET /api/leads` fetched the leads, then ran two extra
queries **per lead**: one for the owner's name, one for the notes count. A
classic N+1. Locally each query is sub-millisecond, but in production every
query is a ~10 ms network round trip, so 400 leads ≈ 801 queries ≈ 8
seconds.

**Fix.** One query with `LEFT JOIN users` for the owner name and
`LEFT JOIN notes ... GROUP BY leads.id` with `COUNT(notes.id)` for the notes
count. Same response shape, constant query count.

**Test.** `leads list runs a constant number of queries regardless of lead
count` — counts `db.prepare` calls during a list request with 20 leads and
asserts ≤ 3 (user lookup + list query), while checking `owner_name` and
`notes_count` are still correct. Before the fix it made 42 queries for 20
leads.

## 4. "A sales manager says she can see leads that belong to the Accounts team"

**How I found it.** `server/lib/access.js` documented "manager — every lead
in their team" but implemented managers the same as admins:

```js
if (user.role === 'admin' || user.role === 'manager') return { where: '1 = 1', params: [] };
```

Checking the other routes found the same class of bug twice more:
`GET /api/leads/:id` and `POST /api/leads/:id/notes` had **no scope check at
all**, so any signed-in user could read (or annotate) any lead by guessing
its id, even one the list correctly hid from them.

**Fix.** Managers are scoped to `leads.team = ?`. The detail and
add-note routes now apply the same `leadScope` filter and return 404 for
leads outside the caller's scope (404 rather than 403, so the API doesn't
confirm the lead exists).

**Test.** `sales manager only sees sales leads, including by direct id` —
the sales manager's list contains only the sales lead, fetching the accounts
lead by id returns 404, and posting a note to it returns 404 and writes
nothing. Before the fix the list contained both leads.

## 5. "After the latest database migration, the notes on every lead show up empty"

**How I found it.** Migration `003_notes_content.sql` adds the `content`
column the app now reads, then backfills it with the condition inverted:

```sql
ALTER TABLE notes ADD COLUMN content TEXT;
UPDATE notes SET content = body WHERE content IS NOT NULL;
```

A freshly added column is NULL for every existing row, so the `UPDATE`
matched nothing. The data was never lost — it is still in `body` — but the
app reads `content`, so every note renders empty. The seed script had the
same blind spot: it inserted notes with `body` only, so even a freshly
seeded database showed empty notes.

**Fix.** Migrations 001–003 have already run in production and must not be
edited, so I added `004_notes_content_backfill.sql`:

```sql
UPDATE notes SET content = body WHERE content IS NULL;
```

and updated `server/seed.js` to write both `body` and `content`.

**Test.** `migration 004 backfills note content from body` — stages copies
of migrations 001–003 in a temp directory (the production state), inserts a
note whose text is only in `body`, then adds migration 004, re-runs the
migrator, and asserts `content` now holds the text.

## 6. "Some people get our thank-you message twice, and their lead shows up twice in the list"

**How I found it.** The form already does the right thing: it generates a
stable `submission_id` per form and reuses it on a double-tap. But the
server ignored that safety net twice over — there was no uniqueness
constraint on `submission_id`, and `POST /api/leads` **awaited the thank-you
email before inserting**, so two concurrent submissions both sent mail and
both inserted. On slow mobile connections (per the README) double-taps are
common.

**Fix.**

- `005_unique_submission_id.sql`: first deletes existing duplicates, keeping
  the earliest lead per `submission_id` (deleting the duplicates' notes
  first to satisfy the foreign key), then creates a unique index on
  `leads(submission_id)`. SQLite unique indexes allow multiple NULLs, so
  submissions without an id are unaffected.
- `POST /api/leads` now **inserts first** to claim the `submission_id`. If
  the insert conflicts, it returns the existing lead's id without sending
  another email; the thank-you is only sent for a newly inserted lead. The
  response is the same 201 + id either way, so retries are idempotent from
  the client's point of view.
- Defence in depth in `web/src/EnquiryForm.jsx`: the Send button is disabled
  while a submission is in flight.

One trade-off to be aware of: if the email provider fails after the insert,
the lead exists but no thank-you was sent, and a retry with the same
`submission_id` will return the lead without re-sending. That is the safer
failure mode here (no duplicate leads/emails), and a production version
could add an outbox retry for the thank-you.

**Test.** `double-tap with the same submission_id creates one lead and one
email` — fires two concurrent POSTs with the same `submission_id` and
asserts one lead row, one outbox email, and the same id returned to both.
Before the fix it created two leads with different ids. I also verified
migration 005 by hand against a database containing pre-existing duplicates:
the earliest lead is kept, duplicate notes are removed, NULL
`submission_id` rows are untouched, and a further duplicate insert is
rejected.

---

## Extra fix: `npm test` did not run

`package.json` had `"test": "node --test test/"`, which fails on Node 24
with `MODULE_NOT_FOUND` for the directory. Changed it to `"node --test"`,
which discovers the tests under `test/` as the README promises. All 11 tests
(4 existing + 6 incident tests, plus the helpers file the runner picks up)
pass, and `npm run build` still succeeds.
