#!/usr/bin/env python3
"""Export skill data from an installed game's SQLite master database."""

import argparse
import hashlib
import json
import os
import re
import sqlite3
import tempfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

# skill_upgrade_condition groups the IDs but doesn't include the skill predicate.
# Match only known category 290 templates. All other conditions require game progress.
SKILL_TAGS = {
    101: ("front", "Front Runner", "逃げ"),
    102: ("pace", "Pace Chaser", "先行"),
    103: ("late", "Late Surger", "差し"),
    104: ("end", "End Closer", "追込"),
    201: ("sprint", "sprint race", "短距離"),
    202: ("mile", "mile race", "マイル"),
    203: ("medium", "medium race", "中距離"),
    204: ("long", "long race", "長距離"),
    501: ("turf", "turf race", "芝"),
    502: ("dirt", "dirt race", "ダート"),
}
SKILL_CONDITIONS = {
    **{f"{en} skills": kind for kind, en, _ in SKILL_TAGS.values()},
    **{f"＜{jp}＞のスキル": kind for kind, _, jp in SKILL_TAGS.values()},
    **{f"＜{jp}＞スキル": kind for kind, _, jp in SKILL_TAGS.values()},
    "passive skills": "passive",
    "能力を引き出すスキル": "passive",
    "skills that increase velocity": "velocity",
    "速度が上がるスキル": "velocity",
    "skills that increase acceleration": "acceleration",
    "加速力が上がるスキル": "acceleration",
    "skills that increase navigation": "navigation",
    "コース取りがうまくなるスキル": "navigation",
    "skills that recover endurance": "recovery",
    "持久力が回復するスキル": "recovery",
}
EFFECT_TYPES = {9: "recovery", 22: "velocity", 27: "velocity", 28: "navigation", 31: "acceleration"}


def skill_count_condition(text):
    text = text.strip()
    if text in ('Obtain the skill "Runaway"', "スキル「大逃げ」を所持する"):
        return {"type": "runaway", "count": 1}
    if match := re.fullmatch(r"Obtain at least ([1-9]\d*) (.+)", text):
        count, label = match.groups()
    elif match := re.fullmatch(r"(.+スキル)を([1-9]\d*)個以上所持する", text):
        label, count = match.groups()
    else:
        return None
    kind = SKILL_CONDITIONS.get(label)
    return {"type": kind, "count": int(count)} if kind else None


def evolution_types(skill):
    if skill.get("disable_count_condition") or skill["grade_value"] <= 0:
        return []
    tags = set(str(skill.get("tag_id", "")).split("/"))
    kinds = [kind for tag, (kind, _, _) in SKILL_TAGS.items() if str(tag) in tags]
    if skill["id"] == 202051:
        kinds.append("runaway")
    elif skill.get("skill_category") == 0:
        kinds.append("passive")
    # A green Speed stat bonus isn't a velocity boost. Inspect the positive self
    # effects so a mixed skill can count once toward each relevant condition.
    for key, effect in skill.items():
        if not key.startswith("ability_type_") or effect not in EFFECT_TYPES:
            continue
        slot = key.removeprefix("ability_type_")
        if (
            skill.get(f"target_type_{slot}") == 1
            and skill.get(f"float_ability_value_{slot}", 0) > 0
        ):
            kinds.append(EFFECT_TYPES[effect])
    return list(dict.fromkeys(kinds))


def resolve_master(source):
    source = Path(source).resolve()
    if source.is_file():
        return source
    candidates = sorted(
        set(source.glob("*_Data/Persistent/master/master.mdb"))
        | set(source.glob("master/master.mdb"))
    )
    if len(candidates) != 1:
        raise ValueError(
            "Provide a master.mdb file or a game folder containing exactly one database"
        )
    return candidates[0]


def evolution_option(skill_id, groups, condition_text):
    option = {"skill_id": skill_id, "condition_groups": list(groups.values())}
    purchases = {}
    for alternatives in groups.values():
        for condition_id in alternatives:
            text = condition_text.get(condition_id, "")
            if rule := skill_count_condition(text):
                purchases[str(condition_id)] = rule
    if purchases:
        option["skill_conditions"] = purchases
    return option


