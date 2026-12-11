import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../editions/store.js';
import {
  manufacturing, alternative, signAndPublish, seedEvolution,
  splitManufacturing, signalSplit, poolReorgs
} from '../editions/demo.js';
import { rejects, setup } from './scenario.js';

function freshStore(context) {
  const { store, ...rest } = setup(context);
  return { store, ...rest };
}

test('split sub-courses jointly satisfy a downstream prerequisite only when all precede it', context => {
  const { store, create } = freshStore(context);
  seedEvolution(store);
  create('SPLIT-01', splitManufacturing());
  const review = store.review('SPLIT-01');
  assert.equal(review.degree.passed, true);
  assert.deepEqual(review.degree.evidence, []);

  // 漏排任一必需子课程：下游先修未补齐且覆盖不完整
  const half = splitManufacturing();
  half.offerings = half.offerings.filter(item => item.course !== 'SIGNAL-L');
  store.execute({ id: 'HALF-01', request: 'TEST-HALF', version: 0, action: 'create', data: half });
  const halfCodes = store.review('HALF-01').degree.evidence.map(item => item.code);
  assert.ok(halfCodes.includes('SPLIT_PREREQUISITE_MISSING'));
  assert.ok(halfCodes.includes('SPLIT_INCOMPLETE'));
  const missing = store.review('HALF-01').degree.evidence.find(item => item.code === 'SPLIT_PREREQUISITE_MISSING');
  assert.deepEqual(missing.missing, ['SIGNAL-L']);
  assert.deepEqual(missing.lineage, ['SIGNAL-T', 'SIGNAL-L']);

  // 子课程学期不早于下游课：先修顺序不达标
  const late = splitManufacturing();
  late.offerings = late.offerings.map(item =>
    item.course === 'SIGNAL-L' ? { ...item, term: 4 } : item);
  store.execute({ id: 'LATE-01', request: 'TEST-LATE', version: 0, action: 'create', data: late });
  assert.ok(store.review('LATE-01').degree.evidence.some(item => item.code === 'SPLIT_PREREQUISITE_ORDER'));
});

test('a plan cannot mix a legacy course with its split sub-courses for credit', context => {
  const { store, create } = freshStore(context);
  seedEvolution(store);
  const mixed = splitManufacturing();
  mixed.offerings.push({ course: 'SIGNAL-A', term: 3 });
  store.execute({ id: 'MIX-01', request: 'TEST-MIX', version: 0, action: 'create', data: mixed });
  const evidence = store.review('MIX-01').degree.evidence;
  const issue = evidence.find(item => item.code === 'SPLIT_MIXED_CREDIT');
  assert.ok(issue);
  assert.equal(issue.course, 'SIGNAL-A');
  assert.deepEqual(issue.selected.sort(), ['SIGNAL-L', 'SIGNAL-T']);
  assert.equal(store.review('MIX-01').degree.passed, false);
});

test('published legacy and new split programs aggregate on the same physical pools', context => {
  const { store, create, approve } = freshStore(context);
  create('LEGACY-01', manufacturing(20));
  approve('LEGACY-01');
  seedEvolution(store);
  create('MODERN-01', splitManufacturing(12));
  approve('MODERN-01');

  const term4 = store.publishedTerm(4, 'lab');
  const advA = term4.budgets.find(row => row.id === 'ADV-A');
  // 早期 LAB-B 16h + 新方案 LAB-B 8h 均归属智能制造物理池
  assert.equal(advA.committed, 24);
  assert.deepEqual(term4.budgets.map(row => row.id).sort(),
    ['ADV-A', 'ADV-B', 'DATALAB', 'basic']);

  const detail = store.publishedPool(4, 'lab', 'ADV-A');
  assert.deepEqual(detail.offerings.map(group => group.course), ['LAB-B', 'LAB-B']);
  assert.deepEqual(detail.offerings.flatMap(group =>
    group.entries.map(entry => entry.program)).sort(), ['LEGACY-01', 'MODERN-01']);
  assert.equal(detail.budget.committed, 24);

  // 旧池标识仍可查询，返回改组说明而非报错
  const legacyPool = store.publishedPool(4, 'lab', 'advanced');
  assert.equal(legacyPool.reorganization.kind, 'split');
  assert.deepEqual(legacyPool.reorganization.to, ['ADV-A', 'ADV-B']);
  const renamed = store.publishedTerm(3, 'lab');
  assert.ok(renamed.budgets.some(row => row.id === 'DATALAB'));
  const alias = store.publishedPool(3, 'lab', 'compute');
  assert.equal(alias.alias.to, 'DATALAB');
  assert.equal(alias.alias.from, 'compute');
});

test('published snapshots remain immutable after later evolution registrations', context => {
  const { store, create, approve } = freshStore(context);
  create('FROZEN-01', manufacturing(16));
  approve('FROZEN-01');
  const before = store.edition('FROZEN-01', 1);
  assert.ok(before.plan.offerings.some(item => item.course === 'SIGNAL-A'));
  assert.ok(before.audit.capacity.budgets.some(row => row.id === 'advanced'));
  seedEvolution(store);
  const after = store.edition('FROZEN-01', 1);
  assert.deepEqual(after, before);
  // 发布记录的审阅结论、旧课程号与原资源池标识原封不动
  assert.equal(after.audit.degree.passed, true);
  assert.ok(after.audit.capacity.budgets.some(row => row.id === 'compute'));
  assert.equal(after.evolutionRevision, 0);
});

