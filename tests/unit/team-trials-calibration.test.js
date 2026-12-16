const assert = require('assert');
const fs = require('fs');
const path = require('path');
global.window = { t: (key) => key };
const api = require('../../public/js/team-trials-optimizer.js');
const skill = {
  id: 'probe',
  name: 'Probe',
  conditionGroups: [{ condition: 'rotation==1&phase_random==1&order==1' }],
};
const signature = JSON.stringify([['', 'rotation==1&phase_random==1&order==1']]);
function dataset(rate, extra = {}) {
  return {
    schemaVersion: 1,
    method: { wisdomChecks: false },
    skills: {
      probe: {
        signature,
        wisdomGated: true,
        contexts: { mile: { front: { rate, samples: 512, source: 'globalsim', ...extra } } },
      },
    },
  };
}
function input(data) {
  return {
    budget: 100,
    wisdom: 900,
    autoTargets: ['mile', 'front'],
    activationCalibration: data,
    skillMetaById: { probe: skill },
    items: [
      {
        id: 'probe',
        skillId: 'probe',
        name: 'Probe',
        category: 'yellow',
        cost: 100,
        ratingScore: 100,
        required: true,
      },
    ],
  };
}
let result = api.optimizeTeamTrialsBuild(input(dataset(0.8)));
assert.equal(result.error, null);
assert(
  Math.abs(result.chosen[0].activationRate - 0.72) < 1e-12,
  'Apply Wisdom once, without course or tier double counting'
);
assert.equal(api.predictActivationScore(result.chosen, 900), 360);
assert.equal(
  api.predictActivationScore(result.chosen, 180),
  200,
  'Live Wisdom updates retain measured trigger coverage'
);
result = api.optimizeTeamTrialsBuild(input(dataset(0)));
assert.equal(
  result.chosen[0].activationRate,
  0,
  'Measured zero must not fall back to heuristic minimum'
);
assert.equal(result.totalExpectedValue, 0);
const optional = input(dataset(0));
optional.items[0].required = false;
assert.equal(
  api.optimizeTeamTrialsBuild(optional).used,
  0,
  'Keep SP when no activation is expected'
);
result = api.optimizeTeamTrialsBuild(input(dataset(1)));
assert.equal(result.chosen[0].activationRate, 0.9);
const greenData = dataset(0.77, { source: 'course-enumeration', samples: 0 });
greenData.skills.probe.wisdomGated = false;
const greenInput = input(greenData);
greenInput.items[0].category = 'green';
assert.equal(api.optimizeTeamTrialsBuild(greenInput).chosen[0].activationRate, 0.77);

// Only ○ has calibration. Filtering it as a standalone pick must not waive its price.
const circles = input(dataset(0));
circles.items = [
  {
    ...circles.items[0],
    name: 'Competitive Spirit ○',
    category: 'green',
    required: false,
    cost: 54,
    ratingScore: 129,
    circleRowId: 'upgrade',
  },
  {
    id: 'upgrade',
    skillId: 'upgrade',
    name: 'Competitive Spirit ◎',
    category: 'green',
    cost: 66,
    ratingScore: 174,
    parentCircleId: 'probe',
  },
];
const upgraded = api.optimizeTeamTrialsBuild({ ...circles, budget: 120 });
assert.equal(upgraded.used, 120);
assert.equal(upgraded.totalRatingScore, 174);
const purchase = upgraded.perSkillBreakdown.find((item) => item.id === 'upgrade');
assert.equal(purchase.cost, 120);
assert.equal(purchase.scorePerSP, 1.45);
assert.deepEqual(api.optimizeTeamTrialsBuild({ ...circles, budget: 119 }).chosen, []);

for (const bad of [
  dataset(0.5, { samples: 20 }),
  dataset(NaN),
  dataset(1.1),
  dataset(0.5, { source: 'unknown' }),
])
  assert.equal(
    api.resolveCalibration(skill, input(bad)),
    null,
    'Invalid or undersampled evidence falls back'
  );
