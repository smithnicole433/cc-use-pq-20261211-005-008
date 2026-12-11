import { assertFact, identifier, label, number } from './input.js';

export const labKinds = Object.freeze(['rename', 'split']);

export function emptyEvolution() {
  return {
    revision: 0,
    splitCourses: new Map(),
    splitBySub: new Map(),
    reorgs: new Map(),
    reorgByTarget: new Map(),
    poolDefs: new Map(),
    courseDefs: [],
    entries: []
  };
}

export function validateCourseDef(def) {
  assertFact(def && typeof def === 'object' && !Array.isArray(def), 'EVOLUTION_COURSE_DEF', '子课程定义格式有误');
  const keys = ['id', 'title', 'department', 'kind', 'credits', 'requires', 'seats',
    'teachingHours', 'lab', 'labHours', 'shareable'];
  for (const key of keys) assertFact(Object.hasOwn(def, key), 'EVOLUTION_COURSE_DEF', '子课程定义缺少字段', { key });
  const id = identifier(def.id, '子课程编号');
  const title = label(def.title, '子课程名称');
  assertFact(typeof def.department === 'string' && def.department.length > 0,
    'EVOLUTION_COURSE_DEF', '子课程教学部门有误', { id });
  assertFact(['basis', 'bridge', 'practice'].includes(def.kind), 'EVOLUTION_COURSE_DEF', '子课程类别有误', { id });
  number(def.credits, '子课程学分', 1, 12);
  number(def.seats, '子课程名额', 1, 240);
  number(def.teachingHours, '子课程理论学时', 0, 200);
  number(def.labHours, '子课程实验学时', 0, 200);
  assertFact(Array.isArray(def.requires) && def.requires.every(item => typeof item === 'string'),
    'EVOLUTION_COURSE_DEF', '子课程先修格式有误', { id });
  assertFact(def.lab === null || typeof def.lab === 'string',
    'EVOLUTION_COURSE_DEF', '子课程实验池标识有误', { id });
  assertFact(typeof def.shareable === 'boolean', 'EVOLUTION_COURSE_DEF', '子课程合班标记有误', { id });
  return Object.freeze({ ...def, id, title, requires: Object.freeze([...def.requires]) });
}

function poolIdentifier(value, labelName) {
  assertFact(typeof value === 'string' && /^[A-Za-z][A-Za-z0-9-]{1,23}$/.test(value),
    'IDENTIFIER', labelName + '格式有误');
  return value;
}

function validatePoolDef(def) {
  assertFact(def && typeof def === 'object' && !Array.isArray(def), 'POOL_REORG_DEF', '资源池定义格式有误');
  const id = poolIdentifier(def.id, '资源池编号');
  const title = label(def.title, '资源池名称');
  number(def.limit, '资源池总时数', 1, 400);
  number(def.protectedHours, '资源池保留时数', 0, def.limit - 1);
  return Object.freeze({ id, title, limit: def.limit, protectedHours: def.protectedHours });
}

function validateEffective(input) {
  return number(input.effective, '生效年份', 2000, 2100);
}

// 登记课程一拆多演进：from 为原课程，courses 为拆分后全部必需子课程
export function validateCourseSplit(input, index, baseIds, allCourseIds) {
  assertFact(input && typeof input === 'object', 'EVOLUTION_INPUT', '课程演进登记格式有误');
  const from = identifier(input.from, '原课程编号');
  assertFact(baseIds.has(from), 'EVOLUTION_SOURCE', '原课程必须来自现行课程目录', { from });
  assertFact(!index.splitBySub.has(from) && !index.splitCourses.has(from),
    'EVOLUTION_SOURCE', '该课程已属于某条拆分谱系，不能重复登记', { from });
  assertFact(Array.isArray(input.courses) && input.courses.length >= 2,
    'EVOLUTION_SPLIT', '一拆多至少需要两门必需子课程', { from });
  const courses = input.courses.map(validateCourseDef);
  const ids = new Set();
  for (const def of courses) {
    assertFact(!ids.has(def.id), 'EVOLUTION_DUPLICATE', '拆分子课程编号重复', { id: def.id });
    assertFact(!baseIds.has(def.id) && !allCourseIds.has(def.id),
      'EVOLUTION_DUPLICATE', '子课程编号与现行课程冲突', { id: def.id });
    assertFact(!index.splitCourses.has(def.id), 'EVOLUTION_DUPLICATE', '子课程已被其他谱系占用', { id: def.id });
    ids.add(def.id);
  }
  for (const def of courses) {
    for (const prerequisite of def.requires) {
      assertFact(baseIds.has(prerequisite) || ids.has(prerequisite) || allCourseIds.has(prerequisite),
        'EVOLUTION_COURSE_DEF', '子课程先修课程不存在', { id: def.id, prerequisite });
    }
  }
  const effective = validateEffective(input);
  const note = label(input.note ?? '课程一拆多演进', '演进说明', 200);
  return { from, to: courses.map(def => def.id), courses, effective, note };
}

