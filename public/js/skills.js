(function () {
  'use strict';

  var SERVER_PREF_KEY = 'umatoolsServer';
  var PREFERRED_ORDER = [
    'golden',
    'gold',
    'yellow',
    'blue',
    'green',
    'red',
    'purple',
    'evo',
    'ius',
  ];
  var CATEGORY_LABELS = {
    golden: 'Gold',
    gold: 'Gold',
    yellow: 'Yellow',
    blue: 'Blue',
    green: 'Green',
    red: 'Red',
    purple: 'Purple',
    evo: 'Evo',
    ius: 'Unique',
    orange: 'Unique',
  };
  var CATEGORY_CSS = {
    golden: 'cat-golden',
    gold: 'cat-gold',
    yellow: 'cat-yellow',
    blue: 'cat-blue',
    green: 'cat-green',
    red: 'cat-red',
    purple: 'cat-purple',
    evo: 'cat-evo',
    ius: 'cat-ius',
    orange: 'cat-orange',
  };

  // ── State ──
  var allSkills = [];
  var filteredSkills = [];
  var categories = [];
  var activeCategory = 'all';
  var searchQuery = '';
  var sortCol = 'efficiency';
  var sortDir = 'desc';
  var catalogSource = null;
  var currentServer = 'global';
  var searchInput, filtersEl, countEl, tableWrap, virtualScroll;

  var DESKTOP_ROW_HEIGHT = 48;
  var MOBILE_ROW_HEIGHT = 104;

  function getRowHeight() {
    return window.matchMedia && window.matchMedia('(max-width: 640px)').matches
      ? MOBILE_ROW_HEIGHT
      : DESKTOP_ROW_HEIGHT;
  }

  // ── Helpers ──
  function normalize(str) {
    return (str || '').toString().trim().toLowerCase();
  }

  function t(key, vars) {
    return typeof window.t === 'function' ? window.t(key, vars) : key;
  }

  function getSkillLanguage() {
    try {
      return (localStorage.getItem(SERVER_PREF_KEY) || '').trim().toLowerCase() === 'jp'
        ? 'jp'
        : 'en';
    } catch {
      return 'en';
    }
  }

  function debounce(fn, ms) {
    var timer;
    return function () {
      clearTimeout(timer);
      timer = setTimeout(fn, ms);
    };
  }

  function sortCategorySet(catSet) {
    return Array.from(catSet).sort(function (a, b) {
      var ia = PREFERRED_ORDER.indexOf(a),
        ib = PREFERRED_ORDER.indexOf(b);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      return a.localeCompare(b);
    });
  }

  function getEffectTypes(entry) {
    var types = [];
    var groups = Array.isArray(entry && entry.condition_groups) ? entry.condition_groups : [];
    groups.forEach(function (group) {
      (group.effects || []).forEach(function (effect) {
        if (effect && effect.type != null && types.indexOf(effect.type) === -1)
          types.push(effect.type);
      });
    });
    return types;
  }

  function categoryFor(entry) {
    var rarity = Number(entry && entry.rarity);
    if (rarity === 6) return 'evo';
    if (rarity === 3 || rarity === 4 || rarity === 5) return 'ius';
    if (rarity === 2) return 'gold';

    var iconid = Number(entry && entry.iconid);
    if (Number.isFinite(iconid)) {
      if (iconid >= 30000 && iconid < 40000) return 'red';
      if (iconid % 10 === 4) return 'purple';
      if (iconid >= 10000 && iconid < 20000) return 'green';
      if (iconid === 20021) return 'blue';
    }

    var effects = getEffectTypes(entry);
    if (effects.indexOf(9) !== -1) return 'blue';
    if (
      effects.some(function (type) {
        return (
          (type >= 1 && type <= 6) || type === 32 || type === 501 || type === 502 || type === 503
        );
      })
    ) {
      return 'green';
    }
    return 'yellow';
  }

  // A single inherited purchase can be shared by several native forms.
  function indexMetadata(entries) {
    const byId = new Map();
    for (const entry of entries) {
      byId.set(entry.id, entry);
      const gene = entry.gene_version;
      if (gene && !byId.has(gene.id)) byId.set(gene.id, gene);
    }
    return byId;
  }

  function buildRows(catalog, entries, server) {
    const metadata = indexMetadata(entries);
    const purchaseCosts = window.SkillData.libraryPurchaseCosts?.(catalog?.skills || []);
    const details = [];
    const rows = [];
    const records = catalog ? catalog.skills : Array.from(metadata.values());
    for (const record of records) {
      const source = catalog ? record : null;
      const entry = metadata.get(record.id) || {};
      const parentId = source?.unique_skill_id_1 ?? entry.parent_skills?.[0];
      const parent = metadata.get(parentId);
      if (!catalog && server === 'global' && !(entry.name_en || parent?.name_en)) continue;
      const rarity = source?.rarity ?? entry.rarity;
      const inherited = !!(parentId ?? entry.inherited);
      const native = !inherited && [3, 4, 5].includes(rarity);
      const form = inherited
        ? rarity === 6
          ? 'inheritedEvo'
          : 'inherited'
        : native
          ? 'native'
          : '';
      const english =
        (server === 'global' && source?.name) ||
        entry.name_en ||
        entry.enname ||
        parent?.name_en ||
        parent?.enname ||
        entry.name;
      const japanese = (server === 'jp' && source?.name) || entry.jpname || parent?.jpname;
      const name = english || japanese || 'Skill #' + record.id;
      const detail = {
        ...entry,
        id: record.id,
        rarity,
        iconid: source?.icon_id ?? entry.iconid,
        name_en: english || '',
        jpname: japanese || '',
        cost: source?.need_skill_point ?? null,
      };
      // The popup indexes this regional list by ID. A nested copy could overwrite
      // a separately indexed form or introduce records from the other server.
      delete detail.gene_version;
      details.push(detail);
      const base = source?.grade_value ?? null;
      const score = source
        ? (window.SkillData.estimateLibraryRating?.(source, server) ?? null)
        : null;
      const cost = detail.cost;
      const totalCost = purchaseCosts?.get(record.id);
      rows.push({
        id: String(record.id),
        name,
        jpName: japanese,
        form,
        category: form ? 'ius' : categoryFor(detail),
        base,
        score,
        cost,
        efficiency: score != null && totalCost > 0 ? score / totalCost : null,
        searchText: normalize(
          [
            record.id,
            name,
            japanese,
            entry.name_en,
            entry.enname,
            entry.jpname,
            entry.name,
            parent?.enname,
            parent?.jpname,
          ]
            .filter(Boolean)
            .join(' ')
        ),
      });
    }
    if (window.SkillPopup?.setLibrarySkills) window.SkillPopup.setLibrarySkills(details);
    else window.__skillsAllData = details;
    return rows;
  }

  async function loadLibrary() {
    const server = getSkillLanguage() === 'jp' ? 'jp' : 'global';
    const [catalog, entries] = await Promise.all([
      window.SkillData.master(server),
      window.SkillData.json('/assets/skills_display.json')
        .catch(() => window.SkillData.json('/assets/skills_all.json'))
        .catch(() => []),
    ]);
    if (server !== (getSkillLanguage() === 'jp' ? 'jp' : 'global')) return;
    currentServer = server;
    catalogSource = catalog?.source || null;
    allSkills = buildRows(catalog, Array.isArray(entries) ? entries : [], server);
    categories = sortCategorySet(new Set(allSkills.map((skill) => skill.category)));
    activeCategory = categories[0] || 'all';
    renderSource();
    renderFilters();
    refresh();
  }

  function clearLibraryOnSwitch() {
    allSkills = [];
    categories = [];
    if (virtualScroll) virtualScroll.destroy();
    virtualScroll = null;
    filteredSkills = [];
    tableWrap.textContent = t('skills.loading');
    filtersEl.textContent = '';
    countEl.textContent = '';
    const source = document.getElementById('skill-data-source');
    if (source) source.textContent = '';
  }

  function renderSource() {
    const el = document.getElementById('skill-data-source');
    if (!el) return;
    const server = currentServer === 'jp' ? 'JP' : 'Global';
    const version = catalogSource?.game_version;
    const date = (catalogSource?.imported_at || '').slice(0, 10);
    el.textContent = version
      ? t('skills.gameData', { server, version })
      : date
        ? t('skills.gameImport', { server, date })
        : t('skills.gameUnavailable', { server });
  }

  function displayName(skill) {
    return (window.I18n?.getLang() === 'ja' && skill.jpName) || skill.name;
  }

  function applyFilterAndSort() {
    const query = normalize(searchQuery);
    filteredSkills = allSkills.filter(
      (skill) =>
        (activeCategory === 'all' || skill.category === activeCategory) &&
        skill.searchText.includes(query)
    );
    filteredSkills.sort((a, b) => {
      const direction = sortDir === 'asc' ? 1 : -1;
      if (sortCol === 'name') return direction * displayName(a).localeCompare(displayName(b));
      if (sortCol === 'type')
        return direction * (a.form || a.category).localeCompare(b.form || b.category);
      const left = a[sortCol],
        right = b[sortCol];
      if (left == null || right == null) return Number(left == null) - Number(right == null);
      return direction * (left - right);
    });
  }

  // ── Render ──
  function escapeHtml(str) {
    var div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function escapeAttr(str) {
    return escapeHtml(str).replace(/"/g, '&quot;');
  }

  function renderFilters() {
    if (!filtersEl) return;
    var html =
      '<button class="skills-filter-btn' +
      (activeCategory === 'all' ? ' active' : '') +
      '" data-cat="all">' +
      t('skills.allTypes') +
      '</button>';
    categories.forEach(function (cat) {
      var label = CATEGORY_LABELS[cat] || cat;
      html +=
        '<button class="skills-filter-btn' +
        (activeCategory === cat ? ' active' : '') +
        '" data-cat="' +
        cat +
        '">' +
        escapeHtml(label) +
        '</button>';
    });
    filtersEl.innerHTML = html;
  }

  function renderSkillRow(skill) {
    var wrapper = document.createElement('div');
    var catCls = CATEGORY_CSS[skill.category] || '';
    wrapper.className = 'virtual-row' + (catCls ? ' ' + catCls : '');

    var catLabel = skill.form
      ? t('skills.' + skill.form)
      : CATEGORY_LABELS[skill.category] || skill.category;
    var costStr = skill.cost != null ? String(skill.cost) : '\u2014';
    var effStr = skill.efficiency != null ? skill.efficiency.toFixed(2) : '\u2014';
    var effCls = skill.efficiency >= 2 ? 'eff-high' : skill.efficiency >= 1 ? 'eff-mid' : 'eff-low';
    var triggerAttr =
      skill.id != null && skill.id !== ''
        ? 'data-skill-id="' + escapeAttr(skill.id) + '"'
        : 'data-skill-name="' + escapeAttr(skill.name) + '"';

    wrapper.innerHTML =
      '<div class="virtual-row-inner">' +
      '<div class="col-name"><span ' +
      triggerAttr +
      ' tabindex="0" role="button">' +
      escapeHtml(displayName(skill)) +
      '</span></div>' +
      '<div class="col-type" data-label="' +
      escapeAttr(t('skills.type')) +
      '"><span class="skill-cat-pill ' +
      catCls +
      '">' +
      escapeHtml(catLabel) +
      '</span></div>' +
      '<div class="col-cost" data-label="' +
      escapeAttr(t('skills.cost')) +
      '">' +
      costStr +
      '</div>' +
      '<div class="col-base" data-label="' +
      escapeAttr(t('skills.baseRating')) +
      '">' +
      (skill.base ?? '\u2014') +
      '</div>' +
      '<div class="col-score" data-label="' +
      escapeAttr(t('skills.score')) +
      '">' +
      (skill.score ?? '\u2014') +
      '</div>' +
      '<div class="col-eff ' +
      effCls +
      '" data-label="' +
      escapeAttr(t('skills.efficiency')) +
      '">' +
      effStr +
      '</div>' +
      '</div>';

    return wrapper;
  }

  function renderTable() {
    if (!tableWrap) return;

    var cols = [
      { key: 'name', label: t('skills.name'), cls: 'col-name' },
      { key: 'type', label: t('skills.type'), cls: 'col-type' },
      { key: 'cost', label: t('skills.cost'), cls: 'col-cost' },
      { key: 'base', label: t('skills.baseRating'), cls: 'col-base' },
      { key: 'score', label: t('skills.score'), cls: 'col-score' },
      { key: 'efficiency', label: t('skills.efficiency'), cls: 'col-eff' },
    ];

    if (!filteredSkills.length) {
      if (virtualScroll) {
        virtualScroll.destroy();
        virtualScroll = null;
      }
      tableWrap.innerHTML = '<div class="skills-empty">' + t('skills.noResults') + '</div>';
      if (countEl) countEl.textContent = t('skills.skillCount', { count: 0 });
      return;
    }

    // Build table header
    var html =
      '<div class="skills-table-container"><div class="skills-table-header"><div class="header-row">';
    cols.forEach(function (col) {
      var sortCls = '';
      if (sortCol === col.key) sortCls = sortDir === 'asc' ? ' sorted-asc' : ' sorted-desc';
      html +=
        '<div class="' +
        col.cls +
        sortCls +
        '" data-sort="' +
        col.key +
        '">' +
        escapeHtml(col.label) +
        '</div>';
    });
    html += '</div></div><div class="skills-table-body" id="skillTableBody"></div></div>';

    tableWrap.innerHTML = html;

    // Initialize virtual scroll
    var bodyEl = document.getElementById('skillTableBody');
    if (!bodyEl) return;

    // Destroy existing virtual scroll if any
    if (virtualScroll) {
      virtualScroll.destroy();
      virtualScroll = null;
    }

    // Use VirtualScroll only for large lists (>50 items)
    if (filteredSkills.length > 50 && typeof VirtualScroll === 'function') {
      virtualScroll = new VirtualScroll({
        container: bodyEl,
        items: filteredSkills,
        renderItem: renderSkillRow,
        itemHeight: getRowHeight(),
        bufferSize: 5,
      });
    } else {
      // For small lists, render all items directly
      bodyEl.style.position = 'relative';
      filteredSkills.forEach(function (skill, idx) {
        var row = renderSkillRow(skill, idx);
        row.style.position = 'relative';
        row.style.top = 'auto';
        bodyEl.appendChild(row);
      });
    }

    if (countEl) countEl.textContent = t('skills.skillCount', { count: filteredSkills.length });
  }

  function refresh() {
    applyFilterAndSort();
    renderTable();
  }

  function onSearch() {
    searchQuery = searchInput.value;
    refresh();
  }

  function onFilterClick(e) {
    const button = e.target.closest('.skills-filter-btn');
    if (!button || button.dataset.cat === activeCategory) return;
    activeCategory = button.dataset.cat;
    renderFilters();
    refresh();
  }

  function onHeaderClick(e) {
    var th = e.target.closest('th[data-sort]');
    var headerDiv = e.target.closest('[data-sort]');
    var target = th || headerDiv;
    if (!target) return;
    var col = target.getAttribute('data-sort');
    if (sortCol === col) {
      sortDir = sortDir === 'asc' ? 'desc' : 'asc';
    } else {
      sortCol = col;
      sortDir = col === 'name' || col === 'type' ? 'asc' : 'desc';
    }
    refresh();
  }

  // ── Init ──
  async function init() {
    searchInput = document.getElementById('skillSearch');
    filtersEl = document.getElementById('skillFilters');
    countEl = document.getElementById('skillCount');
    tableWrap = document.getElementById('skillTableWrap');

    if (searchInput) {
      searchInput.addEventListener('input', debounce(onSearch, 180));
    }
    if (filtersEl) {
      filtersEl.addEventListener('click', onFilterClick);
    }
    if (tableWrap) {
      tableWrap.addEventListener('click', onHeaderClick);
    }

    window.addEventListener('umatools:server-change', clearLibraryOnSwitch);
    const ready = loadLibrary();
    window.SkillData.onServerChange(loadLibrary, ready);
    await ready;

    // Rebuild the virtual list when rotating a device or crossing the mobile breakpoint,
    // because mobile skill cards intentionally use a taller row height.
    if (window.matchMedia) {
      var rowLayoutQuery = window.matchMedia('(max-width: 640px)');
      var handleRowLayoutChange = function () {
        renderTable();
      };
      if (typeof rowLayoutQuery.addEventListener === 'function') {
        rowLayoutQuery.addEventListener('change', handleRowLayoutChange);
      } else if (typeof rowLayoutQuery.addListener === 'function') {
        rowLayoutQuery.addListener(handleRowLayoutChange);
      }
    }

    window.addEventListener('i18n:changed', function () {
      renderSource();
      renderFilters();
      refresh();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
