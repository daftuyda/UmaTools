// Read a single runner's current career state without changing calculator selections.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CareerTurnImport = factory();
})(typeof window === 'undefined' ? globalThis : window, function () {
  'use strict';

  const aptitudeFields = {
    turf: 'proper_ground_turf',
    dirt: 'proper_ground_dirt',
    sprint: 'proper_distance_short',
    mile: 'proper_distance_mile',
    medium: 'proper_distance_middle',
    long: 'proper_distance_long',
    front: 'proper_running_style_nige',
    pace: 'proper_running_style_senko',
    late: 'proper_running_style_sashi',
    end: 'proper_running_style_oikomi',
  };
  const grades = ['G', 'F', 'E', 'D', 'C', 'B', 'A', 'S'];

  function integerInRange(value, field, min, max) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error(`The career turn needs a ${field} value between ${min} and ${max}.`);
    }
    return value;
  }

  function readCareer(payload, catalogSkills) {
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload.replace(/^\uFEFF/, ''));
      } catch {
        throw new Error('The selected file does not contain valid JSON.');
      }
    }
    const data = payload?.data ?? payload;
    // Independent Training end/result responses nest the finished runner under end_info.
    const runner =
      data?.single_mode_load_common?.chara_info ?? data?.end_info?.chara_info ?? data?.chara_info;
    if (!runner || !Array.isArray(runner.skill_array)) {
      throw new Error('Select a career turn containing chara_info and its learned skill_array.');
    }
    if (!Array.isArray(catalogSkills) || !catalogSkills.length) {
      throw new Error(
        'Game skill data must be available for the selected server before importing.'
      );
    }
    return { runner, byId: new Map(catalogSkills.map((skill) => [skill.id, skill])) };
  }

  function ratingState({ runner, byId }) {
    const stats = {
      speed: integerInRange(runner.speed, 'Speed', 0, 2500),
      stamina: integerInRange(runner.stamina, 'Stamina', 0, 2500),
      power: integerInRange(runner.power, 'Power', 0, 2500),
      guts: integerInRange(runner.guts, 'Guts', 0, 2500),
      wisdom: integerInRange(runner.wiz, 'Wit', 0, 2500),
    };
    // rarity is the runner's current star count. talent_level is awakening.
    const star = integerInRange(runner.rarity, 'star', 1, 5);
    const aptitudes = {};
    for (const [key, field] of Object.entries(aptitudeFields)) {
      aptitudes[key] = grades[integerInRange(runner[field], key + ' aptitude', 1, 8) - 1];
    }

    const seen = new Set();
    const skillIds = [];
    let nativeSkillId = null;
    let uniqueLevel = null;
    for (const learned of runner.skill_array) {
      const id = learned?.skill_id;
      if (
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        !Number.isSafeInteger(learned.level) ||
        learned.level < 1
      ) {
        throw new Error('Each learned skill must have a positive numeric skill ID and level.');
      }
      if (seen.has(id))
        throw new Error(`Skill ID ${id} appears more than once in the career turn.`);
      seen.add(id);
      const skill = byId.get(id);
      if (!skill || !Number.isInteger(skill.rarity) || skill.rarity < 1 || skill.rarity > 6) {
        throw new Error(
          `The selected server's game catalog cannot identify learned skill ID ${id}.`
        );
      }
      if ([3, 4, 5].includes(skill.rarity)) {
        if (!Number.isInteger(skill.unique_skill_id_1)) {
          throw new Error(
            `The selected server's game catalog cannot identify the form of skill ID ${id}.`
          );
        }
        if (skill.unique_skill_id_1 === 0) {
          if (nativeSkillId !== null)
            throw new Error('The career turn lists multiple native unique skills.');
          nativeSkillId = id;
          uniqueLevel = integerInRange(learned.level, 'native unique skill level', 1, 6);
          continue;
        }
      }
      skillIds.push(id);
    }
    if (nativeSkillId === null)
      throw new Error('The career turn has no identifiable native unique skill.');
    const turn = Number.isSafeInteger(runner.turn) && runner.turn >= 0 ? runner.turn : null;
    return { stats, star, uniqueLevel, nativeSkillId, aptitudes, skillIds, turn };
  }

  function parse(payload, catalogSkills) {
    return ratingState(readCareer(payload, catalogSkills));
  }

  function idList(value, field) {
    if (!Array.isArray(value) || value.some((id) => !Number.isSafeInteger(id) || id <= 0))
      throw new Error(`The career turn needs a valid ${field} list.`);
    return new Set(value);
  }

  function evolutionProgress(records) {
    const progress = new Map();
    if (records === undefined || records === null) return progress;
    if (!Array.isArray(records))
      throw new Error('The career turn needs a valid evolution progress list.');
    for (const record of records) {
      const id = record?.condition_id;
      if (
        !Number.isSafeInteger(id) ||
        id < 1 ||
        progress.has(id) ||
        !Number.isSafeInteger(record.current_count) ||
        record.current_count < 0 ||
        !Number.isSafeInteger(record.total_count) ||
        record.total_count < 0
      )
        throw new Error('The career turn contains invalid evolution condition progress.');
      progress.set(id, {
        completed: record.total_count > 0 && record.current_count >= record.total_count,
        count: record.total_count > 0 ? record.current_count : 0,
      });
    }
    return progress;
  }

  function skillFamiliesByType(skills) {
    const families = new Map();
    for (const skill of skills) {
      for (const type of skill.evolution_types || []) {
        if (!families.has(type)) families.set(type, new Set());
        families.get(type).add(skill.group_id);
      }
    }
    return families;
  }

  // Each group needs one alternative. Only skill predicates can change at the shop.
  // Return null for a blocked evolution, [] for one already unlocked, or the
  // additional counts that a particular purchase plan must meet.
  function remainingRequirements(evolution, progress, owned, available) {
    const requirements = [];
    groups: for (const group of evolution.condition_groups) {
      if (group.some((id) => progress.get(id)?.completed)) continue;
      const alternatives = [];
      for (const id of group) {
        const rule = evolution.skill_conditions?.[id];
        if (!rule) continue;
        const { type, count } = rule;
        // The turn's progress includes learned skills. Don't add them a second time.
        const held = owned.get(type);
        const remaining = count - Math.max(progress.get(id)?.count || 0, held?.size || 0);
        if (remaining <= 0) continue groups;
        const possible = [...(available.get(type) || [])].filter((key) => !held?.has(key));
        if (possible.length >= remaining) alternatives.push({ type, count: remaining });
      }
      if (!alternatives.length) return null;
      requirements.push(alternatives);
    }
    return requirements;
  }

  function parseOptimizer(payload, catalogSkills, careerCardSkills) {
    const career = readCareer(payload, catalogSkills);
    const state = ratingState(career);
    const { runner, byId } = career;
    const budget = runner.skill_point;
    if (!Number.isSafeInteger(budget) || budget < 0)
      throw new Error('The career turn needs a nonnegative skill point balance.');
    // text_data category 142, index 7 is Fast Learner in both regional masters.
    const fastLearner = idList(runner.chara_effect_id_array, 'active condition ID').has(7);
    const disabled = idList(runner.disable_skill_id_array, 'disabled skill ID');
    if (!Array.isArray(runner.skill_tips_array))
      throw new Error('The career turn needs its skill_tips_array to import hint offers.');

    const groups = new Map();
    for (const skill of catalogSkills) {
      if (![1, 2].includes(skill.rarity)) continue;
      if (
        !Number.isSafeInteger(skill.group_id) ||
        skill.group_id < 1 ||
        !Number.isSafeInteger(skill.group_rate) ||
        !Number.isSafeInteger(skill.grade_value) ||
        !Number.isSafeInteger(skill.unique_skill_id_1) ||
        !(skill.need_skill_point === null || Number.isSafeInteger(skill.need_skill_point))
      )
        throw new Error("The selected server's game catalog is missing purchase group data.");
      if (!groups.has(skill.group_id)) groups.set(skill.group_id, []);
      groups.get(skill.group_id).push(skill);
    }

    const heldRanks = new Map();
    for (const id of state.skillIds) {
      const skill = byId.get(id);
      if (![1, 2].includes(skill.rarity)) continue;
      const prior = heldRanks.get(skill.group_id) ?? -Infinity;
      heldRanks.set(skill.group_id, Math.max(prior, skill.group_rate));
    }

    const levels = new Map();
    const offered = new Set();
    for (const tip of runner.skill_tips_array) {
      const group = tip?.group_id;
      const rarity = tip?.rarity;
      if (!Number.isSafeInteger(group) || group < 1 || ![1, 2].includes(rarity))
        throw new Error('Each career hint needs a positive group ID and a purchasable rarity.');
      const level = integerInRange(tip.level, 'hint level', 0, 5);
      const key = `${group}/${rarity}`;
      if (levels.has(key)) throw new Error(`Hint group ${key} appears more than once.`);
      const matches = groups.get(group)?.filter((skill) => skill.rarity === rarity);
      if (!matches?.length)
        throw new Error(`The selected server's game catalog cannot identify hint group ${key}.`);
      levels.set(key, level);
      for (const skill of matches) offered.add(skill);
    }

    // The turn lists earned hints separately from the card's starting and awakening skills.
    // Both sources may unlock the same purchase. Only an actual tip grants a discount.
    const evolutionOptions = [];
    const progress = evolutionProgress(runner.skill_upgrade_info_array);
    const learned = new Set(state.skillIds);
    if (careerCardSkills !== undefined || runner.card_id !== undefined) {
      const cardId = integerInRange(runner.card_id, 'card ID', 1, Number.MAX_SAFE_INTEGER);
      const talent = integerInRange(runner.talent_level, 'awakening level', 1, 7);
      const innate = careerCardSkills?.[cardId];
      if (!Array.isArray(innate))
        throw new Error(
          `The selected server's game catalog cannot identify the skills for card ${cardId}.`
        );
      for (const entry of innate) {
        const skill = byId.get(entry?.skill_id);
        if (
          !skill ||
          ![1, 2].includes(skill.rarity) ||
          !Number.isSafeInteger(entry.need_rank) ||
          entry.need_rank < 0
        )
          throw new Error(
            `The selected server's game catalog has invalid skill data for card ${cardId}.`
          );
        if (entry.need_rank > talent) continue;
        const evolutions = entry.evolutions ?? [];
        if (evolutions.some((evolution) => learned.has(evolution.skill_id))) {
          // Evolution replaces its parent. The gold and its lower tiers cannot be bought again.
          heldRanks.set(
            skill.group_id,
            Math.max(heldRanks.get(skill.group_id) ?? 0, skill.group_rate)
          );
          continue;
        }
        offered.add(skill);
        for (const evolution of evolutions) {
          const groups = evolution.condition_groups;
          if (
            byId.get(evolution.skill_id)?.rarity !== 6 ||
            !Array.isArray(groups) ||
            !groups.length
          )
            throw new Error(
              `The selected server's game catalog has invalid evolutions for card ${cardId}.`
            );
          if (!disabled.has(evolution.skill_id))
            evolutionOptions.push({ parentId: skill.id, evolution });
        }
      }
    }

    function isPurchase(skill) {
      return (
        skill.group_rate > 0 &&
        skill.grade_value > 0 &&
        Number.isInteger(skill.need_skill_point) &&
        skill.need_skill_point > 0
      );
    }
    const candidates = new Set();
    for (const skill of offered) {
      const held = heldRanks.get(skill.group_id) ?? 0;
      // Removing a negative skill is a separate purchase, with its own cost.
      if (!isPurchase(skill) || disabled.has(skill.id) || held < 0 || skill.group_rate <= held)
        continue;
      const chain = [];
      // Inherited uniques and event-only Runaway are standalone, even at group rate two.
      if (!(skill.unique_skill_id_1 > 0 || skill.id === 202051)) {
        for (let rank = held + 1; rank < skill.group_rate; rank++) {
          const prior = groups.get(skill.group_id).filter((s) => s.group_rate === rank);
          if (prior.length !== 1 || !isPurchase(prior[0]))
            throw new Error(
              `The game catalog cannot resolve the prerequisites for skill ID ${skill.id}.`
            );
          chain.push(prior[0]);
        }
      }
      if (chain.some((s) => disabled.has(s.id))) continue;
      for (const lower of chain) candidates.add(lower);
      candidates.add(skill);
    }
    const hints = Array.from(candidates, (skill) => ({
      id: skill.id,
      level: levels.get(`${skill.group_id}/${skill.rarity}`) ?? 0,
    }));
    const eligibleEvolutions = [];
    const conditionalEvolutions = [];
    const owned = skillFamiliesByType(
      [state.nativeSkillId, ...state.skillIds].map((id) => byId.get(id))
    );
    const available = skillFamiliesByType(candidates);
    for (const { parentId, evolution } of evolutionOptions) {
      if (!learned.has(parentId) && !candidates.has(byId.get(parentId))) continue;
      const requirements = remainingRequirements(evolution, progress, owned, available);
      if (!requirements) continue;
      const option = { parentId, skillId: evolution.skill_id };
      if (requirements.length) conditionalEvolutions.push({ ...option, requirements });
      else eligibleEvolutions.push(option);
    }
    return {
      ...state,
      budget,
      fastLearner,
      hints,
      eligibleEvolutions,
      conditionalEvolutions,
      hintGroupCount: levels.size,
    };
  }

  return { parse, parseOptimizer };
});
