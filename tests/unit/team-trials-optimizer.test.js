const assert = require('assert');
const fs = require('fs');
const path = require('path');

// Polyfill window.t for Node.js test environment
global.window = global.window || {};
window.t = window.t || function (key, params) {
  var msg = key;
  if (params) {
    Object.keys(params).forEach(function (k) {
      msg = msg.replace('{' + k + '}', params[k]);
    });
  }
  return msg;
};

const TeamTrialsOptimizer = require('../../public/js/team-trials-optimizer.js');

function toObjectMap(input) {
  const out = {};
  Object.keys(input || {}).forEach((k) => {
    out[String(k)] = input[k];
  });
  return out;
}

function nonComboIds(result) {
  return (result.chosen || [])
    .filter((item) => !item.comboComponent)
    .map((item) => item.id);
}

function testConsistencyScoringOrder() {
  const passive = {
    name: 'Passive',
    desc: 'Always increases speed.',
    conditionGroups: [{ condition: 'always==1', effects: [{ type: 27, value: 1000 }] }]
  };
  const strictOrder = {
    name: 'Strict Order',
    desc: 'Acceleration on a strict random trigger.',
    conditionGroups: [{ condition: 'phase_random==1&order==1', effects: [{ type: 31, value: 1000 }] }]
  };
  const blocked = {
    name: 'Blocked',
    desc: 'Speed while blocked and overtaking.',
    conditionGroups: [{ condition: 'phase_random==1&blocked_front==1&is_overtake==1', effects: [{ type: 27, value: 1000 }] }]
  };

  const passiveScore = TeamTrialsOptimizer.scoreSkillConsistency(passive, {}, null).score;
  const strictScore = TeamTrialsOptimizer.scoreSkillConsistency(strictOrder, {}, null).score;
  const blockedScore = TeamTrialsOptimizer.scoreSkillConsistency(blocked, {}, null).score;

  assert(passiveScore > strictScore, `Expected passive (${passiveScore}) > strict (${strictScore})`);
  assert(passiveScore > blockedScore, `Expected passive (${passiveScore}) > blocked (${blockedScore})`);
  assert(strictScore < 0.6, `Expected strict-order trigger to remain low consistency, got ${strictScore}`);
  assert(blockedScore < 0.6, `Expected blocked/overtake trigger to remain low consistency, got ${blockedScore}`);
}

function testParentUpgradeConflictResolution() {
  const input = {
    budget: 320,
    raceConfig: {},
    items: [
      {
        id: 'p1',
        name: 'Parent Skill',
        skillId: '201',
        cost: 100,
        ratingScore: 80,
        category: 'yellow',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      },
      {
        id: 'g1',
        name: 'Gold Upgrade',
        skillId: '202',
        cost: 220,
        ratingScore: 210,
        category: 'gold',
        parentSkillIds: ['201'],
        lowerSkillId: '',
        required: false
      }
    ],
    skillMetaById: {
      '201': {
        id: '201',
        name: 'Parent Skill',
        desc: 'Temporarily increases speed during mid-race.',
        conditionGroups: [{ condition: 'phase_random==1&order<=8', effects: [{ type: 27, value: 800 }] }]
      },
      '202': {
        id: '202',
        name: 'Gold Upgrade',
        desc: 'Temporarily increases speed in the final corner.',
        conditionGroups: [{ condition: 'is_finalcorner==1&order<=5', effects: [{ type: 27, value: 1800 }] }]
      }
    },
    tierById: {
      '201': { skillId: '201', tierBonus: 0.45, consistencyAdjustment: 0.03, tags: ['consistent'], note: '' },
      '202': { skillId: '202', tierBonus: 0.9, consistencyAdjustment: 0.14, tags: ['core', 'consistent'], note: '' }
    }
  };

  const result = TeamTrialsOptimizer.optimizeTeamTrialsBuild(input);
  assert.strictEqual(result.error, null);
  const picked = result.chosen || [];
  const pickedGold = picked.find((it) => it.id === 'g1' && !it.comboComponent);
  const pickedParentAsStandalone = picked.find((it) => it.id === 'p1' && !it.comboComponent);
  assert(pickedGold, 'Expected gold upgrade to be selected');
  assert(!pickedParentAsStandalone, 'Parent skill should not be selected as standalone with gold combo');
}

function testDeterministicFixtureOutput() {
  const fixturePath = path.join(__dirname, '..', 'fixtures', 'team-trials-input.json');
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  const input = {
    budget: fixture.budget,
    raceConfig: fixture.raceConfig,
    items: fixture.items,
    skillMetaById: toObjectMap(fixture.skillMetaById),
    tierById: toObjectMap(fixture.tierById)
  };

  const first = TeamTrialsOptimizer.optimizeTeamTrialsBuild(input);
  const second = TeamTrialsOptimizer.optimizeTeamTrialsBuild(input);

  assert.strictEqual(first.error, null);
  assert.strictEqual(second.error, null);
  assert.deepStrictEqual(nonComboIds(first), nonComboIds(second), 'Expected stable chosen set across repeated runs');
  assert.strictEqual(first.used, second.used, 'Expected stable SP usage');
  assert.strictEqual(first.totalRatingScore, second.totalRatingScore, 'Expected stable rating total');

  assert.deepStrictEqual(nonComboIds(first), ['s2', 's3'], 'Fixture snapshot changed unexpectedly');
}

