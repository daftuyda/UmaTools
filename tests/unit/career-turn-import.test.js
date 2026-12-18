const assert = require('node:assert/strict');
const test = require('node:test');
const { parse, parseOptimizer } = require('../../public/js/career-turn-import');

// Synthetic records deliberately share names and have unrelated IDs.
const catalog = [
  { id: 41, name: 'Same Name', rarity: 5, unique_skill_id_1: 0 },
  { id: 12, name: 'Same Name', rarity: 1, unique_skill_id_1: 41 },
  { id: 19, rarity: 6, unique_skill_id_1: 41 },
  { id: 30, rarity: 2, unique_skill_id_1: 0 },
];
function runner() {
  return {
    speed: 1050,
    stamina: 450,
    power: 730,
    guts: 620,
    wiz: 1070,
    rarity: 3,
    talent_level: 4,
    turn: 9,
    proper_ground_turf: 2,
    proper_ground_dirt: 7,
    proper_distance_short: 4,
    proper_distance_mile: 3,
    proper_distance_middle: 5,
    proper_distance_long: 6,
    proper_running_style_nige: 8,
    proper_running_style_senko: 2,
    proper_running_style_sashi: 1,
    proper_running_style_oikomi: 4,
    skill_array: [
      { skill_id: 12, level: 1 },
      { skill_id: 41, level: 2 },
      { skill_id: 19, level: 1 },
      { skill_id: 30, level: 1 },
    ],
    skill_tips_array: [{ group_id: 9876, rarity: 1, level: 5 }],
  };
}

test('career import reads the snapshot and keeps all non-native learned forms by ID', () => {
  const chara_info = runner();
  const expected = {
    stats: { speed: 1050, stamina: 450, power: 730, guts: 620, wisdom: 1070 },
    star: 3,
    uniqueLevel: 2,
    nativeSkillId: 41,
    turn: 9,
    aptitudes: {
      turf: 'F',
      dirt: 'A',
      sprint: 'D',
      mile: 'E',
      medium: 'C',
      long: 'B',
      front: 'S',
      pace: 'F',
      late: 'G',
      end: 'D',
    },
    skillIds: [12, 19, 30],
  };
  const packet = { single_mode_load_common: { chara_info } };
  assert.deepEqual(parse(packet, catalog), expected);
  assert.deepEqual(parse({ data: packet }, catalog), expected);
  assert.deepEqual(parse('\uFEFF' + JSON.stringify({ chara_info }), catalog), expected);
  // Independent Training end/result responses, as umadump exports them.
  const idle = { progress_info: {}, progress_log_info: {}, end_info: { chara_info } };
  assert.deepEqual(parse(idle, catalog), expected);
  assert.deepEqual(parse({ data: idle }, catalog), expected);
});

test('incomplete, out-of-range and unrecognized exports fail before yielding an import', () => {
  const read = (changes, skills = catalog) =>
    parse({ chara_info: { ...runner(), ...changes } }, skills);
  for (const changes of [
    { speed: 2501 },
    { wiz: null },
    { rarity: undefined },
    { proper_ground_dirt: 0 },
    { proper_distance_short: undefined },
    { skill_array: null },
  ])
    assert.throws(() => read(changes));
  assert.throws(
    () => read({ skill_array: [{ skill_id: 12, level: 1 }] }),
    /no identifiable native/
  );
  assert.throws(
    () => read({ skill_array: [{ skill_id: 41, level: 7 }] }),
    /native unique skill level/
  );
  assert.throws(
    () => read({ skill_array: [...runner().skill_array, { skill_id: 99, level: 1 }] }),
    /99/
  );
  assert.throws(
    () => read({ skill_array: [...runner().skill_array, { skill_id: 12, level: 1 }] }),
    /more than once/
  );
  assert.throws(() => read({}, []), /Game skill data/);
  assert.throws(
    () =>
      read(
        {},
        catalog.map(({ id }) => ({ id }))
      ),
    /cannot identify/
  );
  assert.throws(() => parse('bad json', catalog), /valid JSON/);
});

test('multiple native unique skills are ambiguous, and a native alone is a valid learned list', () => {
  const chara_info = runner();
  chara_info.skill_array = [{ skill_id: 41, level: 1 }];
  assert.deepEqual(parse({ chara_info }, catalog).skillIds, []);
  const extra = { id: 80, rarity: 4, unique_skill_id_1: 0 };
  chara_info.skill_array.push({ skill_id: extra.id, level: 1 });
  assert.throws(() => parse({ chara_info }, [...catalog, extra]), /multiple native/);
});

