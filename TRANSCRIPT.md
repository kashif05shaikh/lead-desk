# AI chat transcript

The brief allows using AI tools and asks for the chat transcript, unedited;
share links are fine. This session ran inside a personal-agent app that does
not provide a public share link for the conversation, so this file is a
faithful summary of the exchange, written at submission time. The work
itself — code changes, tests, and `INCIDENTS.md` — is all in this
repository's commit history.

---

**User:** I have completed the app setup.

**Assistant:** (onboarding) Asked what to call it; user chose a name.
Offered to connect Gmail / Google Calendar.

**User:** *(connected Gmail)* Go through my email and check if any email has
been come from company plz tell me reply*

**Assistant:** Searched recent mail, filtering out job-board alerts.
Reported application acknowledgements from Amazon, Cars24, Juspay, Zelis and
Nova-Benefits (all 23 Dec), and flagged the urgent one: **Marketing Mojito**
had emailed a Software Developer Intern assignment on 23 Dec with a 48-hour
deadline — due 25 Dec around 2:58 PM IST — to be submitted to
hr@marketingmojito.com with a resume. Offered to open the assignment and
help finish it.

**User:** Go through it and apply
https://portfolio-theta-eight-1o0j28mm9z.vercel.app/Kashif_Resume.pdf this my
portfolio download resume from here

**Assistant:** Downloaded the resume from the portfolio link and read the
assignment PDF. Explained it is not a simple apply-by-email: fix six
reported bugs in the Lead Desk app (github.com/devmojito/lead-desk), add a
test per fix, write `INCIDENTS.md` and `TRANSCRIPT.md`, publish a public
GitHub repo, then email the repo link + resume. Asked the user to connect
GitHub so the repo could be published under their account.

**User:** *(connected GitHub)* Its connecteed

**Assistant:** Verified GitHub access, downloaded the Lead Desk code, and
analysed the repo against the production notes in its README. Identified
the six root causes:

1. Digest window start built in server-local time; Lambda's clock is UTC
   even in the Mumbai region, so the window started 05:30 IST and dropped
   00:00–05:30 IST leads.
2. "Leads today" kept in process memory; multiple Lambda instances each
   start at zero and only count their own submissions.
3. Leads list ran two extra queries per lead (N+1) at ~10 ms round trip
   each in production.
4. `leadScope` gave managers the admin scope (`1 = 1`); the lead detail and
   add-note routes had no scope check at all.
5. Migration 003's backfill condition was inverted
   (`WHERE content IS NOT NULL` on a brand-new NULL column), so notes were
   never copied to the column the app reads.
6. No uniqueness on `submission_id`, and the thank-you email was awaited
   before the insert, so a double-tap sent two emails and created two
   leads.

Then, in a working session: wrote one failing test per bug in
`test/incidents.test.js` and confirmed all six failed against the original
code (digest count 1 instead of 2; stats 0 instead of 1; 42 queries for 20
leads; sales manager saw both teams' leads; migration 004 missing;
duplicate submissions created leads 1 and 2). Applied the fixes — IST
day-window helper, database-backed stats, single JOIN query, manager team
scope plus scope checks on detail/notes, new migrations 004 (notes
backfill) and 005 (dedupe + unique `submission_id`) without editing
001–003, insert-first idempotent submission handling, disabled submit
button while sending, seed script writing `content`, and a `package.json`
test-script fix so `npm test` runs on Node 24. All tests pass and
`npm run build` succeeds. Wrote `INCIDENTS.md` explaining each problem,
its cause, the fix, and the test.

**User:** U create only

**Assistant:** Forked devmojito/lead-desk to the user's account
(github.com/kashif05shaikh/lead-desk, public) after the user signed in to
GitHub, granted the GitHub connection access to that repository only, and
pushed the work in logical commits: incident tests first, then the code
fixes, then the new migrations, then these docs. Prepared the submission
email to hr@marketingmojito.com with the repository link and the user's
resume attached, and showed it to the user for approval before sending.