function testExplainIgnoresGoldPrereqSkills() {
  const input = {
    budget: 320,
    raceConfig: {},
    items: [
      {
        id: 'p1',
        name: 'Parent Skill',
        skillId: '301',
        cost: 100,
        ratingScore: 120,
        category: 'yellow',
        parentSkillIds: [],
        lowerSkillId: '',
        required: true
      },
      {
        id: 'g1',
        name: 'Gold Upgrade',
        skillId: '302',
        cost: 220,
        ratingScore: 260,
        category: 'gold',
        parentSkillIds: ['301'],
        lowerSkillId: '',
        required: false
      }
    ],
    skillMetaById: {
      '301': {
        id: '301',
        name: 'Parent Skill',
        desc: 'Speed while overtaking from first place.',
        conditionGroups: [{ condition: 'phase_random==1&order==1&is_overtake==1', effects: [{ type: 27, value: 1000 }] }]
      },
      '302': {
        id: '302',
        name: 'Gold Upgrade',
        desc: 'Temporarily increases speed in the final corner.',
        conditionGroups: [{ condition: 'is_finalcorner==1&order<=5', effects: [{ type: 27, value: 2200 }] }]
      }
    },
    tierById: {
      '301': { skillId: '301', tierBonus: 0.2, consistencyAdjustment: -0.35, tags: ['inconsistent'], note: 'Inconsistent trigger.' },
      '302': { skillId: '302', tierBonus: 0.9, consistencyAdjustment: 0.18, tags: ['core', 'consistent'], note: 'TT core finisher.' }
    }
  };

  const result = TeamTrialsOptimizer.optimizeTeamTrialsBuild(input);
  assert.strictEqual(result.error, null);
  const risks = Array.isArray(result.explain && result.explain.risks) ? result.explain.risks : [];
  const hasParentInRisks = risks.some((line) => /Parent Skill/i.test(String(line)));
  assert.strictEqual(hasParentInRisks, false, 'Explain section should not include prerequisite lower skill risks.');
}

function testConsistencyIsPrimaryObjective() {
  const input = {
    budget: 200,
    raceConfig: {},
    items: [
      {
        id: 'c1',
        name: 'Reliable Choice',
        skillId: '401',
        cost: 200,
        ratingScore: 140,
        category: 'yellow',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      },
      {
        id: 'c2',
        name: 'Greedy Rating Choice',
        skillId: '402',
        cost: 200,
        ratingScore: 320,
        category: 'yellow',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      }
    ],
    skillMetaById: {
      '401': {
        id: '401',
        name: 'Reliable Choice',
        desc: 'Temporarily increases speed in the final corner.',
        conditionGroups: [{ condition: 'is_finalcorner==1&order<=5', effects: [{ type: 27, value: 1800 }] }]
      },
      '402': {
        id: '402',
        name: 'Greedy Rating Choice',
        desc: 'Temporarily increases speed while overtaking from first.',
        conditionGroups: [{ condition: 'phase_random==1&order==1&is_overtake==1', effects: [{ type: 27, value: 2600 }] }]
      }
    },
    tierById: {
      '401': { skillId: '401', tierBonus: 0.86, consistencyAdjustment: 0.14, tags: ['team_trials', 'consistent'], note: '' },
      '402': { skillId: '402', tierBonus: 0.42, consistencyAdjustment: -0.30, tags: ['inconsistent'], note: '' }
    }
  };

  const result = TeamTrialsOptimizer.optimizeTeamTrialsBuild(input);
  assert.strictEqual(result.error, null);
  const picked = nonComboIds(result);
  assert.deepStrictEqual(picked, ['c1'], 'Expected consistency-first mode to pick the more reliable option.');
}