test('one- and two-star runners keep the native skill level when a turn number is absent', () => {
  const chara_info = runner();
  delete chara_info.turn;
  const skills = [{ id: 90, rarity: 3, unique_skill_id_1: 0 }];
  for (const stars of [1, 2]) {
    chara_info.rarity = stars;
    chara_info.skill_array = [{ skill_id: 90, level: 1 }];
    const result = parse({ chara_info }, skills);
    assert.equal(result.star, stars);
    assert.equal(result.uniqueLevel, 1);
    assert.equal(result.turn, null);
  }
});

function step(id, group_id, group_rate, rarity, extra = {}) {
  return {
    id,
    group_id,
    group_rate,
    rarity,
    unique_skill_id_1: 0,
    need_skill_point: 100,
    grade_value: 200,
    ...extra,
  };
}
const shop = [
  catalog[0],
  step(801, 15, 3, 2),
  step(802, 15, 2, 1),
  step(803, 15, 1, 1),
  step(804, 15, -1, 1, { grade_value: -100 }),
  step(65, 26, 2, 1, { unique_skill_id_1: 60 }),
  step(66, 27, 1, 1, { need_skill_point: null, grade_value: 0 }),
  step(202051, 20205, 2, 2),
];
function tip(group_id, rarity, level) {
  return { group_id, rarity, level };
}
function shoppingTurn(changes) {
  return {
    ...runner(),
    skill_point: 723,
    chara_effect_id_array: [7],
    disable_skill_id_array: [],
    skill_array: [{ skill_id: 41, level: 2 }],
    skill_tips_array: [tip(15, 2, 3)],
    ...changes,
  };
}
function offers(changes, skills = shop) {
  return parseOptimizer(
    { data: { single_mode_load_common: { chara_info: shoppingTurn(changes) } } },
    skills
  );
}

test('optimizer reads the budget and conditions, and prices prerequisites at their own hint levels', () => {
  const goldOnly = offers();
  assert.equal(goldOnly.budget, 723);
  assert.equal(goldOnly.fastLearner, true);
  assert.equal(goldOnly.hintGroupCount, 1);
  assert.deepEqual(goldOnly.hints, [
    { id: 803, level: 0 },
    { id: 802, level: 0 },
    { id: 801, level: 3 },
  ]);
  assert.deepEqual(goldOnly.skillIds, []);
  const anyTips = offers({
    skill_tips_array: [
      tip(15, 2, 2),
      tip(15, 1, 5),
      tip(26, 1, 0),
      tip(27, 1, 3),
      tip(20205, 2, 1),
    ],
  });
  assert.deepEqual(anyTips.hints, [
    { id: 803, level: 5 },
    { id: 802, level: 5 },
    { id: 801, level: 2 },
    { id: 65, level: 0 },
    { id: 202051, level: 1 },
  ]);
  assert.equal(anyTips.hintGroupCount, 5);
  const noTips = offers({ skill_point: 0, chara_effect_id_array: [17], skill_tips_array: [] });
  assert.equal(noTips.budget, 0);
  assert.equal(noTips.fastLearner, false);
  assert.deepEqual(noTips.hints, []);
});

test('only ranks above learned skills are offered, and disabled prerequisites prevent upgrades', () => {
  const base = shoppingTurn().skill_array;
  const bought = (id) => [...base, { skill_id: id, level: 1 }];
  assert.deepEqual(offers({ skill_array: bought(803) }).hints, [
    { id: 802, level: 0 },
    { id: 801, level: 3 },
  ]);
  assert.deepEqual(offers({ skill_array: bought(802) }).hints, [{ id: 801, level: 3 }]);
  assert.deepEqual(offers({ skill_array: bought(801) }).hints, []);
  assert.deepEqual(offers({ skill_array: bought(804) }).hints, []);
  assert.deepEqual(offers({ disable_skill_id_array: [803] }).hints, []);
  assert.deepEqual(offers({ skill_tips_array: [tip(15, 1, 4)] }).hints, [
    { id: 803, level: 4 },
    { id: 802, level: 4 },
  ]);
});

