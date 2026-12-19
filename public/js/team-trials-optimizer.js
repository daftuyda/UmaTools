// Team Trials optimizer core (browser + Node)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./evolution-planner'));
  } else {
    root.TeamTrialsOptimizer = factory(root.EvolutionPlanner);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (evolutionPlanner) {
  'use strict';

  var DEFAULT_WEIGHTS = {
    consistentGoldMinConsistency: 0.58,
    consistentGoldConsistencyBonus: 0,
    consistentGoldExpectedBonus: 0,
    greenSkillConsistencyPenalty: 0,
    greenSkillExpectedPenalty: 0,
    volatileRaceConditionConsistencyPenalty: 0.18,
    volatileRaceConditionExpectedPenalty: 0.18,
    tierCorePenaltyReduction: 0.5,
    minGreenCourseCoverage: 0.4,
  };
  var DISTANCE_VALUE_TO_KEY = { 1: 'sprint', 2: 'mile', 3: 'medium', 4: 'long' };
  var GROUND_VALUE_TO_KEY = { 1: 'turf', 2: 'dirt' };
  var STYLE_VALUE_TO_KEY = { 1: 'front', 2: 'pace', 3: 'late', 4: 'end' };
  var TYPE_DISTANCE_TAG_TO_KEY = { sho: 'sprint', mil: 'mile', med: 'medium', lng: 'long' };
  var TYPE_GROUND_TAG_TO_KEY = { tur: 'turf', dir: 'dirt' };
  var TYPE_STYLE_TAG_TO_KEY = { run: 'front', ldr: 'pace', btw: 'late', cha: 'end' };
  var GRADE_RANK = { S: 7, A: 6, B: 5, C: 4, D: 3, E: 2, F: 1, G: 0 };

  // Course frequencies from the supplied Team Trials track sheet. Slopes were
  // checked against Umalator; the other percentages are the sheet's observed
  // Team Trials pool. These are aggregate probabilities, not a race simulator.
  var TEAM_TRIAL_COURSE_PROFILES = {
    sprint: {
      downhill: 0.59,
      uphill: 0.71,
      rightHanded: 0.65,
      leftHanded: 5 / 17,
      nonStandard: 0.47,
      distances: { 1000: 2, 1200: 9, 1400: 6 },
    },
    mile: {
      downhill: 0.76,
      uphill: 0.82,
      rightHanded: 0.71,
      nonStandard: 0.59,
      distances: { 1500: 1, 1600: 7, 1800: 9 },
    },
    medium: {
      downhill: 0.76,
      uphill: 0.76,
      rightHanded: 0.57,
      nonStandard: 0.29,
      distances: { 2000: 11, 2200: 5, 2300: 1, 2400: 4 },
    },
    long: {
      downhill: 0.75,
      uphill: 0.92,
      rightHanded: 0.83,
      nonStandard: 0.83,
      distances: { 2500: 2, 2600: 5, 3000: 2, 3200: 1, 3400: 1, 3600: 1 },
    },
    dirt: {
      downhill: 0.45,
      uphill: 0.64,
      rightHanded: 0.5,
      nonStandard: 0.75,
      distances: { 1600: 4, 1700: 4, 1800: 8 },
    },
  };
  var TEAM_TRIAL_FIXED_CONDITION_RATES = {
    season: { 1: 0.4, 2: 0.2, 3: 0.2, 4: 0.2 },
    weather: { 1: 0.59, 2: 0.3, 3: 0.1, 4: 0.01 },
    ground_condition: { 1: 0.77, 2: 0.12, 3: 0.06, 4: 0.05 },
  };

  function num(v, f) {
    var n = Number(v);
    return Number.isFinite(n) ? n : f;
  }
  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }
  function lower(v) {
    return (v == null ? '' : String(v)).trim().toLowerCase();
  }
  function nName(v) {
    return lower(v)
      .replace(/[\u25ce\u25cb\u00d7]/g, '')
      .replace(/[\[\]\(\)!'".,:;+*/\\-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function uniqStr(list) {
    var out = [];
    var seen = new Set();
    (Array.isArray(list) ? list : []).forEach(function (v) {
      if (v == null) return;
      var s = String(v);
      if (!seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    });
    return out;
  }
  function csvParse(text) {
    var s = String(text || ''),
      rows = [],
      row = [],
      field = '',
      q = false;
    for (var i = 0; i < s.length; i += 1) {
      var c = s[i];
      if (q) {
        if (c === '"') {
          if (s[i + 1] === '"') {
            field += '"';
            i += 1;
          } else q = false;
        } else field += c;
      } else if (c === '"') q = true;
      else if (c === ',') {
        row.push(field);
        field = '';
      } else if (c === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (c !== '\r') field += c;
    }
    if (field.length || row.length) {
      row.push(field);
      rows.push(row);
    }
    return rows;
  }

  function normalizeSkill(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var en = raw.loc && raw.loc.en && typeof raw.loc.en === 'object' ? raw.loc.en : null;
    var gene = raw.gene_version && typeof raw.gene_version === 'object' ? raw.gene_version : null;
    var groups =
      en && Array.isArray(en.condition_groups) && en.condition_groups.length
        ? en.condition_groups
        : Array.isArray(raw.condition_groups)
          ? raw.condition_groups
          : gene && Array.isArray(gene.condition_groups)
            ? gene.condition_groups
            : [];
    var typeTags =
      en && Array.isArray(en.type) && en.type.length
        ? en.type
        : Array.isArray(raw.type)
          ? raw.type
          : [];
    var name = (en && en.name_en) || raw.name_en || raw.enname || (gene && gene.name_en) || '';
    var desc = (en && en.desc_en) || raw.desc_en || raw.endesc || (gene && gene.desc_en) || '';
    var parents = uniqStr(
      [].concat((gene && gene.parent_skills) || []).concat(raw.parent_skills || [])
    );
    var id = raw.id != null ? String(raw.id) : '';
    return {
      id: id,
      name: String(name || ''),
      normalizedName: nName(name),
      desc: String(desc || ''),
      rarity: num(raw.rarity, 0),
      typeTags: (Array.isArray(typeTags) ? typeTags : []).map(String),
      conditionGroups: Array.isArray(groups) ? groups : [],
      parentSkillIds: parents,
      versionSkillIds: uniqStr([id].concat(raw.versions || []).concat(parents)),
      cost: Number.isFinite(raw.cost)
        ? raw.cost
        : gene && Number.isFinite(gene.cost)
          ? gene.cost
          : null,
      raw: raw,
    };
  }

  function buildEnglishSkillIndex(rawSkills) {
    var byId = new Map(),
      byName = new Map();
    (Array.isArray(rawSkills) ? rawSkills : []).forEach(function (raw) {
      var s = normalizeSkill(raw);
      if (!s) return;
      if (s.id && !byId.has(s.id)) byId.set(s.id, s);
      if (s.normalizedName && !byName.has(s.normalizedName)) byName.set(s.normalizedName, s);
      [
        raw && raw.name_en,
        raw && raw.enname,
        raw && raw.gene_version && raw.gene_version.name_en,
      ].forEach(function (alias) {
        var k = nName(alias);
        if (k && !byName.has(k)) byName.set(k, s);
      });
    });
    return { byId: byId, byName: byName };
  }

  function condText(g) {
    if (!g || typeof g !== 'object') return '';
    var c = typeof g.condition === 'string' ? g.condition : '';
    var p = typeof g.precondition === 'string' ? g.precondition : '';
    return [c, p].filter(Boolean).join(' & ');
  }
  function conditionBranches(group) {
    // The condition and precondition must both hold. Each can contain alternatives.
    var or = /@|\|{1,2}/;
    var conditions = String(group?.condition || '').split(or);
    var preconditions = String(group?.precondition || '').split(or);
    return conditions.flatMap(function (condition) {
      return preconditions.map(function (precondition) {
        var branch = condition + '&' + precondition;
        // A branch that requires Runaway (202051) to have activated requires Front Runner.
        if (/\bis_used_skill_id\s*==\s*202051\b/i.test(branch)) return branch + '&running_style==1';
        return branch;
      });
    });
  }
  function cmpCount(t) {
    var m = String(t || '').match(/==|>=|<=|>|</g);
    return m ? m.length : 0;
  }
  function rangeCov(t, key, maxVal) {
    var s = String(t || '');
    if (!s) return null;
    var min = 1,
      max = maxVal,
      ok = false;
    var eq = s.match(new RegExp(key + '\\s*==\\s*(-?\\d+)', 'i'));
    if (eq) {
      var e = parseInt(eq[1], 10);
      if (!Number.isFinite(e)) return null;
      min = e;
      max = e;
      ok = true;
    }
    var ge = s.match(new RegExp(key + '\\s*>=\\s*(-?\\d+)', 'i'));
    if (ge) {
      min = Math.max(min, parseInt(ge[1], 10));
      ok = true;
    }
    var gt = s.match(new RegExp(key + '\\s*>\\s*(-?\\d+)', 'i'));
    if (gt) {
      min = Math.max(min, parseInt(gt[1], 10) + 1);
      ok = true;
    }
    var le = s.match(new RegExp(key + '\\s*<=\\s*(-?\\d+)', 'i'));
    if (le) {
      max = Math.min(max, parseInt(le[1], 10));
      ok = true;
    }
    var lt = s.match(new RegExp(key + '\\s*<\\s*(-?\\d+)', 'i'));
    if (lt) {
      max = Math.min(max, parseInt(lt[1], 10) - 1);
      ok = true;
    }
    if (!ok) return null;
    if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return 0;
    return clamp((max - min + 1) / maxVal, 0, 1);
  }
  function timingScore(t) {
    t = lower(t);
    if (!t) return 0.62;
    if (/always\s*==\s*1/.test(t)) return 0.98;
    if (/is_lastspurt|is_finalcorner|is_last_straight/.test(t))
      return /_random/.test(t) ? 0.76 : 0.88;
    if (
      /phase_random|phase_[a-z_]*random|corner_random|straight_random|distance_rate_after_random/.test(
        t
      )
    )
      return 0.62;
    if (/phase\s*==\s*[1234]/.test(t)) return 0.76;
    if (/distance_rate/.test(t)) {
      var cov = rangeCov(t, 'distance_rate', 100);
      return cov != null && cov <= 0.2 ? 0.82 : 0.72;
    }
    if (/corner/.test(t)) return 0.75;
    return 0.68;
  }
  function breadthScore(t) {
    t = lower(t);
    if (!t) return 0.65;
    var p = [];
    [
      rangeCov(t, 'order', 18),
      rangeCov(t, 'order_rate', 100),
      rangeCov(t, 'distance_rate', 100),
    ].forEach(function (v) {
      if (v != null) p.push(v);
    });
    var near = t.match(/near_count\s*>=\s*(\d+)/);
    if (near) p.push(clamp((10 - parseInt(near[1], 10) + 1) / 10, 0.1, 1));
    var b = p.length
      ? p.reduce(function (s, v) {
          return s + v;
        }, 0) / p.length
      : /always\s*==\s*1/.test(t)
        ? 0.96
        : 0.72;
    if (/order\s*==\s*1/.test(t)) b = Math.min(b, 0.18);
    if (/order\s*<=\s*5/.test(t)) b = Math.max(b, 0.52);
    var c = cmpCount(t);
    if (c >= 4) b -= Math.min(0.2, (c - 3) * 0.05);
    return clamp(b, 0.05, 1);
  }
  function scenarioScore(t) {
    t = lower(t);
    if (!t) return 0.7;
    var s = 0.95;
    if (/blocked_side_continuetime|blocked_front_continuetime|blocked_front/.test(t)) s -= 0.22;
    if (/is_overtake/.test(t)) s -= 0.18;
    if (/change_order_onetime|change_order_up_end_after|change_order_up_middle/.test(t)) s -= 0.14;
    if (/is_move_lane/.test(t)) s -= 0.1;
    if (/is_surrounded|temptation_count|is_temptation/.test(t)) s -= 0.2;
    if (/popularity|post_number/.test(t)) s -= 0.12;
    if (/is_activate_other_skill_detail|is_activate_any_skill|activate_count_/.test(t)) s -= 0.09;
    if (/order\s*==\s*1/.test(t)) s -= 0.16;
    if (/near_count\s*>=\s*[34]/.test(t)) s -= 0.09;
    if (/always\s*==\s*1/.test(t)) s += 0.04;
    return clamp(s, 0.05, 1);
  }
  function hasVolatileRaceCondition(t) {
    t = lower(t);
    return /(track_id|ground_condition|weather|season|rotation)\s*(==|!=|>=|<=|>|<)/.test(t);
  }
  function fixedSetupDeterministic(t) {
    t = lower(t);
    var det = /(distance_type|ground_type|running_style)\s*(==|!=|>=|<=|>|<)/.test(t);
    var hasVolatileRaceReq = hasVolatileRaceCondition(t);
    var situational =
      /_random|blocked_|is_overtake|change_order|temptation|popularity|post_number/.test(t);
    return det && !hasVolatileRaceReq && !situational;
  }
  function scoreSkillConsistency(skill, raceConfig, tier) {
    var gs = Array.isArray(skill && skill.conditionGroups) ? skill.conditionGroups : [];
    var gScores = [],
      reasons = [],
      tAvg = 0,
      bAvg = 0,
      sAvg = 0,
      volatileRaceDependent = false;
    if (!gs.length) {
      gScores.push(0.58);
      reasons.push(window.t('teamTrials.noTriggerGroups'));
    }
    gs.forEach(function (g) {
      var t = condText(g);
      if (!t) return;
      var ts = timingScore(t),
        bs = breadthScore(t),
        ss = scenarioScore(t);
      var strict = 0;
      if (/order\s*==\s*1/.test(t)) strict += 2;
      if (/blocked_|is_overtake|change_order_onetime/.test(t)) strict += 2;
      if (/phase_random|corner_random|straight_random/.test(t)) strict += 1;
      if (cmpCount(t) >= 5) strict += 1;
      var pen = Math.min(0.24, strict * 0.04);
      var gs0 = clamp(ts * 0.45 + bs * 0.3 + ss * 0.25 - pen, 0.05, 0.99);
      gScores.push(gs0);
      tAvg += ts;
      bAvg += bs;
      sAvg += ss;
      if (fixedSetupDeterministic(t)) {
        gScores.push(Math.max(0.72, gs0));
        reasons.push(window.t('teamTrials.fixedSetup'));
      }
      if (hasVolatileRaceCondition(t)) {
        volatileRaceDependent = true;
        reasons.push(window.t('teamTrials.raceConditionVaries'));
      }
      if (/always\s*==\s*1/.test(t)) reasons.push(window.t('teamTrials.alwaysOn'));
      if (/is_finalcorner|is_lastspurt|is_last_straight/.test(t))
        reasons.push(window.t('teamTrials.lateRace'));
      if (/phase_random|corner_random|straight_random/.test(t))
        reasons.push(window.t('teamTrials.randomTiming'));
      if (/order\s*==\s*1/.test(t)) reasons.push(window.t('teamTrials.strictPlacement'));
      if (/blocked_|is_overtake|change_order_onetime/.test(t))
        reasons.push(window.t('teamTrials.situationalTrigger'));
    });
    var miss = 1;
    gScores.forEach(function (v) {
      miss *= 1 - Math.min(0.97, v * 0.9);
    });
    var c = gScores.length ? 1 - miss : 0.58;
    if (gs.length > 1) {
      c += Math.min(0.08, (gs.length - 1) * 0.03);
      reasons.push(window.t('teamTrials.multipleGroups'));
    }
    c = clamp(c, 0.05, 0.99);
    var tierBonus = 0.5,
      tierTags = [],
      tierNote = '';
    if (tier) {
      tierBonus = clamp(num(tier.tierBonus, 0.5), 0, 1);
      tierTags = Array.isArray(tier.tags) ? tier.tags.slice() : [];
      tierNote = tier.note || '';
      c += num(tier.consistencyAdjustment, 0);
      if (tierTags.indexOf('inconsistent') !== -1) {
        c = Math.min(c, 0.45);
        reasons.push(window.t('teamTrials.inconsistent'));
      } else if (tierTags.indexOf('team_trials') !== -1 || tierTags.indexOf('core') !== -1) {
        c = Math.max(c, 0.65);
        reasons.push(window.t('teamTrials.core'));
      }
    }
    // Strategy compatibility bonus: +0.06 if skill matches configured running style
    if (raceConfig && raceConfig.style) {
      var cfgStyle = String(raceConfig.style);
      var allCond = gs
        .map(function (g) {
          return condText(g);
        })
        .join(' ');
      var posMatch = new RegExp('running_style\\s*==\\s*' + cfgStyle).test(allCond);
      var negExclude = new RegExp('running_style\\s*!=\\s*' + cfgStyle).test(allCond);
      var posOther = /running_style\s*==\s*\d/.test(allCond) && !posMatch;
      var hasStyleCond = /running_style\s*(==|!=)/.test(allCond);
      if (hasStyleCond && posMatch && !negExclude) {
        c += 0.06;
        reasons.push(window.t('teamTrials.strategyMatch'));
      } else if (hasStyleCond && !posOther && !negExclude) {
        c += 0.06;
        reasons.push(window.t('teamTrials.strategyMatch'));
      }
    }
    c = clamp(c, 0.05, 0.99);
    return {
      score: Number(c.toFixed(4)),
      breakdown: {
        timing: Number((tAvg / Math.max(1, gScores.length)).toFixed(4)),
        breadth: Number((bAvg / Math.max(1, gScores.length)).toFixed(4)),
        scenario: Number((sAvg / Math.max(1, gScores.length)).toFixed(4)),
      },
      reasons: Array.from(new Set(reasons)).slice(0, 5),
      tierBonus: Number(tierBonus.toFixed(4)),
      tierTags: tierTags,
      tierNote: tierNote,
      hasVolatileRaceCondition: volatileRaceDependent,
      isRisky: c < 0.42,
    };
  }

  function lookup(table, key) {
    if (!table || key == null) return null;
    if (typeof table.get === 'function') return table.get(String(key)) || null;
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null;
  }
  function resolveSkillMeta(item, input) {
    if (item && item.skillMeta) return item.skillMeta;
    var id = item && item.skillId != null ? String(item.skillId) : '';
    if (id) {
      var hit = lookup(input && input.skillMetaById, id);
      if (hit) return hit;
    }
    return lookup(input && input.skillMetaByName, nName(item && item.name));
  }
  function resolveTier(item, skill, input) {
    var id = item && item.skillId != null ? String(item.skillId) : '';
    if (id) {
      var byId = lookup(input && input.tierById, id);
      if (byId) return byId;
    }
    var byNameA = lookup(input && input.tierByName, nName(item && item.name));
    if (byNameA) return byNameA;
    return lookup(input && input.tierByName, nName(skill && skill.name));
  }
  function perSp(rating, cost) {
    var r = Math.max(0, num(rating, 0)),
      c = Math.max(0, Math.floor(num(cost, 0)));
    return c <= 0 ? r : r / c;
  }
  function isGreen(cat) {
    cat = lower(cat);
    return cat === 'green' || cat.indexOf('green') !== -1;
  }
  function hasKeyComparator(text, key) {
    return new RegExp('(?:^|[^a-z0-9_])' + key + '\\s*(==|!=|>=|<=|>|<)', 'i').test(
      String(text || '')
    );
  }
  function parseComparators(segment, key) {
    var src = String(segment || '');
    var comps = [];
    var re = new RegExp('(?:^|[^a-z0-9_])' + key + '\\s*(==|!=|>=|<=|>|<)\\s*(-?\\d+)', 'ig');
    var m;
    while ((m = re.exec(src))) {
      comps.push({ op: m[1], value: parseInt(m[2], 10) });
    }
    return comps;
  }
  function valueMatchesComparators(value, comps) {
    for (var i = 0; i < comps.length; i += 1) {
      var c = comps[i];
      if (c.op === '==' && !(value === c.value)) return false;
      if (c.op === '!=' && !(value !== c.value)) return false;
      if (c.op === '>=' && !(value >= c.value)) return false;
      if (c.op === '<=' && !(value <= c.value)) return false;
      if (c.op === '>' && !(value > c.value)) return false;
      if (c.op === '<' && !(value < c.value)) return false;
    }
    return true;
  }
  function keyAllowsAnyAllowed(branch, key, valueMap, allowedSet) {
    if (!allowedSet || !allowedSet.size) return true;
    var comps = parseComparators(branch, key);
    if (!comps.length) return true;
    return Object.keys(valueMap).some(function (raw) {
      return allowedSet.has(valueMap[raw]) && valueMatchesComparators(Number(raw), comps);
    });
  }
  function selectFromAptitudes(raceConfig, keys) {
    var cfg = raceConfig || {};
    var ranked = keys.map(function (k) {
      var grade = String(cfg[k] || '').toUpperCase();
      return {
        key: k,
        rank: Object.prototype.hasOwnProperty.call(GRADE_RANK, grade) ? GRADE_RANK[grade] : -1,
      };
    });
    var strong = ranked.filter(function (r) {
      return r.rank >= 5;
    });
    if (strong.length)
      return new Set(
        strong.map(function (r) {
          return r.key;
        })
      );
    var maxRank = ranked.reduce(function (m, r) {
      return Math.max(m, r.rank);
    }, -1);
    if (maxRank < 0) return new Set();
    return new Set(
      ranked
        .filter(function (r) {
          return r.rank === maxRank;
        })
        .map(function (r) {
          return r.key;
        })
    );
  }
  function extractTargets(autoTargets, allowedValues) {
    var values = new Set(allowedValues);
    var out = new Set();
    (Array.isArray(autoTargets) ? autoTargets : []).forEach(function (t) {
      var key = lower(t);
      if (values.has(key)) out.add(key);
    });
    return out;
  }
  function mergeTargetAndAptitude(targetSet, aptitudeSet) {
    var t = targetSet && targetSet.size ? targetSet : null;
    var a = aptitudeSet && aptitudeSet.size ? aptitudeSet : null;
    if (t && a) {
      var inter = new Set();
      t.forEach(function (v) {
        if (a.has(v)) inter.add(v);
      });
      return inter.size ? inter : new Set(t);
    }
    if (t) return new Set(t);
    if (a) return new Set(a);
    return new Set();
  }
  function deriveAllowedContext(input) {
    var cfg = input && input.raceConfig ? input.raceConfig : {};
    var targets = Array.isArray(input && input.autoTargets) ? input.autoTargets : [];
    var targetTrack = extractTargets(targets, ['turf', 'dirt']);
    var targetDistance = extractTargets(targets, ['sprint', 'mile', 'medium', 'long']);
    var targetStyle = extractTargets(targets, ['front', 'pace', 'late', 'end']);
    var aptitudeTrack = selectFromAptitudes(cfg, ['turf', 'dirt']);
    var aptitudeDistance = selectFromAptitudes(cfg, ['sprint', 'mile', 'medium', 'long']);
    var aptitudeStyle = selectFromAptitudes(cfg, ['front', 'pace', 'late', 'end']);
    return {
      track: mergeTargetAndAptitude(targetTrack, aptitudeTrack),
      distance: mergeTargetAndAptitude(targetDistance, aptitudeDistance),
      style: mergeTargetAndAptitude(targetStyle, aptitudeStyle),
    };
  }

  function teamTrialCourseCategories(input, allowed) {
    var targets = new Set(
      (Array.isArray(input && input.autoTargets) ? input.autoTargets : []).map(lower)
    );
    if (targets.has('dirt') && !targets.has('turf')) return ['dirt'];
    var explicitDistances = ['sprint', 'mile', 'medium', 'long'].filter(function (key) {
      return targets.has(key);
    });
    if (explicitDistances.length)
      return explicitDistances.concat(targets.has('dirt') ? ['dirt'] : []);
    if (targets.has('dirt') && targets.has('turf'))
      return ['sprint', 'mile', 'medium', 'long', 'dirt'];

    var track = allowed && allowed.track;
    if (track && track.size === 1 && track.has('dirt')) return ['dirt'];
    var distance = allowed && allowed.distance;
    var inferred = ['sprint', 'mile', 'medium', 'long'].filter(function (key) {
      return distance && distance.has(key);
    });
    return inferred.length ? inferred : ['sprint', 'mile', 'medium', 'long'];
  }

  function averageCourseRate(categories, key) {
    var values = (Array.isArray(categories) ? categories : [])
      .map(function (category) {
        var profile = TEAM_TRIAL_COURSE_PROFILES[category];
        return profile ? num(profile[key], NaN) : NaN;
      })
      .filter(Number.isFinite);
    if (!values.length) return 1;
    return clamp(
      values.reduce(function (sum, value) {
        return sum + value;
      }, 0) / values.length,
      0,
      1
    );
  }

  function comparatorProbability(segment, key, rates) {
    var comps = parseComparators(segment, key);
    if (!comps.length) return null;
    var total = 0;
    Object.keys(rates || {}).forEach(function (raw) {
      var value = parseInt(raw, 10);
      if (valueMatchesComparators(value, comps)) total += num(rates[raw], 0);
    });
    return clamp(total, 0, 1);
  }

  function distanceProbability(segment, categories) {
    var comps = parseComparators(segment, 'course_distance');
    if (!comps.length) return null;
    var hit = 0,
      total = 0;
    (Array.isArray(categories) ? categories : []).forEach(function (category) {
      var distances = TEAM_TRIAL_COURSE_PROFILES[category]?.distances || {};
      Object.keys(distances).forEach(function (raw) {
        var count = Math.max(0, num(distances[raw], 0));
        total += count;
        if (valueMatchesComparators(parseInt(raw, 10), comps)) hit += count;
      });
    });
    return total > 0 ? clamp(hit / total, 0, 1) : 1;
  }

  function segmentCourseCoverage(segment, categories) {
    var text = lower(segment);
    var factors = [];
    var modeled = false;
    var unmodeled = /(?:track_id|course_id|race_track_id)\s*(?:==|!=|>=|<=|>|<)/.test(text);
    function add(value) {
      if (value == null) return;
      modeled = true;
      factors.push(clamp(value, 0, 1));
    }

    add(
      comparatorProbability(text, 'rotation', {
        1: averageCourseRate(categories, 'rightHanded'),
        2:
          categories.reduce(function (sum, category) {
            var profile = TEAM_TRIAL_COURSE_PROFILES[category];
            return (
              sum + (profile.leftHanded == null ? 1 - profile.rightHanded : profile.leftHanded)
            );
          }, 0) / categories.length,
      })
    );
    add(
      comparatorProbability(text, 'is_basis_distance', {
        0: averageCourseRate(categories, 'nonStandard'),
        1: 1 - averageCourseRate(categories, 'nonStandard'),
      })
    );
    Object.keys(TEAM_TRIAL_FIXED_CONDITION_RATES).forEach(function (key) {
      add(comparatorProbability(text, key, TEAM_TRIAL_FIXED_CONDITION_RATES[key]));
    });
    add(distanceProbability(text, categories));

    if (/down_slope_random\s*==\s*1/.test(text) || /(?:^|[^a-z_])slope\s*==\s*2/.test(text)) {
      add(averageCourseRate(categories, 'downhill'));
    } else if (
      /up_slope_random(?:_later_half)?\s*==\s*1/.test(text) ||
      /(?:^|[^a-z_])slope\s*==\s*1/.test(text)
    ) {
      add(averageCourseRate(categories, 'uphill'));
    }

    return {
      coverage: factors.length
        ? factors.reduce(function (product, value) {
            return product * value;
          }, 1)
        : 1,
      modeled: modeled,
      unmodeled: unmodeled,
    };
  }

  function estimateCourseCoverage(skill, input) {
    var allowed = deriveAllowedContext(input || {});
    var categories = teamTrialCourseCategories(input || {}, allowed);
    var groups = Array.isArray(skill && skill.conditionGroups) ? skill.conditionGroups : [];
    var alternatives = [];
    var modeled = false,
      unmodeled = false;
    groups.forEach(function (group) {
      var text = condText(group);
      if (!text) return;
      text.split('@').forEach(function (segment) {
        var result = segmentCourseCoverage(segment, categories);
        alternatives.push(result.coverage);
        modeled = modeled || result.modeled;
        unmodeled = unmodeled || result.unmodeled;
      });
    });
    return {
      rate: clamp(alternatives.length ? Math.max.apply(Math, alternatives) : 1, 0, 1),
      categories: categories,
      hasModeledCondition: modeled,
      hasUnmodeledCondition: unmodeled,
    };
  }

  function isFixedEligibilityOnly(skill) {
    var groups = Array.isArray(skill && skill.conditionGroups) ? skill.conditionGroups : [];
    if (!groups.length) return false;
    var keyPattern =
      '(?:always|distance_type|ground_type|running_style|rotation|is_basis_distance|season|weather|ground_condition|course_distance|down_slope_random|up_slope_random(?:_later_half)?|slope)';
    var comparatorPattern = new RegExp(keyPattern + '\\s*(?:==|!=|>=|<=|>|<)\\s*-?\\d+', 'g');
    return groups.every(function (group) {
      var text = lower(condText(group));
      if (!text) return false;
      var remaining = text.replace(comparatorPattern, '').replace(/[\s@&|()!0-9.-]/g, '');
      return !/[a-z_]/.test(remaining);
    });
  }

  function tagSet(tags) {
    var s = new Set();
    (Array.isArray(tags) ? tags : []).forEach(function (t) {
      s.add(lower(t));
    });
    return s;
  }
  function typeTagRestrictionPasses(skill, allowed) {
    var tags = tagSet(skill && skill.typeTags);
    var distTags = Object.keys(TYPE_DISTANCE_TAG_TO_KEY).filter(function (tag) {
      return tags.has(tag);
    });
    if (distTags.length && allowed.distance && allowed.distance.size) {
      var distOk = distTags.some(function (tag) {
        return allowed.distance.has(TYPE_DISTANCE_TAG_TO_KEY[tag]);
      });
      if (!distOk) return false;
    }
    var groundTags = Object.keys(TYPE_GROUND_TAG_TO_KEY).filter(function (tag) {
      return tags.has(tag);
    });
    if (groundTags.length && allowed.track && allowed.track.size) {
      var groundOk = groundTags.some(function (tag) {
        return allowed.track.has(TYPE_GROUND_TAG_TO_KEY[tag]);
      });
      if (!groundOk) return false;
    }
    var styleTags = Object.keys(TYPE_STYLE_TAG_TO_KEY).filter(function (tag) {
      return tags.has(tag);
    });
    if (styleTags.length && allowed.style && allowed.style.size) {
      var styleOk = styleTags.some(function (tag) {
        return allowed.style.has(TYPE_STYLE_TAG_TO_KEY[tag]);
      });
      if (!styleOk) return false;
    }
    return true;
  }

  var STRATEGY_POSITION_BANDS = {
    front: { order: [1, 4], order_rate: [0, 40] },
    pace: { order: [2, 7], order_rate: [15, 55] },
    late: { order: [5, 10], order_rate: [40, 85] },
    end: { order: [7, 12], order_rate: [55, 100] },
  };

  function bandMatchesComparators(band, comparators) {
    if (!Array.isArray(comparators) || !comparators.length) return true;
    for (var value = band[0]; value <= band[1]; value += 1) {
      if (valueMatchesComparators(value, comparators)) return true;
    }
    return false;
  }

  function positionalStyleRestrictionPasses(skill, allowed, branch) {
    var allowedStyles = allowed && allowed.style;
    if (!allowedStyles || !allowedStyles.size) return true;

    // These two general debuffs have no strategy tag in the source data, but
    // their activation positions make them front-half/rear-half skills.
    var skillName = nName(skill && skill.name);
    if (skillName === 'trick rear' || skillName === 'trick back') {
      return allowedStyles.has('late') || allowedStyles.has('end');
    }
    if (skillName === 'trick front') {
      return allowedStyles.has('front') || allowedStyles.has('pace');
    }

    var groups = Array.isArray(skill && skill.conditionGroups) ? skill.conditionGroups : [];
    var tags = tagSet(skill && skill.typeTags);
    var hasStyleTag = Object.keys(TYPE_STYLE_TAG_TO_KEY).some(function (tag) {
      return tags.has(tag);
    });
    var hasRunningStyleCondition = groups.some(function (group) {
      return hasKeyComparator(condText(group), 'running_style');
    });
    // Explicit strategy metadata is more reliable than an inferred position
    // band, so leave those skills to the exact tag/condition filters.
    if (hasStyleTag || hasRunningStyleCondition) return true;

    var orderRateComparators = parseComparators(branch, 'order_rate');
    var orderComparators = parseComparators(branch, 'order');
    if (!orderRateComparators.length && !orderComparators.length) return true;
    return Array.from(allowedStyles).some(function (style) {
      var bands = STRATEGY_POSITION_BANDS[style];
      if (!bands) return true;
      return (
        bandMatchesComparators(bands.order_rate, orderRateComparators) &&
        bandMatchesComparators(bands.order, orderComparators)
      );
    });
  }

  function skillIsApplicableToContext(skill, allowed, calibrated) {
    if (!skill || typeof skill !== 'object') return true;
    // Type tags are global skill restrictions and must be checked even when
    // the skill also has explicit activation-condition groups.
    if (!typeTagRestrictionPasses(skill, allowed)) return false;
    var groups = Array.isArray(skill.conditionGroups) ? skill.conditionGroups : [];
    var branches = groups.length ? groups.flatMap(conditionBranches) : [''];
    return branches.some(function (branch) {
      return (
        keyAllowsAnyAllowed(branch, 'distance_type', DISTANCE_VALUE_TO_KEY, allowed.distance) &&
        keyAllowsAnyAllowed(branch, 'ground_type', GROUND_VALUE_TO_KEY, allowed.track) &&
        keyAllowsAnyAllowed(branch, 'running_style', STYLE_VALUE_TO_KEY, allowed.style) &&
        (calibrated || positionalStyleRestrictionPasses(skill, allowed, branch))
      );
    });
  }

  function calibrationSignature(skill) {
    return JSON.stringify(
      (skill.conditionGroups || []).map(function (g) {
        return [g.precondition || '', g.condition || ''];
      })
    );
  }

  // Calibration rates already include course eligibility. Never multiply them
  // by the heuristic course coverage or apply tier bonuses a second time.
  function resolveCalibration(skill, input) {
    var data = input && input.activationCalibration;
    if (!skill || !data || data.schemaVersion !== 1 || data.method?.wisdomChecks !== false)
      return null;
    // These triggers depend on the actual owned deck, raw stats, or a uniform
    // draw of posts. The baseline sweep does not represent those inputs.
    const signature = calibrationSignature(skill);
    const evolution = skill.rarity === 6 && skill.raw?.pre_evo?.old;
    // A follow-up effect cannot be the first activation of an evolution.
    const hasPrimary =
      evolution &&
      skill.conditionGroups.some(
        (group) => !/is_activate_other_skill_detail/.test(condText(group))
      );
    if (
      /(activate_count_|is_activate_any_skill|is_exist_skill_id|post_number|base_(?:speed|stamina|power|guts|wiz))/.test(
        signature
      ) ||
      (!hasPrimary && /is_activate_other_skill_detail/.test(signature))
    )
      return null;
    var entry = lookup(data.skills, skill.id);
    let inheritedFrom;
    if (!entry && evolution) {
      const parent = lookup(input.skillMetaById, evolution);
      if (
        parent?.rarity !== 2 ||
        parent.raw?.activation !== skill.raw.activation ||
        calibrationSignature(parent) !== signature
      )
        return null;
      entry = lookup(data.skills, parent.id);
      inheritedFrom = parent.id;
    }
    if (
      !entry ||
      entry.signature !== signature ||
      (evolution && Number(entry.wisdomGated) !== skill.raw.activation) ||
      typeof entry.wisdomGated !== 'boolean'
    )
      return null;
    var allowed = deriveAllowedContext(input);
    var categories = teamTrialCourseCategories(input, allowed);
    var explicitStyle = STYLE_VALUE_TO_KEY[input.raceConfig?.style];
    var styles = explicitStyle
      ? [explicitStyle]
      : allowed.style.size
        ? Array.from(allowed.style)
        : ['front', 'pace', 'late', 'end'];
    var cells = [];
    for (var category of categories) {
      for (var style of styles) {
        var cell = entry.contexts?.[category]?.[style];
        if (!cell || !Number.isFinite(cell.rate) || cell.rate < 0 || cell.rate > 1) return null;
        if (
          cell.source !== 'course-enumeration' &&
          (cell.source !== 'globalsim' || !Number.isInteger(cell.samples) || cell.samples < 256)
        )
          return null;
        cells.push(cell);
      }
    }
    if (!cells.length) return null;
    return {
      rate:
        cells.reduce(function (sum, cell) {
          return sum + cell.rate;
        }, 0) / cells.length,
      samples: cells.reduce(function (sum, cell) {
        return sum + (cell.samples || 0);
      }, 0),
      source: cells.every(function (cell) {
        return cell.source === 'course-enumeration';
      })
        ? 'course-enumeration'
        : 'globalsim',
      interval95:
        cells.length === 1 && Array.isArray(cells[0].interval95) ? cells[0].interval95 : null,
      scenarioRange: cells.length === 1 ? cells[0].scenarioRange || null : null,
      wisdomGated: entry.wisdomGated,
      inheritedFrom,
      categories: categories,
      styles: styles,
    };
  }

  function applyTeamMetrics(items, input, weights) {
    var missMeta = 0;
    var out = items.map(function (it) {
      var skill = resolveSkillMeta(it, input);
      if (!skill) missMeta += 1;
      var tier = resolveTier(it, skill, input);
      var c = scoreSkillConsistency(
        skill || { conditionGroups: [], desc: '', name: it.name || '' },
        input && input.raceConfig,
        tier
      );
      var extraPen = 0;
      var scoreReasons = Array.isArray(c.reasons) ? c.reasons.slice() : [];
      var tierTags = Array.isArray(c.tierTags) ? c.tierTags : [];
      var course = estimateCourseCoverage(skill, input);
      var fixedEligibility = isFixedEligibilityOnly(skill);
      var hasUnmodeledCourseCondition = !!course.hasUnmodeledCondition;
      if (c.hasVolatileRaceCondition && hasUnmodeledCourseCondition) {
        extraPen += num(weights.volatileRaceConditionConsistencyPenalty, 0);
      }
      if (
        extraPen > 0 &&
        (tierTags.indexOf('team_trials') !== -1 || tierTags.indexOf('core') !== -1)
      ) {
        extraPen *= clamp(num(weights.tierCorePenaltyReduction, 0.5), 0, 1);
      }
      var conditionalRate = fixedEligibility ? 1 : clamp(c.score - extraPen, 0.05, 0.99);
      var trackConditionRate = clamp(conditionalRate * course.rate, 0, 1);
      var calibration = resolveCalibration(skill, input);
      if (calibration) {
        trackConditionRate = calibration.rate;
        conditionalRate = calibration.rate;
        hasUnmodeledCourseCondition = false;
        scoreReasons = [
          calibration.source === 'globalsim'
            ? 'GlobalSim: ' +
              Math.round(calibration.rate * 100) +
              '% trigger coverage across ' +
              calibration.samples +
              ' trials (before Wisdom).'
            : 'Observed course pool: ' +
              Math.round(calibration.rate * 100) +
              '% fixed-condition coverage.',
        ];
      }
      if (calibration?.interval95) {
        scoreReasons.push(
          '95% sampling interval before Wisdom: ' +
            Math.round(calibration.interval95[0] * 100) +
            '–' +
            Math.round(calibration.interval95[1] * 100) +
            '%.'
        );
      }
      var wisdomGated = calibration ? calibration.wisdomGated : !isGreen(it.category);
      var wisdomRate = wisdomProcModifier(input && input.wisdom);
      var activationRate = clamp(trackConditionRate * (wisdomGated ? wisdomRate : 1), 0, 1);
      if (!calibration && course.hasModeledCondition) {
        scoreReasons.unshift(
          window.t('teamTrials.courseCoverage', { rate: Math.round(course.rate * 100) })
        );
      }
      if (hasUnmodeledCourseCondition) {
        scoreReasons.push(window.t('teamTrials.courseCoverageUnmodeled'));
      }
      scoreReasons.push(
        wisdomGated
          ? window.t('teamTrials.wisdomApplied', { rate: Math.round(wisdomRate * 100) })
          : window.t('teamTrials.wisdomNotApplied')
      );
      var goldConsistencyThreshold = clamp(num(weights.consistentGoldMinConsistency, 0.58), 0, 1);
      var getsGoldPriority =
        isGold(it.category) &&
        !hasUnmodeledCourseCondition &&
        activationRate >= goldConsistencyThreshold;
      if (getsGoldPriority) {
        scoreReasons.unshift(window.t('teamTrials.consistentGoldPrioritized'));
      }
      if (calibration?.inheritedFrom) {
        scoreReasons.unshift(
          window.t('teamTrials.evoInherited', {
            name: lookup(input.skillMetaById, calibration.inheritedFrom).name,
          })
        );
      }
      // Expected SV uses activation probability and base activation value.
      // Cost is already handled by the SP budget constraint.
      var removing = isCareerRemoval(it);
      if (removing) {
        activationRate = 0;
        trackConditionRate = 0;
        conditionalRate = 0;
        scoreReasons = [];
      }
      var skillSV = removing ? 0 : isGold(it.category) ? 12 : 5;
      var expected = skillSV * activationRate;
      return Object.assign({}, it, {
        consistencyScore: activationRate,
        trackConditionRate: trackConditionRate,
        conditionalActivationRate: conditionalRate,
        courseConditionRate: calibration && isGreen(it.category) ? calibration.rate : course.rate,
        calibration: calibration,
        courseCategories: course.categories,
        hasModeledCourseCondition: !!calibration || !!course.hasModeledCondition,
        hasUnmodeledCourseCondition: hasUnmodeledCourseCondition,
        wisdomGated: wisdomGated,
        wisdomModifier: wisdomRate,
        activationRate: activationRate,
        consistencyReasons: Array.from(new Set(scoreReasons)),
        consistencyBreakdown: c.breakdown,
        tierBonus: c.tierBonus,
        tierNote: c.tierNote || '',
        tierTags: tierTags,
        skillSV: skillSV,
        svInt: skillSV,
        expectedValue: expected,
        expectedValueInt: Math.round(expected * 10000),
        consistencyInt: Math.round(activationRate * 1000),
        consistentGoldPriority: !!getsGoldPriority,
        consistentGoldInt: getsGoldPriority ? 1 : 0,
        isRisky: (!calibration && !!c.isRisky) || activationRate < 0.42,
        normalizedSkill: skill || null,
      });
    });
    return { items: out, missingMeta: missMeta };
  }

  function isGold(cat) {
    cat = lower(cat);
    return cat === 'evo' || cat === 'gold' || cat === 'golden' || cat.indexOf('gold') !== -1;
  }

  function buildGroups(items) {
    function isEvolution(item) {
      return (
        !!item.isEvo || !!item.parentEvoId || String(item.category || '').toLowerCase() === 'evo'
      );
    }
    var idToIdx = new Map(
      items.map(function (it, idx) {
        return [it.id, idx];
      })
    );
    var used = new Array(items.length).fill(false),
      groups = [];
    function findIdxBySkillId(skillId, preferredRowId) {
      if (skillId == null || skillId === '') return null;
      var sid = String(skillId);
      if (preferredRowId && idToIdx.has(preferredRowId)) {
        var pidx = idToIdx.get(preferredRowId);
        if (
          pidx != null &&
          !used[pidx] &&
          String((items[pidx] && items[pidx].skillId) || '') === sid
        )
          return pidx;
      }
      for (var k = 0; k < items.length; k += 1) {
        if (used[k]) continue;
        if (String((items[k] && items[k].skillId) || '') === sid) return k;
      }
      return null;
    }
    var processOrder = items
      .map(function (it, idx) {
        var hasParent = Array.isArray(it.parentSkillIds) && it.parentSkillIds.length;
        var hasLower = !!it.lowerSkillId;
        var hasCircleLink = !!it.circleRowId;
        var goldWithLinkedLower = !!(
          isGold(it.category) &&
          it.lowerRowId &&
          idToIdx.has(it.lowerRowId)
        );
        var priority = goldWithLinkedLower ? 0 : hasCircleLink ? 1 : hasParent || hasLower ? 2 : 3;
        return { idx: idx, priority: priority };
      })
      .sort(function (a, b) {
        if (a.priority !== b.priority) return a.priority - b.priority;
        return a.idx - b.idx;
      });
    for (var oi = 0; oi < processOrder.length; oi += 1) {
      var i = processOrder[oi].idx;
      if (used[i]) continue;
      var it = items[i],
        handled = false;
      if (isEvolution(it)) continue;
      if (isGold(it.category) && it.lowerRowId && idToIdx.has(it.lowerRowId)) {
        var linkedLowerIdx = idToIdx.get(it.lowerRowId);
        if (linkedLowerIdx != null && !used[linkedLowerIdx]) {
          var linkedLower = items[linkedLowerIdx];
          // Check if lower has a ◎ circle upgrade that must also be purchased
          var hasCircle = linkedLower.circleRowId && idToIdx.has(linkedLower.circleRowId);
          var circleIdx = hasCircle ? idToIdx.get(linkedLower.circleRowId) : -1;
          var circleItem = circleIdx >= 0 && !used[circleIdx] ? items[circleIdx] : null;

          var goldOptions = [
            {
              none: true,
              cost: 0,
              value: 0,
              consistency: 0,
              rating: 0,
              sv: 0,
              items: [],
            },
            // Lower ○ only
            {
              pick: linkedLowerIdx,
              cost: linkedLower.cost,
              value: linkedLower.expectedValueInt,
              consistency: linkedLower.consistencyInt,
              rating: linkedLower.ratingScore || 0,
              sv: linkedLower.svInt || 0,
              items: [linkedLowerIdx],
            },
          ];
          if (circleItem) {
            // Lower ○ + ◎ upgrade (no gold)
            goldOptions.push({
              combo: [linkedLowerIdx, circleIdx],
              cost: linkedLower.cost + circleItem.cost,
              value: circleItem.expectedValueInt,
              consistency: circleItem.consistencyInt,
              rating: circleItem.ratingScore || 0,
              sv: circleItem.svInt || 0,
              items: [linkedLowerIdx, circleIdx],
            });
            // Gold combo: it.cost already includes gold + ○ + ◎ (via getLowerDiscountedCost)
            goldOptions.push({
              combo: [linkedLowerIdx, circleIdx, i],
              cost: it.cost,
              value: it.expectedValueInt,
              consistency: it.consistencyInt,
              rating: it.ratingScore || 0,
              sv: it.svInt || 0,
              items: [linkedLowerIdx, circleIdx, i],
            });
          } else {
            // Gold combo without circle: ○ + gold
            goldOptions.push({
              combo: [linkedLowerIdx, i],
              cost: it.cost,
              value: it.expectedValueInt,
              consistency: it.consistencyInt,
              rating: it.ratingScore || 0,
              sv: it.svInt || 0,
              items: [linkedLowerIdx, i],
            });
          }
          groups.push(goldOptions);
          used[i] = used[linkedLowerIdx] = true;
          if (circleIdx >= 0) used[circleIdx] = true;
          continue;
        }
      }
      if (it.circleRowId && idToIdx.has(it.circleRowId)) {
        var circleIdx = idToIdx.get(it.circleRowId);
        if (circleIdx != null && !used[circleIdx]) {
          var up = items[circleIdx];
          groups.push([
            {
              none: true,
              cost: 0,
              value: 0,
              consistency: 0,
              rating: 0,
              sv: 0,
              items: [],
            },
            {
              pick: i,
              cost: it.cost,
              value: it.expectedValueInt,
              consistency: it.consistencyInt,
              rating: it.ratingScore || 0,
              sv: it.svInt || 0,
              items: [i],
            },
            {
              combo: [i, circleIdx],
              cost: it.cost + up.cost,
              value: up.expectedValueInt,
              consistency: up.consistencyInt,
              rating: up.ratingScore || 0,
              sv: up.svInt || 0,
              items: [i, circleIdx],
            },
          ]);
          used[i] = used[circleIdx] = true;
          continue;
        }
      }
      var parents = [];
      if (Array.isArray(it.parentSkillIds) && it.parentSkillIds.length)
        parents = parents.concat(it.parentSkillIds);
      if (it.lowerSkillId && !(isGold(it.category) && it.lowerRowId && idToIdx.has(it.lowerRowId)))
        parents.push(it.lowerSkillId);
      var pid = parents.find(function (x) {
        return findIdxBySkillId(x, '') != null;
      });
      if (pid != null) {
        var preferredParentId = isGold(it.category) ? it.lowerRowId : '';
        var j = findIdxBySkillId(pid, preferredParentId);
        if (j != null && j !== i && !used[j]) {
          var p = items[j];
          var comboCost =
            isGold(it.category) && it.lowerRowId && it.lowerRowId === p.id
              ? it.cost
              : p.cost + it.cost;
          groups.push([
            {
              none: true,
              cost: 0,
              value: 0,
              consistency: 0,
              rating: 0,
              sv: 0,
              items: [],
            },
            {
              pick: j,
              cost: p.cost,
              value: p.expectedValueInt,
              consistency: p.consistencyInt,
              rating: p.ratingScore || 0,
              sv: p.svInt || 0,
              items: [j],
            },
            {
              combo: [j, i],
              cost: comboCost,
              value: it.expectedValueInt,
              consistency: it.consistencyInt,
              rating: it.ratingScore || 0,
              sv: it.svInt || 0,
              items: [j, i],
            },
          ]);
          used[i] = used[j] = true;
          handled = true;
        }
      }
      if (handled) continue;
      groups.push([
        {
          none: true,
          cost: 0,
          value: 0,
          consistency: 0,
          rating: 0,
          sv: 0,
          items: [],
        },
        {
          pick: i,
          cost: it.cost,
          value: it.expectedValueInt,
          consistency: it.consistencyInt,
          rating: it.ratingScore || 0,
          sv: it.svInt || 0,
          items: [i],
        },
      ]);
      used[i] = true;
    }
    // Evolutions replace the terminal gold in its existing purchase group.
    // Keeping prerequisite indices satisfies required rows without scoring them.
    items.forEach(function (evo, evoIdx) {
      if (!isEvolution(evo)) return;
      var parentIdx = items.findIndex(function (parent) {
        if (isEvolution(parent) || !isGold(parent.category)) return false;
        if (evo.parentEvoId) return parent.id === evo.parentEvoId;
        if (
          String(parent.evoRowIds || '')
            .split(',')
            .includes(evo.id)
        )
          return true;
        if (
          (evo.parentSkillIds || []).some(function (id) {
            return String(id) === String(parent.skillId);
          })
        )
          return true;
        return (evo.evoParentNames || []).some(function (name) {
          return (
            String(name).trim().toLowerCase() ===
            String(parent.name || '')
              .trim()
              .toLowerCase()
          );
        });
      });
      if (parentIdx < 0) return; // Never offer an orphan as a free standalone skill.
      groups.forEach(function (options) {
        options.slice().forEach(function (option) {
          var terminal = option.combo ? option.combo[option.combo.length - 1] : option.pick;
          if (terminal !== parentIdx) return;
          var components = (option.combo || [parentIdx]).concat(evoIdx);
          options.push({
            combo: components,
            items: (option.items || [parentIdx]).concat(evoIdx),
            cost: option.cost,
            value: evo.expectedValueInt,
            consistency: evo.consistencyInt,
            rating: evo.ratingScore || 0,
            sv: evo.svInt || 0,
          });
        });
      });
    });
    return groups;
  }

  // The page supplies legal purchase paths. Team Trials values only the terminal skill in
  // each path. Keeping an owned lower tier is itself a scoring alternative that costs 0 SP.
  function scorePurchaseGroups(groups, items, owned) {
    return groups.map(function (group) {
      var retained;
      for (const option of group) {
        const index = option.combo?.at(-1) ?? option.pick;
        const previousId = items[index]?.careerOwnedId;
        if (previousId != null && owned.has(String(previousId))) {
          retained = owned.get(String(previousId));
          break;
        }
      }
      return group.map(function (option) {
        const index = option.combo?.at(-1) ?? option.pick;
        const terminal = option.none ? retained : items[index];
        const active = terminal && !isCareerRemoval(terminal) ? terminal : null;
        return {
          ...option,
          value: active?.expectedValueInt ?? 0,
          sv: active?.svInt ?? 0,
          consistency: active?.consistencyInt ?? 0,
          rating: option.ratingScore ?? 0,
        };
      });
    });
  }

  function isCareerRemoval(item) {
    return item.careerRemoval === true;
  }

  function explainEvolutions(groups, items, eligible, chosen, budget, warnings) {
    const purchases = chosen.filter((it) => !it.comboComponent);
    const selected = new Set(purchases.map((it) => it.id));
    const notes = new Map();
    for (const group of groups) {
      const picks = group.filter((option) => !option.none);
      const terminal = (option) => items[option.combo?.at(-1) ?? option.pick];
      const winner = picks.find((option) => selected.has(terminal(option).id));
      for (const option of picks) {
        const index = option.combo?.at(-1) ?? option.pick;
        const evo = items[index];
        if (evo.category !== 'evo' && !evo.isEvo) continue;
        if (!eligible.has(index)) {
          warnings.push(window.t('teamTrials.evoMismatch', { name: evo.name }));
          continue;
        }
        if (!option.value && !evo.required) continue;
        if (
          option.evolutionRequirements &&
          !evolutionPlanner.meets(option.evolutionRequirements, purchases)
        ) {
          warnings.push(window.t('teamTrials.evoNeedsSkills', { name: evo.name }));
          continue;
        }
        if (option.cost > budget || !winner || winner.cost !== option.cost) {
          warnings.push(window.t('teamTrials.evoBudget', { name: evo.name, cost: option.cost }));
          continue;
        }
        const picked = terminal(winner);
        const other =
          winner === option
            ? picks.find(
                (alt) =>
                  alt !== option &&
                  alt.cost === option.cost &&
                  option.items.includes(alt.combo?.at(-1) ?? alt.pick)
              )
            : option;
        if (!other) continue;
        const key = picked.required
          ? 'evoRequired'
          : winner.value > other.value
            ? 'evoActivation'
            : winner.value === other.value && winner.rating > other.rating
              ? 'evoRating'
              : 'evoCompare';
        if (!notes.has(picked.id)) notes.set(picked.id, []);
        notes.get(picked.id).push(
          window.t('teamTrials.' + key, {
            name: terminal(other).name,
            cost: option.cost,
            selected: Math.round(winner.value / 100),
            alternative: Math.round(other.value / 100),
          })
        );
      }
    }
    return notes;
  }

  function optimizeGroups(groups, items, budget) {
    if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError('Invalid budget');
    var required = new Set(
      items
        .map(function (it, i) {
          return it.required ? i : -1;
        })
        .filter(function (i) {
          return i >= 0;
        })
    );
    var represented = new Set(
      groups.flatMap(function (opts) {
        return opts.flatMap(function (o) {
          return o.items || [];
        });
      })
    );
    groups = groups.map(function (opts) {
      var needed = new Set(
        opts
          .flatMap(function (o) {
            return o.items || [];
          })
          .filter(function (i) {
            return required.has(i);
          })
      );
      return opts.filter(function (o) {
        return Array.from(needed).every(function (i) {
          return (o.items || []).includes(i);
        });
      });
    });
    if (
      Array.from(required).some(function (i) {
        return !represented.has(i);
      }) ||
      groups.some(function (opts) {
        return !opts.length;
      })
    )
      return { error: 'required_unreachable', chosen: [], used: 0, value: 0, sv: 0 };
    var maxSpend = groups.reduce(function (sum, opts) {
      return (
        sum +
        Math.max(
          0,
          ...opts.map(function (o) {
            return Math.max(0, Math.floor(num(o.cost, 0)));
          })
        )
      );
    }, 0);
    var B = Math.min(budget, maxSpend),
      G = groups.length,
      NEG = -1e15;
    if (
      !Number.isSafeInteger(B) ||
      (B + 1) * (G + 8) > 8_000_000 ||
      (B + 1) *
        groups.reduce(function (sum, opts) {
          return sum + opts.length;
        }, 0) >
        40_000_000
    ) {
      return { best: 0, chosen: [], used: 0, error: 'problem_too_large' };
    }
    // Simplified DP: no core mask tracking (skill effects don't matter for TT scoring)
    var vPrev = new Float64Array(B + 1);
    var cPrev = new Float64Array(B + 1);
    var sPrev = new Float64Array(B + 1);
    var rPrev = new Float64Array(B + 1);
    var vCur = new Float64Array(B + 1),
      cCur = new Float64Array(B + 1),
      sCur = new Float64Array(B + 1),
      rCur = new Float64Array(B + 1);
    var choiceK = Array.from({ length: G + 1 }, function () {
      var a = new Int32Array(B + 1);
      a.fill(-1);
      return a;
    });
    for (var g = 1; g <= G; g += 1) {
      var opts = groups[g - 1].map(function (o) {
        return {
          cost: Math.max(0, Math.floor(num(o.cost, 0))),
          value: Math.max(0, Math.floor(num(o.value, 0))),
          consistency: Math.max(0, Math.floor(num(o.consistency, 0))),
          sv: Math.max(0, Math.floor(num(o.sv, 0))),
          rating: Math.max(0, Math.floor(num(o.rating, 0))),
        };
      });
      vCur.fill(NEG);
      cCur.fill(NEG);
      sCur.fill(NEG);
      rCur.fill(NEG);
      for (var pb = 0; pb <= B; pb += 1) {
        if (vPrev[pb] <= NEG / 2) continue;
        for (var k = 0; k < opts.length; k += 1) {
          var o = opts[k],
            w = o.cost,
            nb = pb + w;
          if (nb > B) continue;
          var value = vPrev[pb] + o.value,
            sv = sPrev[pb] + o.sv,
            activations = cPrev[pb] + o.consistency,
            rating = rPrev[pb] + o.rating;
          // Lexicographic objective, without allocating objects in the hot loop.
          if (
            value > vCur[nb] ||
            (value === vCur[nb] &&
              (sv > sCur[nb] ||
                (sv === sCur[nb] &&
                  (activations > cCur[nb] ||
                    (activations === cCur[nb] &&
                      (rating > rCur[nb] ||
                        (rating === rCur[nb] && (choiceK[g][nb] < 0 || k < choiceK[g][nb]))))))))
          ) {
            vCur[nb] = value;
            cCur[nb] = activations;
            sCur[nb] = sv;
            rCur[nb] = rating;
            choiceK[g][nb] = k;
          }
        }
      }
      var vSwap = vPrev;
      vPrev = vCur;
      vCur = vSwap;
      var cSwap = cPrev;
      cPrev = cCur;
      cCur = cSwap;
      var sSwap = sPrev;
      sPrev = sCur;
      sCur = sSwap;
      var rSwap = rPrev;
      rPrev = rCur;
      rCur = rSwap;
    }
    // Find best state
    var best = null;
    for (var bb = 0; bb <= B; bb += 1) {
      if (vPrev[bb] <= NEG / 2) continue;
      var cand2 = { b: bb, v: vPrev[bb], c: cPrev[bb], s: sPrev[bb], r: rPrev[bb] };
      if (
        !best ||
        cand2.v > best.v ||
        (cand2.v === best.v && cand2.s > best.s) ||
        (cand2.v === best.v && cand2.s === best.s && cand2.c > best.c) ||
        (cand2.v === best.v && cand2.s === best.s && cand2.c === best.c && cand2.r > best.r) ||
        (cand2.v === best.v &&
          cand2.s === best.s &&
          cand2.c === best.c &&
          cand2.r === best.r &&
          cand2.b < best.b)
      ) {
        best = cand2;
      }
    }
    if (!best)
      return {
        error: 'required_unreachable',
        chosen: [],
        used: 0,
        value: 0,
        sv: 0,
      };
    var selected = [],
      cb = best.b;
    for (var gb = G; gb >= 1; gb -= 1) {
      var kk = choiceK[gb][cb];
      if (kk < 0) continue;
      var option = groups[gb - 1][kk];
      selected.push(option);
      cb = Math.max(0, cb - Math.max(0, Math.floor(num(option.cost, 0))));
    }
    if (
      selected.some((option) => option.evolutionRequirements?.length || option.evolutionScenario)
    ) {
      const plan = evolutionPlanner.resolve(groups, selected, B, true);
      if (plan.error) return { error: plan.error, chosen: [], used: 0, value: 0, sv: 0 };
      selected = plan.choices;
      if (plan.used != null) best = { b: plan.used, v: plan.value, s: plan.sv };
    }
    var chosen = [];
    for (const opt of selected) {
      if (opt && opt.combo) {
        var picks = opt.combo.slice(),
          baseIdx = picks[picks.length - 1],
          base = items[baseIdx];
        if (base) {
          chosen.push(
            Object.assign({}, base, {
              cost: opt.cost,
              combo: true,
              components: picks
                .map(function (ix) {
                  return items[ix] && items[ix].id;
                })
                .filter(Boolean),
            })
          );
          var parentName = base.name;
          for (var c = 0; c < picks.length - 1; c += 1) {
            var comp = items[picks[c]];
            if (comp)
              chosen.push(
                Object.assign({}, comp, {
                  cost: 0,
                  expectedValue: 0,
                  expectedValueInt: 0,
                  consistencyScore: 0,
                  consistencyInt: 0,
                  ratingScore: 0,
                  comboComponent: true,
                  comboParentName: parentName,
                })
              );
          }
        }
      } else if (opt && opt.pick != null) {
        var p = items[opt.pick];
        if (p) chosen.push(Object.assign({}, p, { cost: opt.cost }));
      }
    }
    chosen.reverse();
    return {
      error: null,
      chosen: chosen,
      used: best.b,
      value: best.v,
      sv: best.s,
    };
  }

  function collectLowerPrereqIdsInGoldCombos(chosen) {
    var byId = new Map(),
      bySkillId = new Map();
    (Array.isArray(chosen) ? chosen : []).forEach(function (it) {
      if (!it || !it.id) return;
      byId.set(it.id, it);
      if (it.skillId != null && it.skillId !== '') bySkillId.set(String(it.skillId), it);
    });
    var lowerInGold = new Set();
    (Array.isArray(chosen) ? chosen : []).forEach(function (g) {
      if (!g || !isGold(g.category)) return;
      if (g.lowerRowId && byId.has(g.lowerRowId)) lowerInGold.add(g.lowerRowId);
      if (g.lowerSkillId != null && g.lowerSkillId !== '') {
        var l = bySkillId.get(String(g.lowerSkillId));
        if (l) lowerInGold.add(l.id);
      }
    });
    (Array.isArray(chosen) ? chosen : []).forEach(function (it) {
      if (it && it.parentGoldId && byId.has(it.parentGoldId)) lowerInGold.add(it.id);
    });
    (Array.isArray(chosen) ? chosen : []).forEach(function (g) {
      if (!g || !isGold(g.category)) return;
      var parentIds = Array.isArray(g.parentSkillIds) ? g.parentSkillIds : [];
      parentIds.forEach(function (pid) {
        var lower = bySkillId.get(String(pid));
        if (lower) lowerInGold.add(lower.id);
      });
    });
    return lowerInGold;
  }

  function detectPhaseDiversity(chosen) {
    var early = false,
      mid = false,
      late = false;
    var lowerInGold = collectLowerPrereqIdsInGoldCombos(chosen);
    (Array.isArray(chosen) ? chosen : []).forEach(function (it) {
      if (!it || it.comboComponent || lowerInGold.has(it.id)) return;
      var skill = it.normalizedSkill;
      var gs = Array.isArray(skill && skill.conditionGroups) ? skill.conditionGroups : [];
      gs.forEach(function (g) {
        var t = condText(g);
        if (!t) return;
        if (
          /distance_rate\s*(<|<=|==)\s*(3[0-4]|[12]?\d)(\D|$)/.test(t) ||
          /phase\s*==\s*0/.test(t)
        )
          early = true;
        if (
          /distance_rate\s*(>=|>|==)\s*(3[5-9]|[45]\d|6[0-5])/.test(t) ||
          /phase\s*==\s*1/.test(t)
        )
          mid = true;
        if (/is_lastspurt|is_finalcorner|is_last_straight/.test(t)) late = true;
        if (
          /distance_rate\s*(>=|>|==)\s*(6[5-9]|[789]\d)/.test(t) ||
          /phase\s*(>=|==)\s*[23]/.test(t)
        )
          late = true;
      });
    });
    return { early: early, mid: mid, late: late, allCovered: early && mid && late };
  }

  function totals(chosen) {
    var lowerInGold = collectLowerPrereqIdsInGoldCombos(chosen);
    var rating = 0,
      cSum = 0,
      expected = 0,
      count = 0,
      consistentGoldCount = 0,
      totalSV = 0,
      totalCost = 0;
    (Array.isArray(chosen) ? chosen : []).forEach(function (it) {
      if (!it || it.comboComponent || lowerInGold.has(it.id)) return;
      rating += Math.max(0, Math.floor(num(it.ratingScore, 0)));
      cSum += clamp(num(it.consistencyScore, 0), 0, 1);
      expected += Math.max(0, num(it.expectedValue, 0));
      if (it.consistentGoldPriority) consistentGoldCount += 1;
      totalSV += num(it.skillSV, 5);
      totalCost += Math.max(0, Math.floor(num(it.cost, 0)));
      count += 1;
    });
    return {
      rating: rating,
      consistency: count ? cSum / count : 0,
      cSum: cSum,
      expected: expected,
      count: count,
      consistentGoldCount: consistentGoldCount,
      totalSV: totalSV,
      totalCost: totalCost,
      svPerSP: totalCost > 0 ? totalSV / totalCost : 0,
    };
  }

  function explain(chosen, total, warnings) {
    var lowerInGold = collectLowerPrereqIdsInGoldCombos(chosen);
    var strengths = [],
      risks = [],
      high = 0,
      risky = [];
    (Array.isArray(chosen) ? chosen : []).forEach(function (it) {
      if (!it || it.comboComponent || lowerInGold.has(it.id)) return;
      if (num(it.consistencyScore, 0) >= 0.65) high += 1;
      if (it.isRisky) risky.push(it.name);
    });
    if (high >= 3) strengths.push(window.t('teamTrials.multipleHighProc'));
    if (num(total && total.consistentGoldCount, 0) > 0)
      strengths.push(window.t('teamTrials.prioritizesConsistent'));
    strengths.push(
      window.t('teamTrials.averageConsistency', {
        score: Math.round(clamp(total.consistency, 0, 1) * 100),
      })
    );
    strengths.push(
      window.t('teamTrials.totalSVReport', {
        sv: total.totalSV || 0,
        cost: total.totalCost || 0,
      })
    );
    risky.forEach(function (n) {
      risks.push(window.t('teamTrials.riskyPick', { name: n }));
    });
    (Array.isArray(warnings) ? warnings : []).forEach(function (w) {
      if (typeof w === 'string') risks.push(w);
    });
    return { strengths: strengths, risks: risks.slice(0, 8) };
  }

  function optimizeTeamTrialsBuild(input, options) {
    var cfg = input || {},
      opts = options || {};
    var w = Object.assign({}, DEFAULT_WEIGHTS, opts.weights || {});
    var warnings = [];
    var budget = Math.max(0, Math.floor(num(cfg.budget, 0)));
    var src = Array.isArray(cfg.items) ? cfg.items.slice() : [];
    var owned = new Map();
    var allowedContext = deriveAllowedContext(cfg);
    if (Array.isArray(cfg.ownedItems)) {
      const ownedItems = cfg.ownedItems
        .filter((item) => lower(item.category) !== 'purple')
        .map((item) => ({
          ...item,
          id: 'owned-' + item.skillId,
          ratingScore: 0,
          cost: 0,
        }));
      for (const held of applyTeamMetrics(ownedItems, cfg, w).items) {
        if (skillIsApplicableToContext(held.normalizedSkill, allowedContext, !!held.calibration))
          owned.set(String(held.skillId), held);
      }
    }
    if (!src.length && !owned.size) {
      return {
        error: 'no_items',
        chosen: [],
        used: 0,
        best: 0,
        totalRatingScore: 0,
        consistencyScore: 0,
        perSkillBreakdown: [],
        warnings: [window.t('teamTrials.noCandidates')],
        explain: { strengths: [], risks: [] },
      };
    }
    var met = applyTeamMetrics(src, cfg, w),
      items = met.items;
    var filteredOutCount = 0;
    var lowCoverageGreenCount = 0;
    var requiredMismatch = [];
    var minGreenCourseCoverage = clamp(num(w.minGreenCourseCoverage, 0.4), 0, 1);
    // A skill excluded as a final pick can still be a paid prerequisite of an upgrade.
    const eligible = new Set();
    let calibratedCount = 0;
    items.forEach(function (it, index) {
      var applicable = skillIsApplicableToContext(
        it.normalizedSkill,
        allowedContext,
        !!it.calibration
      );
      var isLowCoverageGreen =
        isGreen(it.category) &&
        (it.hasUnmodeledCourseCondition ||
          (it.hasModeledCourseCondition &&
            num(it.courseConditionRate, 0) < minGreenCourseCoverage));
      if (!applicable) {
        filteredOutCount += 1;
        if (it.required) requiredMismatch.push(it.name);
      } else if (isLowCoverageGreen) {
        lowCoverageGreenCount += 1;
      } else {
        eligible.add(index);
        if (it.calibration) calibratedCount++;
        return;
      }
      it.required = false;
    });
    if (filteredOutCount > 0) {
      warnings.push(window.t('teamTrials.filteredSkills', { count: filteredOutCount }));
    }
    if (requiredMismatch.length) {
      var uniqueRequiredMismatch = Array.from(new Set(requiredMismatch));
      warnings.push(
        window.t('teamTrials.ignoredRequired', { names: uniqueRequiredMismatch.join(', ') })
      );
    }
    if (lowCoverageGreenCount > 0) {
      warnings.push(
        window.t('teamTrials.filteredLowCoverageGreens', {
          count: lowCoverageGreenCount,
          rate: Math.round(minGreenCourseCoverage * 100),
        })
      );
    }
    if (!eligible.size && !owned.size) {
      return {
        error: 'no_applicable_skills',
        chosen: [],
        used: 0,
        best: 0,
        totalRatingScore: 0,
        consistencyScore: 0,
        perSkillBreakdown: [],
        warnings: warnings.concat([window.t('teamTrials.noMatchTargets')]),
        explain: {
          strengths: [],
          risks: [window.t('teamTrials.noMatchTargets')],
        },
      };
    }
    if (met.missingMeta > 0) warnings.push(window.t('teamTrials.fallbackHeuristics'));
    if (calibratedCount)
      warnings.push(
        'Simulation/course evidence covers ' +
          calibratedCount +
          ' of ' +
          eligible.size +
          ' candidates. Other skills use heuristic estimates. Rates assume a balanced 12-runner field and a small background skill deck.'
      );
    else
      warnings.push(
        'No matching simulation calibration for these candidates; activation rates use heuristic estimates.'
      );
    var purchaseGroups =
      typeof opts.buildGroups === 'function'
        ? scorePurchaseGroups(opts.buildGroups(items), items, owned)
        : buildGroups(items);
    // Build paths before filtering so each option retains all unowned tiers and their cost.
    const zeroPicks = new Set();
    const eligibleGroups = purchaseGroups.map((group) =>
      group.filter((option) => {
        if (option.none) return true;
        const index = option.combo?.at(-1) ?? option.pick;
        if (!eligible.has(index)) return false;
        const item = items[index];
        if (option.value > 0 || item.required || isCareerRemoval(item)) return true;
        zeroPicks.add(item.name);
        return false;
      })
    );
    if (zeroPicks.size)
      warnings.push(window.t('teamTrials.zeroPicks', { names: [...zeroPicks].join(', ') }));
    var groupResult = optimizeGroups(eligibleGroups, items, budget);
    if (groupResult.error) {
      return {
        error: groupResult.error,
        chosen: [],
        used: 0,
        best: 0,
        totalRatingScore: 0,
        consistencyScore: 0,
        perSkillBreakdown: [],
        warnings: [window.t('teamTrials.noFeasibleSolution')],
        explain: {
          strengths: [],
          risks: [window.t('teamTrials.noFeasibleSolution')],
        },
      };
    }
    var chosen = [],
      seen = new Set();
    groupResult.chosen.forEach(function (it) {
      if (it && it.id && !seen.has(it.id)) {
        seen.add(it.id);
        chosen.push(it);
      }
    });
    const replaced = new Set(chosen.map((item) => String(item.careerOwnedId)));
    const evolutionNotes = explainEvolutions(
      purchaseGroups,
      items,
      eligible,
      chosen,
      budget,
      warnings
    );
    const activationBuild = chosen
      .filter((item) => !isCareerRemoval(item))
      .concat(Array.from(owned.values()).filter((item) => !replaced.has(String(item.skillId))));
    var t = totals(activationBuild);
    var ratingGain = chosen.some(isCareerRemoval) ? totals(chosen).rating : t.rating;
    if (cfg.ownedItems) {
      t.totalCost = groupResult.used;
      t.svPerSP = t.totalCost ? t.totalSV / t.totalCost : 0;
    }
    if (t.count === 0) warnings.push(window.t('teamTrials.noScoredSkills'));
    var phases = detectPhaseDiversity(activationBuild);
    var adjustedExpected = t.expected;
    var perSkill = chosen.map(function (it) {
      var rating = Math.max(0, Math.floor(num(it.ratingScore, 0)));
      var cost = Math.max(0, Math.floor(num(it.cost, 0)));
      it.scorePerSP = perSp(rating, cost);
      return {
        id: it.id,
        name: it.name,
        skillId: it.skillId != null ? String(it.skillId) : '',
        cost: cost,
        skillSV: num(it.skillSV, 5),
        ratingScore: rating,
        scorePerSP: Number(it.scorePerSP.toFixed(4)),
        consistencyScore: Number(clamp(num(it.consistencyScore, 0), 0, 1).toFixed(4)),
        trackConditionRate: Number(clamp(num(it.trackConditionRate, 0), 0, 1).toFixed(4)),
        courseConditionRate: Number(clamp(num(it.courseConditionRate, 1), 0, 1).toFixed(4)),
        calibration: it.calibration || null,
        wisdomGated: it.wisdomGated !== false,
        wisdomModifier: Number(clamp(num(it.wisdomModifier, 1), 0, 1).toFixed(4)),
        activationRate: Number(clamp(num(it.activationRate, 0), 0, 1).toFixed(4)),
        tierBonus: Number(clamp(num(it.tierBonus, 0), 0, 1).toFixed(4)),
        expectedValue: Number(Math.max(0, num(it.expectedValue, 0)).toFixed(6)),
        tierNote: it.tierNote || '',
        reasons: [...(evolutionNotes.get(it.id) || []), ...it.consistencyReasons.slice(0, 4)],
        isRisky: !!it.isRisky,
        consistentGoldPriority: !!it.consistentGoldPriority,
        comboComponent: !!it.comboComponent,
        comboParentName: it.comboParentName || '',
      };
    });
    return {
      error: null,
      chosen: chosen,
      activationBuild: activationBuild,
      used: groupResult.used,
      best: ratingGain,
      totalRatingScore: ratingGain,
      totalExpectedValue: owned.size ? t.expected : Math.max(0, groupResult.value / 10000),
      consistencyScore: clamp(t.consistency, 0, 1),
      consistencySum: t.cSum,
      consistentGoldCount: t.consistentGoldCount,
      totalSV: t.totalSV,
      expectedActivations: Number(t.cSum.toFixed(2)),
      svPerSP: Number(t.svPerSP.toFixed(4)),
      skillDensity: t.count,
      phaseDiversityBonus: phases.allCovered,
      adjustedExpectedValue: Number(adjustedExpected.toFixed(4)),
      perSkillBreakdown: perSkill,
      warnings: warnings,
      explain: explain(activationBuild, t, warnings),
    };
  }

  // Normal skills use max(1 - 90 / Wisdom, 20%); fixed-condition green skills
  // bypass the Wisdom roll.
  function wisdomProcModifier(wisdom) {
    var w = num(wisdom, 900);
    if (w <= 0) return 0.2;
    return clamp(1 - 90 / w, 0.2, 1);
  }

  // Predict the base skill activation score for Team Trials.
  // Expected points use course/trigger coverage and an optional Wisdom roll.
  // Gold = 1200 pts, ordinary = 500 pts per activation.
  // Returns the base score BEFORE opponent rating bonus and other multipliers.
  function predictActivationScore(chosen, wisdom) {
    var lowerInGold = collectLowerPrereqIdsInGoldCombos(chosen);
    var wMod = wisdomProcModifier(wisdom);
    var total = 0;
    (Array.isArray(chosen) ? chosen : []).forEach(function (it) {
      if (!it || it.comboComponent || lowerInGold.has(it.id)) return;
      var conditionRate = clamp(num(it.trackConditionRate, num(it.consistencyScore, 0)), 0, 1);
      var activation = conditionRate * (it.wisdomGated === false ? 1 : wMod);
      var points = isGold(it.category) ? 1200 : 500;
      total += activation * points;
    });
    return Math.round(total);
  }

  return {
    resolveCalibration: resolveCalibration,
    DEFAULT_WEIGHTS: DEFAULT_WEIGHTS,
    parseCSV: csvParse,
    normalizeSkill: normalizeSkill,
    buildEnglishSkillIndex: buildEnglishSkillIndex,
    scoreSkillConsistency: scoreSkillConsistency,
    optimizeTeamTrialsBuild: optimizeTeamTrialsBuild,
    predictActivationScore: predictActivationScore,
    wisdomProcModifier: wisdomProcModifier,
    TEAM_TRIAL_COURSE_PROFILES: TEAM_TRIAL_COURSE_PROFILES,
    estimateCourseCoverage: estimateCourseCoverage,
    timingScore: timingScore,
    breadthScore: breadthScore,
    scenarioScore: scenarioScore,
    condText: condText,
    nName: nName,
    clamp: clamp,
  };
});