function testFiltersByAptitudesAndIdealTargets() {
  const input = {
    budget: 220,
    raceConfig: {
      turf: 'A',
      dirt: 'G',
      sprint: 'C',
      mile: 'C',
      medium: 'A',
      long: 'D',
      front: 'C',
      pace: 'A',
      late: 'D',
      end: 'G'
    },
    autoTargets: ['turf', 'medium', 'pace'],
    items: [
      {
        id: 'm1',
        name: 'Mile Maven',
        skillId: '501',
        cost: 180,
        ratingScore: 220,
        category: 'yellow',
        parentSkillIds: [],
        lowerSkillId: '',
        required: true
      },
      {
        id: 'm2',
        name: 'Medium Runner',
        skillId: '502',
        cost: 180,
        ratingScore: 200,
        category: 'yellow',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      }
    ],
    skillMetaById: {
      '501': {
        id: '501',
        name: 'Mile Maven',
        desc: 'Temporarily increases speed in mile races.',
        conditionGroups: [{ condition: 'distance_type==2&phase_random==0&accumulatetime>=5', effects: [{ type: 27, value: 2500 }] }],
        typeTags: ['mil']
      },
      '502': {
        id: '502',
        name: 'Medium Runner',
        desc: 'Temporarily increases speed in medium races for pace chasers.',
        conditionGroups: [{ condition: 'distance_type==3&running_style==2&phase_random==1', effects: [{ type: 27, value: 2200 }] }],
        typeTags: ['med', 'ldr']
      }
    },
    tierById: {
      '501': { skillId: '501', tierBonus: 0.95, consistencyAdjustment: 0.1, tags: ['consistent'], note: '' },
      '502': { skillId: '502', tierBonus: 0.75, consistencyAdjustment: 0.06, tags: ['consistent'], note: '' }
    }
  };

  const result = TeamTrialsOptimizer.optimizeTeamTrialsBuild(input);
  assert.strictEqual(result.error, null);
  const picked = nonComboIds(result);
  assert.deepStrictEqual(picked, ['m2'], 'Expected mile-only skill to be filtered out for turf/medium/pace setup.');
  const warningText = (result.warnings || []).join(' ');
  assert(/ignored.*required|ignoredRequired/i.test(warningText), 'Expected warning for ignored out-of-scope required skills.');
}

function assertSkillEligibility(skill, autoTargets, raceConfig, eligible) {
  const result = TeamTrialsOptimizer.optimizeTeamTrialsBuild({
    budget: 100,
    autoTargets,
    raceConfig,
    items: [{ id: skill.id, name: skill.name, skillMeta: skill, category: 'yellow', cost: 100, ratingScore: 100 }]
  });
  const context = `${skill.name} with targets ${autoTargets.join(', ')} and aptitudes ${JSON.stringify(raceConfig)}`;
  assert.deepStrictEqual(nonComboIds(result), eligible ? [skill.id] : [], context);
  assert.strictEqual(result.warnings.includes('teamTrials.filteredSkills'), !eligible, context);
}

function testDisplayCatalogScoring() {
  const all = require('../../public/assets/skills_all.json');
  const display = require('../../public/assets/skills_display.json');
  const scorer = require('../../public/js/skill-scorer.js');
  const scoringData = (entry) => {
    const normalized = TeamTrialsOptimizer.normalizeSkill(entry);
    delete normalized.raw;
    return normalized;
  };
  assert.strictEqual(display.length, all.length);
  all.forEach((entry, i) => {
    assert.deepStrictEqual(scoringData(display[i]), scoringData(entry), 'Skill ' + entry.id);
  });

  // The scorer also resolves inherited skills and regional condition overrides.
  const previous = window.TeamTrialsOptimizer;
  try {
    window.TeamTrialsOptimizer = TeamTrialsOptimizer;
    const expected = scorer.scoreAllSkills(all);
    assert.ok(expected.byId.size > 0);
    assert.deepStrictEqual(scorer.scoreAllSkills(display), expected);
  } finally {
    window.TeamTrialsOptimizer = previous;
  }
}

function testCatalogSkillTargets() {
  const allTargets = ['turf', 'dirt', 'sprint', 'mile', 'medium', 'long', 'front', 'pace', 'late', 'end'];
  const allAptitudes = Object.fromEntries(allTargets.map((target) => [target, 'A']));
  const { byId } = TeamTrialsOptimizer.buildEnglishSkillIndex(require('../../public/assets/skills_all.json'));
  for (const [id, distances] of [
    ['202531', ['mile', 'medium']], // Superb Gait
    ['202532', ['mile', 'medium']], // Graceful Gait
    ['202401', ['sprint', 'mile']], // Lightning Surge
    ['202402', ['sprint', 'mile']]  // Leap Forward
  ]) {
    const skill = byId.get(id);
    assertSkillEligibility(skill, allTargets, allAptitudes, true);
    for (const target of ['sprint', 'mile', 'medium', 'long']) {
      assertSkillEligibility(skill, [target], allAptitudes, distances.includes(target));
      assertSkillEligibility(skill, [], { [target]: 'A' }, distances.includes(target));
    }
  }
  for (const id of ['202191', '202192']) { // Heart All Set and All Set
    const skill = byId.get(id);
    for (const [distance, style, eligible] of [
      ['long', 'pace', true],
      ['medium', 'pace', false],
      ['long', 'late', false]
    ]) {
      assertSkillEligibility(skill, [distance, style], allAptitudes, eligible);
      assertSkillEligibility(skill, [], { [distance]: 'A', [style]: 'A' }, eligible);
    }
  }
  const runawayRequired = byId.get('106402211'); // Merry☆Christmas↑Party
  assertSkillEligibility(runawayRequired, ['long', 'front'], allAptitudes, true);
  assertSkillEligibility(runawayRequired, ['long', 'pace'], allAptitudes, false);
  assertSkillEligibility(runawayRequired, ['medium', 'front'], allAptitudes, false);
  const runawayOptional = byId.get('111041'); // Determined Stroke
  assertSkillEligibility(runawayOptional, ['medium', 'pace'], allAptitudes, true);
}

