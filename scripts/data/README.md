# Data tooling

These utilities maintain the runtime datasets in `public/assets/`. Run commands from the
repository root so relative output paths remain predictable.

## Maintained commands

Use `npm run refresh:data` for the validated, independent provider pipelines. Individual
`sync:*` commands remain available for targeted maintenance.

| Command                                              | Owner                      | Output                                    |
| ---------------------------------------------------- | -------------------------- | ----------------------------------------- |
| `npm run sync:skills-all`                            | `gametora.js`              | `skills_all.json`                         |
| `npm run sync:uma`                                   | `gametora.js`              | `uma_data.json` and character thumbnails  |
| `npm run sync:supports`                              | `gametora.js`              | support data, hints, and thumbnails       |
| `npm run sync:races`                                 | `gametora.js`              | `races.json`                              |
| `npm run sync:uma-skills`                            | `gamewith-skills.js`       | Global and JP skill CSV files             |
| `npm run sync:accel-compat`                          | `generate-accel-compat.js` | acceleration compatibility data           |
| `npm run sync:event-hints`                           | `backfill-event-hints.py`  | event-derived support hints               |
| `npm run sync:master -- --global <path> --jp <path>` | `import-master.py`         | separate Global/JP master skill snapshots |

## Game master data API

Import skills directly from installed game databases, without a third-party API:

```powershell
npm run sync:master -- --global "C:\Program Files (x86)\Steam\steamapps\common\UmamusumePrettyDerby" --jp "F:\SteamLibrary\steamapps\common\UmamusumePrettyDerby_Jpn"
```

Each argument accepts a game installation directory, a `Persistent` directory, or
a `master.mdb` file. Either server can be imported independently. Python's standard
library is sufficient. The importer reads the database without modifying it and
uses SQLite backup to obtain a consistent snapshot. It validates required tables
and columns and replaces each output atomically. Reimporting an identical database
does not change the output. Server identity comes from the explicit CLI argument;
do not pass a JP database to `--global` or vice versa.

Generated files are `public/assets/master/global.json` and `jp.json`. The build
stages both into `runtime-assets/master/` for the existing FastAPI deployment.
Run `npm run build:api-assets` after importing when using staged assets locally.
Commit the generated JSON files and deploy normally to update the hosted API.
The installed databases and their absolute paths are not published.

| Endpoint                                        | Result                                                   |
| ----------------------------------------------- | -------------------------------------------------------- |
| `/api/data/v1/global/status`                    | Source metadata and skill count                          |
| `/api/data/v1/global/skills?limit=100&offset=0` | Paginated raw skill records                              |
| `/api/data/v1/global/skills?q=Studious`         | Case-insensitive name substring or exact skill ID search |
| `/api/data/v1/global/skills/201432`             | One skill with source metadata                           |

Replace `global` with `jp` for Japanese data. Pagination allows 1–1000 rows per
request. Unknown skills return 404, invalid parameters return 422, and missing
server snapshots return 503 without substituting another server's data. The static
JSON files provide full bulk downloads.

Records preserve every `skill_data` column, including `grade_value`, raw conditions,
effect values, dates, and flags. Names/descriptions come from `text_data` categories
47/48; `need_skill_point` comes from `single_mode_skill_need_point` and remains null
when no cost row exists. Raw effect values retain the game's units. The catalog
includes all database rows, including disabled or unreleased entries; presence is
not a promise that a skill can currently be obtained.

Local-import metadata distinguishes the database file modification time, import
time, and SHA-256 of the consistent SQLite backup. These timestamps do **not**
establish the latest game release: `game_version` is null for local imports.
Start/update each game before importing locally.

### Automatic Global refresh

```bash
python -m pip install -r scripts/data/requirements-master.txt
npm run sync:master:remote
npm run test:master
```