const stale = dataset(0.9);
stale.skills.probe.signature = 'outdated';
assert.equal(api.resolveCalibration(skill, input(stale)), null);
const gated = dataset(0.9);
gated.method.wisdomChecks = true;
assert.equal(api.resolveCalibration(skill, input(gated)), null, 'Do not apply lottery twice');
const mix = dataset(0.8);
mix.skills.probe.contexts.long = { front: { rate: 0.2, samples: 384, source: 'globalsim' } };
const mixInput = input(mix);
mixInput.autoTargets = ['mile', 'long', 'front'];
assert.equal(
  api.resolveCalibration(skill, mixInput).rate,
  0.5,
  'Categories have equal weight, not sample-count weight'
);
delete mix.skills.probe.contexts.long.front;
assert.equal(
  api.resolveCalibration(skill, mixInput),
  null,
  'Missing contexts cannot silently disappear'
);
const pool = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../../public/assets/team-trials-tracks.json'))
);
assert.deepEqual(
  Object.fromEntries(Object.entries(pool.categories).map(([k, v]) => [k, v.length])),
  { sprint: 17, mile: 17, medium: 21, long: 12, dirt: 16 }
);
assert.equal(
  new Set(
    Object.values(pool.categories)
      .flat()
      .map((r) => r.courseIds[0])
  ).size,
  83
);
const artifact = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../../public/assets/team-trials-calibration.json'))
);
assert.equal(artifact.method.wisdomChecks, false);
const skills = require('../../public/assets/skills_all.json');
const index = api.buildEnglishSkillIndex(skills, 'global').byId;
const mile = {
  budget: 320,
  wisdom: 900,
  autoTargets: ['mile', 'front'],
  skillMetaById: index,
  activationCalibration: artifact,
  items: [
    {
      id: 'base',
      name: 'Productive Plan',
      skillId: 200682,
      category: 'yellow',
      cost: 160,
      ratingScore: 239,
    },
    {
      id: 'gold',
      name: 'Mile Maven',
      skillId: 200681,
      category: 'gold',
      cost: 320,
      ratingScore: 559,
      lowerRowId: 'base',
    },
    {
      id: 'evo',
      name: 'Queen of the Stage',
      skillId: 100402211,
      category: 'evo',
      cost: 0,
      ratingScore: 696,
      parentEvoId: 'gold',
    },
  ],
};
const queen = index.get('100402211');
const upgradedMile = api.optimizeTeamTrialsBuild(mile);
const choice = upgradedMile.perSkillBreakdown.find((entry) => !entry.comboComponent);
assert.equal(choice.name, 'Queen of the Stage');
assert.equal(choice.cost, 320);
assert.equal(choice.activationRate, 0.8934);
assert.equal(choice.calibration.inheritedFrom, '200681');
assert(choice.reasons.includes('teamTrials.evoRating'));
assert.equal(
  api.resolveCalibration({ ...queen, conditionGroups: [{ condition: 'always==1' }] }, mile),
  null
);
assert.equal(
  api.resolveCalibration({ ...queen, raw: { ...queen.raw, activation: 0 } }, mile),
  null
);
assert.equal(api.resolveCalibration(queen, { ...mile, activationCalibration: null }), null);
const evolutionData = require('../../public/assets/team-trials-evolutions.json');
assert.equal(evolutionData.method.wisdomChecks, false);
assert.equal(evolutionData.method.auditSubset, false);
const calibrated = {
  ...mile,
  activationCalibration: {
    ...artifact,
    skills: { ...artifact.skills, ...evolutionData.skills },
  },
};
const frontier = index.get('101001211');
assert.equal(
  api.resolveCalibration(frontier, mile),
  null,
  'Different trigger cannot use Mile Maven'
);
const direct = api.resolveCalibration(frontier, calibrated);
assert.equal(direct.source, 'globalsim');
assert.equal(direct.inheritedFrom, undefined);
assert.equal(direct.samples, 544);
for (const [id, entry] of Object.entries(evolutionData.skills)) {
  const skill = index.get(id);
  assert.equal(skill.rarity, 6);
  for (const category of Object.keys(pool.categories)) {
    for (const style of ['front', 'pace', 'late', 'end']) {
      const data = api.resolveCalibration(skill, { ...calibrated, autoTargets: [category, style] });
      assert(data, 'Unusable calibration for ' + id);
      const cell = entry.contexts[category][style];
      assert.equal(data.rate, cell.rate);
      if (cell.source === 'globalsim') {
        assert.equal(
          cell.samples,
          pool.categories[category].length * evolutionData.method.seedsPerCourse
        );
        assert.equal(cell.rate, cell.hits / cell.samples);
      }
    }
  }
}
const noTrigger = {
  ...calibrated,
  autoTargets: ['sprint', 'end'],
  budget: 170,
  items: [
    {
      id: 'lead',
      name: 'Huge Lead',
      skillId: 200982,
      category: 'yellow',
      cost: 170,
      ratingScore: 262,
    },
  ],
};
const skipped = api.optimizeTeamTrialsBuild(noTrigger);
assert.equal(skipped.used, 0);
assert(skipped.warnings.includes('teamTrials.zeroPicks'));
noTrigger.items[0].required = true;
assert.equal(api.optimizeTeamTrialsBuild(noTrigger).used, 170);
const different = { ...mile.items[2], name: frontier.name, skillId: frontier.id };
const competing = { ...calibrated, items: [...mile.items.slice(0, 2), different] };
const preferred = api
  .optimizeTeamTrialsBuild(competing)
  .perSkillBreakdown.find((it) => !it.comboComponent);