function testAlternativeConditionsRespectSharedPrecondition() {
  const skill = {
    id: 'paired', name: 'Paired restrictions',
    conditionGroups: [{
      condition: 'distance_type==2&running_style==1@distance_type==3&running_style==2',
      precondition: 'ground_type==1&distance_type<=2@ground_type==2&distance_type==3'
    }]
  };
  assertSkillEligibility(skill, ['mile', 'front', 'turf'], {}, true);
  assertSkillEligibility(skill, ['medium', 'pace', 'dirt'], {}, true);
  assertSkillEligibility(skill, ['mile', 'front', 'dirt'], {}, false);
  assertSkillEligibility(skill, ['mile', 'pace', 'turf'], {}, false);
  assertSkillEligibility(skill, ['mile', 'medium', 'pace', 'turf'], {}, false);
}

function testFiltersStrategyTagsWithConditionGroups() {
  const input = {
    budget: 180,
    raceConfig: { front: 'A', pace: 'G', late: 'G', end: 'G' },
    autoTargets: ['front'],
    items: [
      {
        id: 'late1',
        name: 'Late Surger Skill',
        skillId: '551',
        cost: 180,
        ratingScore: 300,
        category: 'yellow',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      },
      {
        id: 'front1',
        name: 'Front Runner Skill',
        skillId: '552',
        cost: 180,
        ratingScore: 180,
        category: 'yellow',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      }
    ],
    skillMetaById: {
      '551': {
        id: '551',
        name: 'Late Surger Skill',
        desc: 'A Late Surger speed skill.',
        conditionGroups: [{ condition: 'phase_random==1', effects: [{ type: 27, value: 2500 }] }],
        typeTags: ['btw']
      },
      '552': {
        id: '552',
        name: 'Front Runner Skill',
        desc: 'A Front Runner speed skill.',
        conditionGroups: [{ condition: 'phase_random==1', effects: [{ type: 27, value: 1800 }] }],
        typeTags: ['run']
      }
    }
  };

  const result = TeamTrialsOptimizer.optimizeTeamTrialsBuild(input);
  assert.strictEqual(result.error, null);
  assert.deepStrictEqual(nonComboIds(result), ['front1'], 'Expected a Front Runner build to reject a Late Surger type tag.');
}

function testFiltersRearPositionSkillsForFrontRunner() {
  const trickRearMeta = {
    id: '561',
    name: 'Trick (Rear)',
    desc: 'Increase fatigue for rushed runners ahead when positioned toward the back mid-race.',
    conditionGroups: [
      {
        condition: 'phase==1&order_rate>50&temptation_opponent_count_infront>=1',
        effects: [{ type: 9, value: -100 }]
      }
    ],
    typeTags: ['dbf', 'nac']
  };
  const base = {
    budget: 140,
    items: [
      {
        id: 'rear-trick',
        name: 'Trick (Rear)',
        skillId: '561',
        cost: 140,
        ratingScore: 300,
        category: 'purple',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      }
    ],
    skillMetaById: { '561': trickRearMeta }
  };

  const frontResult = TeamTrialsOptimizer.optimizeTeamTrialsBuild({
    ...base,
    raceConfig: { front: 'A', pace: 'G', late: 'G', end: 'G' },
    autoTargets: ['front']
  });
  assert.strictEqual(frontResult.error, 'no_applicable_skills');
  assert.deepStrictEqual(nonComboIds(frontResult), []);

  const lateResult = TeamTrialsOptimizer.optimizeTeamTrialsBuild({
    ...base,
    raceConfig: { front: 'G', pace: 'G', late: 'A', end: 'G' },
    autoTargets: ['late']
  });
  assert.strictEqual(lateResult.error, null);
  assert.deepStrictEqual(nonComboIds(lateResult), ['rear-trick']);
}