test('optimizer rejects partial balances, broken groups and malformed hint records atomically', () => {
  for (const changes of [
    { skill_point: undefined },
    { skill_point: -1 },
    { skill_point: 1.25 },
    { chara_effect_id_array: undefined },
    { chara_effect_id_array: ['7'] },
    { disable_skill_id_array: undefined },
    { disable_skill_id_array: [0] },
    { skill_tips_array: undefined },
    { skill_tips_array: [null] },
    { skill_tips_array: [tip(999, 1, 3)] },
    { skill_tips_array: [tip(26, 2, 2)] },
    { skill_tips_array: [tip(15, 2, 6)] },
    { skill_tips_array: [tip(15, 2, -1)] },
    { skill_tips_array: [tip(15, 2, 1), tip(15, 2, 2)] },
  ])
    assert.throws(() => offers(changes));
  assert.throws(
    () =>
      offers(
        {},
        shop.filter(({ id }) => id !== 802)
      ),
    /prerequisites/
  );
  assert.throws(() => offers({}, [...shop, step(777, 15, 2, 1)]), /prerequisites/);
  assert.throws(
    () =>
      offers(
        {},
        shop.map((s) => ({ ...s, group_id: null }))
      ),
    /purchase group/
  );
  // Calculator-only saves still have all their fields and can be loaded without a shop.
  assert.deepEqual(
    parse({ chara_info: shoppingTurn({ skill_tips_array: null }) }, shop).skillIds,
    []
  );
});

test('starting and awakening purchases use the selected card and rank, with earned discounts only', () => {
  const cards = {
    91: [
      { skill_id: 803, need_rank: 0 },
      { skill_id: 801, need_rank: 3 },
      { skill_id: 65, need_rank: 7 },
    ],
    92: [],
  };
  const read = (changes = {}, regionalCards = cards) =>
    parseOptimizer(
      {
        chara_info: shoppingTurn({
          card_id: 91,
          talent_level: 1,
          skill_tips_array: [],
          ...changes,
        }),
      },
      shop,
      regionalCards
    );
  assert.deepEqual(read().hints, [{ id: 803, level: 0 }]);
  assert.deepEqual(read({ talent_level: 3 }).hints, [
    { id: 803, level: 0 },
    { id: 802, level: 0 },
    { id: 801, level: 0 },
  ]);
  const bought = [...shoppingTurn().skill_array, { skill_id: 803, level: 1 }];
  const discounted = read({
    talent_level: 7,
    skill_tips_array: [tip(15, 2, 4)],
    skill_array: bought,
  });
  assert.deepEqual(discounted.skillIds, [803]);
  assert.deepEqual(discounted.hints, [
    { id: 802, level: 0 },
    { id: 801, level: 4 },
    { id: 65, level: 0 },
  ]);
  assert.equal(discounted.hintGroupCount, 1);
  assert.deepEqual(read({ talent_level: 3, disable_skill_id_array: [803] }).hints, []);
  assert.deepEqual(read({ card_id: 92 }).hints, []);
  assert.throws(() => read({ card_id: 90 }), /card 90/);
  assert.throws(() => read({ talent_level: undefined }), /awakening level/);
  assert.throws(() => read({}, { 91: [{ skill_id: 999999, need_rank: 0 }] }), /card 91/);
  assert.throws(() => read({}, null), /card 91/);
});

