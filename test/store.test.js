// Runs the storage layer against a real Postgres engine (PGlite, in-process).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import * as S from '../lib/store.js';

const pg = new PGlite();
S.setQueryRunner(async (text, params) => (await pg.query(text, params)).rows);
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('schema creation is repeatable', async () => {
  for (const s of S.SCHEMA) await pg.query(s);
  await S.q('SELECT 1');
  const t = (await pg.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY 1")).rows.map(r => r.table_name);
  assert.deepEqual(t, ['app_docs', 'app_locks', 'auth_failures', 'qbo_connections']);
});

test('connections: save, update, list per environment, delete', async () => {
  await S.saveConn('sandbox', '111', { realmId: '111', name: 'A', access: 'x' });
  await S.saveConn('sandbox', '111', { realmId: '111', name: 'A2', access: 'y' });
  await S.saveConn('production', '222', { realmId: '222', name: 'B' });
  assert.equal((await S.getConn('sandbox', '111')).name, 'A2');
  assert.equal((await S.listConns('sandbox')).length, 1);
  assert.equal(await S.getConn('sandbox', '222'), null);
  await S.deleteConn('sandbox', '111');
  assert.equal(await S.getConn('sandbox', '111'), null);
});

test('locks: one owner at a time, released or expired locks can be taken', async () => {
  assert.equal(await S.acquireLock('L', 'a', 5000), true);
  assert.equal(await S.acquireLock('L', 'b', 5000), false);
  await S.releaseLock('L', 'b');               // not the owner: no effect
  assert.equal(await S.acquireLock('L', 'b', 5000), false);
  await S.releaseLock('L', 'a');
  assert.equal(await S.acquireLock('L', 'b', 150), true);
  await sleep(250);
  assert.equal(await S.acquireLock('L', 'c', 5000), true, 'expired lock is taken over');
  const race = await Promise.all(['p', 'q', 'r', 's'].map(o => S.acquireLock('R', o, 5000)));
  assert.equal(race.filter(Boolean).length, 1);
});

test('sign-in failures count up, reset after the window, and clear', async () => {
  assert.equal(await S.failCount('1.2.3.4'), 0);
  for (let i = 0; i < 3; i++) await S.recordFail('1.2.3.4', 900);
  assert.equal(await S.failCount('1.2.3.4'), 3);
  await S.clearFails('1.2.3.4');
  assert.equal(await S.failCount('1.2.3.4'), 0);
  await S.recordFail('5.5.5.5', 1);
  await sleep(1100);
  assert.equal(await S.failCount('5.5.5.5'), 0);
  await S.recordFail('5.5.5.5', 900);
  assert.equal(await S.failCount('5.5.5.5'), 1, 'expired window restarts at 1');
});

test('saved review documents and collections', async () => {
  await S.docSet('clients/acme', 'clients', 'acme', { name: 'Acme', n: 1 });
  await S.docSet('clients/acme', 'clients', 'acme', { name: 'Acme', n: 2 });
  await S.docSet('clients/acme/reviews/r1', 'clients/acme/reviews', 'r1', { at: '2026-01-31' });
  await S.docSet('clients/acme/reviews/r2', 'clients/acme/reviews', 'r2', { at: '2026-02-28', nested: { a: [1, 2] } });
  assert.equal((await S.docGet('clients/acme')).n, 2);
  assert.equal(await S.docGet('clients/none'), null);
  assert.equal((await S.docList('clients')).length, 1);
  const rv = await S.docList('clients/acme/reviews');
  assert.deepEqual(rv.map(d => d.id).sort(), ['r1', 'r2']);
  assert.deepEqual(rv.find(d => d.id === 'r2').data.nested.a, [1, 2]);
});

test('workspace latest revision uses optimistic concurrency without overwriting previous versions', async () => {
  const path='review-workspaces/qbo-123/periods/2026-03-31', col='review-workspaces/qbo-123/periods';
  await S.docSet(path+'/versions/v1',path+'/versions','v1',{revision:'v1',working:'old'});
  assert.equal(await S.docCompareSet(path,col,'2026-03-31',null,{revision:'v1'}),true);
  assert.equal(await S.docCompareSet(path,col,'2026-03-31',null,{revision:'other'}),false);
  const race=await Promise.all(['v2','v3'].map(revision=>S.docCompareSet(path,col,'2026-03-31','v1',{revision})));
  assert.equal(race.filter(Boolean).length,1);
  assert.equal((await S.docGet(path+'/versions/v1')).working,'old');
  assert.notEqual((await S.docGet(path)).revision,'v1');
  assert.equal(await S.docCompareSet(path.replace('31','30'),col,'2026-03-30','v1',{revision:'v4'}),false);
});