function testUsesMeasuredCoverageForGreenSkills() {
  const input = {
    budget: 180,
    raceConfig: {},
    items: [
      {
        id: 'g1',
        name: 'Random Weather Boost',
        skillId: '601',
        cost: 180,
        ratingScore: 240,
        category: 'green',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      },
      {
        id: 'y1',
        name: 'Proc Speed',
        skillId: '602',
        cost: 180,
        ratingScore: 210,
        category: 'yellow',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      }
    ],
    skillMetaById: {
      '601': {
        id: '601',
        name: 'Random Weather Boost',
        desc: 'Speed stat increases when race ground condition is favorable.',
        conditionGroups: [{ condition: 'ground_condition==1', effects: [{ type: 1, value: 80 }] }]
      },
      '602': {
        id: '602',
        name: 'Proc Speed',
        desc: 'Temporarily increases speed at a random point in mid-race.',
        conditionGroups: [{ condition: 'phase_random==1&order<=8', effects: [{ type: 27, value: 1800 }] }]
      }
    },
    tierById: {
      '601': { skillId: '601', tierBonus: 0.95, consistencyAdjustment: 0.12, tags: ['consistent'], note: '' },
      '602': { skillId: '602', tierBonus: 0.65, consistencyAdjustment: 0.04, tags: ['consistent'], note: '' }
    }
  };

  const result = TeamTrialsOptimizer.optimizeTeamTrialsBuild(input);
  assert.strictEqual(result.error, null);
  const picked = nonComboIds(result);
  assert.deepStrictEqual(picked, ['g1'], 'Expected Firm-condition green skill to use its 77% course coverage.');
  const green = result.perSkillBreakdown.find((item) => item.id === 'g1');
  assert(green, 'Expected green skill breakdown');
  assert.strictEqual(green.courseConditionRate, 0.77);
  assert.strictEqual(green.wisdomGated, false);
}

function testFiltersLowCoverageAndRacecourseGreens() {
  const input = {
    budget: 90,
    autoTargets: ['medium'],
    items: [
      {
        id: 'tokyo', name: 'Tokyo Racecourse ○', skillId: '571', cost: 90,
        ratingScore: 400, category: 'green', parentSkillIds: [], lowerSkillId: '', required: false
      },
      {
        id: 'autumn', name: 'Autumn Runner ○', skillId: '572', cost: 90,
        ratingScore: 350, category: 'green', parentSkillIds: [], lowerSkillId: '', required: false
      },
      {
        id: 'firm', name: 'Firm Conditions ○', skillId: '573', cost: 90,
        ratingScore: 150, category: 'green', parentSkillIds: [], lowerSkillId: '', required: false
      }
    ],
    skillMetaById: {
      '571': {
        id: '571', name: 'Tokyo Racecourse ○', desc: 'Perform well at Tokyo Racecourse.',
        conditionGroups: [{ condition: 'track_id==10006', effects: [{ type: 1, value: 40 }] }]
      },
      '572': {
        id: '572', name: 'Autumn Runner ○', desc: 'Perform well in autumn.',
        conditionGroups: [{ condition: 'season==3', effects: [{ type: 1, value: 40 }] }]
      },
      '573': {
        id: '573', name: 'Firm Conditions ○', desc: 'Perform well on firm ground.',
        conditionGroups: [{ condition: 'ground_condition==1', effects: [{ type: 1, value: 40 }] }]
      }
    }
  };

  const result = TeamTrialsOptimizer.optimizeTeamTrialsBuild(input);
  assert.strictEqual(result.error, null);
  assert.deepStrictEqual(nonComboIds(result), ['firm']);
  assert(
    (result.warnings || []).some((warning) => /filteredLowCoverageGreens/i.test(warning)),
    'Expected a warning for low-coverage green skills.'
  );
}

function testGreenCoverageUsesSelectedDistanceBuild() {
  const base = {
    budget: 90,
    items: [
      {
        id: 'nonstandard', name: 'Non-Standard Distance ○', skillId: '581', cost: 90,
        ratingScore: 200, category: 'green', parentSkillIds: [], lowerSkillId: '', required: false
      }
    ],
    skillMetaById: {
      '581': {
        id: '581', name: 'Non-Standard Distance ○', desc: 'Perform well at non-standard distances.',
        conditionGroups: [{ condition: 'is_basis_distance==0', effects: [{ type: 1, value: 40 }] }]
      }
    }
  };

  const mediumResult = TeamTrialsOptimizer.optimizeTeamTrialsBuild({
    ...base,
    autoTargets: ['medium']
  });
  assert.strictEqual(mediumResult.error, 'no_applicable_skills');
  assert.deepStrictEqual(nonComboIds(mediumResult), []);

  const longResult = TeamTrialsOptimizer.optimizeTeamTrialsBuild({
    ...base,
    autoTargets: ['long']
  });
  assert.strictEqual(longResult.error, null);
  assert.deepStrictEqual(nonComboIds(longResult), ['nonstandard']);
}

function testTrackCoverageModel() {
  function coverage(condition, target) {
    return TeamTrialsOptimizer.estimateCourseCoverage(
      { conditionGroups: [{ condition }] },
      { autoTargets: [target] }
    ).rate;
  }

  assert.strictEqual(coverage('rotation==1', 'medium'), 0.57);
  assert.strictEqual(coverage('is_basis_distance==0', 'long'), 0.83);
  assert.strictEqual(coverage('down_slope_random==1', 'sprint'), 0.59);
  assert.strictEqual(coverage('ground_condition==1', 'mile'), 0.77);
  assert.strictEqual(coverage('course_distance==2000', 'medium'), 11 / 21);
  assert(Math.abs(coverage('rotation==1&ground_condition==1', 'medium') - 0.4389) < 1e-12);
}

