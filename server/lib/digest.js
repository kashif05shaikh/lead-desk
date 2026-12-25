const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SALES_HEAD = 'sales-head@leaddesk.example';

// The IST calendar day containing `now` (shifted by `dayOffset` days), as a
// half-open window [start, end). Always computed with an explicit +05:30
// offset: the production server clock is UTC (Lambda), not IST, even though
// the region is Mumbai, so server-local midnight is not IST midnight.
export function istDayWindow(now = new Date(), dayOffset = 0) {
  const ymd = new Date(now.getTime() + IST_OFFSET_MS + dayOffset * DAY_MS).toISOString().slice(0, 10);
  const start = new Date(`${ymd}T00:00:00+05:30`);
  const end = new Date(start.getTime() + DAY_MS);
  return { ymd, start, end };
}

// The daily summary covers "yesterday" in India (IST).
export function digestWindow(now = new Date()) {
  return istDayWindow(now, -1);
}

export async function runDigest(db, mailer, now = new Date()) {
  const { ymd, start, end } = digestWindow(now);
  const leads = db
    .prepare('SELECT id, name, email, team, created_at FROM leads WHERE created_at >= ? AND created_at < ? ORDER BY created_at')
    .all(start.toISOString(), end.toISOString());

  const lines = leads.map((l) => `- ${l.name} (${l.email}), ${l.team}`);
  const body = leads.length ? `${leads.length} new leads on ${ymd}:\n${lines.join('\n')}` : `No new leads on ${ymd}.`;
  await mailer.send({ to: SALES_HEAD, subject: `Lead summary for ${ymd}`, body });

  return { date: ymd, count: leads.length, leads };
}
