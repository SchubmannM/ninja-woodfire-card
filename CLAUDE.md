# CLAUDE.md

Guidance for Claude Code (claude.ai/code) working in this repository.

## What this is

A Lovelace card for the Ninja Woodfire Home Assistant integration — live state,
temperatures, probes and one-tap controls on a single tile. Distributed via
HACS as a dashboard plugin.

A **maintained fork** of `coxtor/ninja-woodfire-card`, which is no longer
developed. The fork exists to add language support and to pair with the
[forked integration](https://github.com/SchubmannM/ninja-woodfire-integration),
which supports SharkNinja's AWS backend.

## There is no build step

**`dist/woodfire-grill-card.js` is the source.** Edit it directly. There is no
bundler, no transpiler, no `package.json`, and no minified/unminified split —
the file browsers load is the file in the repo. `dist/` is a name HACS
expects, not a build output.

The card is a vanilla web component with **no runtime dependencies**. Keep it
that way: it is loaded straight into a browser by Home Assistant, so a
dependency means a CDN request from someone's dashboard.

```bash
node --check dist/woodfire-grill-card.js   # syntax
node test/i18n.test.mjs                    # translations
node test/discovery.test.mjs               # grill auto-discovery
open test/preview.html                     # render it, no HA needed
python3 scripts/release.py                 # release + roll out
```

Tests are plain `node` with no dependencies; the release script is Python
stdlib only. Nothing here needs installing.

## The skeleton is built once

`_render()` bails until `hass` and the config are both set, then calls
`_buildShadow()` **exactly once**. Everything after that patches the existing
DOM in place (`_refreshControlValues`, `_renderTempControl`,
`_renderModeOptions`, `_renderDurationControl`, `_setText`, `_setStyle`).

This is deliberate: rebuilding would reset the settings panel's open state,
scroll position and focus on every poll. But it has two consequences that are
easy to trip over.

**Anything baked into the skeleton needs a rebuild to change.** A language
change forces `this._built = false` for exactly this reason (`_builtLang`).
Any other build-time-dependent value needs the same treatment.

**Labels can live in two places.** `Start`, `Stop` and `Skip preheat` are in
the skeleton *and* rewritten from the render path when an action is pending.
Translating only one leaves the other stale until a pending action happens to
overwrite it — which is exactly the bug the preview caught. If you change a
label, grep for it: it may appear twice.

## Translations

`TRANSLATIONS` near the top is keyed by language code. `pickLanguage(hass)`
reads `hass.locale.language`, falls back to `hass.language`, and resolves
regional codes to their base (`de-AT` → `de`).

**English is the fallback base, not a peer.** `stringsFor(lang)` overlays a
language block onto English key by key, so a partial translation renders
English for what it omits rather than a raw placeholder. That makes a language
block safe to contribute half-finished.

Adding a language is data only. Placeholders are `{name}`, substituted by
`fill()`.

Keys are the firmware's own state and mode names, and both the spaced and
underscored spellings appear in the wild (`"lid open"` and `lid_open`,
`"air crisp"` and `air_crisp`) — list both. Product terms (*Smoker*, *Air
Crisp*) are usually left untranslated, as the appliance itself does.

`test/i18n.test.mjs` catches missing keys, keys with no English counterpart,
dropped placeholders and empty values. Run it after touching the table.

## Entity resolution and the DSN

The card finds the integration's entities through `_findEntity(domain, key)`,
which tries three strategies in order: entity registry by `unique_id`
(`<dsn>_<key>`), then by `platform` + `translation_key`, then a suffix scan
over `hass.states` for ancient Home Assistant.

**`dsn` is optional.** The second strategy never needed it — it matches on the
platform — so a single grill is found without being told which one.
`_discoverGrills()` reads the device registry's `serial_number` (which the
integration sets to the DSN), falling back to peeling the `translation_key` off
the `unique_id`.

`dsn` only disambiguates multi-grill setups. **With several grills and no
`dsn`, say so rather than picking one** — the card has Start and Stop buttons,
and a wrong guess controls the wrong appliance. That is what
`_dsnAmbiguity` and the ambiguity banner are for.

## Pending actions and mode transitions

Two bits of state exist to hide cloud latency, and both are worth preserving:

- `_pendingAction` / `_pendingDeadline` — after a button press, all action
  buttons stay disabled until the grill state actually changes or a watchdog
  expires. Stops the user spamming a command during the 1–3 s round-trip.
- `_modeTransitionUntil` — between selecting a mode and Home Assistant pushing
  back the new ranges and units, the temperature and duration controls are
  briefly mismatched, so their values are muted for ~1.5 s rather than showing
  stale numbers.

## Releasing

`scripts/release.py`. A card releases differently from an integration:

- **No Home Assistant restart.** A card is served to the browser, not imported
  into the Python process.
- **Cache busting is HACS's, but only once a release exists.** HACS registers
  the resource as `…/woodfire-grill-card.js?hacstag=<repoid><version>` and
  moves that tag when the version changes. A repository with **no releases is
  tracked by branch** — the installed version shows as a commit SHA and the tag
  never moves, so browsers keep serving the old file indefinitely. This is why
  the script publishes a real release rather than just pushing, and why it
  verifies the tag changed.

`const VERSION` in the card is the single source of truth; the tag derives from
it. Things the script learned the hard way, all of which stay:

- The HACS update entity is matched on `release_url`, **not by name**. The
  integration's entity is `update.ninja_woodfire_update` and this card's is
  `update.ninja_woodfire_grill_card_update`; any substring rule loose enough to
  find one matches the other.
- Releasing from the wrong branch presents as "working tree is not clean",
  because the PR branch omits `scripts/` and its files show as untracked.
  Preflight reports the branch.
- Re-running when already up to date must be a no-op. `update.install` returns
  500 when there is no pending update, and reporting that as a failure sends
  someone chasing a problem that does not exist.

Two caches the script cannot reach: the browser (hard reload, or
`--reload-browsers` via `browser_mod`) and the Companion app (Settings →
Companion app → Reset frontend cache).

## Branches

- `main` — the fork. Release script, auto-discovery, fork-specific README.
- `i18n` — the branch behind the upstream PR. Deliberately **excludes** the
  release script and anything naming this fork, so it stays a clean
  contribution. Rebase it on `upstream/main`, do not merge `main` into it.

## Conventions and gotchas

- **`.env.deploy` holds a long-lived Home Assistant token.** Gitignored. Never
  commit it, never print it.
- **Never commit a real DSN, appliance serial or MAC.** Fixtures and examples
  use `ac000w000000000`.
- The tests load the card into a `vm` sandbox with stubbed `HTMLElement`,
  `customElements`, `window` and timers. The sandbox has its own realm, so
  `assert/strict` deep-equals against arrays built outside it fail on
  prototype — spread into a local array first.
- `test/preview.html` stubs `ha-card`, `ha-icon` and `ha-switch`. If the card
  starts using another Home Assistant element, add a stub or the preview
  silently renders it as nothing.
- The preview's German column omits `dsn` on purpose, so auto-discovery is
  exercised on every visual check.
