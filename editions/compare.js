import { capacityChanges } from '../allocation/budget.js';

const baseCredits = Object.freeze({
  'MATH-A': 4, 'MATH-B': 4, 'PHY-A': 3, 'MATE-A': 3, 'CODE-A': 4,
  'SIGNAL-A': 3, 'STAT-A': 3, 'LAB-B': 5, 'LAB-C': 5, 'LAB-D': 5,
  'WORK-A': 3, 'WORK-B': 5, 'ETHICS': 2
});

function placementMap(snapshot) {
  return new Map(snapshot.plan.offerings.map(item => [item.course, item.term]));
}

// 拆分谱系对照：标明旧课与各子课学期、学分增减与拆分覆盖完整性
function evolutionRows(earlier, later, evolution) {
  const rows = [];
  for (const lineage of evolution?.splitCourses.values() ?? []) {
    const oldTerm = earlier.get(lineage.from) ?? null;
    const subs = lineage.to.map(sub => ({
      course: sub,
      before: earlier.get(sub) ?? null,
      after: later.get(sub) ?? null
    }));
    if (oldTerm === null && subs.every(sub => sub.before === null && sub.after === null)) continue;
    const selectedAfter = subs.filter(sub => sub.after !== null).map(sub => sub.course);
    const beforeCredits = oldTerm !== null ? baseCredits[lineage.from] ?? 0 : 0;
    const afterCredits = subs.filter(sub => sub.after !== null)
      .reduce((sum, sub) => sum + (evolution.courseDefs.find(course => course.id === sub.course)?.credits ?? 0), 0);
    rows.push({
      type: 'course-split',
      course: lineage.from,
      lineage: lineage.to,
      effective: lineage.effective,
      before: { course: lineage.from, term: oldTerm, credits: beforeCredits },
      after: subs,
      creditDelta: afterCredits - beforeCredits,
      coverage: {
        complete: selectedAfter.length === lineage.to.length,
        selected: selectedAfter,
        missing: lineage.to.filter(sub => !selectedAfter.includes(sub))
      }
    });
  }
  return rows;
}

function plainOfferings(courses, earlier, later, evolution) {
  const lineageIds = new Set();
  for (const lineage of evolution?.splitCourses.values() ?? []) {
    lineageIds.add(lineage.from);
    lineage.to.forEach(sub => lineageIds.add(sub));
  }
  return courses.flatMap(course => {
    if (lineageIds.has(course)) return [];
    const previous = earlier.get(course) ?? null;
    const next = later.get(course) ?? null;
    return previous === next ? [] : [{ course, before: previous, after: next }];
  });
}

// 资源差异：更名映射按同口径直接换算；场地拆分列为不可直接合并项
function resourceComparison(before, after, evolution) {
  if (!evolution || evolution.reorgs.size === 0) {
    return { comparable: capacityChanges(before.audit.capacity, after.audit.capacity), reorgs: [] };
  }
  const previous = new Map(before.audit.capacity.budgets.map(row =>
    [[row.type, row.id, row.term].join('/'), row]));
  const comparable = [];
  for (const row of after.audit.capacity.budgets) {
    const key = [row.type, row.id, row.term].join('/');
    let prior = previous.get(key);
    let renameOf = null;
    if (!prior && row.type === 'lab') {
      const source = evolution.reorgByTarget.get(row.id);
      if (source?.kind === 'rename') {
        prior = previous.get(['lab', source.from, row.term].join('/'));
        renameOf = source.from;
      }
    }
    if (!prior || row.hours === prior.hours) continue;
    comparable.push({
      pool: row.title, type: row.type, term: row.term, id: row.id,
      renameOf, before: prior.hours, after: row.hours, available: row.available,
      remainingBefore: prior.remaining, remainingAfter: row.remaining
    });
  }
  const termRows = audit => id => audit.capacity.budgets.filter(row => row.type === 'lab' && row.id === id);
  const reorgs = [...evolution.reorgs.values()]
    .filter(entry => entry.kind === 'split')
    .map(entry => ({
      pool: entry.from,
      kind: entry.kind,
      to: entry.to,
      effective: entry.effective,
      note: entry.note,
      attribution: entry.attribution,
      comparableScope: entry.to,
      notMergeable: '场地拆分后各物理池按课程归属独立核算，不可直接相加对比',
      before: entry.to.map(target => ({
        pool: target,
        hours: termRows(before.audit)(target).reduce((sum, row) => sum + row.hours, 0)
      })),
      after: entry.to.map(target => ({
        pool: target,
        hours: termRows(after.audit)(target).reduce((sum, row) => sum + row.hours, 0)
      }))
    }));
  return { comparable, reorgs };
}

export function compareEditions(before, after, evolution = null) {
  const earlier = placementMap(before);
  const later = placementMap(after);
  const courses = [...new Set([...earlier.keys(), ...later.keys()])].sort();
  const { comparable, reorgs } = resourceComparison(before, after, evolution);
  return {
    from: before.plan.edition, to: after.plan.edition,
    entrants: { before: before.plan.entrants, after: after.plan.entrants },
    foundation: { before: before.audit.degree.foundationCredits, after: after.audit.degree.foundationCredits },
    offerings: evolution
      ? plainOfferings(courses, earlier, later, evolution)
      : courses.flatMap(course => {
        const previous = earlier.get(course) ?? null;
        const next = later.get(course) ?? null;
        return previous === next ? [] : [{ course, before: previous, after: next }];
      }),
    evolutions: evolutionRows(earlier, later, evolution),
    resources: comparable,
    resourceReorgs: reorgs,
    portfolios: [before.audit.comparableEditions, after.audit.comparableEditions]
  };
}
