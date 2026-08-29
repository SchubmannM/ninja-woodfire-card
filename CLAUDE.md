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
node test/render.test.mjs                  # rendering, against a stub shadow root
python3 -m http.server 8791                # then /test/preview.html — no HA needed
python3 scripts/release.py                 # release + roll out
```

Serve the preview rather than opening it as a `file://` path — browsers
differ on what a page loaded from `file://` may pull in from a sibling file,
and Safari in particular will not. `.claude/launch.json` starts the server.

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

**An exception thrown mid-render silently truncates the card.** `_render()`
patches top to bottom and nothing catches, so a throw halfway through leaves
everything below it showing the *previous* poll — indefinitely, because it
throws again on the next tick. This shipped once: a `const fill` inside
`_renderProbe` shadowed the module-level `fill()` helper, so plugging in a
probe froze the unavailable banner and all three action buttons at whatever
they last showed. `node --check` and the pure-function tests were all green.
`test/render.test.mjs` exists for this.

## Tests

Three suites, plain `node`, no dependencies:

- `i18n.test.mjs` — the translation table, as data.
- `discovery.test.mjs` — grill resolution, with the constructor bypassed.
- `render.test.mjs` — drives the real `_render()` across the states the grill
  passes through.

The render tests stand up a **stub shadow root** rather than a DOM: the card
touches nothing but `this.shadowRoot` — no `document`, no `createElement` — so
memoised `querySelector` stubs are enough to run it, with no jsdom. Queries are
memoised on purpose, so element state survives between renders exactly as it
does behind the build-once skeleton.

The stub also records listeners (`el._fire(type, event)`) and queues timers
(`flushTimers()`), which is what makes the heat control testable: its keyboard
path deliberately does *not* command the grill on each keypress, and that is
only provable by dispatching keys and then flushing.

Most of those tests only assert that `_render()` completes. That is deliberate:
the failure mode is an exception, not a wrong pixel, and `test/preview.html` is
still where you check how it looks. When the stub is missing a DOM *method* the
card uses, the test says so by name — add it rather than working around it.

**Elements are the opposite: the stub invents one for any selector it is
given.** That is what makes the memoisation work, but it also means a typo'd
id in the skeleton is invisible — every `if (el)` guard is true and the card
patches an element nobody will ever see. The skeleton-id test exists to cover
exactly that hole; extend it rather than trusting the other tests to notice.

`querySelectorAll("button.seg")` does *not* invent: it parses the buttons back
out of the markup the card just wrote. An earlier version handed back three
synthetic buttons, which made the radiogroup test pass against markup that had
no radiogroup in it. If you add another multi-element query, parse it too.

Three tests are not about rendering at all. One reads the source and fails on
any colour that does not go through a `var()` outside the `:host` token block
— stated that way round on purpose, because `crimson` and `rgba()` are colours
too and a hex-hunting regex misses them. One checks that every `#id` and
`.class` the render path reaches for actually exists in the skeleton, which
nothing else here can see (below). The third pins the progress label away from
`mix-blend-mode`. They all read the source through `CODE()`, which blanks
comment lines, so the notes explaining these very rules do not trip them —
keep new source-reading tests on it rather than on raw `source`.

## Theming

Every colour resolves through a `--wf-*` token declared on `:host`; nothing
else in the file holds a literal. Where Home Assistant has a semantic
equivalent the token defers to it (`--success-color`, `--error-color`,
`--warning-color`), because a theme that has tuned those for its own dark mode
should win. Where it has none — fire-red for cooking — the card's own palette
is the fallback.

Each token also reads a `--woodfire-*-color` override first, which is the
documented hook and is what the README table lists. Nothing inside the card
ever sets those.

Things worth not undoing:

- **The action buttons have their own three tokens** (`--wf-action-*`), not
  the status colours they resemble. They were shared once, which meant
  recolouring "done" silently recoloured the Start button. They are also
  darker than the status palette: white text on `#e74c3c` / `#4caf50` /
  `#3498db` measures 3.1–3.8:1, under the 4.5:1 these need at 15 px / 600.
