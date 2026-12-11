import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { buildCatalog, syllabus } from '../curriculum/catalog.js';
import { fields, identifier, label, lookup, number, select, conflict, assertFact } from '../curriculum/input.js';
import { degreeAudit, normalizeProgram } from '../curriculum/program.js';
import { auditCandidate, relevantSignatures } from './audit.js';
import { compareEditions } from './compare.js';
import { portfolioPool, portfolioTerm } from '../allocation/portfolio.js';
import { baseLabPools } from '../allocation/budget.js';
import { buildEvolution, evolutionSummary, validateCourseSplit, validatePoolReorg } from '../curriculum/evolution.js';

const schema = `
  PRAGMA foreign_keys=ON;
  PRAGMA busy_timeout=4000;
  PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY, version INTEGER NOT NULL, release INTEGER NOT NULL, draft TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS editions (
    id TEXT NOT NULL REFERENCES plans(id), edition INTEGER NOT NULL, snapshot TEXT NOT NULL,
    PRIMARY KEY(id,edition)
  );
  CREATE TABLE IF NOT EXISTS actions (
    request TEXT PRIMARY KEY, digest TEXT NOT NULL, id TEXT NOT NULL REFERENCES plans(id),
    stamp TEXT NOT NULL, action TEXT NOT NULL, result TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS plan_actions ON actions(id, stamp);
  CREATE TABLE IF NOT EXISTS evolution (
    revision INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, payload TEXT NOT NULL,
    request TEXT NOT NULL UNIQUE, digest TEXT NOT NULL, stamp TEXT NOT NULL, result TEXT NOT NULL DEFAULT '{}'
  );
`;

const actionNames = ['create', 'revise', 'sign', 'publish'];
const evolutionActionNames = ['course-split', 'pool-reorg'];

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right, 'en'))
      .map(([key, data]) => [key, sortKeys(data)]));
  }
  return value;
}

function commandDigest(input) {
  return createHash('sha256').update(JSON.stringify(sortKeys(input))).digest('hex');
}

function brief({ id, version, edition, title, entrants, offerings, signatures }) {
  return { id, version, edition, title, entrants, courseCount: offerings.length, signed: Object.keys(signatures).length };
}

export class Store {
  constructor(path, clock = () => new Date()) {
    this.db = new DatabaseSync(path);
    this.db.exec(schema);
    this.migrateEvolution();
    this.clock = clock;
    this.baseCatalog = buildCatalog();
    this.rebuildCatalog();
  }

  migrateEvolution() {
    const columns = new Set(this.db.prepare('PRAGMA table_info(evolution)').all().map(row => row.name));
    if (columns.size && !columns.has('digest')) {
      this.db.exec("ALTER TABLE evolution ADD COLUMN digest TEXT NOT NULL DEFAULT ''");
    }
    if (columns.size && !columns.has('result')) {
      this.db.exec("ALTER TABLE evolution ADD COLUMN result TEXT NOT NULL DEFAULT '{}'");
    }
  }

  rebuildCatalog() {
    const records = this.db.prepare('SELECT revision,kind,payload FROM evolution ORDER BY revision').all()
      .map(row => ({ revision: row.revision, kind: row.kind, payload: JSON.parse(row.payload) }));
    const labIds = new Set(baseLabPools().map(pool => pool.id));
    const coursesByLab = new Map();
    for (const course of syllabus()) {
      if (course.lab) {
        if (!coursesByLab.has(course.lab)) coursesByLab.set(course.lab, []);
        coursesByLab.get(course.lab).push(course.id);
      }
    }
    this.evolutionRecords = records;
    this.evolution = records.length
      ? buildEvolution(records, syllabus(), labIds, coursesByLab)
      : null;
    this.catalog = this.evolution
      ? this.baseCatalog.withEvolution(this.evolution)
      : this.baseCatalog;
  }

  close() {
    this.db.close();
  }

  raw(id) {
    const row = this.db.prepare('SELECT draft FROM plans WHERE id=?').get(id);
    return row ? JSON.parse(row.draft) : undefined;
  }

  plan(id) {
    return lookup(this.raw(identifier(id, '方案编号')), '培养方案');
  }

  portfolio() {
    return this.db.prepare(`
      SELECT e.snapshot FROM plans p JOIN editions e ON e.id=p.id AND e.edition=p.release
      ORDER BY p.id
    `).all().map(row => JSON.parse(row.snapshot).plan);
  }

  publishedTerm(term, type) {
    return portfolioTerm(this.portfolio(), this.catalog, term, type);
  }

  publishedPool(term, type, rawId) {
    return lookup(portfolioPool(this.portfolio(), this.catalog, term, type, rawId), '该资源池');
  }

  save(plan) {
    this.db.prepare(`
      INSERT INTO plans(id,version,release,draft) VALUES (?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET version=excluded.version,release=excluded.release,draft=excluded.draft
    `).run(plan.id, plan.version, plan.edition, JSON.stringify(plan));
  }

