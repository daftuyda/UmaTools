const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launcher = require('chrome-launcher');
const puppeteer = require('puppeteer-core');
const { createServer } = require('../../scripts/audit/smoke-routes');

function dismissChangelogOnLoad(page) {
  return page.evaluateOnNewDocument(
    (version) => localStorage.setItem('umatools.changelog.dismissed', version),
    require('../../public/assets/changelog.json').version
  );
}

async function main() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'umatools-browser-test-'));
  let chrome, browser;
  async function pageFor(route, configure) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setBypassServiceWorker(true);
    if (configure) await configure(page);
    // Wait for the tool's controls, independent of background downloads and
    // the service worker. The offline test below waits for the worker itself.
    await page.goto(base + route, { waitUntil: 'load' });
    const pathname = new URL(route, base).pathname;
    if (pathname === '/optimizer' || pathname === '/calculator') {
      await page.waitForSelector('#rows .skill-name');
    } else if (pathname === '/skills') {
      await page.waitForSelector('.virtual-row [data-skill-id]');
    } else if (pathname === '/hints') {
      await page.waitForSelector('#hintList option');
    } else if (pathname === '/events') {
      await page.waitForFunction(() => typeof window.performSearch === 'function');
    }
    async function reload() {
      await page.reload({ waitUntil: 'load' });
      await page.waitForSelector('#rows .skill-name');
      // The saved optimizer builds in this suite all restore a selection.
      if (pathname === '/optimizer') await page.waitForSelector('#selected-list .res-name');
    }
    return { page, reload, close: () => context.close() };
  }
  try {
    chrome = await launcher.launch({
      chromeFlags: ['--headless=new', '--no-sandbox'],
      userDataDir: chromeProfile,
    });
    browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${chrome.port}` });
    if (process.argv.includes('--manual-evolutions')) {
      await require('./manual-evolutions')(pageFor);
      return;
    }
    let session = await pageFor(
      '/hints?hints=' + encodeURIComponent('<img src=x onerror="window.auditExecuted=1">')
    );
    assert.equal(await session.page.evaluate(() => window.auditExecuted), undefined);
    assert.equal(await session.page.$eval('#chips', (e) => e.querySelectorAll('img').length), 0);
    assert.match(await session.page.$eval('#chips', (e) => e.textContent), /onerror/);
    await session.close();
    session = await pageFor('/hints?hints=%25');
    assert.match(await session.page.$eval('#chips', (e) => e.textContent), /%/);
    await session.page.waitForFunction(() => !document.querySelector('#counts .loading-indicator'));
    const hints = await session.page.evaluate(() => {
      const cards = () =>
        [...document.querySelectorAll('#results .card-support')].map((c) => c.textContent);
      document.querySelector('#clearBtn').click();
      const first = cards();
      document.querySelector('.hints-load-more').click();
      const more = cards();
      document.querySelector('#clearBtn').click();
      return { first, more, reset: cards() };
    });
    assert.ok(hints.first.length && hints.more.length > hints.first.length);
    assert.deepEqual(hints.more.slice(0, hints.first.length), hints.first);
    assert.deepEqual(hints.reset, hints.first);
    await session.close();

    session = await pageFor('/events');
    await session.page.setRequestInterception(true);
    session.page.on('request', (request) => {
      if (!request.url().includes('/event_by_name?')) {
        request.continue().catch(() => {});
        return;
      }
      const name = new URL(request.url()).searchParams.get('event_name');
      setTimeout(
        () =>
          request
            .respond({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                match: { data: { event_name: name, options: { Option: [['Wit +10']] } } },
                other_matches: [],
              }),
            })
            .catch(() => {}),
        name === 'first' ? 150 : 5
      );
    });
    const search = await session.page.evaluate(async () => {
      await Promise.all([window.performSearch('first'), window.performSearch('second')]);
      const newest = document.querySelector('#result h2').textContent;
      await window.performSearch('');
      await window.performSearch('second');
      return { newest, repeated: document.querySelector('#result h2').textContent };
    });
    assert.deepEqual(search, { newest: 'second', repeated: 'second' });
    await session.close();

    session = await pageFor('/skills', dismissChangelogOnLoad);
    await session.page.evaluate(() => {
      document.querySelector('#skillSearch').focus();
      window.SkillPopup.open('201432', document.querySelector('#skillSearch'));
    });
    await session.page.waitForSelector('.skill-popup');
    for (let i = 0; i < 8; i++) {
      await session.page.keyboard.press('Tab');
      assert.equal(
        await session.page.evaluate(() => !!document.activeElement.closest('.skill-popup')),
        true
      );
    }
    await session.page.keyboard.press('Escape');
    assert.equal(await session.page.evaluate(() => document.activeElement.id), 'skillSearch');
    assert.equal(await session.page.evaluate(() => document.querySelector('main').inert), false);
    await session.page.click('.skills-filter-btn[data-cat="ius"]');
    await session.page.type('#skillSearch', 'Certain Victory');
    await session.page.waitForFunction(
      () => document.querySelectorAll('.virtual-row-inner').length === 2
    );
    const forms = await session.page.$$eval('.virtual-row-inner', (rows) =>
      Object.fromEntries(
        rows.map((row) => [
          row.querySelector('[data-skill-id]').dataset.skillId,
          ['type', 'cost', 'base', 'score', 'eff'].map(
            (field) => row.querySelector('.col-' + field).textContent
          ),
        ])
      )
    );
    assert.deepEqual(forms['110031'], ['Native unique', '—', '340', '—', '—']);
    assert.deepEqual(forms['910031'], ['Inherited unique', '200', '180', '180', '0.90']);
    await session.close();

    session = await pageFor('/calculator');
    await session.page.evaluate(() => {
      const input = document.querySelector('.skill-name');
      input.value = 'Studious';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const late = document.querySelector('#cfg-late');
      late.value = 'G';
      late.dispatchEvent(new Event('change', { bubbles: true }));
      return document.querySelector('.skill-score-display')?.textContent;
    });
    await session.page.waitForFunction(
      () => Number(document.querySelector('.skill-score-display')?.textContent) === 60
    );
    assert.equal(
      Number(await session.page.$eval('.skill-score-display', (e) => e.textContent)),
      60
    );
    await session.page.evaluate(() => {
      const input = document.querySelector('.skill-name');
      input.value = 'Certain Victory';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await session.page.waitForFunction(
      () => Number(document.querySelector('.skill-score-display')?.textContent) === 180
    );
    for (const level of ['1', '6']) {
      await session.page.select('#unique-level', level);
      assert.equal(
        Number(await session.page.$eval('.skill-score-display', (e) => e.textContent)),
        180
      );
    }
    const expectedSelections = {
      Runaway: 407,
      'Unrestrained (逃亡者)': 559,
      Fighter: 239,
      'Hard Worker': 367,
      'Reckless Charge': 559,
      Reckless: -262,
      'Firm Resolve': 239,
      Steadfast: 152,
      Serenity: 559,
      'Calm and Collected': 356,
      'Glittering Star (綺羅星)': 263,
      'Glittering Star (煌めきのトップスタァ)': 443,
    };
    await session.page.evaluate((names) => {
      for (const [role, grade] of Object.entries({
        front: 'A',
        late: 'A',
        end: 'A',
        mile: 'A',
        pace: 'G',
        medium: 'G',
      })) {
        const input = document.getElementById('cfg-' + role);
        input.value = grade;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      for (const name of names) {
        const input = [...document.querySelectorAll('.skill-name')].find((field) => !field.value);
        input.value = name;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, Object.keys(expectedSelections));
    const readSelections = () =>
      session.page.$$eval('.calculator-row', (rows) =>
        Object.fromEntries(
          rows
            .map((row) => [
              row.querySelector('.skill-name').value,
              Number(row.querySelector('.skill-score-display').textContent),
            ])
            .filter(([name]) => name && name !== 'Certain Victory')
        )
      );
    assert.deepEqual(await readSelections(), expectedSelections);
    await session.reload();
    assert.deepEqual(await readSelections(), expectedSelections);

    // The two Global skills named Glittering Star have different IDs and ratings.
    const runner = {
      turn: 9,
      rarity: 3,
      speed: 900,
      stamina: 600,
      power: 700,
      guts: 500,
      wiz: 800,
      proper_ground_turf: 7,
      proper_ground_dirt: 1,
      proper_distance_short: 4,
      proper_distance_mile: 7,
      proper_distance_middle: 7,
      proper_distance_long: 3,
      proper_running_style_nige: 2,
      proper_running_style_senko: 7,
      proper_running_style_sashi: 5,
      proper_running_style_oikomi: 1,
      skill_array: [
        { skill_id: 110031, level: 4 },
        { skill_id: 210062, level: 1 },
        { skill_id: 100502211, level: 1 },
      ],
    };
    const uploadTurn = async (name, data) => {
      const file = path.join(chromeProfile, name);
      fs.writeFileSync(file, JSON.stringify({ chara_info: data }));
      await (await session.page.$('#career-import-file')).uploadFile(file);
    };
    const importedBuild = () =>
      session.page.evaluate(() => ({
        skills: [...document.querySelectorAll('.calculator-row')]
          .filter((row) => row.querySelector('.skill-name').value)
          .map((row) => [
            row.querySelector('.skill-name').value,
            Number(row.querySelector('.skill-score-display').textContent),
          ]),
        popupIds: [...document.querySelectorAll('#selected-list .skill-chip')].map(
          (chip) => chip.dataset.skillName
        ),
        speed: document.querySelector('#stat-speed').value,
        earned: document.querySelector('#rating-skills-score').textContent,
        total: document.querySelector('#rating-total').textContent,
      }));
    await uploadTurn('turn.json', runner);
    await session.page.waitForFunction(() =>
      document.querySelector('#career-import-status').textContent.includes('Imported turn 9')
    );
    const importedTurn = await importedBuild();
    assert.deepEqual(importedTurn.skills, [
      ['Glittering Star', 263],
      ['Glittering Star', 696],
    ]);
    assert.deepEqual(importedTurn.popupIds, ['210062', '100502211']);
    assert.equal(importedTurn.earned, '959');
    assert.equal(importedTurn.speed, '900');
    await session.reload();
    assert.deepEqual(await importedBuild(), importedTurn);
    await uploadTurn('unknown-skill.json', {
      ...runner,
      speed: 1,
      skill_array: [...runner.skill_array, { skill_id: 999999999, level: 1 }],
    });
    await session.page.waitForFunction(() =>
      document.querySelector('#career-import-status').textContent.includes('999999999')
    );
    assert.deepEqual(await importedBuild(), importedTurn);
    await session.close();
    // Exercise real consumers through a completed switch and a rapid switch pair.
    for (const route of ['/calculator', '/optimizer', '/skills']) {
      session = await pageFor(route);
      const switchServer = (server) =>
        session.page.evaluate((value) => {
          localStorage.setItem('umatoolsServer', value);
          window.dispatchEvent(
            new CustomEvent('umatools:server-change', { detail: { server: value } })
          );
        }, server);
      await switchServer('jp');
      await session.page.waitForFunction(() =>
        document.querySelector('#skill-data-source')?.textContent.includes('JP')
      );
      await switchServer('global');
      await switchServer('jp');
      await session.page.waitForFunction(() =>
        document.querySelector('#skill-data-source')?.textContent.includes('JP')
      );
      assert.equal((await session.page.evaluate(() => window.SkillData.status('jp'))).server, 'jp');
      await session.close();
    }

    // The same skill must pick up the other server's cost, not a stale name-map entry.
    session = await pageFor('/optimizer', async (page) => {
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        const match = request.url().match(/master\/(global|jp)-core\.json$/);
        if (!match) {
          request.continue().catch(() => {});
          return;
        }
        request
          .respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              server: match[1],
              source: { kind: 'test' },
              skills: [
                {
                  id: 201432,
                  name: 'Studious',
                  grade_value: 85,
                  need_skill_point: match[1] === 'jp' ? 240 : 120,
                },
              ],
            }),
          })
          .catch(() => {});
      });
    });
    await session.page.evaluate(() => {
      const input = document.querySelector('.skill-name');
      input.value = 'Studious';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await session.page.waitForFunction(
      () => document.querySelector('.optimizer-row').dataset.baseCost === '120'
    );
    await session.page.evaluate(() => {
      localStorage.setItem('umatoolsServer', 'jp');
      window.dispatchEvent(new CustomEvent('umatools:server-change', { detail: { server: 'jp' } }));
    });
    await session.page.waitForFunction(
      () => document.querySelector('.optimizer-row').dataset.baseCost === '240'
    );
    await session.close();

    // Skill suggestions should track edits immediately without building thousands of options,
    // and a delayed update from the previous field must not replace the current suggestions.
    for (const route of ['/calculator', '/optimizer']) {
      session = await pageFor(route, dismissChangelogOnLoad);
      await session.page.focus('.skill-name');
      await session.page.waitForSelector('#skills-datalist-shared option');
      await session.page.evaluate(() => {
        const first = document.querySelector('.skill-name');
        first.value = 'Studious';
        first.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await session.page.waitForFunction(
        () => document.querySelectorAll('.skill-name').length >= 2
      );
      const immediate = await session.page.evaluate(() => {
        const [first, second] = document.querySelectorAll('.skill-name');
        const edit = (input, value) => {
          input.focus();
          input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        };
        edit(first, 'Steadfast');
        edit(second, 'victory');
        return [...document.querySelectorAll('#skills-datalist-shared option')].map((o) => o.value);
      });
      assert.ok(immediate.length > 0 && immediate.length <= 100, `${route}: bounded suggestions`);
      assert.ok(immediate.every((name) => name.toLowerCase().includes('victory')));
      await new Promise((resolve) => setTimeout(resolve, 500));
      const afterDelay = await session.page.$$eval('#skills-datalist-shared option', (options) =>
        options.map((option) => option.value)
      );
      assert.deepEqual(afterDelay, immediate, `${route}: stale edits must not replace suggestions`);
      const oneCharacter = await session.page.evaluate(() => {
        const input = document.activeElement;
        input.value = 'z';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return [...document.querySelectorAll('#skills-datalist-shared option')].map((o) => o.value);
      });
      assert.ok(oneCharacter.length > 0 && oneCharacter.length <= 100);
      assert.ok(oneCharacter.every((name) => name.toLowerCase().includes('z')));
      const cleared = await session.page.evaluate(() => {
        const input = document.activeElement;
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return [...document.querySelectorAll('#skills-datalist-shared option')].map((o) => o.value);
      });
      assert.ok(cleared.length > 0 && cleared.length <= 100);
      assert.ok(cleared.some((name) => !name.toLowerCase().includes('z')));
      const localized = await session.page.evaluate(() => {
        document.documentElement.dataset.siteLanguage = 'jp';
        window.dispatchEvent(
          new CustomEvent('umatools:site-language-change', { detail: { language: 'jp' } })
        );
        const input = document.activeElement;
        input.value = '読解力';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return [...document.querySelectorAll('#skills-datalist-shared option')].map((o) => o.value);
      });
      assert.ok(localized.includes('読解力'), `${route}: suggestions should follow site language`);
      if (route === '/optimizer') {
        await session.page.evaluate(() => {
          window._openSkillBrowser();
          const search = document.querySelector('#skill-browser-search');
          search.value = 'no-such-skill';
          search.dispatchEvent(new Event('input', { bubbles: true }));
          search.value = '読解力';
          search.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const modalResults = await session.page.evaluate(async () => {
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve))
          );
          return [...document.querySelectorAll('.skill-card')]
            .filter((card) => card.style.display !== 'none')
            .map((card) => card.querySelector('.card-name')?.textContent);
        });
        assert.ok(modalResults.some((name) => name.includes('読解力')));
        assert.ok(modalResults.length < 10, 'modal should apply the latest search');
      }
      await session.close();
    }

    // An official name can also be a different skill's translated alias.
    session = await pageFor('/optimizer');
    await session.page.evaluate(() => {
      const input = document.querySelector('.optimizer-row .skill-name');
      input.value = 'Steadfast';
      input.focus();
    });
    const suggestion = await session.page.$eval(
      '#skills-datalist-shared option[value="Steadfast"]',
      (option) => ({ value: option.value, label: option.label || option.value })
    );
    assert.deepEqual(suggestion, { value: 'Steadfast', label: 'Steadfast' });
    for (const [name, cost] of [
      ['Steadfast', '160'],
      ['Firm Resolve', '180'],
    ]) {
      await session.page.evaluate((value) => {
        const input = document.querySelector('.optimizer-row .skill-name');
        input.value = value;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }, name);
      await session.page.waitForFunction(
        (expected) => document.querySelector('.optimizer-row').dataset.baseCost === expected,
        {},
        cost
      );
    }
    await session.close();

    // Firm Course Menace requires both Firm Conditions ○ and ◎, even after reload.
    session = await pageFor('/optimizer', dismissChangelogOnLoad);
    const menace = session.page;
    await menace.type('.skill-name', 'Firm Course Menace');
    await menace.keyboard.press('Tab');
    const checkMenaceCost = async (expected) => {
      await menace.waitForSelector('#selected-list .res-name');
      assert.equal(await menace.$eval('.cost', (el) => el.value), expected);
      assert.equal(await menace.$eval('#used-points', (el) => el.textContent), expected);
      assert.match(
        await menace.$eval('#selected-list', (el) => el.innerText),
        /Firm Course Menace/
      );
    };
    assert.equal(await menace.$eval('.cost', (el) => el.value), '330');
    // Reload immediately after committing the name, before auto-build runs.
    await session.reload();
    assert.equal(await menace.$eval('.skill-name', (el) => el.value), 'Firm Course Menace');
    await checkMenaceCost('330');
    await session.reload();
    await checkMenaceCost('330');
    await menace.$eval('#budget', (field) => {
      field.value = '329';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await menace.waitForFunction(
      () => document.querySelector('#total-points').textContent === '329'
    );
    assert.doesNotMatch(
      await menace.$eval('#selected-list', (el) => el.innerText),
      /Firm Course Menace/
    );
    await menace.select('.linked-lower .hint-level', '5');
    await menace.waitForFunction(
      () => document.querySelector('#used-points').textContent === '250'
    );
    await session.reload();
    await checkMenaceCost('250');
    await session.close();

    // With full Team Trials data, ○ can be filtered out as a pick but still costs 54 SP.
    session = await pageFor('/optimizer', dismissChangelogOnLoad);
    const circles = session.page;
    await circles.select('#optimize-mode', 'team_trials');
    await circles.type('.skill-name', 'Competitive Spirit');
    await circles.keyboard.press('Tab');
    await circles.select('.hint-level', '5');
    await circles.waitForSelector('#selected-list [data-skill-id="200281"]');
    await session.reload();
    await circles.waitForFunction(() => window.__skillsAllData?.length > 0);
    await circles.waitForSelector('#selected-list [data-skill-id="200281"]');
    assert.equal(await circles.$eval('#used-points', (e) => e.textContent), '120');
    assert.match(
      await circles.$eval('#selected-list .res-metrics', (e) => e.textContent),
      /cost 120, rating 174, score\/SP 1\.45,/
    );
    await circles.$eval('#budget', (field) => {
      field.value = '119';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await circles.waitForFunction(
      () => document.querySelector('#total-points').textContent === '119'
    );
    assert.equal(await circles.$('#selected-list [data-skill-id="200281"]'), null);
    await session.close();

    // Import IDs take precedence over conflicting names, with name-only fallback.
    session = await pageFor('/optimizer');
    await session.page.evaluate(() => {
      const data = {
        acquired_skills: [{ skillId: 100011, name: 'Shooting Star' }, { skillId: 201432 }],
        buyable_skills: [
          { skillId: 200732, hintLevel: 1 },
          { skillId: 200732, name: 'Firm Resolve', hintLevel: 2 },
          { skillId: 200732, hintLevel: 1 },
          { id: 202462, name: 'Steadfast', hintLevel: 1 },
          { skillId: 999999999, name: 'Studious', hintLevel: 0 },
          { name: 'Corner Recovery ○', hintLevel: 0 },
        ],
      };
      const input = document.querySelector('#json-import-input');
      const files = new DataTransfer();
      files.items.add(
        new File([JSON.stringify(data)], 'skill_tree.json', { type: 'application/json' })
      );
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await session.page.waitForFunction(() =>
      [...document.querySelectorAll('.optimizer-row .skill-name')].some(
        (input) => input.value === 'Steadfast'
      )
    );
    const imported = await session.page.evaluate(() =>
      [...document.querySelectorAll('.optimizer-row')]
        .filter((row) => !row.dataset.parentGoldId && !row.dataset.parentCircleId)
        .filter((row) => row.querySelector('.skill-name')?.value)
        .map((row) => ({
          name: row.querySelector('.skill-name').value,
          baseCost: row.dataset.baseCost,
          score: row.querySelector('.base-cost').textContent,
          hint: row.querySelector('.hint-level').value,
          required: row.querySelector('.required-skill').checked,
          cost: row.querySelector('.cost').value,
        }))
    );
    const steadfast = imported.find((row) => row.name === 'Steadfast');
    const firmResolve = imported.find((row) => row.name === 'Firm Resolve');
    assert.equal(steadfast?.baseCost, '160');
    assert.equal(steadfast?.hint, '2');
    assert.match(steadfast?.score, /217/);
    assert.equal(firmResolve?.baseCost, '180');
    assert.equal(firmResolve?.hint, '1');
    assert.match(firmResolve?.score, /217/);
    assert.equal(imported.filter((row) => row.name === 'Studious').length, 1);
    assert.ok(
      imported.some(
        (row) =>
          row.name === 'Studious' && row.baseCost === '120' && row.required && row.cost === '0'
      )
    );
    assert.ok(imported.some((row) => row.name.startsWith('Corner Recovery')));
    const merged = await session.page.evaluate(() => {
      const row = [...document.querySelectorAll('.optimizer-row')].find((entry) =>
        entry.querySelector('.skill-name').value.startsWith('Corner Recovery')
      );
      const name = row.querySelector('.skill-name').value;
      const before = Number(row.querySelector('.cost').value);
      window.applyOCRSkills([{ name, hint: 3 }, { name, hint: 0 }]);
      const saved = JSON.parse(localStorage.optimizerState).rows.filter((r) => r.name === name);
      return { before, after: Number(row.querySelector('.cost').value), saved };
    });
    assert.ok(merged.after < merged.before);
    assert.equal(merged.saved.length, 1);
    assert.equal(merged.saved[0].hintLevel, 3);
    assert.equal(merged.saved[0].cost, merged.after);

    // Buying the hinted double circle charges just the upgrade and replaces the owned rating.
    const optimizerTurn = {
      ...runner,
      card_id: 100302,
      talent_level: 1,
      skill_point: 66,
      skill_array: [
        { skill_id: 110031, level: 4 },
        { skill_id: 201032, level: 1 },
      ],
      skill_tips_array: [{ group_id: 20103, rarity: 1, level: 5 }],
      chara_effect_id_array: [],
      disable_skill_id_array: [],
      skill_upgrade_info_array: [],
    };
    const optimizerBuild = () =>
      session.page.evaluate(() => ({
        budget: document.querySelector('#budget').value,
        used: document.querySelector('#used-points').textContent,
        skills: document.querySelector('#rating-skills-score').textContent,
        unique: document.querySelector('#rating-unique-bonus').textContent,
        total: document.querySelector('#rating-total').textContent,
        owned: document.querySelector('#career-owned-summary').textContent,
        candidates: [...document.querySelectorAll('.optimizer-row[data-career-skill-id]')].map(
          (row) => [
            row.dataset.careerSkillId,
            row.querySelector('.hint-level').value,
            row.querySelector('.cost').value,
          ]
        ),
      }));
    await uploadTurn('optimizer-turn.json', optimizerTurn);
    await session.page.waitForFunction(
      () => document.querySelector('#used-points').textContent === '66'
    );
    const planned = await optimizerBuild();
    assert.equal(planned.budget, '66');
    assert.equal(planned.skills, '288');
    assert.equal(planned.unique, '680');
    assert.match(planned.owned, /239/);
    assert.deepEqual(
      [...planned.candidates].sort((a, b) => a[0].localeCompare(b[0])),
      [
        ['200452', '0', '120'],
        ['200572', '0', '180'],
        ['201031', '5', '66'],
        ['201142', '0', '160'],
      ]
    );
    await session.reload();
    assert.deepEqual(await optimizerBuild(), planned);
    await uploadTurn('invalid-optimizer-turn.json', { ...optimizerTurn, skill_point: -1 });
    await session.page.waitForFunction(() =>
      /couldn.t import/i.test(document.querySelector('#career-import-status').textContent)
    );
    assert.deepEqual(await optimizerBuild(), planned);

    // Summer Maruzensky has the race wins, but no mile skills yet. Mile Maven
    // and Speed Eater satisfy the second condition together. Productive Plan
    // is replaced by Mile Maven and cannot count as a second mile skill.
    const summerMaru = {
      ...optimizerTurn,
      card_id: 100402,
      talent_level: 5,
      skill_point: 480,
      skill_array: [{ skill_id: 110041, level: 4 }],
      skill_tips_array: [],
      skill_upgrade_info_array: [
        { condition_id: 10040204, current_count: 2, total_count: 2 },
        { condition_id: 10040205, current_count: 0, total_count: 2 },
      ],
    };
    await uploadTurn('missing-wins.json', {
      ...summerMaru,
      skill_upgrade_info_array: [summerMaru.skill_upgrade_info_array[1]],
    });
    await session.page.waitForFunction(() => document.querySelector('#budget').value === '480');
    const noWins = await optimizerBuild();
    assert.equal(noWins.skills, '798');
    await uploadTurn('mile-evolution.json', summerMaru);
    await session.page.waitForSelector('[data-career-skill-id="100402211"]');
    const mileBuild = await optimizerBuild();
    assert.equal(mileBuild.used, '480');
    assert.equal(mileBuild.skills, '935'); // 696 + 239, up from 559 + 239
    const totalRating = (build) => Number(build.total.replace(/,/g, ''));
    assert.equal(totalRating(mileBuild) - totalRating(noWins), 137);
    const selectedSkills = () =>
      session.page.$$eval('#selected-list .result-primary .res-name', (nodes) =>
        nodes.map((node) => node.dataset.skillId).sort()
      );
    assert.deepEqual(await selectedSkills(), ['100402211', '201082']);
    const mileRequirement = () =>
      session.page.$eval(
        '[data-career-skill-id="100402211"] .evo-options',
        (node) => node.textContent
      );
    assert.match(await mileRequirement(), /Mile × 2/);
    await session.page.$eval('#auto-build-btn', (button) => button.click());
    assert.deepEqual(await selectedSkills(), ['100402211', '201082']);

    // The cheaper Medium Straightaways ◎ beats Speed Eater in isolation.
    // A solver that only evolves its original winners would miss the better build.
    await uploadTurn('mile-tradeoff.json', {
      ...summerMaru,
      skill_tips_array: [{ group_id: 20110, rarity: 1, level: 5 }],
    });
    await session.page.waitForSelector('[data-career-skill-id="201101"]');
    assert.deepEqual(await selectedSkills(), ['100402211', '201082']);
    await session.reload();
    assert.deepEqual(await selectedSkills(), ['100402211', '201082']);
    await session.page.$eval('#budget', (field) => {
      field.value = '479';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await session.page.waitForFunction(
      () => document.querySelector('#total-points').textContent === '479'
    );
    assert.deepEqual(await selectedSkills(), ['200681', '201101']);
    assert.equal((await optimizerBuild()).skills, '847');

    // The learned gold already contributes one mile skill. Buying Speed Eater
    // unlocks the 137-point upgrade without spending on either tier again.
    await uploadTurn('owned-maven.json', {
      ...summerMaru,
      skill_array: [...summerMaru.skill_array, { skill_id: 200681, level: 1 }],
      skill_point: 160,
      skill_upgrade_info_array: [
        summerMaru.skill_upgrade_info_array[0],
        { condition_id: 10040205, current_count: 1, total_count: 2 },
      ],
    });
    await session.page.waitForFunction(() => document.querySelector('#budget').value === '160');
    assert.match(await mileRequirement(), /Mile × 1/);
    assert.equal((await optimizerBuild()).skills, '935');
    assert.match(
      await session.page.$eval(
        '#selected-list [data-skill-id="100402211"]',
        (node) => node.parentElement.textContent
      ),
      /Mile Maven → Queen of the Stage.*cost 0, score 137/
    );
    await session.page.select('#optimize-mode', 'aptitude-test');
    await session.page.waitForSelector('#aptitude-score-pill', { visible: true });
    assert.deepEqual(await selectedSkills(), ['100402211', '201082']);
    await session.page.$eval('[data-career-skill-id="201082"] .remove', (button) => button.click());
    await session.page.waitForFunction(
      () => !document.querySelector('#selected-list [data-skill-id="100402211"]')
    );
    assert.equal((await optimizerBuild()).skills, '776'); // Mile Maven + Triple 7s
    await session.page.select('#optimize-mode', 'rating');

    // A required gold can evolve in Team Trials only if the selected purchases
    // satisfy its conditions. Locking the evolution must also fund the second mile skill.
    await uploadTurn('team-mile.json', { ...summerMaru, skill_point: 320 });
    await session.page.waitForFunction(() => document.querySelector('#budget').value === '320');
    const lock = (id) =>
      session.page.$eval(`[data-career-skill-id="${id}"] .required-skill`, (box) => box.click());
    await lock(200681);
    await session.page.select('#optimize-mode', 'team_trials');
    await session.page.waitForSelector('#selected-list .team-trials', { visible: true });
    assert.deepEqual(await selectedSkills(), ['200681']);
    assert.match(
      await session.page.$eval('#team-warnings', (node) => node.textContent),
      /skill requirements for Queen of the Stage/
    );
    await lock(100402211);
    await session.page.$eval('#budget', (field) => {
      field.value = '480';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await session.page.waitForFunction(
      () => document.querySelector('#total-points').textContent === '480'
    );
    assert.deepEqual(await selectedSkills(), ['100402211', '201082']);
    assert.equal((await optimizerBuild()).skills, '935');
    await session.page.select('#optimize-mode', 'rating');

    // Pearlescent Danceoff can run a sprint even though its gold is mile-only.
    // Auto Generate needs that chain, but the gold alone is still off-target.
    await uploadTurn('sprint-evolution.json', {
      ...optimizerTurn,
      card_id: 104201,
      talent_level: 5,
      skill_point: 500,
      proper_distance_short: 7,
      proper_distance_mile: 3,
      skill_array: [{ skill_id: 100421, level: 3 }],
      skill_tips_array: [],
      skill_upgrade_info_array: [{ condition_id: 10420104, current_count: 1, total_count: 1 }],
    });
    await session.page.waitForSelector('[data-career-skill-id="104201211"]');
    await session.page.$eval('#auto-build-btn', (button) => button.click());
    assert.deepEqual(await selectedSkills(), ['104201211', '200962', '202042']);
    assert.equal((await optimizerBuild()).skills, '911');

    // Hints can precede the gold or awakening that includes them by many input rows.
    await uploadTurn('grouped-purchases.json', {
      ...optimizerTurn,
      card_id: 100402,
      talent_level: 5,
      skill_point: 3000,
      skill_array: [{ skill_id: 110041, level: 4 }],
      skill_tips_array: [
        { group_id: 20001, rarity: 1, level: 2 }, // Right-Handed
        { group_id: 20033, rarity: 1, level: 2 }, // Corner Adept
        { group_id: 20068, rarity: 1, level: 0 }, // Productive Plan
        { group_id: 20033, rarity: 2, level: 2 }, // Professor of Curvature
      ],
      skill_upgrade_info_array: [10040204, 10040205].map((condition_id) => ({
        condition_id,
        current_count: 1,
        total_count: 1,
      })),
    });
    for (const [mode, ready] of [
      ['rating', '#selected-list [data-skill-id="100402211"]'],
      ['aptitude-test', '#aptitude-score-pill'],
      ['team_trials', '#selected-list .team-trials'],
    ]) {
      await session.page.select('#optimize-mode', mode);
      await session.page.waitForSelector(ready, { visible: true });
      const purchases = await session.page.$$eval('#selected-list > li', (rows) => {
        const groups = [];
        for (const row of rows) {
          const id = row.querySelector('.res-name').dataset.skillId;
          if (row.classList.contains('result-primary')) groups.push([id]);
          else groups.at(-1).push(id);
        }
        return Object.fromEntries(groups.map(([id, ...included]) => [id, included]));
      });
      assert.deepEqual(purchases['200331'], ['200332'], mode + ': Professor of Curvature');
      assert.deepEqual(purchases['100402211'], ['200682'], mode + ': Queen of the Stage');
      assert.equal(purchases['200681'], undefined, mode + ': gold folded into evolution');
    }
    await session.close();

    await require('./manual-evolutions')(pageFor);

    // Required prerequisite + cheaper gold must not reduce the displayed rating.
    session = await pageFor('/optimizer', async (page) => {
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        if (!request.url().endsWith('/master/global-core.json')) {
          request.continue().catch(() => {});
          return;
        }
        request
          .respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              server: 'global',
              source: { kind: 'test' },
              skills: [
                { id: 200351, name: 'Swinging Maestro', grade_value: 400, need_skill_point: 200 },
                { id: 200352, name: 'Corner Recovery ○', grade_value: 100, need_skill_point: 100 },
                { id: 201432, name: 'Studious', grade_value: 350, need_skill_point: 150 },
              ],
            }),
          })
          .catch(() => {});
      });
    });
    const hintResults = await session.page.evaluate(async () => {
      function add(name) {
        let row = [...document.querySelectorAll('.optimizer-row')].find(
          (row) => !row.querySelector('.skill-name').value
        );
        if (!row) {
          document.querySelector('#add-row').click();
          row = [...document.querySelectorAll('.optimizer-row')].at(-1);
        }
        const input = row.querySelector('.skill-name');
        input.value = name;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return row;
      }
      document.querySelectorAll('select[id^="cfg-"]').forEach((select) => {
        if ([...select.options].some((option) => option.value === 'A')) {
          select.value = 'A';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
      const gold = add('Swinging Maestro');
      add('Studious');
      const lower = document.querySelector(`[data-row-id="${gold.dataset.lowerRowId}"]`);
      lower.querySelector('.required-skill').checked = true;
      lower.querySelector('.required-skill').dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#budget').value = '350';
      const results = [];
      for (const level of [0, 1, 2, 3, 4, 5, 0]) {
        const hint = gold.querySelector('.hint-level');
        hint.value = String(level);
        await new Promise((resolve) => {
          const observer = new MutationObserver(() => {
            observer.disconnect();
            resolve();
          });
          observer.observe(document.querySelector('#best-score'), { childList: true });
          hint.dispatchEvent(new Event('change', { bubbles: true }));
        });
        results.push({
          level,
          score: Number(document.querySelector('#best-score').textContent),
          cost: Number(gold.querySelector('.cost').value),
        });
      }
      return results;
    });
    // Studious receives the existing 1.1 A-aptitude factor: 350 * 1.1 + 100 = 485.
    assert.deepEqual(
      hintResults.map((x) => x.score),
      [485, 485, 485, 485, 485, 485, 485]
    );
    assert.deepEqual(
      hintResults.map((x) => x.cost),
      [300, 280, 260, 240, 230, 220, 300]
    );
    await session.close();

    // Use the worker (not Puppeteer's bypass) and navigate a clean URL offline.
    session = await pageFor('/calculator');
    await session.page.setBypassServiceWorker(false);
    await session.page.evaluate(() => navigator.serviceWorker.ready);
    await session.reload();
    await session.page.waitForFunction(async () => {
      const names = await caches.keys();
      const name = names.find((name) => name.startsWith('umatools-runtime-'));
      if (!name) return false;
      const runtime = await caches.open(name);
      const inputs = [
        '/assets/uma_skills.csv',
        '/assets/skills_display.json',
        '/assets/master/global-core.json',
      ];
      return (await Promise.all(inputs.map((url) => runtime.match(url)))).every(Boolean);
    });
    await session.page.setOfflineMode(true);
    await session.page.goto(base + '/calculator?offline-regression=1', {
      waitUntil: 'load',
    });
    await session.page.waitForSelector('.calculator-row');
    assert.match(await session.page.$eval('#lib-status', (e) => e.textContent), /Loaded/);
    await session.close();
    console.log(
      'Browser audit regressions passed: safe hints, URL recovery, search order/retry, modal focus, Studious G=60, server switching, required-skill hint monotonicity, offline clean routes.'
    );
  } finally {
    if (browser) await browser.close().catch((error) => console.error('Browser cleanup:', error));
    try {
      if (chrome) await chrome.kill();
    } catch (error) {
      console.error('Chrome cleanup:', error);
    }
    await fs.promises
      .rm(chromeProfile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
      .catch((error) => console.error('Browser profile cleanup:', error));
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
