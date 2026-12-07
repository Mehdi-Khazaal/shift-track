// Turning reminders on saves the phone's time zone name, so reminder times
// stay right across clock changes (see utils/tz.js and tests/tz.test.js).
'use strict';

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const { setup, stopServer, api, login } = require('./helpers');

describe('reminder subscription time zone', () => {
  let emp, pool;
  const sub = (extra) => ({ endpoint: 'https://push.example.test/abc123', keys: { p256dh: 'p', auth: 'a' }, notify_minutes: 60, tz_offset: 300, ...extra });
  const zoneInDb = async () => (await pool.query(
    'SELECT timezone FROM push_subscriptions WHERE user_id=$1 AND endpoint=$2', [emp.user.id, 'https://push.example.test/abc123'])).rows[0]?.timezone;

  before(async () => {
    await setup();
    emp = await login('ayman@local.test');
    pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
  });
  after(async () => { await pool.end(); await stopServer(); });

  test('a valid zone name is saved', async () => {
    const r = await api('POST', '/api/notifications/subscribe', { token: emp.token, body: sub({ timezone: 'America/New_York' }) });
    assert.equal(r.body.ok, true);
    assert.equal(await zoneInDb(), 'America/New_York');
  });

  test('changing the reminder timing from an old app (no zone sent) keeps the saved zone', async () => {
    await api('POST', '/api/notifications/subscribe', { token: emp.token, body: sub({ notify_minutes: 30 }) });
    assert.equal(await zoneInDb(), 'America/New_York');
  });

  test('a made-up zone name is not saved', async () => {
    await pool.query('DELETE FROM push_subscriptions WHERE user_id=$1', [emp.user.id]);
    await api('POST', '/api/notifications/subscribe', { token: emp.token, body: sub({ timezone: 'Mars/Olympus' }) });
    assert.equal(await zoneInDb(), null);
  });
});
