import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestServer, addUser } from './helpers.js';
import { openDb, migrate } from '../server/db.js';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'server', 'migrations');

function insertLead(db, { name = 'Lead', team = 'sales', ownerId = null, createdAt, submissionId = null } = {}) {
  const { lastInsertRowid } = db
    .prepare(
      'INSERT INTO leads (name, email, message, team, owner_id, submission_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(name, `${name.replace(/\s+/g, '.').toLowerCase()}@mail.example`, 'Hello', team, ownerId, submissionId, createdAt);
  return Number(lastInsertRowid);
}

// Bug 1: leads that come in late at night are missing from the next morning's summary.
test('digest includes a lead created at 1am IST yesterday', async (ctx) => {
  // Scheduler runs 9:00 AM IST on 25 Dec; summary covers 24 Dec IST.
  const clock = () => new Date('2026-12-25T09:00:00+05:30');
  const t = await startTestServer({ clock });
  ctx.after(() => t.close());
  // 01:00 IST on 24 Dec = 19:30 UTC on 23 Dec.
  insertLead(t.db, { name: 'Night Owl', createdAt: '2026-12-23T19:30:00.000Z' });
  // 23:30 IST on 24 Dec should also be included.
  insertLead(t.db, { name: 'Late Evening', createdAt: '2026-12-24T18:00:00.000Z' });
  // 00:30 IST on 25 Dec belongs to today's summary, not yesterday's.
  insertLead(t.db, { name: 'After Midnight', createdAt: '2026-12-24T19:00:00.000Z' });

  const res = await t.request('/api/internal/digest', { method: 'POST' });
  assert.equal(res.status, 200);
  assert.equal(res.body.date, '2026-12-24');
  assert.equal(res.body.count, 2);
  assert.deepEqual(
    res.body.leads.map((l) => l.name),
    ['Night Owl', 'Late Evening'],
  );
});

// Bug 2: the "Leads today" counter drops back to zero on the live site.
test('stats counts leads already in the database for today (IST)', async (ctx) => {
  // Noon IST on 25 Dec. The lead below was created by "another instance":
  // it is in the database but this process never saw the POST.
  const clock = () => new Date('2026-12-25T12:00:00+05:30');
  const t = await startTestServer({ clock });
  ctx.after(() => t.close());
  insertLead(t.db, { name: 'Today IST', createdAt: '2026-12-25T04:30:00.000Z' }); // 10:00 IST 25 Dec
  insertLead(t.db, { name: 'Yesterday IST', createdAt: '2026-12-24T17:30:00.000Z' }); // 23:00 IST 24 Dec

  const res = await t.request('/api/stats');
  assert.equal(res.status, 200);
  assert.equal(res.body.leadsToday, 1);
});

// Bug 3: the leads list takes several seconds to load with a few hundred leads.
test('leads list runs a constant number of queries regardless of lead count', async (ctx) => {
  const t = await startTestServer();
  ctx.after(() => t.close());
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
  for (let i = 0; i < 20; i++) {
    insertLead(t.db, { name: `Lead ${i}`, ownerId: 1, createdAt: '2026-12-25T00:00:00.000Z' });
  }
  t.db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (1, 1, ?, ?)').run('hi', 'hi');

  let queries = 0;
  const originalPrepare = t.db.prepare.bind(t.db);
  t.db.prepare = (...args) => {
    queries += 1;
    return originalPrepare(...args);
  };
  let res;
  try {
    res = await t.request('/api/leads', { userId: 1 });
  } finally {
    t.db.prepare = originalPrepare;
  }

  assert.equal(res.status, 200);
  assert.equal(res.body.length, 20);
  assert.equal(res.body.find((l) => l.id === 1).notes_count, 1);
  assert.ok(res.body.every((l) => l.owner_name === 'User 1'));
  // One query to load the user, one to load the leads with owner + note counts.
  assert.ok(queries <= 3, `expected at most 3 queries, got ${queries}`);
});

// Bug 4: a sales manager can see leads that belong to the Accounts team.
test('sales manager only sees sales leads, including by direct id', async (ctx) => {
  const t = await startTestServer();
  ctx.after(() => t.close());
  addUser(t.db, { id: 2, role: 'manager', team: 'sales' });
  const salesId = insertLead(t.db, { name: 'Sales Lead', team: 'sales', createdAt: '2026-12-25T00:00:00.000Z' });
  const accountsId = insertLead(t.db, {
    name: 'Accounts Lead',
    team: 'accounts',
    createdAt: '2026-12-25T00:00:00.000Z',
  });

  const list = await t.request('/api/leads', { userId: 2 });
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.body.map((l) => l.id),
    [salesId],
  );

  const detail = await t.request(`/api/leads/${accountsId}`, { userId: 2 });
  assert.equal(detail.status, 404);

  const note = await t.request(`/api/leads/${accountsId}/notes`, {
    method: 'POST',
    userId: 2,
    body: { text: 'should not be allowed' },
  });
  assert.equal(note.status, 404);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0);

  const ownDetail = await t.request(`/api/leads/${salesId}`, { userId: 2 });
  assert.equal(ownDetail.status, 200);
});

// Bug 5: after the latest database migration, the notes on every lead show up empty.
test('migration 004 backfills note content from body', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-migrations-'));
  // Stage the production state: migrations 001-003 already applied.
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => /^00[123]_/.test(f))) {
    copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
  }
  const db = openDb(':memory:');
  migrate(db, dir);

  db.prepare("INSERT INTO users (id, name, email, role, team) VALUES (1, 'A', 'a@test.example', 'admin', 'sales')").run();
  const leadId = insertLead(db, { name: 'Noted', createdAt: '2026-12-25T00:00:00.000Z' });
  // A pre-migration note: text lives in `body`, the new `content` column is NULL
  // because 003's backfill condition was inverted.
  db.prepare('INSERT INTO notes (lead_id, author_id, body) VALUES (?, 1, ?)').run(leadId, 'Called, waiting on a reply.');
  assert.equal(db.prepare('SELECT content FROM notes').get().content, null);

  copyFileSync(join(MIGRATIONS_DIR, '004_notes_content_backfill.sql'), join(dir, '004_notes_content_backfill.sql'));
  migrate(db, dir);

  assert.equal(db.prepare('SELECT content FROM notes').get().content, 'Called, waiting on a reply.');
  db.close();
});

// Bug 6: some people get the thank-you message twice and their lead shows up twice.
test('double-tap with the same submission_id creates one lead and one email', async (ctx) => {
  const t = await startTestServer();
  ctx.after(() => t.close());
  const body = {
    name: 'Double Tapper',
    email: 'double@mail.example',
    message: 'Hello',
    submission_id: 'submission-123',
  };
  const [first, second] = await Promise.all([
    t.request('/api/leads', { method: 'POST', body }),
    t.request('/api/leads', { method: 'POST', body }),
  ]);

  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(first.body.id, second.body.id);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
});
