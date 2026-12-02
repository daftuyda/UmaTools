// Resolve learned career skill IDs against the selected server's game data.
(function (root, factory) {
  if (typeof module === 'object' && module.exports)
    module.exports = factory(require('./skill-data'));
  else root.CareerSkillLibrary = factory(root.SkillData);
})(typeof window === 'undefined' ? globalThis : window, function (skillData) {
  'use strict';

  const styles = { 101: 'front', 102: 'pace', 103: 'late', 104: 'end' };
  const distances = { 201: 'sprint', 202: 'mile', 203: 'medium', 204: 'long' };

  function categoryFor(skill, metadata, inherited) {
    if (inherited) return 'ius';
    if (skill.rarity === 6) return 'evo';
    if (skill.rarity === 2) return 'gold';
    const icon = skill.icon_id || metadata?.iconid;
    if (icon >= 30000 && icon < 40000) return 'red';
    if (icon % 10 === 4) return 'purple';
    if (icon >= 10000 && icon < 20000) return 'green';
    if (icon === 20021) return 'blue';
    const effects = (metadata?.condition_groups || []).flatMap((group) => group.effects || []);
    if (effects.some(({ type }) => type === 9)) return 'blue';
    if (effects.some(({ type }) => (type >= 1 && type <= 6) || [32, 501, 502, 503].includes(type)))
      return 'green';
    return 'yellow';
  }

  function build(catalogSkills, entries, region) {
    const result = new Map();
    const metadata = new Map();
    for (const entry of entries || []) {
      metadata.set(entry.id, entry);
      const gene = entry.gene_version;
      if (gene && !metadata.has(gene.id)) metadata.set(gene.id, gene);
    }
    for (const skill of catalogSkills || []) {
      // Validates learned rarity, regional grade and complete master tags. A
      // native unique has its own star/level bonus and must not enter this map.
      const good = skillData.estimateLibraryRating(skill, region);
      if (good === null) continue;
      const entry = metadata.get(skill.id);
      const parentId = skill.unique_skill_id_1 || entry?.parent_skills?.[0];
      const parent = metadata.get(parentId);
      const localizedName =
        (region === 'global' && skill.name) || entry?.name_en || parent?.name_en || '';
      const unofficial = entry?.enname || parent?.enname || '';
      const jpName = (region === 'jp' && skill.name) || entry?.jpname || parent?.jpname || '';
      const name = localizedName || unofficial || jpName;
      if (!name) continue;
      const tags = skill.tag_id.split('/').map(Number);
      const styleRoles = [...new Set(tags.map((tag) => styles[tag]).filter(Boolean))];
      const distanceRoles = [...new Set(tags.map((tag) => distances[tag]).filter(Boolean))];
      const groups = Number(styleRoles.length > 0) + Number(distanceRoles.length > 0);
      const base = skill.grade_value;
      const bucket = (factor) => skillData.aptitude(base, Array(groups).fill(factor));
      result.set(skill.id, {
        skillId: skill.id,
        name,
        jpName,
        aliasNames: [
          ...new Set(
            [unofficial, entry?.name_en].filter((alias) => alias && alias !== localizedName)
          ),
        ],
        localizedName,
        score: { base, good, average: bucket(0.9), bad: bucket(0.8), terrible: bucket(0.7) },
        checkType: [...styleRoles, ...distanceRoles].join('/'),
        category: categoryFor(skill, entry, Boolean(parentId || entry?.inherited)),
      });
    }
    return result;
  }

  return { build };
});
