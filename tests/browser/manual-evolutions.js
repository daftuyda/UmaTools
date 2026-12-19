const assert = require('node:assert/strict');

async function verifyManualEvolutions(pageFor) {
  // Build from a blank page using the same gold checkbox and hint controls as a player.
  let session = await pageFor('/optimizer');
  const enterSkill = (name, level = 0) =>
    session.page.evaluate(
      ({ name, level }) => {
        const empty = () =>
          [...document.querySelectorAll('.optimizer-row')].find(
            (row) => !row.querySelector('.skill-name').value
          );
        if (!empty()) document.querySelector('#add-row').click();
        const row = empty();
        const field = row.querySelector('.skill-name');
        field.value = name;
        field.dispatchEvent(new Event('change', { bubbles: true }));
        if (level) {
          const hint = row.querySelector('.hint-level');
          hint.value = String(level);
          hint.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return row.querySelector('.cost').value;
      },
      { name, level }
    );
  const toggleEvo = (name) =>
    session.page.evaluate((name) => {
      const box = [...document.querySelectorAll('.evo-checkbox')].find(
        (cb) => cb.dataset.evoName === name
      );
      if (!box) throw Error('Missing evolution checkbox for ' + name);
      box.click();
    }, name);
  const testBudget = async (budget, score, expected) => {
    await session.page.$eval(
      '#budget',
      (el, value) => {
        el.value = String(value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      },
      budget
    );
    await session.page.waitForFunction(
      (n) => document.querySelector('#total-points').textContent === String(n),
      {},
      budget
    );
    const actual = () =>
      session.page.evaluate(() => ({
        score: Number(document.querySelector('#rating-skills-score').textContent),
        names: [...document.querySelectorAll('#selected-list .result-primary .res-name')]
          .map((n) => n.textContent)
          .sort(),
      }));
    assert.deepEqual(await actual(), { score, names: expected.slice().sort() });
    await session.page.$eval('#auto-build-btn', (button) => button.click());
    assert.deepEqual(await actual(), { score, names: expected.slice().sort() });
  };
  await session.page.select('#cfg-mile', 'A');
  await session.page.select('#cfg-medium', 'A');
  assert.equal(await enterSkill('Mile Maven'), '320');
  await enterSkill('Speed Eater');
  const totalRating = () =>
    session.page.$eval('#rating-total', (el) => Number(el.textContent.replaceAll(',', '')));
  await testBudget(480, 798, ['Mile Maven', 'Speed Eater']);
  const before = await totalRating();
  await toggleEvo('Queen of the Stage');
  const upgraded = ['Mile Maven → Queen of the Stage', 'Speed Eater'];
  await session.page.waitForSelector('#selected-list [data-skill-id="100402211"]');
  assert.equal((await totalRating()) - before, 137);
  await enterSkill('Medium Straightaways', 5);
  await testBudget(320, 559, ['Mile Maven']);
  await testBudget(480, 935, upgraded);
  await testBudget(479, 847, ['Mile Maven', 'Medium Straightaways ◎']);
  await testBudget(320, 559, ['Mile Maven']);
  await session.page.reload({ waitUntil: 'networkidle0' });
  await testBudget(480, 935, upgraded);
  await toggleEvo('Queen of the Stage');
  await testBudget(481, 847, ['Mile Maven', 'Medium Straightaways ◎']);
  await session.close();

  session = await pageFor('/optimizer');
  await session.page.select('#cfg-mile', 'D');
  await session.page.select('#cfg-sprint', 'A');
  await session.page.$$eval('[name="auto-target"]', (boxes) => {
    for (const box of boxes) box.checked = box.value === 'sprint';
  });
  await enterSkill('Big-Sisterly');
  await toggleEvo('Pearlescent Danceoff');
  await enterSkill('Sprint Straightaways');
  await enterSkill('Light as a Feather');
  await testBudget(500, 911, [
    'Big-Sisterly → Pearlescent Danceoff',
    'Sprint Straightaways ○',
    'Light as a Feather',
  ]);
  await session.close();
  session = await pageFor('/optimizer', async (page) => {
    await page.evaluateOnNewDocument(() => localStorage.setItem('umatoolsServer', 'jp'));
  });
  const jp = require('../../public/assets/master/jp-core.json');
  const enterJP = async (id) => {
    const evo = jp.other_evolutions.find((e) => e.skill_id === id);
    await enterSkill(jp.skills.find((s) => s.id === evo.parent_id).name);
    await session.page.$eval('.evo-checkbox[data-evo-skill-id="' + id + '"]', (el) => el.click());
  };
  const selectedIds = () =>
    session.page.evaluate(() => {
      document.querySelector('#auto-build-btn').click();
      return [...document.querySelectorAll('#selected-list .result-primary .res-name')].map((n) =>
        Number(n.dataset.skillId)
      );
    });
  await session.page.$eval('#budget', (el) => {
    el.value = '2000';
  });
  for (const id of [407011, 407021, 407031]) await enterJP(id);
  const capped = await selectedIds();
  assert.equal(capped.length, 3);
  assert.equal(capped.filter((id) => [407011, 407021, 407031].includes(id)).length, 2);
  await enterJP(413011);
  const mixed = await selectedIds();
  assert(!mixed.includes(413011) || !mixed.some((id) => [407011, 407021, 407031].includes(id)));
  await session.close();
  session = await pageFor('/optimizer', async (page) => {
    await page.evaluateOnNewDocument(() => localStorage.setItem('umatoolsServer', 'jp'));
  });
  await session.page.select('#cfg-mile', 'A');
  await enterSkill('Mile Maven');
  await session.page.$eval('.evo-checkbox[data-evo-skill-id="100402211"]', (box) => box.click());
  assert.deepEqual(await selectedIds(), [200681]);
  const scenario = '.evo-requirements:not([hidden]) [data-scenario="6"]';
  await session.page.$eval(scenario, (box) => box.click());
  assert.deepEqual(await selectedIds(), [100402211]);
  await session.page.reload({ waitUntil: 'networkidle0' });
  assert.deepEqual(await selectedIds(), [100402211]);
  await session.page.$eval(scenario, (box) => box.click());
  assert.deepEqual(await selectedIds(), [200681]);
  await session.close();

  for (const server of ['global', 'jp']) {
    session = await pageFor('/optimizer', async (page) => {
      await page.evaluateOnNewDocument(
        (region) => localStorage.setItem('umatoolsServer', region),
        server
      );
    });
    const catalog = require(`../../public/assets/master/${server}-core.json`);
    const tests = casesFor(catalog);
    const report = await session.page.evaluate(checkEditor, tests);
    assert.deepEqual(
      report.failures,
      [],
      server + ' manual evolution cases failed: ' + JSON.stringify(report.failures.slice(0, 5))
    );
    console.log(
      server,
      report.upgrades,
      'evolution paths,',
      report.short,
      'one skill short,',
      report.alternatives,
      'career alternatives passed'
    );
    await session.close();
  }
}

// Enumerate each branch of each requirement, using ordinary purchases from the
// same region. Compute eligibility from the data without calling the solver.
function casesFor(catalog) {
  const byId = new Map(catalog.skills.map((s) => [s.id, s]));
  const evolutions = Object.values(catalog.career_card_skills)
    .flat()
    .flatMap((offer) =>
      (offer.evolutions || []).map((evo) => ({ ...evo, parent_id: offer.skill_id }))
    )
    .concat(catalog.other_evolutions);
  assert.equal(evolutions.length, catalog.skills.filter((s) => s.rarity === 6).length);
  const available = catalog.skills
    .filter(
      (s) =>
        s.need_skill_point > 0 &&
        s.grade_value > 0 &&
        ((s.rarity === 1 && s.group_rate === 1) || s.id === 202051)
    )
    .sort((a, b) => a.evolution_types.length - b.evolution_types.length || a.id - b.id);
  const tests = [];
  for (const evo of evolutions) {
    const parent = byId.get(evo.parent_id);
    const groups = evo.condition_groups.map((ids) => ({
      rules: ids.map((id) => evo.skill_conditions?.[id]).filter(Boolean),
      alternate: ids.some((id) => catalog.evolution_condition_text[id]),
    }));
    for (const id of evo.condition_groups.flat())
      assert(
        evo.skill_conditions?.[id] || catalog.evolution_condition_text[id],
        'Missing condition ' + id
      );
    const rules = groups.map((g) => g.rules).filter((r) => r.length);
    const variants = rules.reduce((vs, g) => vs.flatMap((v) => g.map((r) => v.concat(r))), [[]]);
    const enough = (skills, { type, count }) =>
      skills.filter((s) => s.evolution_types.includes(type)).length >= count;
    for (const path of variants) {
      const skills = [parent];
      for (const rule of path) {
        while (!enough(skills, rule)) {
          const next = available.find(
            (s) =>
              s.evolution_types.includes(rule.type) &&
              !skills.some((old) => old.group_id === s.group_id)
          );
          assert.ok(next, parent.name + ' missing ' + rule.type);
          skills.push(next);
        }
      }
      // A purchase can cover multiple groups. Remove redundant purchases so
      // omitting the last one must block the selected evolution.
      for (let i = skills.length - 1; i > 0; i--) {
        const subset = skills.filter((_, j) => j !== i);
        if (rules.every((g) => g.some((rule) => enough(subset, rule)))) skills.splice(i, 1);
      }
      tests.push({
        id: evo.skill_id,
        parent: parent.name,
        support: skills.slice(1).map((s) => s.name),
        alternateCount: groups.filter((g) => g.alternate && g.rules.length).length,
        parentEnoughWithAlternatives: groups.every(
          (g) => g.alternate || g.rules.some((rule) => enough([parent], rule))
        ),
      });
    }
  }
  return tests;
}

// This runs in Chromium against the visible controls. No career file, internal
// optimizer state or pre-built skill selection is supplied to the page.
function checkEditor(tests) {
  for (const el of document.querySelectorAll('select[id^="cfg-"]')) {
    el.value = 'A';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  document.querySelector('#budget').value = '3500';
  const report = { failures: [], upgrades: 0, short: 0, alternatives: 0 };
  const rows = () => [...document.querySelectorAll('.optimizer-row')];
  const empty = () => rows().find((row) => !row.querySelector('.skill-name').value);
  function enter(name) {
    if (!empty()) document.querySelector('#add-row').click();
    const row = empty(),
      el = row.querySelector('.skill-name');
    el.value = name;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return row;
  }
  function chosen() {
    document.querySelector('#auto-build-btn').click();
    return [...document.querySelectorAll('#selected-list .result-primary .res-name')].map((n) =>
      Number(n.dataset.skillId)
    );
  }
  for (const test of tests) {
    const row = enter(test.parent);
    const fail = (reason) =>
      report.failures.push({ id: test.id, parent: test.parent, support: test.support, reason });
    const box = row.querySelector('.evo-checkbox[data-evo-skill-id="' + test.id + '"]');
    if (!box) fail('missing checkbox');
    else {
      box.click();
      const links = rows().filter((r) => r.dataset.parentEvoId === row.dataset.rowId);
      if (
        links.length !== 1 ||
        links[0].style.display !== 'none' ||
        Number(links[0].querySelector('.cost').value) !== 0
      )
        fail('evolution must be linked to its parent at zero SP');
      const support = test.support.slice(0, -1).map(enter);
      if (test.support.length) {
        if (chosen().includes(test.id)) fail('unlocked early');
        report.short++;
        support.push(enter(test.support.at(-1)));
      }
      if (!chosen().includes(test.id)) fail('missing upgrade');
      report.upgrades++;
      const details = box.closest('label').nextElementSibling;
      const alternatives = () => details.querySelectorAll('.evo-alternative');
      if (alternatives().length !== test.alternateCount) fail('missing career alternative');
      if (alternatives().length) {
        for (const r of support) r.querySelector('.remove').click();
        for (let i = 0; i < alternatives().length; i++) alternatives()[i].click();
        if (chosen().includes(test.id) !== test.parentEnoughWithAlternatives)
          fail('wrong outcome after confirming other conditions');
        report.alternatives++;
      }
    }
    for (const r of rows()) {
      if (r.isConnected && r.querySelector('.skill-name').value && r.style.display !== 'none')
        r.querySelector('.remove').click();
    }
  }
  return report;
}

module.exports = verifyManualEvolutions;
