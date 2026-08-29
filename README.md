# Ninja Woodfire Grill Card

[![hacs_badge](https://img.shields.io/badge/HACS-Custom-orange.svg)](https://github.com/hacs/integration)

> **Hobby project — published as-is, no support, no warranty.**
> See [Status & support](#status--support) and [Disclaimer](#disclaimer)
> below before installing.

> **This is a maintained fork.** The original by
> [@coxtor](https://github.com/coxtor/ninja-woodfire-card) is no longer being
> developed. This fork adds language support — the card followed German
> regardless of your Home Assistant language — and pairs with the
> [forked integration](https://github.com/SchubmannM/ninja-woodfire-integration),
> which supports SharkNinja's AWS backend.

Compact Lovelace card for the Ninja Woodfire Home Assistant integration —
live state, temperatures, probes, and one-tap controls on a single tile.

## Features

- Live grill / air / smoke temperature with stale-reading filter
- The grill's own prompts on the tile — *Time to flip*, *Add food*,
  *Remove food* — as the appliance raises them (needs integration 0.8.0+;
  older versions fall back to the cook phase)
- Live cook countdown that ticks every second
- Per-probe display with progress bar towards target temperature, naming the
  doneness preset when the grill is cooking to one (needs integration 0.9.0+)
- Mode-aware temperature input (heat-level segments for grill mode,
  Celsius slider for everything else)
- Cook-mode dropdown, duration slider, smoke / skip-preheat toggles
- Start / Stop / Skip-Preheat actions
- Follows your Home Assistant language (English and German; anything else
  falls back to English)
- Follows your Home Assistant theme, light or dark, and can be
  [recoloured](#theming) without forking the card
- Keyboard-navigable, with the countdown, the probes and the cook advisories
  exposed to screen readers

## Requirements

- Home Assistant with the
  [Ninja Woodfire integration](https://github.com/SchubmannM/ninja-woodfire-integration)
  installed and configured.

## Installation

### HACS (recommended)

1. Open HACS → Frontend → ⋮ → *Custom repositories*
2. Add this repository, category *Lovelace*
3. Install *Ninja Woodfire Grill Card*
4. Reload Lovelace resources or hard-refresh your browser

### Manual

1. Copy `dist/woodfire-grill-card.js` to
   `/config/www/community/woodfire-grill-card/woodfire-grill-card.js`
2. Add a Lovelace resource:
   ```yaml
   url: /hacsfiles/woodfire-grill-card/woodfire-grill-card.js
   type: module
   ```
3. Hard-refresh the dashboard.

## Configuration

```yaml
type: custom:woodfire-grill-card
```

That is the whole configuration. The card finds the grill through the
integration — it looks for entities registered by the `ninja_woodfire`
platform and reads the DSN off the device — so it does not need to be told
which grill it is.

| Option | Required | Description |
|--------|----------|-------------|
| `dsn`  | no       | Only needed if more than one grill is set up, to say which. Case-insensitive. Find it under *Settings → Devices → Ninja Woodfire* (*Device serial (DSN)*). |

```yaml
type: custom:woodfire-grill-card
dsn: ac000w000000000   # only for multi-grill setups
```

With several grills and no `dsn`, the card says so rather than picking one:
it has action buttons, and guessing would control the wrong appliance.

## Notifications

A card cannot deliver a push notification — it only runs while the dashboard
is open in a browser. "Your food is ready" comes from an automation, and the
integration ships
[two blueprints](https://github.com/SchubmannM/ninja-woodfire-integration#notifications)
for exactly that.

## Theming

The card follows your Home Assistant theme, and takes its status colours from
Home Assistant's own palette where the meaning matches — `--success-color` for
done, `--error-color` for a fault, `--warning-color` for preheating. What is
left is the grill's own: fire-red for cooking, because this is a grill, not
because red means danger.

Any of it can be overridden from a theme or from `card_mod`, without touching
the card:

```yaml
# themes.yaml
my-theme:
  woodfire-cooking-color: "#ff5722"
  woodfire-done-color: "#8bc34a"
```

**Status** — the state icon, the header rule, the bars and the tiles:

| Variable | | Default |
|---|---|---|
| `--woodfire-cooking-color` | cooking; the header rule and the progress bar | `#e74c3c` |
| `--woodfire-preheat-color` | preheating; an open lid; a probe nearly there | `--warning-color` |
| `--woodfire-done-color` | finished; a probe at target | `--success-color` |
| `--woodfire-rest-color` | resting | `--info-color` |
| `--woodfire-error-color` | a firmware fault | `--error-color` |
| `--woodfire-warn-color` | the advisory banner and the air tile | follows preheat |
| `--woodfire-smoke-color` | the smoke tile | `#7f8c8d` |
| `--woodfire-idle-color` | idle, off, no reading | `--disabled-color` |

**Actions** — the three buttons. Separate from the status colours they
resemble, so recolouring "done" does not recolour Start, and darker than
them, because this is the only place the card puts text on a saturated fill:

| Variable | | Default |
|---|---|---|
| `--woodfire-start-color` | Start | `#2e7d32` |
| `--woodfire-stop-color` | Stop | `#c0392b` |
| `--woodfire-skip-color` | Skip preheat | `#2471a3` |
| `--woodfire-on-status-color` | the text on all three | `#fff` |

**Banners:**

| Variable | | |
|---|---|---|
| `--woodfire-alert-color` | icon | the "grill unreachable" banner |
| `--woodfire-alert-background` | wash | |
| `--woodfire-alert-border` | rule | |
| `--woodfire-advisory-background` | wash | the "time to flip" banner (its rule follows `--woodfire-warn-color`) |

## Languages

The card uses whatever language is set on your Home Assistant profile, falling
back to English for anything it does not have. Regional codes work too, so
`de-AT` and `de-DE` both resolve to German.

Adding a language is data, not code. Copy the `en` block in `TRANSLATIONS` near
the top of `dist/woodfire-grill-card.js`, translate the values, and key it by the
language code:

```js
const TRANSLATIONS = {
  en: { /* … */ },
  de: { /* … */ },
  nl: { state: { idle: "Gereed", /* … */ } },   // new
};
```

Partial translations are fine: any key you leave out falls back to English
rather than showing a raw placeholder, so a block can be filled in over time.
Mode names that are product terms (*Smoker*, *Air Crisp*) are usually left
untranslated, as the appliance itself does.

Two checks worth running after editing:

```bash
node test/i18n.test.mjs      # catches missing keys, typos and dropped {placeholders}
node test/discovery.test.mjs # grill auto-discovery
node test/render.test.mjs    # the card survives every state, and says the right things

# serve it rather than opening the file directly — browsers differ on what a
# file:// page may load from a sibling file, and Safari will not
python3 -m http.server 8791  # then open http://localhost:8791/test/preview.html
```

The preview renders the card in every language against both halves of Home
Assistant's default theme, with no Home Assistant and no grill. It has caught
bugs that a diff review missed.

## Releasing

`scripts/release.py` publishes a release and rolls it out. Frontend cards
differ from integrations in two ways that the script exists to handle:

- **Home Assistant does not need restarting.** A card is served to the
  browser, not imported into the Python process.
- **Cache busting is HACS's job — but only once a release exists.** HACS
  registers the resource as
  `/hacsfiles/woodfire-grill-card/woodfire-grill-card.js?hacstag=<repoid><version>`
  and moves that tag when the version changes, so the browser sees a new URL
  and refetches. While a repository has no releases HACS tracks the branch
  instead and the tag never moves — which is exactly when a "why am I still
  seeing the old card" afternoon happens.

```bash
# once: HA profile -> Security -> Long-lived access tokens
cat > .env.deploy <<'EOF'
HA_URL=https://your-ha-host
HA_TOKEN=<token>
EOF

python3 scripts/release.py                   # release + install + verify cache tag
python3 scripts/release.py --reload-browsers # also reload open dashboards
python3 scripts/release.py --dry-run
```

`const VERSION` in `dist/woodfire-grill-card.js` is the single source of truth;
the tag is derived from it. The script refuses to ship a card that fails
`node --check` or the i18n tests, makes HACS re-read the repository, installs,
and then reports whether the resource's cache tag actually changed — the one
check that tells you a browser will see the new file.

Two caches it cannot reach for you:

- **Browser** — hard reload (Cmd/Ctrl+Shift+R). `--reload-browsers` does this
  for connected dashboards if [browser_mod](https://github.com/thomasloven/hass-browser_mod)
  is installed.
- **Companion app** — Settings → Companion app → *Reset frontend cache*.

Requires no Python packages: it talks to Home Assistant over REST and a small
stdlib websocket client (`scripts/_ws.py`), because HACS registers no services
and "re-read the repository" is websocket-only.

## Status & support

A personal project published as-is. There is **no warranty and no
guarantee of fitness for any purpose**. It depends on a third-party
cloud that may change or break it at any time.

## License

MIT — see [LICENSE](LICENSE).

## Disclaimer

This is an unofficial, independent project. It is **not affiliated
with, endorsed by, sponsored by, or supported by SharkNinja
Operating LLC** or any of its subsidiaries.

"Ninja", "Woodfire", and related product names are trademarks of
their respective owners and are used here only descriptively to
identify which integration this card pairs with. No claim of
trademark ownership or affiliation is made or implied.
