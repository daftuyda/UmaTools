// Exact purchase planning for career evolutions that depend on other skill families.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.EvolutionPlanner = factory();
})(typeof window === 'undefined' ? globalThis : window, function () {
  'use strict';

  // Each choice is one final pre-evolution skill. It can help several conditions,
  // but its lower ranks and the evolution itself never generate additional counts.
  function advance(requirements, choice) {
    const types = choice.evolutionTypes;
    if (!types?.length || !requirements.length) return requirements;
    const remaining = [];
    for (const group of requirements) {
      if (group.some((rule) => rule.count === 1 && types.includes(rule.type))) continue;
      remaining.push(
        group.map((rule) =>
          types.includes(rule.type) ? { type: rule.type, count: rule.count - 1 } : rule
        )
      );
    }
    return remaining;
  }

  function unmet(choices) {
    const requirements = choices.flatMap((choice) => choice.evolutionRequirements || []);
    return choices.reduce(advance, requirements);
  }

  function meets(requirements, choices) {
    return choices.reduce(advance, requirements).length === 0;
  }

  // Keep the same priorities as each mode's ordinary solver. Rating and Aptitude
  // Test already encode their objective in score. Team Trials has four priorities.
  function better(a, b) {
    if (!b) return true;
    if (a.value !== b.value) return a.value > b.value;
    if (a.sv !== b.sv) return a.sv > b.sv;
    if (a.consistency !== b.consistency) return a.consistency > b.consistency;
    if (a.rating !== b.rating) return a.rating > b.rating;
    return a.cost < b.cost;
  }

  function extend(path, step) {
    return {
      previous: path,
      step,
      cost: path.cost + step.cost,
      value: path.value + step.value,
      sv: path.sv + step.sv,
      consistency: path.consistency + step.consistency,
      rating: path.rating + step.rating,
    };
  }

  function selections(path) {
    const choices = [];
    for (; path.step; path = path.previous) choices[path.step.index] = path.step.choice;
    // Both solvers reconstruct in reverse input order.
    return choices.filter(Boolean).reverse();
  }

  function frontier(states, requirements) {
    const key = JSON.stringify(requirements);
    if (!states.has(key)) states.set(key, { requirements, costs: new Map() });
    return states.get(key).costs;
  }

  function keep(costs, path) {
    if (better(path, costs.get(path.cost))) costs.set(path.cost, path);
  }

  // Process the scarcest types first. Once the last matching family has been
  // considered, plans that still need it can be dropped before unrelated skills.
  function orderPurchases(others, supply) {
    const purchases = others.map((options) => {
      const types = new Set();
      for (const { choice } of options) {
        for (const type of choice.evolutionTypes || []) {
          if (supply.has(type)) types.add(type);
        }
      }
      for (const type of types) supply.set(type, supply.get(type) + 1);
      return { options, types };
    });
    for (const group of purchases) {
      group.priority = Math.min(
        others.length + 1,
        ...Array.from(group.types, (t) => supply.get(t))
      );
    }
    return purchases.sort((a, b) => a.priority - b.priority);
  }

  // The ordinary optimum is also the constrained optimum if it satisfies all
  // selected evolutions. Only run the extra search when that upper bound is illegal.
  function resolve(groups, selected, budget, teamTrials = false) {
    if (!unmet(selected).length) return { choices: selected };
    const parents = [];
    const others = [];
    const points = (n) => Math.max(0, Math.floor(n || 0));
    groups.forEach((options, index) => {
      const steps = options.map((choice) => ({
        choice,
        index,
        cost: points(choice.cost),
        value: points(teamTrials ? choice.value : choice.score),
        sv: teamTrials ? points(choice.sv) : 0,
        consistency: teamTrials ? points(choice.consistency) : 0,
        rating: teamTrials ? points(choice.rating) : 0,
      }));
      if (options.some((option) => option.evolutionRequirements?.length)) parents.push(steps);
      else others.push(steps);
    });

    // Decide the awakening families together so their golds can satisfy each
    // other's requirements, regardless of their order in the imported turn.
    let paths = [{ cost: 0, value: 0, sv: 0, consistency: 0, rating: 0 }];
    for (const options of parents) {
      // A card normally has two awakening families. Shared builds can be edited.
      if (paths.length * options.length * groups.length > 8_000_000)
        return { error: 'problem_too_large' };
      const next = [];
      for (const path of paths) {
        for (const step of options) {
          if (path.cost + step.cost <= budget) next.push(extend(path, step));
        }
      }
      paths = next;
    }
    let states = new Map();
    const supply = new Map();
    for (const path of paths) {
      const requirements = unmet(selections(path));
      for (const { type } of requirements.flat()) supply.set(type, 0);
      keep(frontier(states, requirements), path);
    }

    // For each distinct set of unmet counts, retain only spend levels that
    // improve the objective. Cheaper equal-or-better plans have identical futures.
    for (const { options, types } of orderPurchases(others, supply)) {
      for (const type of types) supply.set(type, supply.get(type) - 1);
      const next = new Map();
      for (const { requirements, costs } of states.values()) {
        if (!costs.size) continue;
        for (const step of options) {
          const needs = advance(requirements, step.choice);
          if (needs.some((group) => !group.some((r) => supply.get(r.type) >= r.count))) continue;
          const target = frontier(next, needs);
          for (const path of costs.values()) {
            if (path.cost + step.cost <= budget) keep(target, extend(path, step));
          }
        }
      }
      for (const { costs } of next.values()) {
        let best;
        for (const cost of [...costs.keys()].sort((a, b) => a - b)) {
          const path = costs.get(cost);
          if (better(path, best)) best = path;
          else costs.delete(cost);
        }
      }
      states = next;
    }
    let best;
    for (const path of states.get('[]')?.costs.values() || []) {
      if (better(path, best)) best = path;
    }
    if (!best) return { error: 'required_unreachable' };
    return { choices: selections(best), value: best.value, sv: best.sv, used: best.cost };
  }

  return { resolve, meets };
});