assert.equal(preferred.name, frontier.name);
assert(preferred.reasons.includes('teamTrials.evoActivation'));
const lowerRate = {
  ...competing,
  activationCalibration: {
    ...calibrated.activationCalibration,
    skills: {
      ...calibrated.activationCalibration.skills,
      [frontier.id]: {
        ...evolutionData.skills[frontier.id],
        contexts: { mile: { front: { source: 'globalsim', rate: 0.45, samples: 544 } } },
      },
    },
  },
};
const retained = api
  .optimizeTeamTrialsBuild(lowerRate)
  .perSkillBreakdown.find((it) => !it.comboComponent);
assert.equal(retained.name, 'Mile Maven');
assert(retained.reasons.includes('teamTrials.evoActivation'));
assert(artifact.method.races >= 250000, 'Extended run must be completed before publishing');
let measured = 0;
for (const entry of Object.values(artifact.skills))
  for (const [category, contexts] of Object.entries(entry.contexts))
    for (const cell of Object.values(contexts)) {
      assert(cell.rate >= 0 && cell.rate <= 1);
      if (cell.source === 'globalsim') {
        measured++;
        assert.equal(
          cell.samples,
          pool.categories[category].length * artifact.method.seedsPerCourse
        );
        assert.equal(Object.keys(cell.byCourse).length, pool.categories[category].length);
        assert.equal(
          cell.hits,
          Object.values(cell.byCourse).reduce((sum, [h]) => sum + h, 0)
        );
        assert(Math.abs(cell.rate - cell.hits / cell.samples) < 1e-12);
        assert(cell.interval95[0] <= cell.rate + 1e-12 && cell.interval95[1] >= cell.rate - 1e-12);
      }
    }
assert(measured > 5000);
const right = artifact.skills['200012'];
assert(right);
assert(
  Math.abs(right.contexts.sprint.front.rate - 11 / 17) < 1e-12,
  'Straight Niigata is not right-handed'
);
const left = artifact.skills['200022'];
assert(
  Math.abs(left.contexts.sprint.front.rate - 5 / 17) < 1e-12,
  'Straight Niigata is not left-handed either'
);
console.log(
  'Calibration tests passed: weighting, zero rates, Wisdom, stale data, all 83 courses, and every generated skill/context.'
);

// Turf and dirt selected together must both contribute to the model.
const surfaces = dataset(0.8);
surfaces.skills.probe.contexts.dirt = { front: { rate: 0.2, samples: 512, source: 'globalsim' } };
const surfaceInput = input(surfaces);
surfaceInput.autoTargets = ['turf', 'dirt', 'mile', 'front'];
assert.equal(api.resolveCalibration(skill, surfaceInput).rate, 0.5);
for (const condition of ['activate_count_start>=3', 'post_number==7', 'base_power>=1200']) {
  const dependent = { ...skill, conditionGroups: [{ condition }] };
  const data = dataset(0);
  data.skills.probe.signature = JSON.stringify([['', condition]]);
  assert.equal(
    api.resolveCalibration(dependent, input(data)),
    null,
    'Unrepresented build/gate/stat inputs retain fallback'
  );
}
for (const category of Object.keys(pool.categories))
  for (const cell of Object.values(artifact.skills['200362'].contexts[category]))
    assert.equal(cell.rate, 1, 'Straightaway probe must bypass the retail Wisdom lottery');
assert.equal(artifact.skills['200332'].contexts.sprint.front.rate, 16 / 17);
