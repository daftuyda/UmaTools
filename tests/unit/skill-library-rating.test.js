const assert = require('node:assert/strict');
const test = require('node:test');
const { estimateLibraryRating, libraryPurchaseCosts } = require('../../public/js/skill-data.js');

test('regional purchase totals include only the applicable unhinted upgrade steps', () => {
  for (const server of ['global', 'jp']) {
    const { skills } = require(`../../public/assets/master/${server}-core.json`);
    const costs = libraryPurchaseCosts(skills);
    assert.equal(costs.get(200352), 170); // Corner Recovery ○
    assert.equal(costs.get(200351), 340); // Swinging Maestro
    assert.equal(costs.get(200012), 90); // Right-Handed ○
    assert.equal(costs.get(200011), 200); // Right-Handed ◎
    assert.equal(costs.get(200014), 330); // Right-Handed Demon
    assert.equal(costs.get(910031), 200); // Inherited Certain Victory
    assert.equal(costs.get(202051), 200); // Standalone gold Runaway
    assert.equal(costs.has(110031), false); // Native Certain Victory
    assert.equal(costs.has(200353), false); // SP spent removing a negative skill
    assert.equal(costs.has(91101351), false); // No purchase price for this inherited evolution
  }
});

test('purchase costs omit unknown prerequisites without charging for alternative siblings', () => {
  const step = (id, group_id, group_rate, need_skill_point) => ({
    id,
    group_id,
    group_rate,
    need_skill_point,
    rarity: 1,
    grade_value: 100,
    unique_skill_id_1: 0,
  });
  const costs = libraryPurchaseCosts([
    step(3, 11, 2, 90),
    step(1, 11, 1, 100),
    step(2, 11, 1, 120),
    step(4, 12, 1, null),
    step(5, 12, 2, 180),
    step(6, 13, 2, 160),
    step(7, 14, 1, 110),
    step(8, 14, 3, 120),
    step(9, null, null, 170),
    { ...step(10, 15, 1, 150), rarity: 6 },
  ]);
  assert.deepEqual(
    [...costs.entries()].sort((a, b) => a[0] - b[0]),
    [
      [1, 100],
      [2, 120],
      [7, 110],
    ]
  );
});

test('Global library estimates use the master evaluation and count each aptitude group once', () => {
  const cases = [
    [200352, 1, 217, '402', 217], // Corner Recovery ○
    [201032, 1, 217, '202/401', 239], // Mile Straightaways ○
    [201432, 1, 85, '103/302/405', 94], // Studious
    [201671, 2, 508, '302/401/502', 508], // Trending in the Charts!
    [202191, 2, 508, '102/204/302/402', 615], // Heart All Set
    [900201, 1, 180, '403', 180], // Inherited Angling and Scheming
  ];
  for (const [id, rarity, grade_value, tag_id, rating] of cases) {
    assert.equal(estimateLibraryRating({ id, rarity, grade_value, tag_id }, 'global'), rating);
  }
});

test('JP inherited versions and evolutions use their own base and tags', () => {
  const cases = [
    [901491, 1, 180, '102/103/401/403', 198], // Bloom Fiercely
    [920771, 1, 180, '102/204/403', 218],
    [91101351, 6, 240, '103/104/401/403', 264],
    [92111091, 6, 240, '202/203/403/501', 264],
    [113101211, 6, 633, '202/303/403/501', 696],
  ];
  for (const [id, rarity, grade_value, tag_id, rating] of cases) {
    assert.equal(estimateLibraryRating({ id, rarity, grade_value, tag_id }, 'jp'), rating);
  }
});

test('missing rating metadata and level-dependent native uniques have no fixed S/A estimate', () => {
  const skill = { id: 200352, rarity: 1, grade_value: 217, tag_id: '402' };
  for (const invalid of [
    null,
    { ...skill, grade_value: null, need_skill_point: 170 },
    { ...skill, tag_id: undefined },
    { ...skill, tag_id: '101/' },
    { id: 100201, rarity: 5, grade_value: 340, tag_id: '403' },
  ]) {
    assert.equal(estimateLibraryRating(invalid, 'global'), null);
  }
  assert.equal(estimateLibraryRating(skill, 'unknown'), null);
  assert.equal(estimateLibraryRating({ ...skill, tag_id: '0', grade_value: 0 }, 'global'), 0);
  assert.equal(estimateLibraryRating({ ...skill, grade_value: -174 }, 'global'), -174);
});

test('cached catalogs can use the API for career offers and still supply base ratings offline', async (t) => {
  const { master } = require('../../public/js/skill-data.js');
  const old = { id: 201432, name: 'Studious', grade_value: 85, need_skill_point: 120 };
  const prior = { ...old, rarity: 1, tag_id: '103/302/405', group_rate: 1 };
  const full = { ...prior, evolution_types: ['late'] };
  const startingSkills = { 100001: [{ skill_id: full.id, need_rank: 0 }] };
  const requests = [];
  t.mock.method(global, 'fetch', async (url) => {
    requests.push(url);
    const server = url.includes('global') ? 'global' : 'jp';
    const api = url.startsWith('/api/');
    if (api && server === 'jp') throw Error('offline');
    const snapshot = { server, skills: [server === 'global' ? (api ? full : prior) : old] };
    if (server === 'global') snapshot.career_card_skills = startingSkills;
    if (api) {
      snapshot.evolution_condition_text = {};
      snapshot.evolution_scenarios = {};
      snapshot.other_evolutions = [];
    }
    return { ok: true, json: async () => snapshot };
  });
  const updated = await master('global');
  assert.deepEqual(updated.skills, [full]);
  assert.deepEqual(updated.career_card_skills, startingSkills);
  assert.deepEqual((await master('jp')).skills, [old]);
  assert.equal(requests.length, 4);
});
