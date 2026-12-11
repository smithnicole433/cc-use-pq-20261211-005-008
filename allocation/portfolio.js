import { number, select } from '../curriculum/input.js';
import { departmentNames } from '../curriculum/catalog.js';
import { resourceAudit } from './budget.js';

const modes = ['all', 'teacher', 'lab'];

function termDemand(audit, term, type) {
  return audit.budgets.filter(row => row.term === term
    && (type === 'all' || row.type === type)).map(row => ({
    id: row.id,
    title: row.title,
    type: row.type,
    available: row.available,
    reserved: row.protectedHours,
    committed: row.hours,
    remaining: row.remaining,
    programCount: new Set(row.uses.flatMap(use => use.members)).size
  }));
}

function roster(programs, courses, term) {
  const departmentFor = new Map(courses.map(course => [course.id, course.department]));
  return programs.flatMap(program => {
    const scheduled = program.offerings.filter(offering => offering.term === term);
    if (!scheduled.length) return [];
    return [{
      id: program.id, title: program.title, edition: program.edition, entrants: program.entrants,
      departments: [...new Set(scheduled.map(item => departmentFor.get(item.course)))].map(id => departmentNames[id])
    }];
  });
}

export function portfolioTerm(programs, catalog, term = 1, type = 'all') {
  number(term, '供给学期', 1, 6);
  select(type, modes, '资源类别');
  const evolution = catalog.evolution;
  const audit = resourceAudit(programs, catalog);
  const budgets = termDemand(audit, term, type);
  const reorgNotes = evolution ? [...evolution.reorgs.values()].map(entry => ({
    from: entry.from, kind: entry.kind, to: entry.to,
    effective: entry.effective, note: entry.note, attribution: entry.attribution
  })) : [];
  return {
    term,
    type,
    budgets,
    reorgs: reorgNotes,
    portfolio: roster(programs, catalog.inDependencyOrder(), term)
  };
}

// 解析查询资源池：现行物理池直接返回；已改组的旧池按归属规则给出可比口径或拆分说明
export function portfolioPool(programs, catalog, term, type, rawId) {
  number(term, '供给学期', 1, 6);
  select(type, modes, '资源类别');
  if (type !== 'lab') {
    select(rawId, ['math', 'systems', 'design'], '资源编号');
  }
  const evolution = catalog.evolution;
  const audit = resourceAudit(programs, catalog);
  const reorg = evolution?.reorgs.get(rawId);
  if (reorg) {
    const bases = audit.budgets.filter(row => row.term === term && row.type === 'lab'
      && reorg.to.includes(row.id)).map(row => ({
      id: row.id, title: row.title, committed: row.hours, available: row.available,
      remaining: row.remaining, reserved: row.protectedHours
    }));
    const legacy = audit.offerings.filter(group => group.term === term && group.rawLab === rawId);
    if (reorg.kind === 'rename') {
      const target = bases[0];
      return {
        term,
        alias: { from: rawId, to: reorg.to[0], kind: 'rename', effective: reorg.effective, note: reorg.note },
        budget: { ...target, type: 'lab',
          programCount: new Set(legacy.flatMap(group => group.entries.flatMap(entry => entry.program))).size },
        offerings: legacy.map(group => ({
          course: group.course, title: group.title, entries: group.entries, sections: group.sections,
          seats: group.seats, hours: group.labHours
        }))
      };
    }
    // 场地拆分：各物理池不可简单相加，明确列出可比范围
    return {
      term,
      reorganization: {
        from: rawId, kind: 'split', to: reorg.to, effective: reorg.effective,
        note: reorg.note, attribution: reorg.attribution,
        comparable: '各物理池按课程归属分别核算，不可直接合并对比'
      },
      pools: bases,
      offerings: reorg.to.map(target => ({
        pool: target,
        items: legacy.filter(group => group.lab === target).map(group => ({
          course: group.course, title: group.title, entries: group.entries, sections: group.sections,
          seats: group.seats, hours: group.labHours
        }))
      }))
    };
  }
  const summary = portfolioTerm(programs, catalog, term, type);
  const budget = summary.budgets.find(item => item.id === rawId);
  if (!budget) return undefined;
  const key = budget.type === 'teacher' ? 'department' : 'lab';
  const rows = audit.offerings.filter(group => group.term === term && group[key] === rawId).map(group => ({
    course: group.course, title: group.title, entries: group.entries, sections: group.sections,
    seats: group.seats, hours: key === 'lab' ? group.labHours : group.teachingHours
  }));
  return { term, budget, offerings: rows };
}
