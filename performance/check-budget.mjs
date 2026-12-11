import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { application } from '../server/http.js';
import { Store } from '../editions/store.js';
import { seed, seedEvolution, splitManufacturing } from '../editions/demo.js';

const store = new Store(':memory:', () => new Date('2026-12-11T00:00:00Z'));
seed(store, 31);
seedEvolution(store);
store.execute({
  id: 'SPLIT-PLAN', request: 'SIZE-SPLIT', version: 0,
  action: 'create', data: splitManufacturing()
});

const server = application(store, resolve('dist'));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
try {
  const plans = await fetch(origin + '/api/plans');
  const plansBody = await plans.text();
  const wire = Number(plans.headers.get('content-length'));
  console.log('/api/plans 传输报文体:', wire, '字节 (上限 1900)');
  assert.ok(wire < 1900, '首次 /api/plans 报文体须低于 1900 字节');

  const evolution = await fetch(origin + '/api/evolution');
  const evolutionBody = await evolution.json();
  assert.equal(evolutionBody.splits[0].from, 'SIGNAL-A');
  assert.equal(evolutionBody.reorgs.length, 2);

  const pool = await fetch(origin + '/api/portfolio/pool?term=4&type=lab&id=advanced');
  const poolBody = await pool.json();
  assert.equal(poolBody.reorganization.kind, 'split');
  const alias = await (await fetch(origin + '/api/portfolio/pool?term=3&type=lab&id=compute')).json();
  assert.equal(alias.alias.to, 'DATALAB');

  const splitEntry = await readFile(resolve('dist/split/desk.js'), 'utf8');
  const singleEntry = await readFile(resolve('dist/single/desk.js'), 'utf8');
  const splitBytes = Buffer.byteLength(splitEntry);
  const singleBytes = Buffer.byteLength(singleEntry);
  console.log('split 入口解码体积:', splitBytes, '(上限 9500)');
  console.log('single 入口解码体积:', singleBytes, '(须 > split × 1.45 =', Math.round(splitBytes * 1.45) + ')');
  assert.ok(splitBytes <= 9500);
  assert.ok(splitBytes * 1.45 < singleBytes);
  console.log('全部体积与接口约束通过');
} finally {
  server.close();
  store.close();
}
