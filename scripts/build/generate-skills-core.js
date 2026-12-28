#!/usr/bin/env node
// Generate the optimizer index and the richer metadata used by the display tools.
const fs = require('fs');
const path = require('path');

const INPUT = path.join(__dirname, '..', '..', 'public', 'assets', 'skills_all.json');
const OUTPUT = path.join(__dirname, '..', '..', 'public', 'assets', 'skills_core.json');
const DISPLAY = path.join(__dirname, '..', '..', 'public', 'assets', 'skills_display.json');

function slimGeneVersion(gv) {
  if (!gv || typeof gv !== 'object') return undefined;
  const slim = {};
  if (gv.id != null) slim.id = gv.id;
  if (gv.name) slim.name = gv.name;
  if (gv.name_en) slim.name_en = gv.name_en;
  if (gv.enname) slim.enname = gv.enname;
  if (gv.jpname) slim.jpname = gv.jpname;
  if (gv.cost != null) slim.cost = gv.cost;
  if (Array.isArray(gv.parent_skills) && gv.parent_skills.length) {
    slim.parent_skills = gv.parent_skills;
  }
  return Object.keys(slim).length ? slim : undefined;
}

// Preserve every alias and the English condition overrides for Team Trials.
// All consumers prefer desc_en and only consult endesc as a fallback.
function serializeDisplaySkills(data) {
  return JSON.stringify(data, function (key, value) {
    if (key === 'loc') return value?.en ? { en: value.en } : undefined;
    if (key === 'desc_ko' || key === 'desc_tw' || key === 'tid') return undefined;
    if (key === 'endesc' && this.desc_en) return undefined;
    return value;
  });
}

function generateSkillsCore() {
  if (!fs.existsSync(INPUT)) {
    console.log('skills_all.json not found, skipping core generation');
    return;
  }

  const data = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
  if (!Array.isArray(data)) {
    throw new Error('skills_all.json is not an array');
  }

  const core = data.map(entry => {
    const slim = {};
    if (entry.id != null) slim.id = entry.id;
    if (entry.name) slim.name = entry.name;
    if (entry.name_en) slim.name_en = entry.name_en;
    if (entry.enname) slim.enname = entry.enname;
    if (entry.jpname) slim.jpname = entry.jpname;
    if (entry.cost != null) slim.cost = entry.cost;
    if (entry.rarity != null) slim.rarity = entry.rarity;
    if (Array.isArray(entry.type) && entry.type.length) slim.type = entry.type;
    if (Array.isArray(entry.versions) && entry.versions.length) slim.versions = entry.versions;
    if (Array.isArray(entry.parent_skills) && entry.parent_skills.length) {
      slim.parent_skills = entry.parent_skills;
    }
    const gv = slimGeneVersion(entry.gene_version);
    if (gv) slim.gene_version = gv;
    return slim;
  });

  const json = JSON.stringify(core);
  fs.writeFileSync(OUTPUT, json);

  const inputSize = fs.statSync(INPUT).size;
  const outputSize = fs.statSync(OUTPUT).size;
  const pct = Math.round((1 - outputSize / inputSize) * 100);
  console.log(`skills_core.json: ${inputSize} -> ${outputSize} bytes (${pct}% reduction)`);

  const display = serializeDisplaySkills(data);
  fs.writeFileSync(DISPLAY, display);
  console.log(`skills_display.json: ${inputSize} -> ${Buffer.byteLength(display)} bytes`);
}

if (require.main === module) generateSkillsCore();
module.exports = { generateSkillsCore, serializeDisplaySkills };
