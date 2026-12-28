import json
import runpy
import shutil
import sqlite3
import subprocess
import tempfile
import unittest
from io import BytesIO
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parents[2]


class BundledApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temporary = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        cls.bundle = Path(temporary.name).resolve()
        cls.assets = cls.bundle / "runtime-assets"
        subprocess.run(
            [
                "node",
                "-e",
                "require('./scripts/build/prepare-api-assets.js').prepareApiAssets("
                "{outputDir: process.argv[1]})",
                str(cls.assets),
            ],
            cwd=PROJECT_ROOT,
            check=True,
            capture_output=True,
            text=True,
        )
        api = cls.bundle / "api" / "[...path].py"
        api.parent.mkdir()
        shutil.copy2(PROJECT_ROOT / "api" / api.name, api)
        cls.namespace = runpy.run_path(str(api))
        cls.client = cls.enterClassContext(TestClient(cls.namespace["app"]))

    def test_runtime_assets_work_without_public_directory(self):
        self.assertFalse((self.bundle / "public").exists())
        self.assertEqual(self.namespace["ASSETS"], self.assets)
        self.assertTrue((self.assets / "fonts" / "OFL.txt").is_file())

    def test_all_og_pages_and_route_aliases(self):
        for page in self.namespace["OG_PAGES"]:
            image_bytes = None
            for target in (
                f"/api/og?page={page}",
                f"/api/og/{page}.png",
                f"/api/og/v1/{page}.png",
            ):
                with self.subTest(target=target):
                    response = self.client.get(target)
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.headers["content-type"], "image/png")
                    self.assertIn("s-maxage=604800", response.headers["cache-control"])
                    self.assertGreater(len(response.content), 10 * 1024)
                    with Image.open(BytesIO(response.content)) as image:
                        self.assertEqual(image.format, "PNG")
                        self.assertEqual(image.size, (1200, 630))
                        image.verify()
                    if image_bytes is None:
                        image_bytes = response.content
                    self.assertEqual(response.content, image_bytes)
                    head = self.client.head(target)
                    self.assertEqual(head.status_code, 200)
                    self.assertEqual(head.headers["content-type"], "image/png")
                    self.assertEqual(int(head.headers["content-length"]), len(image_bytes))
                    self.assertEqual(head.content, b"")

    def test_unknown_og_page_is_not_a_server_error(self):
        for target in (
            "/api/og?page=unknown-page",
            "/api/og/unknown-page.png",
            "/api/og/v1/unknown-page.png",
        ):
            for method in (self.client.get, self.client.head):
                with self.subTest(target=target, method=method.__name__):
                    self.assertEqual(method(target).status_code, 404)

    def test_event_search_bounds(self):
        for params in (
            {"event_name": ""},
            {"event_name": " "},
            {"event_name": "a" * 201},
            {"event_name": "test", "limit": -1},
            {"event_name": "test", "limit": 0},
            {"event_name": "test", "limit": 21},
        ):
            self.assertEqual(self.client.get("/api/event_by_name", params=params).status_code, 422)

    def test_compact_master_catalog(self):
        fields = {
            "id",
            "name",
            "grade_value",
            "need_skill_point",
            "tag_id",
            "rarity",
            "unique_skill_id_1",
            "icon_id",
            "group_id",
            "group_rate",
            "evolution_types",
        }
        for server in ("global", "jp"):
            with self.subTest(server=server):
                response = self.client.get(f"/api/data/v1/{server}/catalog")
                self.assertEqual(response.status_code, 200)
                data = response.json()
                self.assertEqual(data["server"], server)
                self.assertEqual(len(data["skills"]), data["skill_count"])
                self.assertEqual(set(data["skills"][0]), fields)
                maru = data["career_card_skills"]["100402"]
                maven = next(entry for entry in maru if entry["skill_id"] == 200681)
                self.assertEqual(
                    maven["evolutions"][0]["skill_conditions"],
                    {"10040205": {"type": "mile", "count": 2}},
                )
                static = PROJECT_ROOT / "public/assets/master" / f"{server}-core.json"
                self.assertEqual(data, json.loads(static.read_text(encoding="utf-8")))

    def test_master_pages_keep_order_and_filter_before_pagination(self):
        for server in ("global", "jp"):
            with self.subTest(server=server):
                url = f"/api/data/v1/{server}/skills"
                source = self.assets / "master" / f"{server}.json"
                skills = json.loads(source.read_text(encoding="utf-8"))["skills"]
                page = self.client.get(url, params={"offset": 83, "limit": 1000})
                self.assertEqual(page.status_code, 200)
                self.assertEqual(page.json()["total"], len(skills))
                self.assertEqual(page.json()["skills"], skills[83:1083])
                query = skills[0]["name"][:1].swapcase()
                matching = [s for s in skills if query.casefold() in s["name"].casefold()]
                page = self.client.get(url, params={"q": query, "offset": 1, "limit": 3}).json()
                self.assertEqual(page["total"], len(matching))
                self.assertEqual(page["skills"], matching[1:4])
                self.assertEqual(self.client.get(url, params={"limit": 1001}).status_code, 422)

    def test_master_responses_follow_the_bundled_snapshot(self):
        source = self.assets / "master/global.json"
        original = source.read_bytes()
        urls = ["/api/data/v1/global/catalog", "/api/data/v1/global/skills?limit=1"]
        before = [self.client.get(url).content for url in urls]
        try:
            snapshot = json.loads(original)
            snapshot["skills"][0]["name"] = "Updated skill"
            source.write_text(json.dumps(snapshot), encoding="utf-8")
            for url in urls:
                self.assertEqual(self.client.get(url).json()["skills"][0]["name"], "Updated skill")
            source.unlink()
            for url in urls:
                self.assertEqual(self.client.get(url).status_code, 503)
        finally:
            source.write_bytes(original)
        self.assertEqual([self.client.get(url).content for url in urls], before)

    def test_event_data_is_available_in_the_bundle(self):
        response = self.client.get("/api/events")
        self.assertEqual(response.status_code, 200)
        events = response.json()["events"]
        self.assertGreater(len(events), 0)
        match = self.client.get("/api/event_by_name", params={"event_name": events[0]})
        self.assertEqual(match.status_code, 200)
        self.assertEqual(match.json()["match"]["event_name"], events[0])
        self.assertEqual(match.json()["match"]["score"], 100)

    def test_master_data_is_available_without_public_directory(self):
        for server in ("global", "jp"):
            with self.subTest(server=server):
                status = self.client.get(f"/api/data/v1/{server}/status")
                self.assertEqual(status.status_code, 200)
                self.assertEqual(status.json()["server"], server)
                self.assertIn(status.json()["source"]["kind"], ("game-master", "cdn-master"))
                self.assertEqual(len(status.json()["source"]["sha256"]), 64)
                self.assertNotIn("skills", status.json())
                response = self.client.get(f"/api/data/v1/{server}/skills/201432")
                self.assertEqual(response.status_code, 200)
                skill = response.json()["skill"]
                self.assertEqual(skill["grade_value"], 85)
                self.assertEqual(skill["need_skill_point"], 120)
                self.assertEqual(skill["condition_1"], "running_style==3&phase_random==1")
                self.assertEqual(
                    skill["name"], "Studious" if server == "global" else "\u8aad\u89e3\u529b"
                )

    def test_master_search_pagination_and_validation(self):
        base = "/api/data/v1/global/skills"
        found = self.client.get(base, params={"q": "sTuDiOuS"}).json()
        self.assertEqual(found["total"], 1)
        self.assertEqual(found["skills"][0]["id"], 201432)
        by_id = self.client.get(base, params={"q": "201432"}).json()
        self.assertEqual(by_id["skills"], found["skills"])
        first = self.client.get(base, params={"limit": 2}).json()
        second = self.client.get(base, params={"limit": 1, "offset": 1}).json()
        self.assertEqual(first["skills"][1], second["skills"][0])
        self.assertEqual(first["total"], first["skill_count"])
        for params in ({"limit": 0}, {"limit": 1001}, {"offset": -1}):
            self.assertEqual(self.client.get(base, params=params).status_code, 422)
        self.assertEqual(self.client.get(base + "/-1").status_code, 404)
        self.assertEqual(self.client.get("/api/data/v1/unknown/skills").status_code, 422)

    def test_missing_server_snapshot_does_not_fall_back(self):
        snapshot = self.assets / "master" / "jp.json"
        hidden = snapshot.with_suffix(".unavailable")
        snapshot.rename(hidden)
        try:
            self.assertEqual(self.client.get("/api/data/v1/jp/status").status_code, 503)
            self.assertEqual(self.client.get("/api/data/v1/global/status").status_code, 200)
        finally:
            hidden.rename(snapshot)


