const initial = [
  ['MATH-A', 1], ['PHY-A', 1], ['MATH-B', 2], ['MATE-A', 2],
  ['SIGNAL-A', 3], ['LAB-B', 4]
];

export function manufacturing(entrants = 20) {
  return { title: '智能制造试点', entrants, offerings: initial.map(([course, term]) => ({ course, term })) };
}

export function alternative(entrants = 14) {
  const plan = manufacturing(entrants);
  return { ...plan, title: '柔性器件方向', offerings: plan.offerings.map(item =>
    item.course === 'LAB-B' ? { ...item, course: 'LAB-C', term: 5 } : item) };
}

export function signAndPublish(store, id, prefix, note) {
  const { fingerprint, version } = store.review(id);
  for (const key of ['degree', 'capacity']) {
    store.execute({ id, version, request: prefix + key.toUpperCase(), action: 'sign',
      data: { key, note: '样本审阅', fingerprint } });
  }
  store.execute({ id, version, request: prefix + 'PUBLISH', action: 'publish', data: { note } });
}

// 统包桥梁课 SIGNAL-A 一拆二：理论衔接子课 + 实验衔接子课
export const signalSplit = {
  effective: 2024,
  note: '桥梁课按理论与实验拆分为两门衔接子课，须同时修读方可承接下游实践',
  from: 'SIGNAL-A',
  courses: [
    {
      id: 'SIGNAL-T', title: '信号与测量（理论）', department: 'systems', kind: 'bridge',
      credits: 2, requires: ['MATH-B'], seats: 24, teachingHours: 12, lab: null,
      labHours: 0, shareable: true
    },
    {
      id: 'SIGNAL-L', title: '信号与测量（实验）', department: 'systems', kind: 'bridge',
      credits: 1, requires: ['PHY-A'], seats: 16, teachingHours: 4, lab: 'DATALAB',
      labHours: 8, shareable: true
    }
  ]
};

// 计算实验室同口径更名；综合实验室按场地拆分为两个物理资源池
export const poolReorgs = [
  {
    effective: 2024,
    note: '计算实验室更名为数据与计算实验室，同口径可直接换算',
    from: 'compute',
    kind: 'rename',
    pools: [{ id: 'DATALAB', title: '数据与计算实验室', limit: 35, protectedHours: 12 }]
  },
  {
    effective: 2024,
    note: '综合实验室按场地拆分为智能制造与柔性器件两个物理资源池',
    from: 'advanced',
    kind: 'split',
    pools: [
      { id: 'ADV-A', title: '智能制造实验室', limit: 36, protectedHours: 8 },
      { id: 'ADV-B', title: '柔性器件实验室', limit: 24, protectedHours: 6 }
    ],
    attribution: { 'LAB-B': 'ADV-A', 'LAB-C': 'ADV-B' }
  }
];

// 采用拆分新课与改组后资源池的新方案
export function splitManufacturing(entrants = 12) {
  return {
    title: '智能制造试点（拆分大纲）',
    entrants,
    offerings: [
      { course: 'MATH-A', term: 1 }, { course: 'PHY-A', term: 1 },
      { course: 'MATH-B', term: 2 }, { course: 'MATE-A', term: 2 },
      { course: 'SIGNAL-T', term: 3 }, { course: 'SIGNAL-L', term: 3 },
      { course: 'LAB-B', term: 4 }
    ]
  };
}

export function seedEvolution(store, prefix = 'EVOLVE') {
  if (store.evolutionState().revision) return;
  store.execute({
    id: prefix + '-SYS', request: prefix + '-SPLIT', version: 0,
    action: 'course-split', data: signalSplit
  });
  poolReorgs.forEach((payload, index) => {
    store.execute({
      id: prefix + '-SYS', request: prefix + '-POOL-' + index, version: 0,
      action: 'pool-reorg', data: payload
    });
  });
}

export function seed(store, count = 31) {
  if (store.candidates({ limit: 1 }).plans.length) return;
  store.execute({ id: 'PILOT-01', version: 0, request: 'DEMO-FIRST', action: 'create', data: manufacturing() });
  signAndPublish(store, 'PILOT-01', 'DEMO-A-', '批准首版培养方案');
  for (let i = 1; i <= count; i++) {
    const suffix = String(i).padStart(2, '0');
    const id = 'TRACK-' + suffix;
    const plan = alternative(7 + (i % 24));
    store.execute({ id, version: 0, request: 'DEMO-' + suffix, action: 'create',
      data: { ...plan, title: plan.title + ' ' + suffix } });
  }
}
