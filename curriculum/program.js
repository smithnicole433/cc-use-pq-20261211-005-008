import { assertFact, fields, identifier, label, number } from './input.js';
import { departmentNames, terms } from './catalog.js';

const policy = Object.freeze({ foundation: 10, maxCreditsPerTerm: 12, practiceCredits: 5 });

export function normalizeProgram(input, catalog) {
  fields(input, ['title', 'entrants', 'offerings'], '方案');
  assertFact(Array.isArray(input.offerings) && input.offerings.length >= 1 && input.offerings.length <= 40,
    'OFFERINGS', '方案须安排 1 至 40 门课程');
  const seen = new Set();
  const offerings = input.offerings.map(entry => {
    fields(entry, ['course', 'term'], '方案课程');
    const course = identifier(entry.course, '课程编号');
    assertFact(!seen.has(course), 'OFFERING_DUPLICATE', '同一方案内课程只能安排一次', { course });
    catalog.byId(course);
    seen.add(course);
    return { course, term: number(entry.term, '学期', 1, 6) };
  }).sort((a, b) => a.term - b.term || a.course.localeCompare(b.course, 'en'));
  return { title: label(input.title, '方案名称'), entrants: number(input.entrants, '招生人数', 1, 240), offerings };
}

// 解析一条先修要求在当前方案中的满足情况：直接安排，或由该课程拆分出的全部必需子课程共同承接
function resolveRequirement(prerequisite, term, placement, evolution) {
  if (placement.has(prerequisite)) {
    const placed = placement.get(prerequisite);
    return { satisfied: placed < term, term: placed, via: null, order: placed < term };
  }
  const lineage = evolution?.lineageOf(prerequisite);
  if (lineage) {
    const subTerms = lineage.to.map(sub => placement.has(sub) ? placement.get(sub) : undefined);
    const missing = lineage.to.filter((sub, index) => subTerms[index] === undefined);
    if (missing.length) {
      return { satisfied: false, via: lineage.to, missing, order: false };
    }
    const lastSub = Math.max(...subTerms);
    return { satisfied: lastSub < term, via: lineage.to, missing: [], order: lastSub < term };
  }
  return { satisfied: false, via: null, missing: [prerequisite], order: false };
}

function requirementIssues(course, term, placement, evolution) {
  const issues = [];
  for (const prerequisite of course.requires) {
    const direct = placement.get(prerequisite);
    if (direct !== undefined) {
      if (direct >= term) issues.push({
        code: 'PREREQUISITE_ORDER', course: course.id, prerequisite, term, prerequisiteTerm: direct
      });
      continue;
    }
    const resolved = resolveRequirement(prerequisite, term, placement, evolution);
    if (resolved.via === null) {
      issues.push({ code: 'PREREQUISITE_MISSING', course: course.id, prerequisite, term });
    } else if (resolved.missing.length) {
      // 用拆分子课程承接旧课先修，但漏排了任一必需子课程
      issues.push({
        code: 'SPLIT_PREREQUISITE_MISSING', course: course.id, prerequisite, term,
        lineage: resolved.via, missing: resolved.missing
      });
    } else if (!resolved.order) {
      // 全部必需子课程已排，但至少一门学期不早于下游课
      issues.push({
        code: 'SPLIT_PREREQUISITE_ORDER', course: course.id, prerequisite, term,
        lineage: resolved.via, subTerms: resolved.via.map(sub => placement.get(sub))
      });
    }
  }
  return issues;
}

// 严禁同一方案混选旧课与其拆分子课程，避免基础或实践学分重复计入
function mixedLineageIssues(placement, evolution) {
  if (!evolution) return [];
  const issues = [];
  for (const lineage of evolution.splitCourses.values()) {
    const hasSource = placement.has(lineage.from);
    const subs = lineage.to.filter(sub => placement.has(sub));
    if (hasSource && subs.length) {
      issues.push({
        code: 'SPLIT_MIXED_CREDIT', course: lineage.from, term: placement.get(lineage.from),
        lineage: lineage.to, selected: subs,
        subTerms: subs.map(sub => placement.get(sub))
      });
    }
  }
  return issues;
}

// 只选择拆分谱系中的部分子课程时，标明拆分覆盖不完整（不能完整承接原课）
function incompleteSplitIssues(placement, evolution) {
  if (!evolution) return [];
  const issues = [];
  for (const lineage of evolution.splitCourses.values()) {
    if (placement.has(lineage.from)) continue;
    const selected = lineage.to.filter(sub => placement.has(sub));
    if (selected.length && selected.length < lineage.to.length) {
      issues.push({
        code: 'SPLIT_INCOMPLETE', course: lineage.from,
        lineage: lineage.to, selected, missing: lineage.to.filter(sub => !placement.has(sub))
      });
    }
  }
  return issues;
}

export function degreeAudit(program, catalog) {
  const evolution = catalog.evolution;
  const placement = new Map(program.offerings.map(row => [row.course, row.term]));
  const semester = terms.map(term => ({ term, credits: 0, courses: [] }));
  const evidence = [];
  const foundationDepartments = new Set();
  let foundationCredits = 0;
  let practiceCredits = 0;

  for (const course of catalog.inDependencyOrder()) {
    if (!placement.has(course.id)) continue;
    const term = placement.get(course.id);
    const row = { ...course, term };
    semester[term - 1].credits += course.credits;
    semester[term - 1].courses.push(row);
    evidence.push(...requirementIssues(course, term, placement, evolution));
    if (course.kind === 'basis') {
      foundationCredits += course.credits;
      foundationDepartments.add(course.department);
    }
    if (course.kind === 'practice') practiceCredits += course.credits;
  }

  evidence.push(...mixedLineageIssues(placement, evolution));
  evidence.push(...incompleteSplitIssues(placement, evolution));

  if (foundationCredits < policy.foundation || foundationDepartments.size < 2) evidence.push({
    code: 'FOUNDATION_DEPTH', foundationCredits, required: policy.foundation,
    departments: [...foundationDepartments], requiredDepartments: 2
  });
  if (practiceCredits < policy.practiceCredits) evidence.push({
    code: 'PRACTICE_DEPTH', practiceCredits, required: policy.practiceCredits
  });
  for (const term of semester) if (term.credits > policy.maxCreditsPerTerm) evidence.push({
    code: 'TERM_CREDITS', term: term.term, credits: term.credits, max: policy.maxCreditsPerTerm
  });

  return {
    semester,
    foundationCredits,
    practiceCredits,
    foundations: [...foundationDepartments].map(key => departmentNames[key]),
    evidence,
    passed: evidence.length === 0
  };
}