def read_other_evolutions(database, condition_text):
    # Scenario and inherited evolutions have explicit parents instead of awakening ranks.
    options = []
    tables = {
        row[0] for row in database.execute("SELECT name FROM sqlite_master WHERE type='table'")
    }
    for table, source in (
        ("skill_upgrade_speciality", "scenario_id"),
        ("skill_upgrade_succession_skill", "card_id"),
    ):
        if table not in tables:
            continue
        for description, parent, evolution, owner in database.execute(
            f"SELECT id, base_skill_id, skill_id, {source} FROM {table} ORDER BY id"
        ):
            groups = {}
            for number, condition in database.execute(
                "SELECT num, id FROM skill_upgrade_condition WHERE description_id=? ORDER BY num, sub_num",
                (description,),
            ):
                groups.setdefault(number, []).append(condition)
            if not groups:
                raise ValueError(f"Missing conditions for evolution {evolution}")
            options.append(
                {
                    "parent_id": parent,
                    source: owner,
                    **evolution_option(evolution, groups, condition_text),
                }
            )
    return options


def read_evolution_scenarios(database, texts):
    tables = {
        row[0] for row in database.execute("SELECT name FROM sqlite_master WHERE type='table'")
    }
    if "skill_upgrade_speciality" not in tables:
        return {}
    scenarios = {
        str(key): {"name": texts[237][key], "limit": limit, "alternatives": {}}
        for key, limit in database.execute("SELECT id, skill_upgrade_num FROM single_mode_scenario")
        if limit
    }
    # Scenario goals can also substitute for a character's usual awakening
    # requirements. These do not use up a scenario evolution slot.
    for key, rank, condition_id in database.execute(
        "SELECT scenario_id, rank, id FROM skill_up_scenario_condition ORDER BY id"
    ):
        scenario = scenarios.setdefault(
            str(key), {"name": texts[237][key], "limit": 0, "alternatives": {}}
        )
        scenario["alternatives"].setdefault(str(rank), []).append(texts[326][condition_id].strip())
    return scenarios


def read_career_card_skills(database, condition_text=None):
    career_card_skills = {}
    for card_id, set_id, skill_id, need_rank, rarity in database.execute(
        """
        SELECT c.id, c.available_skill_set_id, a.skill_id, a.need_rank, s.rarity
        FROM card_data c
        LEFT JOIN available_skill_set a ON a.available_skill_set_id = c.available_skill_set_id
        LEFT JOIN skill_data s ON s.id = a.skill_id
        ORDER BY c.id, a.need_rank, a.skill_id
        """
    ):
        offers = career_card_skills.setdefault(str(card_id), [])
        if not set_id:
            continue
        if rarity not in (1, 2) or not isinstance(need_rank, int) or need_rank < 0:
            raise ValueError(f"Invalid purchase skill set for card {card_id}")
        offers.append({"skill_id": skill_id, "need_rank": need_rank})
    if not career_card_skills:
        raise ValueError("Refusing to publish an empty career card catalog")
    # Older releases predate evolution skills.
    if not database.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='skill_upgrade_description'"
    ).fetchone():
        return career_card_skills
    # The description rank identifies the card's awakening gold, including alternate evolutions.
    # Each numbered requirement must be satisfied; its sub-numbers are alternative conditions.
    by_card_and_skill = {
        (int(card_id), offer["skill_id"]): offer
        for card_id, offers in career_card_skills.items()
        for offer in offers
    }
    conditions = {}
    for card_id, parent, evolution, rarity, number, condition_id in database.execute(
        """
        SELECT d.card_id, gold.id, d.skill_id, s.rarity, cond.num, cond.id
        FROM skill_upgrade_description d
        LEFT JOIN card_data c ON c.id = d.card_id
        LEFT JOIN available_skill_set a
          ON a.available_skill_set_id = c.available_skill_set_id AND a.need_rank = d.rank
        LEFT JOIN skill_data gold ON gold.id = a.skill_id AND gold.rarity = 2
        LEFT JOIN skill_data s ON s.id = d.skill_id
        LEFT JOIN skill_upgrade_condition cond ON cond.description_id = d.id
        ORDER BY d.card_id, d.id, cond.num, cond.sub_num
        """
    ):
        if (card_id, parent) not in by_card_and_skill or rarity != 6 or not condition_id:
            raise ValueError(f"Invalid evolution {evolution} for card {card_id}")
        groups = conditions.setdefault((card_id, parent, evolution), {})
        groups.setdefault(number, []).append(condition_id)
    for (card_id, parent, evolution), groups in conditions.items():
        option = evolution_option(evolution, groups, condition_text or {})
        by_card_and_skill[(card_id, parent)].setdefault("evolutions", []).append(option)
    return career_card_skills