test('evolution requires a gold parent and every condition group, with alternatives within each', () => {
  const cards = {
    91: [
      {
        skill_id: 801,
        need_rank: 3,
        evolutions: [
          { skill_id: 901, condition_groups: [[101, 102], [103]] },
          { skill_id: 902, condition_groups: [[104]] },
        ],
      },
    ],
  };
  const first = { parentId: 801, skillId: 901 };
  const second = { parentId: 801, skillId: 902 };
  const skills = [...shop, { id: 901, rarity: 6 }, { id: 902, rarity: 6 }];
  const progress = (condition_id, current_count = 2, total_count = 2) => ({
    condition_id,
    current_count,
    total_count,
  });
  const read = (records, changes = {}) =>
    parseOptimizer(
      {
        chara_info: shoppingTurn({
          card_id: 91,
          talent_level: 3,
          skill_tips_array: [],
          skill_upgrade_info_array: records,
          ...changes,
        }),
      },
      skills,
      cards
    );
  assert.deepEqual(read([progress(102), progress(103)]).eligibleEvolutions, [first]);
  assert.deepEqual(read([progress(101), progress(103, 3), progress(104)]).eligibleEvolutions, [
    first,
    second,
  ]);
  assert.deepEqual(read([progress(102), progress(103, 1)]).eligibleEvolutions, []);
  assert.deepEqual(read([progress(101), progress(102)]).eligibleEvolutions, []);
  assert.deepEqual(read([progress(104, 0, 0)]).eligibleEvolutions, []);
  assert.deepEqual(read(undefined).eligibleEvolutions, []);
  assert.deepEqual(
    read([progress(104)], { talent_level: 2, skill_tips_array: [tip(15, 2, 0)] })
      .eligibleEvolutions,
    []
  );
  assert.deepEqual(read([progress(104)], { disable_skill_id_array: [803] }).eligibleEvolutions, []);
  assert.deepEqual(read([progress(104)], { disable_skill_id_array: [902] }).eligibleEvolutions, []);
  const bought = (id) => [...shoppingTurn().skill_array, { skill_id: id, level: 1 }];
  const owned = read([progress(104)], { skill_array: bought(801) });
  assert.deepEqual(owned.hints, []);
  assert.deepEqual(owned.eligibleEvolutions, [second]);
  const evolved = read([progress(104)], {
    skill_array: bought(901),
    skill_tips_array: [tip(15, 1, 1)],
  });
  assert.deepEqual(evolved.hints, []);
  assert.deepEqual(evolved.eligibleEvolutions, []);
  assert.throws(() => read([progress(101), progress(101)]), /progress/);
});

for (const server of ['global', 'jp']) {
  test(`${server}: Summer Maruzensky can plan Queen of the Stage from unbought mile skills`, () => {
    const master = require(`../../public/assets/master/${server}-core.json`);
    const read = (changes) =>
      parseOptimizer(
        {
          chara_info: shoppingTurn({
            card_id: 100402,
            talent_level: 5,
            skill_array: [{ skill_id: 110041, level: 3 }],
            skill_tips_array: [],
            skill_upgrade_info_array: [
              { condition_id: 10040204, current_count: 2, total_count: 2 },
              { condition_id: 10040205, current_count: 0, total_count: 2 },
            ],
            ...changes,
          }),
        },
        master.skills,
        master.career_card_skills
      );
    const turn = read();
    assert.deepEqual(turn.eligibleEvolutions, []);
    assert.deepEqual(turn.conditionalEvolutions, [
      { parentId: 200681, skillId: 100402211, requirements: [[{ type: 'mile', count: 2 }]] },
    ]);
    // No amount of spending can win the graded races or buy a disabled skill.
    assert.deepEqual(read({ skill_upgrade_info_array: [] }).conditionalEvolutions, []);
    for (const id of [200682, 200681, 201082, 100402211]) {
      assert.deepEqual(read({ disable_skill_id_array: [id] }).conditionalEvolutions, []);
    }
    const held = [
      { skill_id: 110041, level: 3 },
      { skill_id: 200682, level: 1 },
    ];
    const partial = read({
      skill_array: held,
      skill_upgrade_info_array: [
        { condition_id: 10040204, current_count: 2, total_count: 2 },
        { condition_id: 10040205, current_count: 1, total_count: 2 },
      ],
    });
    assert.deepEqual(partial.conditionalEvolutions[0].requirements, [[{ type: 'mile', count: 1 }]]);
    assert.deepEqual(
      read({ skill_array: held, disable_skill_id_array: [201082] }).conditionalEvolutions,
      []
    );
  });

  test(`${server}: a Runaway hint can satisfy an alternative to four Front Runner skills`, () => {
    const master = require(`../../public/assets/master/${server}-core.json`);
    const read = (hints, learned = []) =>
      parseOptimizer(
        {
          chara_info: shoppingTurn({
            card_id: 100201,
            talent_level: 5,
            skill_array: [{ skill_id: 100021, level: 3 }, ...learned],
            skill_tips_array: hints,
          }),
        },
        master.skills,
        master.career_card_skills
      );
    const evolution = { parentId: 200551, skillId: 100201211 };
    assert.deepEqual(read([]).conditionalEvolutions, []);
    assert.deepEqual(read([tip(20205, 2, 0)]).conditionalEvolutions, [
      { ...evolution, requirements: [[{ type: 'runaway', count: 1 }]] },
    ]);
    assert.deepEqual(read([], [{ skill_id: 202051, level: 1 }]).eligibleEvolutions, [evolution]);
  });
}
