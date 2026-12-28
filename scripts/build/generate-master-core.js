const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../../public/assets/master');

function generateMasterCore() {
  for (const server of ['global', 'jp']) {
    const data = JSON.parse(fs.readFileSync(path.join(root, `${server}.json`), 'utf8'));
    const skills = data.skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      grade_value: skill.grade_value,
      need_skill_point: skill.need_skill_point ?? null,
      tag_id: skill.tag_id ?? null,
      rarity: skill.rarity ?? null,
      unique_skill_id_1: skill.unique_skill_id_1 ?? null,
      icon_id: skill.icon_id ?? null,
      group_id: skill.group_id ?? null,
      group_rate: skill.group_rate ?? null,
      evolution_types: skill.evolution_types,
    }));
    fs.writeFileSync(
      path.join(root, `${server}-core.json`),
      JSON.stringify({ ...data, skills }) + '\n'
    );
  }
}

if (require.main === module) generateMasterCore();
module.exports = { generateMasterCore };