def export_master(source, server, output_dir, provenance=None):
    master = resolve_master(source)
    # SQLite backup gives a consistent read, including any committed WAL contents.
    # Never open the installed database for writing.
    with tempfile.TemporaryDirectory(prefix="umatools-master-") as temporary:
        snapshot = Path(temporary) / "master.mdb"
        with closing(sqlite3.connect(master.as_uri() + "?mode=ro", uri=True)) as original:
            with closing(sqlite3.connect(snapshot)) as copy:
                original.backup(copy)
        digest = hashlib.sha256(snapshot.read_bytes()).hexdigest()
        with closing(sqlite3.connect(snapshot.as_uri() + "?mode=ro", uri=True)) as database:
            database.row_factory = sqlite3.Row
            columns = {row[1] for row in database.execute("PRAGMA table_info(skill_data)")}
            if not {"id", "grade_value", "rarity"}.issubset(columns):
                raise ValueError("Database is missing required skill_data columns")
            texts = {47: {}, 48: {}, 237: {}, 290: {}, 326: {}}
            for row in database.execute(
                'SELECT category, "index", text FROM text_data WHERE category IN (47, 48, 237, 290, 326)'
            ):
                texts[row[0]][row[1]] = row[2]
            costs = dict(
                database.execute("SELECT id, need_skill_point FROM single_mode_skill_need_point")
            )
            skills = []
            for row in database.execute("SELECT * FROM skill_data ORDER BY id"):
                skill = dict(row)
                skill.update(
                    name=texts[47].get(row["id"], ""),
                    description=texts[48].get(row["id"], ""),
                    need_skill_point=costs.get(row["id"]),
                    evolution_types=evolution_types(skill),
                )
                skills.append(skill)
            if not skills or not any(skill["name"] for skill in skills):
                raise ValueError("Refusing to publish an empty or unnamed skill catalog")
            career_card_skills = read_career_card_skills(database, texts[290])
            other_evolutions = read_other_evolutions(database, texts[290])
            scenarios = read_evolution_scenarios(database, texts)
            condition_text = {
                str(key): text.strip()
                for key, text in texts[290].items()
                if text and not skill_count_condition(text)
            }

    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    target = output_dir / f"{server}.json"
    same_source = None
    if target.exists():
        previous = json.loads(target.read_text(encoding="utf-8"))
        if (
            previous.get("schema_version") == 1
            and previous.get("source", {}).get("sha256") == digest
            and all(
                previous.get("source", {}).get(key) == value
                for key, value in (provenance or {}).items()
            )
        ):
            if (
                previous.get("career_card_skills") == career_card_skills
                and previous.get("other_evolutions") == other_evolutions
                and previous.get("evolution_scenarios") == scenarios
                and previous.get("evolution_condition_text") == condition_text
                and previous.get("skills") == skills
            ):
                return target, len(skills), False
            same_source = previous["source"]
    payload = {
        "schema_version": 1,
        "server": server,
        "source": {
            "kind": "game-master",
            "sha256": digest,
            "hash_scope": "sqlite-backup",
            "file_modified_at": datetime.fromtimestamp(
                master.stat().st_mtime, timezone.utc
            ).isoformat(),
            "imported_at": datetime.now(timezone.utc).isoformat(),
            "game_version": None,
        },
        "skill_count": len(skills),
        "skills": skills,
        "career_card_skills": career_card_skills,
        "other_evolutions": other_evolutions,
        "evolution_scenarios": scenarios,
        "evolution_condition_text": condition_text,
    }
    payload["source"].update(provenance or {})
    if same_source:
        payload["source"] = same_source
    # Replace only after the entire validated snapshot is written successfully.
    fd, temporary_name = tempfile.mkstemp(dir=output_dir, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
            json.dump(payload, stream, ensure_ascii=False, separators=(",", ":"))
            stream.write("\n")
        os.replace(temporary_name, target)
    finally:
        Path(temporary_name).unlink(missing_ok=True)
    return target, len(skills), True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--global", dest="global_source", help="Global master.mdb or game directory"
    )
    parser.add_argument("--jp", dest="jp_source", help="JP master.mdb or game directory")
    parser.add_argument("--out", type=Path, default=ROOT / "public/assets/master")
    args = parser.parse_args()
    if not args.global_source and not args.jp_source:
        parser.error("Provide --global and/or --jp; server identity is explicit, never guessed")
    for server, source in (("global", args.global_source), ("jp", args.jp_source)):
        if source:
            target, count, changed = export_master(source, server, args.out)
            print(f"{server}: {count} skills, {'updated' if changed else 'unchanged'}: {target}")


if __name__ == "__main__":
    main()