function testWisdomFormulaAndGreenBypass() {
  assert.strictEqual(TeamTrialsOptimizer.wisdomProcModifier(0), 0.2);
  assert.strictEqual(TeamTrialsOptimizer.wisdomProcModifier(90), 0.2);
  assert.strictEqual(TeamTrialsOptimizer.wisdomProcModifier(180), 0.5);
  assert.strictEqual(TeamTrialsOptimizer.wisdomProcModifier(900), 0.9);
  assert.strictEqual(TeamTrialsOptimizer.wisdomProcModifier(1200), 0.925);

  const green = [{ id: 'g', category: 'green', trackConditionRate: 0.77, wisdomGated: false }];
  const yellow = [{ id: 'y', category: 'yellow', trackConditionRate: 1, wisdomGated: true }];
  assert.strictEqual(TeamTrialsOptimizer.predictActivationScore(green, 100), 385);
  assert.strictEqual(TeamTrialsOptimizer.predictActivationScore(green, 1200), 385);
  assert.strictEqual(TeamTrialsOptimizer.predictActivationScore(yellow, 100), 100);
  assert.strictEqual(TeamTrialsOptimizer.predictActivationScore(yellow, 1200), 463);
}

function testPrioritizesConsistentGoldSkills() {
  const input = {
    budget: 220,
    raceConfig: {},
    items: [
      {
        id: 'g1',
        name: 'Reliable Gold Finisher',
        skillId: '701',
        cost: 220,
        ratingScore: 210,
        category: 'gold',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      },
      {
        id: 'y1',
        name: 'Reliable Yellow Finisher',
        skillId: '702',
        cost: 220,
        ratingScore: 230,
        category: 'yellow',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      }
    ],
    skillMetaById: {
      '701': {
        id: '701',
        name: 'Reliable Gold Finisher',
        desc: 'Temporarily increases speed in the final corner.',
        conditionGroups: [{ condition: 'is_finalcorner==1&order<=5', effects: [{ type: 27, value: 2400 }] }]
      },
      '702': {
        id: '702',
        name: 'Reliable Yellow Finisher',
        desc: 'Temporarily increases speed in the final corner.',
        conditionGroups: [{ condition: 'is_finalcorner==1&order<=5', effects: [{ type: 27, value: 2000 }] }]
      }
    },
    tierById: {
      '701': { skillId: '701', tierBonus: 0.85, consistencyAdjustment: 0.1, tags: ['consistent'], note: '' },
      '702': { skillId: '702', tierBonus: 0.78, consistencyAdjustment: 0.1, tags: ['consistent'], note: '' }
    }
  };

  const result = TeamTrialsOptimizer.optimizeTeamTrialsBuild(input);
  assert.strictEqual(result.error, null);
  const picked = nonComboIds(result);
  assert.deepStrictEqual(picked, ['g1'], 'Expected Team Trials to prioritize reliable gold skills.');
}

function testConsistentGoldBeatsHigherExpectedNonGold() {
  const input = {
    budget: 240,
    raceConfig: {},
    items: [
      {
        id: 'g1',
        name: 'Consistent Gold',
        skillId: '711',
        cost: 240,
        ratingScore: 210,
        category: 'gold',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      },
      {
        id: 'y1',
        name: 'Higher Value Yellow',
        skillId: '712',
        cost: 240,
        ratingScore: 340,
        category: 'yellow',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      }
    ],
    skillMetaById: {
      '711': {
        id: '711',
        name: 'Consistent Gold',
        desc: 'Temporarily increases speed in the final corner.',
        conditionGroups: [{ condition: 'is_finalcorner==1&order<=5', effects: [{ type: 27, value: 2200 }] }]
      },
      '712': {
        id: '712',
        name: 'Higher Value Yellow',
        desc: 'Temporarily increases speed in the final corner.',
        conditionGroups: [{ condition: 'is_finalcorner==1&order<=5', effects: [{ type: 27, value: 2200 }] }]
      }
    },
    tierById: {
      '711': { skillId: '711', tierBonus: 0.8, consistencyAdjustment: 0.1, tags: ['consistent'], note: '' },
      '712': { skillId: '712', tierBonus: 0.8, consistencyAdjustment: 0.1, tags: ['consistent'], note: '' }
    }
  };

  const result = TeamTrialsOptimizer.optimizeTeamTrialsBuild(input);
  assert.strictEqual(result.error, null);
  const picked = nonComboIds(result);
  assert.deepStrictEqual(picked, ['g1'], 'Expected consistent gold to outrank non-gold expected value/rating when consistency is tied.');
}