class MasterImportTests(unittest.TestCase):
    def test_evolution_skill_counts_use_the_condition_text_and_actual_skill_effects(self):
        importer = runpy.run_path(str(PROJECT_ROOT / "scripts/data/import-master.py"))
        condition = importer["skill_count_condition"]
        self.assertEqual(
            condition("Obtain at least 2 mile race skills"), {"type": "mile", "count": 2}
        )
        self.assertEqual(
            condition("＜マイル＞のスキルを2個以上所持する"), {"type": "mile", "count": 2}
        )
        self.assertEqual(
            condition("＜マイル＞スキルを2個以上所持する\t"), {"type": "mile", "count": 2}
        )
        self.assertEqual(
            condition("Obtain at least 3 skills that increase velocity"),
            {"type": "velocity", "count": 3},
        )
        self.assertEqual(condition("スキル「大逃げ」を所持する"), {"type": "runaway", "count": 1})
        self.assertIsNone(condition("Win at least 2 graded mile races"))
        self.assertIsNone(condition("Obtain at least 2 unknown skills"))

        types = importer["evolution_types"]
        skill = {
            "id": 1,
            "tag_id": "101/202/401/403/502",
            "grade_value": 217,
            "ability_type_1_1": 27,
            "float_ability_value_1_1": 1500,
            "target_type_1_1": 1,
            "ability_type_1_2": 31,
            "float_ability_value_1_2": 1000,
            "target_type_1_2": 1,
            "ability_type_2_1": 9,
            "float_ability_value_2_1": -100,
            "target_type_2_1": 1,
        }
        self.assertCountEqual(types(skill), ["front", "mile", "dirt", "velocity", "acceleration"])
        self.assertEqual(types({**skill, "disable_count_condition": 1}), [])
        self.assertEqual(types({**skill, "grade_value": -100}), [])
        self.assertEqual(
            types({"id": 2, "tag_id": "401/608", "grade_value": 129, "skill_category": 0}),
            ["passive"],
        )

    def test_card_awakening_and_evolution_condition_groups(self):
        importer = runpy.run_path(str(PROJECT_ROOT / "scripts/data/import-master.py"))
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript("""
            CREATE TABLE card_data (id, available_skill_set_id);
            INSERT INTO card_data VALUES (91, 4), (92, 0);
            CREATE TABLE available_skill_set (available_skill_set_id, skill_id, need_rank);
            INSERT INTO available_skill_set VALUES (4, 31, 3), (4, 21, 0);
            CREATE TABLE skill_data (id, rarity);
            INSERT INTO skill_data VALUES (21, 1), (31, 2), (41, 6), (42, 6);
            CREATE TABLE skill_upgrade_description (id, card_id, rank, skill_id);
            INSERT INTO skill_upgrade_description VALUES (61, 91, 3, 41), (62, 91, 3, 42);
            CREATE TABLE skill_upgrade_condition (id, description_id, num, sub_num);
            INSERT INTO skill_upgrade_condition VALUES
                (73, 61, 2, 1), (72, 61, 1, 2), (71, 61, 1, 1), (74, 62, 1, 1);
        """)
        result = importer["read_career_card_skills"](
            db, {71: "Win at least 2 graded mile races", 72: "Obtain at least 2 mile race skills"}
        )
        self.assertEqual(result["92"], [])
        starting, gold = result["91"]
        self.assertEqual(starting, {"skill_id": 21, "need_rank": 0})
        self.assertEqual(
            gold,
            {
                "skill_id": 31,
                "need_rank": 3,
                "evolutions": [
                    {
                        "skill_id": 41,
                        "condition_groups": [[71, 72], [73]],
                        "skill_conditions": {"72": {"type": "mile", "count": 2}},
                    },
                    {"skill_id": 42, "condition_groups": [[74]]},
                ],
            },
        )

    def test_import_preserves_raw_values_and_is_repeatable(self):
        importer = runpy.run_path(str(PROJECT_ROOT / "scripts/data/import-master.py"))
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            master = root / "Game_Data/Persistent/master/master.mdb"
            master.parent.mkdir(parents=True)
            database = sqlite3.connect(master)
            try:
                database.executescript("""
                    CREATE TABLE skill_data (id INTEGER PRIMARY KEY, grade_value INTEGER, rarity INTEGER);
                    INSERT INTO skill_data VALUES (201432, 85, 1), (2, -174, 1);
                    CREATE TABLE text_data (category INTEGER, "index" INTEGER, text TEXT);
                    INSERT INTO text_data VALUES (47, 201432, 'Studious'), (48, 201432, 'Description'), (47, 2, 'Penalty');
                    CREATE TABLE single_mode_skill_need_point (id INTEGER, need_skill_point INTEGER);
                    INSERT INTO single_mode_skill_need_point VALUES (201432, 120);
                    CREATE TABLE card_data (id INTEGER PRIMARY KEY, available_skill_set_id INTEGER);
                    INSERT INTO card_data VALUES (100101, 8), (900000, 0);
                    CREATE TABLE available_skill_set (available_skill_set_id INTEGER, skill_id INTEGER, need_rank INTEGER);
                    INSERT INTO available_skill_set VALUES (8, 201432, 3);
                """)
            finally:
                database.close()
            original = master.read_bytes()
            export = importer["export_master"]
            output, count, changed = export(root, "global", root / "out")
            self.assertEqual(count, 2)
            self.assertTrue(changed)
            saved = output.read_bytes()
            data = json.loads(saved)
            self.assertEqual(data["skills"][0]["grade_value"], -174)
            self.assertIsNone(data["skills"][0]["need_skill_point"])
            self.assertEqual(data["skills"][1]["grade_value"], 85)
            self.assertEqual(data["skills"][1]["description"], "Description")
            self.assertEqual(
                data["career_card_skills"],
                {"100101": [{"skill_id": 201432, "need_rank": 3}], "900000": []},
            )
            self.assertIsNone(data["source"]["game_version"])
            self.assertNotIn(str(root), saved.decode())
            self.assertFalse(export(master, "global", root / "out")[2])
            self.assertEqual(output.read_bytes(), saved)
            self.assertEqual(master.read_bytes(), original)
            invalid = root / "invalid.mdb"
            invalid.write_bytes(b"not a database")
            with self.assertRaises(sqlite3.DatabaseError):
                export(invalid, "global", root / "out")
            self.assertEqual(output.read_bytes(), saved)


if __name__ == "__main__":
    unittest.main()