- `--wf-on-status`, not `--text-primary-color`, for that text.
  `--text-primary-color` means "text on `--primary-color`", and Home
  Assistant's dark theme sets it near-black — not what belongs on a saturated
  red Stop button. (`.seg.active` *does* use it, correctly: that background
  really is `--primary-color`.)
- The progress label uses a halo of `--card-background-color`, not
  `mix-blend-mode: difference`. Difference *inverts* against the bar's empty
  track rather than contrasting with it, which left the countdown almost
  invisible on a light theme.
- **The temperature tiles take their colour from the stylesheet**
  (`#grill-temp .temp-icon`), not from an inline `style` on the icon —
  precisely so that `_setTempCell` clearing `style.color` reveals it again
  when a reading returns. Move those colours back inline and the clear wipes
  them permanently: the first time a reading blinks out, that tile is grey for
  the life of the card. Both halves are needed, and both are tested.

The preview renders both halves of Home Assistant's default theme. Check both.

## The advisory banner reads two channels

"Time to flip" / "Add food" / "Remove food" come from `sensor.prompt` first
and `sensor.cook_state` second, and both are needed.

`cook_state` was the only source, and on the AWS backend it never carries
them: across a whole captured cook it went `preheat → heat → none` while the
grill twice asked for a flip, so the banner never said anything louder than
the card's own computed "Halfway". The integration's `sensor.prompt` decodes
the firmware's `message` field (`4:flipfood` → `flipfood`), which is where
these actually live. `cook_state` stays as the fallback for grills still
reporting through Ayla.

Both spellings are in `L.advisory`, so a key added for one channel should get
its counterpart in the other.

## The probe row can name a doneness preset

`_probePreset` reads `target_mode` / `protein` / `cut` / `doneness` off the
`probeN_setpoint` sensor's attributes (integration 0.9.0+) and renders e.g.
"Probe 1 · Beef Med Rare".

**Only when the values read as words.** The firmware may send them as enum
indices instead — nobody has captured a preset cook — and the integration
passes them through raw rather than guessing a mapping. "Probe 1 · 2 3" would
be worse than the temperature alone, so anything numeric is dropped. Keep that
filter if you touch this; a test covers both shapes.

`target_mode` decides, not whether the fields are populated: the firmware need
not clear `protein` when a target is set by hand.

**Not translated, on purpose.** The German column renders "Beef Med Rare" as
it stands. Translating would need exactly the label table the integration
refuses to invent, and product terms are left as the appliance says them
anyway — the same reason *Smoker* and *Air Crisp* are untranslated.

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

The `level` section is translated in **two** places from one table: the
segmented heat control, and the header's setpoint — which comes from the
integration's sensor in the firmware's own spelling (`Lo`/`Med`/`Hi`). Both go
through `L.level`, because a header reading "Med" above a control reading
"Mittel" is worse than either alone.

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

## The heat control writes to a lit grill

Selecting a level calls `number.set_value`, and mid-cook the firmware has no
"change the temperature" command — the integration re-issues the **entire**
cook payload and then burst-polls. So the segmented control separates the two
paths deliberately:

- **Click** commits immediately. One deliberate act, one command.
- **Arrow keys** move the highlight immediately and commit on a 400 ms
  trailing debounce, so holding a key at auto-repeat is one command, not one
  per repeat.

`commit()` cancels the pending timer before sending, or a click landing within
that window loses to the keypress the user has already moved past — the grill
ends up on the arrowed level with the card agreeing, because Home Assistant
confirms whatever was actually sent. The timer is also cancelled on disconnect
and on a variant rebuild (a heat level means nothing once the mode is °C).

## Notifications are not card work

A card runs in a browser only while the dashboard is open, so it cannot
deliver a push. "Your food is ready" lives in the integration repo, as two
automation blueprints. Do not try to solve it here.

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
