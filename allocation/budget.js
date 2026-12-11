import { terms, departmentNames } from '../curriculum/catalog.js';

const teachers = [
  ['math', 44, 20],
  ['systems', 50, 22],
  ['design', 43, 13]
];

const laboratories = [
  ['basic', 31, 14, '基础实验室'],
  ['advanced', 30, 10, '综合实验室'],
  ['compute', 35, 12, '计算实验室']
];

export function baseLabPools() {
  return laboratories.map(([id, limit, protectedHours, title]) => ({ id, limit, protectedHours, title }));
}

// 演进生效后：已改组的原始实验池由现行物理资源池替代；未改组的实验池保持原口径
export function capacityCalendar(evolution = null) {
  const reorgFrom = evolution ? new Set(evolution.reorgs.keys()) : new Set();
  const labRows = laboratories.filter(([id]) => !reorgFrom.has(id))
    .map(([id, limit, protectedHours, title]) => ({ id, limit, protectedHours, title }));
  if (evolution) labRows.push(...evolution.poolDefs.values());
  return terms.flatMap(term => [
    ...teachers.map(([id, limit, protectedHours]) => ({
      type: 'teacher', id, title: departmentNames[id], limit, protectedHours, term
    })),
    ...labRows.map(({ id, limit, protectedHours, title }) => ({
      type: 'lab', id, title, limit, protectedHours, term
    }))
  ]);
}

function groupedOfferings(programs, catalog) {
  const evolution = catalog.evolution;
  const groups = new Map();
  for (const program of programs) {
    for (const { course: id, term } of program.offerings) {
      const course = catalog.byId(id);
      const key = [term, id, course.shareable ? 'shared' : program.id].join('/');
      if (!groups.has(key)) {
        groups.set(key, { course, term, entries: [] });
      }
      groups.get(key).entries.push({ program: program.id, entrants: program.entrants });
    }
  }
  return [...groups.values()].map(({ course, term, entries }) => {
    entries.sort((left, right) => left.program.localeCompare(right.program, 'en'));
    const entrants = entries.reduce((total, member) => total + member.entrants, 0);
    const sections = Math.ceil(entrants / course.seats);
    // 改组后按物理归属汇总：早期已发布方案的旧池占用落到现行物理池上
    const rawLab = course.lab;
    const lab = rawLab && evolution ? evolution.physicalLab(rawLab, course.id) : rawLab;
    return {
      course: course.id,
      title: course.title,
      term,
      department: course.department,
      lab,
      rawLab,
      entrants,
      sections,
      seats: sections * course.seats,
      teachingHours: sections * course.teachingHours,
      labHours: sections * course.labHours,
      entries
    };
  }).sort((left, right) => left.term - right.term || left.course.localeCompare(right.course, 'en')
     || left.entries[0].program.localeCompare(right.program, 'en'));
}

function budgetKey(type, id, term) {
  return [type, id, term].join('/');
}

function recordUsage(rows, group, type, id, hours) {
  const budget = rows.get(budgetKey(type, id, group.term));
  budget.hours += hours;
  budget.uses.push({
    course: group.course, sections: group.sections, hours,
    members: group.entries.map(entry => entry.program)
  });
}

export function resourceAudit(programs, catalog) {
  const evolution = catalog.evolution;
  const rooms = new Map(capacityCalendar(evolution).map(entry => [
    budgetKey(entry.type, entry.id, entry.term), { ...entry, hours: 0, uses: [] }
  ]));
  const offerings = groupedOfferings(programs, catalog);
  for (const group of offerings) {
    recordUsage(rooms, group, 'teacher', group.department, group.teachingHours);
    if (group.lab) recordUsage(rooms, group, 'lab', group.lab, group.labHours);
  }
  const budgets = [...rooms.values()].map(row => ({
    ...row,
    available: row.limit - row.protectedHours,
    remaining: row.limit - row.protectedHours - row.hours
  }));
  const overbooked = budgets.filter(row => row.remaining < 0).map(row => ({
    code: 'CAPACITY', type: row.type, pool: row.id, term: row.term,
    demand: row.hours, available: row.available, excess: -row.remaining
  }));
  return { offerings, budgets, overbooked, passed: overbooked.length === 0 };
}

function demandKey(row) {
  return [row.type, row.id, row.term].join('/');
}

export function capacityChanges(before, after) {
  const previous = new Map(before.budgets.map(row => [demandKey(row), row]));
  return after.budgets.flatMap(row => {
    const prior = previous.get(demandKey(row));
    if (!prior || row.hours === prior.hours) return [];
    return [{
      pool: row.title, type: row.type, term: row.term, id: row.id,
      before: prior.hours, after: row.hours, available: row.available,
      remainingBefore: prior.remaining, remainingAfter: row.remaining
    }];
  });
}
