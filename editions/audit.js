import { createHash } from 'node:crypto';
import { degreeAudit } from '../curriculum/program.js';
import { capacityChanges, resourceAudit } from '../allocation/budget.js';

export function inputFingerprint(plan, portfolio, catalog) {
  return createHash('sha256').update(JSON.stringify({
    plan: [plan.id, plan.version],
    portfolio: portfolio.map(record => [record.id, record.edition]),
    // 演进谱系或资源改组映射调整即改变论证依据，旧签署须重核
    evolution: catalog.evolution?.revision ?? 0
  })).digest('hex');
}

export function auditCandidate(plan, portfolio, catalog) {
  const unchanged = portfolio.filter(other => other.id !== plan.id);
  const degree = degreeAudit(plan, catalog);
  const baseline = resourceAudit(portfolio, catalog);
  const capacity = resourceAudit([...unchanged, plan], catalog);
  return {
    fingerprint: inputFingerprint(plan, portfolio, catalog),
    degree,
    capacity,
    changes: capacityChanges(baseline, capacity),
    comparableEditions: portfolio.map(item => ({ program: item.id, edition: item.edition, entrants: item.entrants }))
  };
}

export function relevantSignatures(signatures, fingerprint) {
  return ['degree', 'capacity'].map(key => {
    const signature = signatures[key];
    return {
      key,
      recorded: signature ?? null,
      valid: Boolean(signature && signature.fingerprint === fingerprint)
    };
  });
}