// 登记资源池更名或场地拆分改组
export function validatePoolReorg(input, index, labPoolIds, coursesByLab) {
  assertFact(input && typeof input === 'object', 'POOL_REORG_INPUT', '资源池改组登记格式有误');
  const from = poolIdentifier(input.from, '原资源池编号');
  assertFact(labPoolIds.has(from), 'POOL_REORG_SOURCE', '原资源池必须是现行实验池', { from });
  assertFact(!index.reorgs.has(from), 'POOL_REORG_SOURCE', '该资源池已登记改组', { from });
  const kind = input.kind;
  assertFact(labKinds.includes(kind), 'POOL_REORG_KIND', '改组类型只能是更名或场地拆分', { kind });
  assertFact(Array.isArray(input.pools) && input.pools.length >= 1, 'POOL_REORG_DEF', '改组后至少需要一个资源池');
  const pools = input.pools.map(validatePoolDef);
  const targetIds = new Set();
  for (const pool of pools) {
    assertFact(!targetIds.has(pool.id), 'POOL_REORG_DUPLICATE', '改组目标池编号重复', { id: pool.id });
    assertFact(!labPoolIds.has(pool.id) && !index.poolDefs.has(pool.id),
      'POOL_REORG_DUPLICATE', '目标池编号与现行资源池冲突', { id: pool.id });
    targetIds.add(pool.id);
  }
  let attribution = null;
  if (kind === 'rename') {
    assertFact(pools.length === 1, 'POOL_REORG_DEF', '更名改组只能对应一个同口径资源池');
  } else {
    assertFact(pools.length >= 2, 'POOL_REORG_DEF', '场地拆分至少需要两个物理资源池');
    const occupants = coursesByLab.get(from) ?? [];
    assertFact(occupants.length > 0, 'POOL_REORG_DEF', '场地拆分须指明原池占用课程的归属规则', { from });
    assertFact(input.attribution && typeof input.attribution === 'object',
      'POOL_REORG_ATTRIBUTION', '场地拆分缺少课程归属规则', { from });
    attribution = {};
    for (const courseId of occupants) {
      const target = input.attribution[courseId];
      assertFact(targetIds.has(target), 'POOL_REORG_ATTRIBUTION',
        '原池每门占用课程都须归属到拆分后的物理池', { from, courseId });
      attribution[courseId] = target;
    }
    for (const courseId of Object.keys(input.attribution)) {
      assertFact(occupants.includes(courseId), 'POOL_REORG_ATTRIBUTION',
        '归属规则包含未占用原池的课程', { from, courseId });
    }
  }
  const effective = validateEffective(input);
  const note = label(input.note ?? '实验资源池改组', '改组说明', 200);
  return { from, kind, to: pools.map(pool => pool.id), pools, attribution, effective, note };
}

export function buildEvolution(records, baseCatalog, baseLabIds, coursesByLab) {
  const index = emptyEvolution();
  const baseIds = new Set(baseCatalog.map(course => course.id));
  const allCourseIds = new Set(baseIds);
  for (const record of records) {
    index.entries.push(record);
    index.revision = Math.max(index.revision, record.revision);
    if (record.kind === 'course-split') {
      const entry = validateCourseSplit(record.payload, index, baseIds, allCourseIds);
      index.splitCourses.set(entry.from, entry);
      for (const def of entry.courses) {
        index.splitBySub.set(def.id, entry.from);
        index.courseDefs.push(def);
        allCourseIds.add(def.id);
      }
    } else {
      const entry = validatePoolReorg(record.payload, index, baseLabIds, coursesByLab);
      index.reorgs.set(entry.from, entry);
      for (const target of entry.to) index.reorgByTarget.set(target, entry);
      for (const pool of entry.pools) index.poolDefs.set(pool.id, pool);
    }
  }
  index.physicalLab = function physicalLab(rawId, courseId) {
    const reorg = index.reorgs.get(rawId);
    if (!reorg) return rawId;
    if (reorg.kind === 'rename') return reorg.to[0];
    const target = reorg.attribution?.[courseId];
    assertFact(target, 'POOL_REORG_ATTRIBUTION', '课程缺少拆分场地归属规则', { courseId, pool: rawId });
    return target;
  };
  index.lineageOf = function lineageOf(courseId) {
    if (index.splitCourses.has(courseId)) return index.splitCourses.get(courseId);
    const source = index.splitBySub.get(courseId);
    return source ? index.splitCourses.get(source) : undefined;
  };
  return index;
}

export function evolutionSummary(index) {
  return {
    revision: index.revision,
    splits: [...index.splitCourses.values()].map(entry => ({
      from: entry.from,
      to: entry.to,
      effective: entry.effective,
      note: entry.note,
      courses: entry.courses.map(def => ({ id: def.id, title: def.title, credits: def.credits }))
    })),
    reorgs: [...index.reorgs.values()].map(entry => ({
      from: entry.from,
      kind: entry.kind,
      to: entry.to,
      effective: entry.effective,
      note: entry.note,
      targets: entry.pools.map(pool => ({ id: pool.id, title: pool.title })),
      attribution: entry.attribution
    }))
  };
}