function testGoldUsesExplicitLinkedLowerRowForCosts() {
  const input = {
    budget: 306,
    raceConfig: {},
    items: [
      {
        id: 'g1',
        name: 'Professor of Curvature',
        skillId: '801',
        cost: 306,
        ratingScore: 508,
        category: 'gold',
        parentSkillIds: [],
        lowerSkillId: '802',
        lowerRowId: 'l1',
        required: false
      },
      {
        id: 'l1',
        name: 'Corner Adept ○',
        skillId: '802',
        cost: 180,
        ratingScore: 217,
        category: 'yellow',
        parentGoldId: 'g1',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      },
      {
        id: 'd1',
        name: 'Corner Adept ○',
        skillId: '802',
        cost: 117,
        ratingScore: 217,
        category: 'yellow',
        parentSkillIds: [],
        lowerSkillId: '',
        required: false
      }
    ],
    skillMetaById: {
      '801': {
        id: '801',
        name: 'Professor of Curvature',
        desc: 'Temporarily increases speed in the final corner.',
        conditionGroups: [{ condition: 'is_finalcorner==1&order<=5', effects: [{ type: 27, value: 2600 }] }]
      },
      '802': {
        id: '802',
        name: 'Corner Adept ○',
        desc: 'Temporarily increases speed at a random point on a corner.',
        conditionGroups: [{ condition: 'all_corner_random==1', effects: [{ type: 27, value: 1500 }] }]
      }
    },
    tierById: {
      '801': { skillId: '801', tierBonus: 0.92, consistencyAdjustment: 0.18, tags: ['team_trials', 'core', 'consistent'], note: '' },
      '802': { skillId: '802', tierBonus: 0.60, consistencyAdjustment: 0.06, tags: ['consistent'], note: '' }
    }
  };

  const result = TeamTrialsOptimizer.optimizeTeamTrialsBuild(input);
  assert.strictEqual(result.error, null);
  const picked = nonComboIds(result);
  assert.deepStrictEqual(picked, ['g1'], 'Expected gold combo to use explicit linked lower row and remain purchasable at listed cost.');
}

testConsistencyScoringOrder();
testParentUpgradeConflictResolution();
testDeterministicFixtureOutput();
testExplainIgnoresGoldPrereqSkills();
testConsistencyIsPrimaryObjective();
testFiltersByAptitudesAndIdealTargets();
testDisplayCatalogScoring();
testCatalogSkillTargets();
testAlternativeConditionsRespectSharedPrecondition();
testFiltersStrategyTagsWithConditionGroups();
testFiltersRearPositionSkillsForFrontRunner();
testUsesMeasuredCoverageForGreenSkills();
testFiltersLowCoverageAndRacecourseGreens();
testGreenCoverageUsesSelectedDistanceBuild();
testTrackCoverageModel();
testWisdomFormulaAndGreenBypass();
testPrioritizesConsistentGoldSkills();
testConsistentGoldBeatsHigherExpectedNonGold();
testGoldUsesExplicitLinkedLowerRowForCosts();
console.log('Team Trials optimizer tests passed.');

// An evolution is a replacement, never an additional free activation/rating.
{
  const meta = (id) => ({id, name:id, conditionGroups:[{condition:'always==1'}]});
  const lower = {id:'evo-lower',skillId:'801',name:'Lower',category:'yellow',cost:100,ratingScore:100,parentGoldId:'evo-gold'};
  const gold = {id:'evo-gold',skillId:'802',name:'Gold',category:'gold',cost:300,ratingScore:400,lowerRowId:lower.id,evoRowIds:'evo-one,evo-two',required:true};
  const evo = {id:'evo-one',skillId:'803',name:'Evolution',category:'evo',isEvo:true,cost:0,ratingScore:600,parentEvoId:gold.id,parentSkillIds:['802']};
  const otherEvo = {...evo,id:'evo-two',skillId:'804',name:'Alternate evolution',ratingScore:700};
  const input = {budget:300,wisdom:900,skillMetaById:{'801':meta('801'),'802':meta('802'),'803':meta('803'),'804':meta('804')}};
  for (const items of [[lower,gold,evo],[evo,gold,lower]]) {
    const result=TeamTrialsOptimizer.optimizeTeamTrialsBuild({...input,items});
    assert.strictEqual(result.error,null);
    assert.strictEqual(result.used,300);
    assert.strictEqual(result.totalRatingScore,600);
    assert.strictEqual(result.totalSV,12);
    assert.strictEqual(result.expectedActivations,0.9);
    assert.strictEqual(TeamTrialsOptimizer.predictActivationScore(result.chosen,900),1080);
    assert.deepStrictEqual(result.chosen.filter(x=>!x.comboComponent).map(x=>x.id),[evo.id]);
    assert.strictEqual(result.chosen.find(x=>x.id===gold.id).ratingScore,0);
  }
  const alternatives=TeamTrialsOptimizer.optimizeTeamTrialsBuild({...input,items:[lower,gold,evo,otherEvo]});
  assert.strictEqual(alternatives.totalRatingScore,700);
  assert.strictEqual(alternatives.totalSV,12);
  assert.strictEqual(alternatives.chosen.filter(x=>!x.comboComponent).length,1);
  assert.strictEqual(TeamTrialsOptimizer.optimizeTeamTrialsBuild({...input,budget:299,items:[gold,evo]}).error,'required_unreachable');
  const unlinked={...evo,parentEvoId:'',parentSkillIds:[],evoParentNames:['Gold']};
  assert.strictEqual(TeamTrialsOptimizer.optimizeTeamTrialsBuild({...input,items:[{...gold,lowerRowId:'',evoRowIds:''},unlinked]}).totalRatingScore,600);
  const orphan=TeamTrialsOptimizer.optimizeTeamTrialsBuild({...input,items:[evo]});
  assert.strictEqual(orphan.totalRatingScore,0);
  assert.strictEqual(orphan.chosen.length,0);
  const withoutEvolution=TeamTrialsOptimizer.optimizeTeamTrialsBuild({...input,items:[lower,gold]});
  assert.strictEqual(withoutEvolution.totalRatingScore,400);
}
console.log('Evolution replacement tests passed.');

