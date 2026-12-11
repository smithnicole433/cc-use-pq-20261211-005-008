import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCatalog, syllabus } from '../curriculum/catalog.js';
import { buildEvolution, validateCourseSplit, validatePoolReorg } from '../curriculum/evolution.js';
import { rejects } from './scenario.js';

const baseCatalog = buildCatalog();
const labIds = new Set(['basic', 'advanced', 'compute']);
const coursesByLab = new Map();
for (const course of syllabus()) {
  if (course.lab) {
    if (!coursesByLab.has(course.lab)) coursesByLab.set(course.lab, []);
    coursesByLab.get(course.lab).push(course.id);
  }
}
const baseIds = new Set(syllabus().map(course => course.id));

function splitPayload(overrides = {}) {
  return {
    from: 'SIGNAL-A',
    effective: 2024,
    note: '桥梁课一拆二',
    courses: [
      { id: 'SIGNAL-T', title: '信号理论', department: 'systems', kind: 'bridge', credits: 2,
        requires: ['MATH-B'], seats: 24, teachingHours: 12, lab: null, labHours: 0, shareable: true },
      { id: 'SIGNAL-L', title: '信号实验', department: 'systems', kind: 'bridge', credits: 1,
        requires: ['PHY-A'], seats: 16, teachingHours: 4, lab: 'compute', labHours: 8, shareable: true }
    ],
    ...overrides
  };
}

test('course split requires the original course and at least two distinct new sub-courses', () => {
  const empty = { splitCourses: new Map(), splitBySub: new Map() };
  const valid = validateCourseSplit(splitPayload(), empty, baseIds, baseIds);
  assert.deepEqual(valid.to, ['SIGNAL-T', 'SIGNAL-L']);
  rejects(() => validateCourseSplit(splitPayload({ from: 'UNKNOWN' }), empty, baseIds, baseIds),
    'EVOLUTION_SOURCE');
  rejects(() => validateCourseSplit(splitPayload({ courses: splitPayload().courses.slice(0, 1) }),
    empty, baseIds, baseIds), 'EVOLUTION_SPLIT');
  const dup = splitPayload();
  dup.courses[1] = { ...dup.courses[0], id: 'SIGNAL-T' };
  rejects(() => validateCourseSplit(dup, empty, baseIds, baseIds), 'EVOLUTION_DUPLICATE');
  rejects(() => validateCourseSplit(splitPayload({ from: 'MATH-A' }),
    { splitCourses: new Map([['MATH-A', valid]]), splitBySub: new Map() }, baseIds, baseIds),
    'EVOLUTION_SOURCE');
});

test('pool reorg distinguishes same-name renames from site splits with full attribution', () => {
  const empty = { reorgs: new Map(), poolDefs: new Map() };
  const rename = validatePoolReorg({
    from: 'compute', kind: 'rename', effective: 2024, note: '更名',
    pools: [{ id: 'DATALAB', title: '数据与计算实验室', limit: 35, protectedHours: 12 }]
  }, empty, labIds, coursesByLab);
  assert.deepEqual(rename.to, ['DATALAB']);
  rejects(() => validatePoolReorg({
    from: 'compute', kind: 'rename', effective: 2024, note: 'x',
    pools: [{ id: 'DATALAB', title: 't', limit: 35, protectedHours: 12 },
      { id: 'DATALAB2', title: 't2', limit: 20, protectedHours: 4 }]
  }, empty, labIds, coursesByLab), 'POOL_REORG_DEF');

  const splitWithoutAttribution = {
    from: 'advanced', kind: 'split', effective: 2024, note: '拆分',
    pools: [{ id: 'ADV-A', title: '智能制造实验室', limit: 22, protectedHours: 8 },
      { id: 'ADV-B', title: '柔性器件实验室', limit: 18, protectedHours: 6 }]
  };
  rejects(() => validatePoolReorg(splitWithoutAttribution, empty, labIds, coursesByLab),
    'POOL_REORG_ATTRIBUTION');
  const split = validatePoolReorg({
    ...splitWithoutAttribution, attribution: { 'LAB-B': 'ADV-A', 'LAB-C': 'ADV-B' }
  }, empty, labIds, coursesByLab);
  assert.deepEqual(split.attribution, { 'LAB-B': 'ADV-A', 'LAB-C': 'ADV-B' });
  rejects(() => validatePoolReorg({
    ...splitWithoutAttribution, attribution: { 'LAB-B': 'ADV-A' }
  }, empty, labIds, coursesByLab), 'POOL_REORG_ATTRIBUTION');
});

test('evolution index resolves physical lab ownership for legacy and new courses', () => {
  const records = [
    { revision: 1, kind: 'course-split', payload: validateCourseSplit(splitPayload(),
      { splitCourses: new Map(), splitBySub: new Map() }, baseIds, baseIds) },
    { revision: 2, kind: 'pool-reorg', payload: validatePoolReorg({
      from: 'advanced', kind: 'split', effective: 2024, note: '拆分',
      pools: [{ id: 'ADV-A', title: '智能制造实验室', limit: 36, protectedHours: 8 },
        { id: 'ADV-B', title: '柔性器件实验室', limit: 24, protectedHours: 6 }],
      attribution: { 'LAB-B': 'ADV-A', 'LAB-C': 'ADV-B' }
    }, { reorgs: new Map(), poolDefs: new Map() }, labIds, coursesByLab) }
  ];
  const index = buildEvolution(records, syllabus(), labIds, coursesByLab);
  assert.equal(index.physicalLab('advanced', 'LAB-B'), 'ADV-A');
  assert.equal(index.physicalLab('advanced', 'LAB-C'), 'ADV-B');
  assert.equal(index.physicalLab('basic', 'PHY-A'), 'basic');
  assert.equal(index.lineageOf('SIGNAL-T').from, 'SIGNAL-A');
  assert.equal(index.lineageOf('SIGNAL-A').to.length, 2);
  const extended = baseCatalog.withEvolution(index);
  assert.equal(extended.has('SIGNAL-T'), true);
  assert.equal(extended.byId('SIGNAL-L').lab, 'compute');
  // 演进目录不改变基础目录
  assert.equal(baseCatalog.has('SIGNAL-T'), false);
});