  candidates({ after = '', limit = 10 } = {}) {
    if (after) identifier(after, '页码位置');
    number(limit, '每页数量', 1, 24);
    const rows = this.db.prepare('SELECT draft FROM plans WHERE id>? ORDER BY id LIMIT ?').all(after, limit + 1);
    const plans = rows.slice(0, limit).map(row => brief(JSON.parse(row.draft)));
    return { plans, next: rows.length > limit ? plans.at(-1).id : null };
  }

  overview(id) {
    const plan = this.plan(id);
    const audit = auditCandidate(plan, this.portfolio(), this.catalog);
    return {
      ...brief(plan),
      degreePassed: audit.degree.passed,
      capacityPassed: audit.capacity.passed,
      foundationCredits: audit.degree.foundationCredits,
      practiceCredits: audit.degree.practiceCredits,
      degreeIssues: audit.degree.evidence.length,
      capacityIssues: audit.capacity.overbooked.length,
      signatures: relevantSignatures(plan.signatures, audit.fingerprint)
    };
  }

  curriculum(id) {
    const plan = this.plan(id);
    const degree = degreeAudit(plan, this.catalog);
    return {
      version: plan.version, plan: { title: plan.title, entrants: plan.entrants, offerings: plan.offerings },
      catalog: this.catalog.inDependencyOrder().map(course => ({ id: course.id, title: course.title })),
      evolution: this.evolution ? evolutionSummary(this.evolution) : null,
      ...degree
    };
  }

  allocation(id) {
    const plan = this.plan(id);
    const audit = auditCandidate(plan, this.portfolio(), this.catalog);
    return { version: plan.version, ...audit.capacity, changes: audit.changes,
      compared: audit.comparableEditions };
  }

  history(id) {
    this.plan(id);
    return this.db.prepare('SELECT edition,snapshot FROM editions WHERE id=? ORDER BY edition DESC').all(id)
      .map(row => {
        const { plan, stamp, audit } = JSON.parse(row.snapshot);
        return { edition: row.edition, title: plan.title, entrants: plan.entrants, stamp,
          foundationCredits: audit.degree.foundationCredits, practiceCredits: audit.degree.practiceCredits };
      });
  }

  edition(id, edition) {
    this.plan(id);
    number(edition, '发布版号', 1, Number.MAX_SAFE_INTEGER);
    const row = this.db.prepare('SELECT snapshot FROM editions WHERE id=? AND edition=?').get(id, edition);
    return JSON.parse(lookup(row, '发布版').snapshot);
  }

  activity(id, before = Number.MAX_SAFE_INTEGER) {
    this.plan(id);
    number(before, '操作记录截点', 1, Number.MAX_SAFE_INTEGER);
    const rows = this.db.prepare(`
      SELECT rowid AS sequence,action,stamp,result FROM actions WHERE id=? AND rowid<?
      ORDER BY rowid DESC LIMIT 13
    `).all(id, before);
    const events = rows.slice(0, 12).map(row => {
      const result = JSON.parse(row.result);
      return { number: row.sequence, action: row.action, stamp: row.stamp,
        version: result.plan.version, publication: result.published };
    });
    return { events, before: rows.length > 12 ? events.at(-1).number : null };
  }

  difference(id, before, after) {
    return compareEditions(this.edition(id, before), this.edition(id, after), this.evolution);
  }