// Career purchase groups carry the cost of prerequisites and the value of keeping an owned tier.
{
  const skill = (id, category, cost, ratingScore) => ({
    id: String(id),
    skillId: id,
    name: String(id),
    category,
    cost,
    ratingScore,
    skillMeta: { id: String(id), name: String(id), conditionGroups: [{ condition: 'always==1' }] },
  });
  const none = { none: true, items: [] };
  const owned = skill(1, 'yellow', 0, 100);
  const replacement = { ...skill(2, 'yellow', 100, 900), careerOwnedId: 1 };
  const fresh = skill(3, 'yellow', 100, 10);
  const buildGroups = (items) =>
    items.map((item, index) => {
      assert.ok(item.expectedValueInt > 0);
      return [
        none,
        { pick: index, items: [index], cost: item.cost, ratingScore: item.ratingScore },
      ];
    });
  const cfg = { budget: 100, wisdom: 900, items: [replacement, fresh], ownedItems: [owned] };
  const result = TeamTrialsOptimizer.optimizeTeamTrialsBuild(cfg, { buildGroups });
  assert.deepStrictEqual(nonComboIds(result), ['3']);
  assert.strictEqual(result.totalRatingScore, 10);
  assert.strictEqual(result.totalSV, 10);
  assert.strictEqual(result.expectedActivations, 1.8);
  assert.strictEqual(TeamTrialsOptimizer.predictActivationScore(result.activationBuild, 900), 900);
  const needed = TeamTrialsOptimizer.optimizeTeamTrialsBuild(
    {
      ...cfg,
      items: [{ ...replacement, required: true }, fresh],
    },
    { buildGroups }
  );
  assert.deepStrictEqual(nonComboIds(needed), ['2']);
  assert.strictEqual(needed.totalSV, 5);
  assert.strictEqual(needed.totalRatingScore, 900);
  const noPurchases = TeamTrialsOptimizer.optimizeTeamTrialsBuild(
    { ...cfg, items: [] },
    { buildGroups }
  );
  assert.strictEqual(noPurchases.totalSV, 5);
  assert.strictEqual(noPurchases.used, 0);
  const purple = skill(5, 'purple', 0, -100);
  const removal = {
    ...purple,
    careerOwnedId: 5,
    careerRemoval: true,
    cost: 80,
    ratingScore: 100,
    required: true,
  };
  const removed = TeamTrialsOptimizer.optimizeTeamTrialsBuild(
    { ...cfg, items: [removal], ownedItems: [purple, owned] },
    {
      buildGroups: (items) => [
        [none, { pick: 0, items: [0], cost: 80, ratingScore: items[0].ratingScore }],
      ],
    }
  );
  assert.strictEqual(removed.totalRatingScore, 100);
  assert.strictEqual(removed.totalSV, 5);
  assert.strictEqual(removed.used, 80);
  assert.strictEqual(removed.perSkillBreakdown[0].expectedValue, 0);
  assert.deepStrictEqual(
    removed.activationBuild.map((item) => item.skillId),
    [1]
  );

  const gold = skill(4, 'gold', 10, 180);
  const plan = () => [
    [
      none,
      { pick: 0, items: [0], cost: 20, ratingScore: 10 },
      { combo: [0, 1], items: [0, 1], cost: 85, ratingScore: 180 },
    ],
  ];
  for (const [budget, chosen, spent] of [
    [84, ['3'], 20],
    [85, ['4'], 85],
  ]) {
    const solved = TeamTrialsOptimizer.optimizeTeamTrialsBuild(
      { budget, wisdom: 900, items: [fresh, gold] },
      { buildGroups: plan }
    );
    assert.deepStrictEqual(nonComboIds(solved), chosen);
    assert.strictEqual(solved.used, spent);
    assert.strictEqual(solved.chosen.find((item) => !item.comboComponent).cost, spent);
  }
}