The downloader reads the community version feed at <https://uma.moe/api/ver>,
then follows the Global game's public CDN root, Windows, and master manifests.
It checks each referenced resource's size and xxHash64, decompresses the database,
checks SQLite integrity, and runs the same validated atomic exporter. No installed
game or game login is needed. Protocol reference:
<https://github.com/uma-moe/umamoe-resources>.

CDN snapshots record the app/resource version, version provider and its reported
timestamp, manifest/database URLs, and downloaded database SHA-256. The community
feed can lag the game; a successful download is not proof of the newest release.
`file_modified_at` is null because a download has no known original file timestamp.
Identical database content and provenance produce no repository changes.

The daily workflow runs independent GameTora, GameWith and Global-master pipelines.
Each uses `node scripts/data/refresh-provider.js <provider>` to generate into a
private temporary directory, validate nonempty outputs and unexpected count drops,
and publish only a successful pipeline. Failed pipelines keep their last good
files while successful providers can publish. Updates include races, both skill
CSVs, core indexes, thumbnails and acceleration compatibility. The acceleration
generator accepts the saved JP master snapshot, so CI needs no local game install.

JP currently requires a local import. No verified automatic JP manifest source
has been configured, so a Global refresh never overwrites `jp.json`. The Global
version feed may lag; recorded versions and source timestamps are provenance,
not a guarantee of freshness.

The API covers skills: `/api/data/v1/{global|jp}/status`, `/catalog`, `/skills`,
and `/skills/{id}`. Missing server snapshots return 503 without substituting the
other server. Build/deploy generated assets to expose refreshed data.

The compact static catalog and the `/catalog` endpoint return the same records.
Each contains `id`, `name`, `grade_value`, `need_skill_point`, `tag_id`, `rarity`,
`unique_skill_id_1`, `icon_id`, `group_id`, and `group_rate`. These fields retain the raw game values. Older source
snapshots without these fields yield `null`. Run `npm run build:master-core`
after a local import to refresh the static catalogs.

In the skill library, the displayed SP cost is the master cost of that step.
Efficiency uses the unhinted cost of the entire purchase, adding each lower
positive rank in the same group. Swinging Maestro costs 170 SP after Corner
Recovery ○, or 340 SP from scratch. Right-Handed Demon costs 330 SP across ○,
◎, and gold. Learned inherited skills and Runaway are standalone purchases.
Skills without a known purchase chain have no efficiency value.

The library takes one row per skill ID from the selected server's master.
GameTora supplies translations and popup details. If both master sources are
unavailable, the library can still show those names with the rating cells blank.
Base rating comes from `skill_data.grade_value`. For the S/A estimate, apply
one 1.1 multiplier for running-style tags 101–104 and one for distance tags
201–204, then round. Native uniques show their raw base and leave the estimate
blank because their contribution depends on level. A public JP comparison
dataset is available in [hyokatenCalc](https://github.com/umakonga-t/hyokatenCalc/blob/64ee1e9e8c847af5482ae40c71fbf6a65d9edfef/data.csv).

The calculator and optimizer also consume GameWith CSV metadata through
`public/js/skill-data.js`. Their CSV overlays use unambiguous aliases and retain
community values for unmatched records.

Aptitude products now use float32 arithmetic: 85 × 0.7 yields 60 after rounding.
The existing half-up midpoint rule is retained; exact game midpoint behavior
(including 95 × 0.7) still needs a game-backed reference fixture.

The JavaScript acceleration command is a small cross-platform wrapper around the Python
generator. Set `PYTHON` when the executable is not available as `python`.

## Browser fallback

`gametora-browser.py` is the older Selenium importer. It is not used by the scheduled workflow,
but remains available for datasets such as `career.json` that are not yet covered by the
maintained Node importer. Install its optional dependencies only when this fallback is needed:

```bash
python -m pip install -r scripts/data/requirements.txt
python scripts/data/gametora-browser.py --help
```

Local HTML and metadata caches belong in `.cache_gametora/` or `.cache_gamewith/`; both are
ignored and must not be committed.