  execute(input) {
    fields(input, ['id', 'request', 'version', 'action', 'data'], '操作');
    const id = identifier(input.id, '方案编号');
    const request = identifier(input.request, '请求编号');
    number(input.version, '候选版次', 0, Number.MAX_SAFE_INTEGER);
    select(input.action, [...actionNames, ...evolutionActionNames], '操作类型');
    const fingerprint = commandDigest(input);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (evolutionActionNames.includes(input.action)) {
        const priorEvolution = this.db.prepare('SELECT digest,result FROM evolution WHERE request=?').get(request);
        if (priorEvolution) {
          conflict(priorEvolution.digest === fingerprint, 'REQUEST_USED', '请求编号已用于其他操作');
          this.db.exec('COMMIT');
          return { ...JSON.parse(priorEvolution.result), replayed: true };
        }
        const result = this.registerEvolution(input, request, fingerprint);
        this.db.exec('COMMIT');
        return result;
      }
      const previous = this.db.prepare('SELECT digest,result FROM actions WHERE request=?').get(request);
      if (previous) {
        conflict(previous.digest === fingerprint, 'REQUEST_USED', '请求编号已用于其他操作');
        this.db.exec('COMMIT');
        return { ...JSON.parse(previous.result), replayed: true };
      }
      const plan = this.raw(id);
      if (input.action === 'create') {
        conflict(!plan && input.version === 0, 'DUPLICATE_PLAN', '同名方案已经存在或初始版次有误');
      } else {
        lookup(plan, '培养方案');
        conflict(plan.version === input.version, 'STALE_PLAN', '候选版本已变更，请读取最新版',
          { version: plan.version });
      }

      const stamp = this.clock().toISOString();
      const { current, published } = this.apply(plan, input, stamp);
      this.save(current);
      if (published) {
        this.db.prepare('INSERT INTO editions(id,edition,snapshot) VALUES(?,?,?)')
          .run(id, published.plan.edition, JSON.stringify(published));
      }
      const result = { plan: brief(current), published: published?.plan.edition ?? null, stamp };
      this.db.prepare('INSERT INTO actions(request,digest,id,stamp,action,result) VALUES(?,?,?,?,?,?)')
        .run(request, fingerprint, id, stamp, input.action, JSON.stringify(result));
      this.db.exec('COMMIT');
      return { ...result, replayed: false };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // 演进或改组映射调整后，重建目录并令全部待审候选的旧签署因指纹变化而失效重核
  registerEvolution(input, request, fingerprint) {
    assertFact(input.data && typeof input.data === 'object' && !Array.isArray(input.data),
      'FIELDS', '演进登记格式有误');
    number(input.data.effective, '生效年份', 2000, 2100);
    label(input.data.note, '演进说明', 200);
    assertFact(input.version === 0, 'EVOLUTION_VERSION', '演进登记版次须为 0');
    const baseIds = new Set(syllabus().map(course => course.id));
    const labIds = new Set(baseLabPools().map(pool => pool.id));
    const coursesByLab = new Map();
    for (const course of syllabus()) {
      if (course.lab) {
        if (!coursesByLab.has(course.lab)) coursesByLab.set(course.lab, []);
        coursesByLab.get(course.lab).push(course.id);
      }
    }
    const allCourseIds = new Set([...baseIds, ...(this.evolution?.courseDefs.map(def => def.id) ?? [])]);
    const stamp = this.clock().toISOString();
    let record;
    if (input.action === 'course-split') {
      const entry = validateCourseSplit(input.data, this.evolution ?? {
        splitCourses: new Map(), splitBySub: new Map()
      }, baseIds, allCourseIds);
      record = { kind: 'course-split', payload: entry };
    } else {
      const entry = validatePoolReorg(input.data, this.evolution ?? {
        reorgs: new Map(), poolDefs: new Map()
      }, labIds, coursesByLab);
      record = { kind: 'pool-reorg', payload: entry };
    }
    const info = this.db.prepare(
      'INSERT INTO evolution(kind,payload,request,digest,stamp) VALUES(?,?,?,?,?)')
      .run(record.kind, JSON.stringify(record.payload), request, fingerprint, stamp);
    this.rebuildCatalog();
    const result = {
      plan: null, published: null, stamp, replayed: false,
      evolution: { revision: Number(info.lastInsertRowid), action: input.action }
    };
    this.db.prepare('UPDATE evolution SET result=? WHERE request=?')
      .run(JSON.stringify(result), request);
    return result;
  }

  evolutionState() {
    return this.evolution ? evolutionSummary(this.evolution) : { revision: 0, splits: [], reorgs: [] };
  }

  apply(plan, input, stamp) {
    if (input.action === 'create' || input.action === 'revise') {
      return { current: { ...normalizeProgram(input.data, this.catalog), id: input.id,
        version: (plan?.version ?? 0) + 1, edition: plan?.edition ?? 0, signatures: {} } };
    }
    const audit = auditCandidate(plan, this.portfolio(), this.catalog);
    if (input.action === 'sign') {
      fields(input.data, ['key', 'note', 'fingerprint'], '签署');
      const key = select(input.data.key, ['degree', 'capacity'], '论证岗位');
      const note = label(input.data.note, '审阅意见', 160);
      conflict(audit[key].passed, 'AUDIT_FAILED', '论证有未解决事项', { key });
      conflict(input.data.fingerprint === audit.fingerprint, 'STALE_AUDIT', '论证依据已变更，请重新阅读');
      return { current: { ...plan, signatures: { ...plan.signatures,
        [key]: { key, note, stamp, fingerprint: audit.fingerprint } } } };
    }

    fields(input.data, ['note'], '发布');
    const note = label(input.data.note, '发布说明', 160);
    conflict(audit.degree.passed && audit.capacity.passed, 'AUDIT_FAILED', '先修与资源检查须全部通过',
      { degree: audit.degree.evidence, capacity: audit.capacity.overbooked });
    conflict(relevantSignatures(plan.signatures, audit.fingerprint).every(item => item.valid),
      'SIGNATURE_REQUIRED', '需要当前候选与有效供给下的两项签署');
    const current = { ...plan, version: plan.version + 1, edition: plan.edition + 1, signatures: {} };
    const published = { plan: { ...current, signatures: plan.signatures }, audit, note, stamp,
      evolutionRevision: this.evolution?.revision ?? 0 };
    return { current, published };
  }

  review(id) {
    const plan = this.plan(id);
    const { fingerprint, degree, capacity } = auditCandidate(plan, this.portfolio(), this.catalog);
    return {
      version: plan.version, fingerprint,
      degree: { passed: degree.passed, evidence: degree.evidence },
      capacity: { passed: capacity.passed, evidence: capacity.overbooked },
      signatures: relevantSignatures(plan.signatures, fingerprint)
    };
  }
}