test('adjusting evolution mappings invalidates pending signatures and forces re-review', context => {
  const { store, create, sign } = freshStore(context);
  seedEvolution(store);
  create('PENDING-01', splitManufacturing());
  sign('PENDING-01', 'degree');
  assert.equal(store.review('PENDING-01').signatures.find(item => item.key === 'degree').valid, true);
  store.execute({
    id: 'SYS-TUNE', request: 'TEST-RETUNE', version: 0, action: 'pool-reorg',
    data: {
      from: 'basic', kind: 'rename', effective: 2025, note: '基础实验室同口径更名',
      pools: [{ id: 'BASEROOM', title: '基础实验中心', limit: 31, protectedHours: 14 }]
    }
  });
  const review = store.review('PENDING-01');
  assert.equal(review.signatures.find(item => item.key === 'degree').valid, false);
  // 旧指纹签署被拒绝
  const oldFingerprint = store.plan('PENDING-01').signatures.degree.fingerprint;
  rejects(() => sign('PENDING-01', 'capacity', oldFingerprint), 'STALE_AUDIT');
});

test('cross-edition comparison distinguishes lineage evolution, plain changes and pool reorgs', context => {
  const { store, create, revise, approve } = freshStore(context);
  create('LINEAGE-01', manufacturing(20));
  approve('LINEAGE-01');
  seedEvolution(store);
  revise('LINEAGE-01', splitManufacturing(12));
  approve('LINEAGE-01');
  const delta = store.difference('LINEAGE-01', 1, 2);
  assert.equal(delta.evolutions.length, 1);
  const lineage = delta.evolutions[0];
  assert.equal(lineage.course, 'SIGNAL-A');
  assert.deepEqual(lineage.lineage, ['SIGNAL-T', 'SIGNAL-L']);
  assert.equal(lineage.before.term, 3);
  assert.deepEqual(lineage.after.map(sub => [sub.course, sub.after]).sort(),
    [['SIGNAL-L', 3], ['SIGNAL-T', 3]]);
  assert.equal(lineage.coverage.complete, true);
  assert.equal(lineage.creditDelta, 0);
  // 谱系课程不再被误报为普通删除/新增
  assert.deepEqual(delta.offerings.map(item => item.course), []);
  // 场地拆分为不可直接合并项
  const splitReorg = delta.resourceReorgs.find(item => item.pool === 'advanced');
  assert.ok(splitReorg);
  assert.deepEqual(splitReorg.to, ['ADV-A', 'ADV-B']);
  assert.ok(splitReorg.notMergeable.length > 0);
  // 更名资源在同口径可比差异中标明来源
  assert.ok(delta.resources.some(item => item.renameOf === 'compute' && item.id === 'DATALAB'));
});

test('evolution registration is idempotent on the same request token', context => {
  const { store } = freshStore(context);
  const command = {
    id: 'SYS-EV', request: 'TEST-EV-ONCE', version: 0,
    action: 'course-split', data: signalSplit
  };
  const first = store.execute(command);
  assert.equal(first.replayed, false);
  const replay = store.execute(command);
  assert.equal(replay.replayed, true);
  assert.equal(store.evolutionState().revision, 1);
  rejects(() => store.execute({ ...command, data: { ...signalSplit, note: '篡改后的说明' } }),
    'REQUEST_USED');
  rejects(() => store.execute({
    ...command, request: 'TEST-EV-BAD', data: { ...signalSplit, from: 'MATH-A' }
  }), 'EVOLUTION_DUPLICATE');
  assert.equal(store.evolutionState().revision, 1);
  // 资源池改组登记仍可继续
  store.execute({
    id: 'SYS-EV', request: 'TEST-EV-POOL', version: 0,
    action: 'pool-reorg', data: poolReorgs[0]
  });
  assert.equal(store.evolutionState().revision, 2);
});

test('a second program using the other split pool keeps its physical attribution distinct', context => {
  const { store, create, approve } = freshStore(context);
  create('LEGACY-B', alternative(14));
  approve('LEGACY-B');
  seedEvolution(store);
  const modern = alternative(10);
  modern.offerings = modern.offerings.map(item =>
    item.course === 'LAB-C' ? { ...item, term: 5 } : item);
  // 把 SIGNAL-A 替换为完整子课谱系，保证先修可承接
  modern.offerings = modern.offerings.filter(item => item.course !== 'SIGNAL-A');
  modern.offerings.push({ course: 'SIGNAL-T', term: 3 }, { course: 'SIGNAL-L', term: 3 });
  create('MODERN-B', modern);
  approve('MODERN-B');
  const advB = store.publishedPool(5, 'lab', 'ADV-B');
  // 早期与新方案的 LAB-C 均归属柔性器件物理池，因专用实践不合班而分成两个班组
  assert.deepEqual(advB.offerings.map(group => group.course), ['LAB-C', 'LAB-C']);
  assert.deepEqual(advB.offerings.flatMap(group =>
    group.entries.map(entry => entry.program)).sort(), ['LEGACY-B', 'MODERN-B']);
  const advA = store.publishedTerm(5, 'lab').budgets.find(row => row.id === 'ADV-A');
  assert.equal(advA.committed, 0);
});
