/**
 * Render smoke tests.
 *
 *   node test/render.test.mjs
 *
 * `node --check` proves the file parses; the i18n and discovery tests exercise
 * pure functions. Neither of them ever *renders*, and that gap shipped a bug:
 * `_renderProbe` shadowed the module-level `fill()` helper with a local
 * `const`, so from the moment a probe was plugged in every render threw a
 * ReferenceError. The probe row went blank — and because the throw escaped
 * `_render()`, the unavailable banner and all three action buttons below it
 * silently stopped updating too.
 *
 * So these tests drive the real `_render()` across the states the grill
 * actually passes through, and mostly just insist that it completes. That is a
 * low bar deliberately: the failure mode is an exception, not a wrong pixel,
 * and the preview harness (`test/preview.html`) remains the place to check how
 * it looks.
 *
 * The card only ever touches its own shadow root — no `document`, no
 * `createElement` — so a stand-in shadow root is enough of a DOM to run it,
 * with no dependency and no jsdom.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "..", "dist", "woodfire-grill-card.js"), "utf8");

/**
 * `source` with comment lines blanked, line numbering intact.
 *
 * The source-reading tests below would otherwise trip over the comments that
 * explain the very things they check — the note on why the progress label no
 * longer uses mix-blend-mode names it, and the token block's rationale quotes
 * colours. Only whole comment lines are blanked, never a trailing `//` on a
 * line of code, so nothing here has to understand strings or regex literals.
 */
const CODE_LINES = (() => {
  let inBlock = false;
  return source.split("\n").map((line) => {
    const t = line.trim();
    const wasInBlock = inBlock;
    if (inBlock && t.includes("*/")) inBlock = false;
    else if (!inBlock && t.startsWith("/*") && !t.includes("*/")) inBlock = true;
    if (wasInBlock || t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) return "";
    return line;
  });
})();

/** `CODE_LINES` as one string. Every source-reading test below uses this. */
const CODE = () => CODE_LINES.join("\n");

// ---------------------------------------------------------------------------
// A stand-in for the bits of the DOM the card uses
// ---------------------------------------------------------------------------

/**
 * One element. Queries are memoised, so `querySelector("#ctl-mode")` returns
 * the same object every render and element state (`dataset.variant`, classes,
 * values) persists across renders exactly as it would in a real shadow root —
 * which is the whole point, since the card patches a skeleton it builds once.
 */
function makeEl() {
  const kids = new Map();
  const lists = new Map();
  const handlers = new Map();
  const classes = new Set();
  const attrs = new Map();
  let html = "";

  const el = {
    style: {},
    dataset: {},
    options: [],
    hidden: false,
    checked: false,
    disabled: false,
    value: "",
    min: "",
    max: "",
    textContent: "",
    tagName: "DIV",
    classList: {
      add: (c) => { classes.add(c); },
      remove: (c) => { classes.delete(c); },
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : !!force;
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
    toggleAttribute(k, force) {
      const on = force === undefined ? !attrs.has(k) : !!force;
      if (on) attrs.set(k, ""); else attrs.delete(k);
      return on;
    },
    addEventListener(type, fn) {
      if (!handlers.has(type)) handlers.set(type, []);
      handlers.get(type).push(fn);
    },
    focus() {},
    /** Test-only: dispatch to whatever the card wired up here. */
    _fire(type, event = {}) {
      for (const fn of handlers.get(type) || []) {
        fn({ target: el, preventDefault() {}, stopPropagation() {}, ...event });
      }
    },
    // The skeleton builds every action button as `<ha-icon></ha-icon> Label`,
    // and the pending-action path rewrites that trailing text node in place.
    childNodes: [{ nodeType: 1 }, { nodeType: 3, textContent: "" }],
    closest(sel) {
      if (!kids.has(`closest:${sel}`)) kids.set(`closest:${sel}`, makeEl());
      return kids.get(`closest:${sel}`);
    },
    querySelector(sel) {
      if (!kids.has(sel)) kids.set(sel, makeEl());
      return kids.get(sel);
    },
    querySelectorAll(sel) {
      // The heat control is the only place the card queries for many
      // elements, and the buttons come from markup it wrote a moment ago —
      // so read them back out of that markup rather than inventing three.
      // Invented ones would answer to any selector and carry whatever
      // `data-val` the test wanted, which is how a radiogroup assertion ends
      // up passing against markup with no radiogroup in it.
      if (sel === "button.seg") return segButtons();
      if (!lists.has(sel)) lists.set(sel, []);
      return lists.get(sel);
    },
    // Test-only view of what the card set.
    _classes: () => [...classes],
  };

  // In the skeleton every control is preceded by its <label>, and the card
  // dims that label alongside a control the current mode cannot use.
  Object.defineProperty(el, "previousElementSibling", {
    get: () => {
      if (!kids.has("prev")) {
        const prev = makeEl();
        prev.tagName = "LABEL";
        kids.set("prev", prev);
      }
      return kids.get("prev");
    },
  });

  // The heat buttons, read back out of whatever markup was last written
  // here. Identity is stable across renders — the card patches these in
  // place — so they are rebuilt only when the markup changes.
  let segSource = null;
  let segs = [];
  const segButtons = () => {
    if (segSource === html) return segs;
    segSource = html;
    segs = [...html.matchAll(/<button\b([^>]*\bclass="seg"[^>]*)>([^<]*)</g)]
      .map((match) => {
        const seg = makeEl();
        seg.tagName = "BUTTON";
        seg.textContent = match[2];
        for (const [, name, value] of match[1].matchAll(/([\w-]+)="([^"]*)"/g)) {
          if (name.startsWith("data-")) seg.dataset[name.slice(5)] = value;
          else seg.setAttribute(name, value);
        }
        return seg;
      });
    return segs;
  };

  Object.defineProperty(el, "innerHTML", {
    get: () => html,
    set: (v) => {
      html = String(v);
      // Keep a <select>'s options in step with its markup, so
      // `_renderModeOptions`' "rebuild only when the list differs" branch is
      // exercised rather than rebuilding blindly on every render.
      el.options = [...html.matchAll(/<option value="([^"]*)"/g)]
        .map((m) => ({ value: m[1] }));
    },
  });

  return el;
}

function makeRoot() {
  const root = makeEl();
  root.activeElement = null;
  return root;
}

// Timers queue rather than vanish, so the trailing commit on the heat
// control's keyboard path can be driven deterministically. `flushTimers()`
// runs everything pending, oldest first; anything a running callback
// schedules is left for the next flush, so a self-rescheduling timer cannot
// spin here.
const pending = new Map();
let nextTimerId = 1;

function flushTimers() {
  const due = [...pending.entries()];
  pending.clear();
  for (const [, fn] of due) fn();
}

const sandbox = {
  HTMLElement: class {
    attachShadow() { this.shadowRoot = makeRoot(); return this.shadowRoot; }
  },
  customElements: { define() {} },
  window: {}, console: { info() {} },
  setInterval() {}, clearInterval() {},
  setTimeout(fn) { pending.set(nextTimerId, fn); return nextTimerId++; },
  clearTimeout(id) { pending.delete(id); },
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(source + "\n;globalThis.__Card = WoodfireGrillCard;", sandbox);
const Card = sandbox.__Card;

// ---------------------------------------------------------------------------
// A stand-in Home Assistant
// ---------------------------------------------------------------------------

const DSN = "ac000w000000000";

/** Mid-cook on a grill with one probe in the meat — the busiest normal state. */
const COOKING = {
  "sensor.grill_state": { state: "cooking" },
  "sensor.cook_state": { state: "heat" },
  "sensor.active_mode": { state: "grill" },
  "sensor.setpoint": { state: "Med" },
  "sensor.grill_temp": { state: "247.5", unit: "°C" },
  "sensor.air_temp": { state: "unavailable" },
  "sensor.smoke_temp": { state: "unavailable" },
  "sensor.cook_progress": { state: "38", unit: "%" },
  "sensor.preheat_progress": { state: "unavailable", unit: "%" },
  "sensor.end_time": { state: "2026-01-01T12:05:00+00:00" },
  "sensor.probe0_temp": { state: "41.5", unit: "°C" },
  "sensor.probe0_setpoint": { state: "63", unit: "°C",
                              attrs: { target_mode: "manual" } },
  "sensor.probe0_progress": { state: "44", unit: "%" },
  "sensor.probe1_temp": { state: "unavailable" },
  "sensor.probe1_setpoint": { state: "unavailable" },
  "sensor.probe1_progress": { state: "unavailable" },
  "sensor.prompt": { state: "unknown" },
  "binary_sensor.lid_open": { state: "off" },
  "binary_sensor.probe0_plugged_in": { state: "on" },
  "binary_sensor.probe1_plugged_in": { state: "off" },
  "binary_sensor.probe0_active": { state: "on" },
  "binary_sensor.probe1_active": { state: "off" },
  "select.cook_mode": {
    state: "grill",
    attrs: { options: ["grill", "smoker", "bake", "roast", "dehydrate", "reheat", "air crisp"] },
  },
  "number.cook_temp": { state: "2", attrs: { min: 1, max: 3, step: 1, unit_of_measurement: "level" } },
  "number.cook_duration": { state: "8", attrs: { min: 1, max: 120, step: 1, unit_of_measurement: "min" } },
  "number.probe0_target_temp": { state: "63", attrs: { min: 30, max: 110, unit_of_measurement: "°C" } },
  "number.probe1_target_temp": { state: "60", attrs: { min: 30, max: 110, unit_of_measurement: "°C" } },
  "switch.cook_smoke": { state: "off" },
  "switch.cook_skip_preheat": { state: "off" },
  "switch.probe0_enabled": { state: "on" },
  "switch.probe1_enabled": { state: "off" },
  "button.start_cook": { state: "unknown" },
  "button.stop_cook": { state: "unknown" },
  "button.skip_preheat": { state: "unknown" },
};

/** COOKING with some entities overridden; `null` drops one entirely. */
function makeHass(overrides = {}, { language = "en", loaded = true } = {}) {
  const merged = { ...COOKING };
  for (const [k, v] of Object.entries(overrides)) {
    if (v === null) delete merged[k];
    else merged[k] = { ...(COOKING[k] || {}), ...v };
  }

  const states = {}, entities = {};
  for (const [key, v] of Object.entries(merged)) {
    const [domain, obj] = key.split(".");
    const eid = `${domain}.woodninja_${obj}`;
    states[eid] = {
      entity_id: eid,
      state: v.state,
      attributes: { friendly_name: obj, unit_of_measurement: v.unit, ...(v.attrs || {}) },
    };
    entities[eid] = {
      entity_id: eid, unique_id: `${DSN}_${obj}`, platform: "ninja_woodfire",
      device_id: "dev-woodninja", translation_key: obj,
    };
  }

  return {
    language, locale: { language },
    states, entities,
    devices: { "dev-woodninja": { id: "dev-woodninja", name: "WoodNinja", serial_number: DSN } },
    config: { components: loaded ? ["ninja_woodfire"] : [] },
    calls: [],
    callService(domain, service, data) {
      this.calls.push({ domain, service, data });
    },
  };
}

/** A configured, rendered card. Throws out of `_render` propagate — as intended. */
function render(hass, config = {}) {
  const card = new Card();
  card.setConfig({ type: "custom:woodfire-grill-card", ...config });
  card._hass = hass;
  card._render();
  return card;
}

const $ = (card, sel) => card.shadowRoot.querySelector(sel);

// ---------------------------------------------------------------------------

let failures = 0;
const test = (name, fn) => {
  try { fn(); console.log(`  ok   ${name}`); }
  catch (err) { failures++; console.log(`  FAIL ${name}\n       ${err.message}`); }
};

console.log("card rendering\n");

// --- the states the grill actually passes through --------------------------

const SCENARIOS = {
  "idle, nothing plugged in": {
    "sensor.grill_state": { state: "idle" },
    "sensor.cook_state": { state: "none" },
    "sensor.active_mode": { state: "unavailable" },
    "sensor.setpoint": { state: "unavailable" },
    "sensor.grill_temp": { state: "unavailable" },
    "sensor.cook_progress": { state: "unavailable" },
    "sensor.end_time": { state: "unavailable" },
    "binary_sensor.probe0_plugged_in": { state: "off" },
    "binary_sensor.probe0_active": { state: "off" },
  },
  "preheating": {
    "sensor.grill_state": { state: "preheat" },
    "sensor.cook_state": { state: "preheat" },
    "sensor.preheat_progress": { state: "62", unit: "%" },
    "sensor.cook_progress": { state: "unavailable" },
  },
  "cooking with a probe": {},
  "cooking with both probes": {
    "binary_sensor.probe1_plugged_in": { state: "on" },
    "binary_sensor.probe1_active": { state: "on" },
    "sensor.probe1_temp": { state: "38.0", unit: "°C" },
    "sensor.probe1_setpoint": { state: "70", unit: "°C" },
    "sensor.probe1_progress": { state: "54", unit: "%" },
  },
  "advisory: time to flip (cook_state, Ayla)": {
    "sensor.cook_state": { state: "flip" },
  },
  "advisory: time to flip (the grill's own prompt)": {
    "sensor.prompt": { state: "flipfood" },
  },
  "advisory: add the food": {
    "sensor.prompt": { state: "addfood" },
  },
  "probe cooking to a doneness preset": {
    "sensor.probe0_setpoint": { state: "47", unit: "°C", attrs: {
      target_mode: "preset", preset_index: 3,
      protein: "Beef", cut: null, doneness: "MedRare" } },
  },
  "two probes on different presets": {
    "binary_sensor.probe1_plugged_in": { state: "on" },
    "binary_sensor.probe1_active": { state: "on" },
    "sensor.probe1_temp": { state: "38.0", unit: "°C" },
    "sensor.probe1_progress": { state: "54", unit: "%" },
    "sensor.probe0_setpoint": { state: "47", unit: "°C", attrs: {
      target_mode: "preset", protein: "Beef", doneness: "MedRare" } },
    "sensor.probe1_setpoint": { state: "74", unit: "°C", attrs: {
      target_mode: "preset", protein: "Chicken", doneness: "Well" } },
  },
  "probe preset sent as enum indices": {
    "sensor.probe0_setpoint": { state: "47", unit: "°C", attrs: {
      target_mode: "preset", preset_index: 3,
      protein: 2, cut: null, doneness: 3 } },
  },
  "lid open mid-cook": {
    "binary_sensor.lid_open": { state: "on" },
  },
  "cook done": {
    "sensor.grill_state": { state: "done" },
    "sensor.cook_state": { state: "done" },
    "sensor.probe0_progress": { state: "100", unit: "%" },
  },
  "powered off": {
    "sensor.grill_state": { state: "powered OFF" },
    "sensor.cook_state": { state: "none" },
    "binary_sensor.probe0_plugged_in": { state: "off" },
  },
  "grill unreachable": {
    "sensor.grill_state": { state: "unavailable" },
    "sensor.cook_state": { state: "unavailable" },
  },
  "temperature mode (smoker), not heat levels": {
    "sensor.active_mode": { state: "smoker" },
    "select.cook_mode": { state: "smoker" },
    "sensor.setpoint": { state: "110" },
    "number.cook_temp": { state: "110", attrs: { min: 90, max: 180, unit_of_measurement: "°C" } },
  },
  "firmware reports an error": {
    "sensor.grill_state": { state: "error" },
    "sensor.cook_state": { state: "error" },
  },
};

for (const [name, overrides] of Object.entries(SCENARIOS)) {
  test(`renders: ${name}`, () => {
    render(makeHass(overrides));
  });
}

test("renders in every language the card knows", () => {
  // A language change forces a skeleton rebuild, so this covers the rebuild
  // path as well as each translation block.
  const card = new Card();
  card.setConfig({ type: "custom:woodfire-grill-card" });
  for (const lang of ["en", "de", "de-AT", "fr", "xx"]) {
    card._hass = makeHass({}, { language: lang });
    card._render();
  }
});

test("survives repeated renders (the once-per-second tick)", () => {
  const card = new Card();
  card.setConfig({ type: "custom:woodfire-grill-card" });
  card._hass = makeHass();
  for (let i = 0; i < 5; i++) card._render();
});

test("renders when the integration is not loaded", () => {
  render(makeHass({}, { loaded: false }));
});

test("renders when several grills need disambiguating", () => {
  const hass = makeHass();
  hass.devices["dev-second"] = { id: "dev-second", name: "Second grill",
                                 serial_number: "ac000w000000001" };
  hass.entities["sensor.second_grill_state"] = {
    entity_id: "sensor.second_grill_state", unique_id: "ac000w000000001_grill_state",
    platform: "ninja_woodfire", device_id: "dev-second", translation_key: "grill_state" };
  hass.states["sensor.second_grill_state"] = {
    entity_id: "sensor.second_grill_state", state: "idle", attributes: {} };
  render(hass);
});

test("renders while an action is pending", () => {
  const card = render(makeHass());
  card._markPending("start");
  card._render();
});

// --- what the render is supposed to have produced --------------------------

test("a connected probe shows its temperature and progress", () => {
  // The regression test for the shadowed `fill`: before the fix this row was
  // built by the skeleton and then never touched again.
  const probe = $(render(makeHass()), "#probe-1");
  assert.equal(probe.style.display, "grid");
  assert.match(probe.querySelector(".probe-stats").innerHTML, /41\.5°C/);
  assert.match(probe.querySelector(".probe-stats").innerHTML, /63°C/);
  assert.equal(probe.querySelector(".probe-fill").style.width, "44%");
});

test("a doneness preset is named on the probe row", () => {
  const probe = $(render(makeHass(SCENARIOS["probe cooking to a doneness preset"])), "#probe-1");
  // "MedRare" is the firmware's spelling; the appliance says "Med Rare".
  assert.match(probe.querySelector(".probe-name").innerHTML, /Beef Med Rare/);
  assert.match(probe.querySelector(".probe-stats").innerHTML, /47°C/);
});

test("each probe names its own preset", () => {
  // Without a second, *different* preset nothing distinguishes the per-probe
  // lookup from one hard-coded at probe 0.
  const card = render(makeHass(SCENARIOS["two probes on different presets"]));
  assert.match($(card, "#probe-1").querySelector(".probe-name").innerHTML, /Beef Med Rare/);
  assert.match($(card, "#probe-2").querySelector(".probe-name").innerHTML, /Chicken Well/);
  assert.doesNotMatch($(card, "#probe-2").querySelector(".probe-name").innerHTML, /Beef/);
});

test("a preset coming off the wire is escaped before it reaches innerHTML", () => {
  // The first firmware-derived string this row interpolates. Everything else
  // here is a number or a translated literal.
  const card = render(makeHass({
    "sensor.probe0_setpoint": { state: "47", unit: "°C", attrs: {
      target_mode: "preset", protein: "<img src=x onerror=alert(1)>" } },
  }));
  const name = $(card, "#probe-1").querySelector(".probe-name").innerHTML;
  assert.doesNotMatch(name, /<img/);
  assert.match(name, /&lt;img/);
});

test("an enum index is left out rather than shown as a number", () => {
  // Whether this firmware sends names or indices has never been captured.
  // "Probe 1 · 2 3" would be worse than no preset at all, so numeric values
  // are dropped and the temperature carries the meaning.
  const probe = $(render(makeHass(SCENARIOS["probe preset sent as enum indices"])), "#probe-1");
  const name = probe.querySelector(".probe-name").innerHTML;
  assert.doesNotMatch(name, /\b2 3\b/);
  assert.doesNotMatch(name, /preset/);
  assert.match(name, /Probe 1/);
});

test("a manual target shows no preset, even with stale fields beside it", () => {
  // The firmware need not clear `protein` / `doneness` when the target is set
  // by hand — it is `target_mode` that says which of them means anything, so
  // that is what decides, not whether the other fields happen to be filled.
  const probe = $(render(makeHass({
    "sensor.probe0_setpoint": { state: "63", unit: "°C", attrs: {
      target_mode: "manual", protein: "Beef", doneness: "MedRare" } },
  })), "#probe-1");
  const name = probe.querySelector(".probe-name").innerHTML;
  assert.doesNotMatch(name, /Beef/);
  assert.doesNotMatch(name, /preset/);
});

test("an unplugged probe is hidden", () => {
  const card = render(makeHass({ "binary_sensor.probe0_plugged_in": { state: "off" } }));
  assert.equal($(card, "#probe-1").style.display, "none");
});

test("the banner and buttons still update with a probe connected", () => {
  // The bug's real damage: `_renderProbe` throwing took out everything below
  // it in `_render`. Assert across the boundary, not just at the probe.
  const card = render(makeHass({
    "sensor.grill_state": { state: "unavailable" },
    "sensor.cook_state": { state: "unavailable" },
  }));
  assert.equal($(card, "#unavail-banner").style.display, "flex");
  assert.ok($(card, "#btn-start")._classes().includes("is-power"),
            "Start should offer to wake an unreachable grill");
});

test("the banner clears once the grill is reachable again", () => {
  assert.equal($(render(makeHass()), "#unavail-banner").style.display, "none");
});

test("the heat control is used for grill mode, a slider otherwise", () => {
  assert.equal($(render(makeHass()), "#ctl-temp-slot").dataset.variant, "heat");
  const smoker = render(makeHass(SCENARIOS["temperature mode (smoker), not heat levels"]));
  assert.equal($(smoker, "#ctl-temp-slot").dataset.variant, "slider");
});

test("the heat control is a radiogroup with one tab stop", () => {
  const segs = $(render(makeHass()), "#ctl-temp-slot").querySelectorAll("button.seg");
  const checked = segs.filter((b) => b.getAttribute("aria-checked") === "true");
  assert.equal(checked.length, 1, "exactly one level is selected");
  assert.equal(checked[0].dataset.val, "2", "Med, matching number.cook_temp");
  assert.equal(segs.map((b) => b.getAttribute("tabindex")).join(","), "-1,0,-1");
});

test("heat levels follow the language, and so does the header", () => {
  const de = render(makeHass({}, { language: "de" }));
  assert.equal($(de, "#ctl-temp-slot").querySelectorAll("button.seg")[1].getAttribute("aria-checked"), "true");
  assert.match($(de, "#ctl-temp-slot").innerHTML, /Mittel/);
  // The setpoint sensor reports the firmware's "Med"; the header must not be
  // left speaking English next to a control that says "Mittel".
  assert.match($(de, "#header-sub").innerHTML, /Mittel/);
  assert.match($(render(makeHass()), "#header-sub").innerHTML, /Med/);
});

test("a temperature tile greys out and comes back", () => {
  // The icon is greyed by an inline colour, so the live branch has to clear
  // that inline colour rather than merely not setting it — otherwise a tile
  // whose reading blinked out once stays grey for the life of the card.
  const card = new Card();
  card.setConfig({ type: "custom:woodfire-grill-card" });

  card._hass = makeHass();
  card._render();
  assert.equal($(card, "#grill-temp").querySelector("ha-icon").style.color, "");

  card._hass = makeHass({ "sensor.grill_temp": { state: "unavailable" } });
  card._render();
  assert.equal($(card, "#grill-temp").querySelector("ha-icon").style.color, "var(--wf-idle)");

  card._hass = makeHass();
  card._render();
  assert.equal($(card, "#grill-temp").querySelector("ha-icon").style.color, "",
               "the tile's own colour has to become visible again");
});

test("the grill's own prompt drives the advisory banner", () => {
  // `sensor.cook_state` was the only source, and on the AWS backend it never
  // carries these — a captured cook went preheat -> heat -> none while the
  // grill twice asked for a flip, so the banner never said so.
  for (const [prompt, expected] of [["flipfood", "Time to flip"],
                                    ["addfood", "Add food"],
                                    ["getfood", "Remove food"]]) {
    const card = render(makeHass({ "sensor.prompt": { state: prompt } }));
    assert.equal($(card, "#advisory").style.display, "flex");
    assert.equal($(card, "#advisory").textContent, expected);
  }
});

test("the prompt outranks the cook phase, and the phase still works alone", () => {
  // Both channels are read. A grill still on Ayla reports the flip in
  // cook_state; one on AWS reports it in the prompt. Neither should win by
  // accident, so the prompt is checked first and named as the authority.
  const both = render(makeHass({
    "sensor.prompt": { state: "getfood" },
    "sensor.cook_state": { state: "flip" },
  }));
  assert.equal($(both, "#advisory").textContent, "Remove food");

  const ayla = render(makeHass({
    "sensor.prompt": { state: "unavailable" },
    "sensor.cook_state": { state: "flip" },
  }));
  assert.equal($(ayla, "#advisory").textContent, "Time to flip");
});

test("no prompt and no advisory phase leaves the banner hidden", () => {
  // The halftime fallback only applies inside its one-minute window; this
  // cook is at 38%, so nothing should be showing.
  assert.equal($(render(makeHass()), "#advisory").style.display, "none");
});

test("the advisory follows the language", () => {
  const de = render(makeHass({ "sensor.prompt": { state: "flipfood" } }, { language: "de" }));
  assert.equal($(de, "#advisory").textContent, "Bitte wenden");
});

test("the progress bar reports its position to assistive tech", () => {
  const card = render(makeHass());
  const bar = $(card, ".progress-bar");
  assert.equal(bar.getAttribute("aria-valuenow"), "38");
  assert.ok(bar.getAttribute("aria-valuetext"));
  // Without a name it announces "progress bar, ends in 4:34" and leaves the
  // listener to guess what is progressing. The two probe bars have one.
  assert.match(card.shadowRoot.innerHTML, /aria-label="Cook progress"/);
  assert.match(render(makeHass({}, { language: "de" })).shadowRoot.innerHTML,
               /aria-label="Garfortschritt"/);
});

test("the probe bar reports temperature, not just a percentage", () => {
  const probeBar = $(render(makeHass()), "#probe-1").querySelector(".probe-bar");
  assert.equal(probeBar.getAttribute("aria-valuenow"), "44");
  assert.match(probeBar.getAttribute("aria-valuetext"), /41\.5°C \/ 63°C/);
});

test("every colour outside :host goes through a token", () => {
  // Stated as a positive rule rather than a hunt for hex literals, because
  // `crimson` and `rgba(…)` are colours too: any declaration that sets one
  // must name a var(). The literals live in the :host block that declares
  // the tokens, and nowhere else.
  //
  // Exempt by line *range*, not by text — matching the :host block's contents
  // as strings would also exempt an identical stray line elsewhere.
  const lines = CODE_LINES;
  const hostStart = lines.findIndex((line) => line.includes(":host {"));
  const hostEnd = lines.findIndex((line, i) => i > hostStart && line.trim() === "}");
  assert.ok(hostStart > 0 && hostEnd > hostStart, "found the :host block");

  // Keywords that are not a colour choice: they defer, clear, or inherit.
  const KEYWORDS = /^(transparent|none|inherit|initial|unset|currentColor|""|0)$/i;
  const CSS_DECL = /\b(?:background|background-color|color|border(?:-[a-z]+)?-color|outline-color|fill|stroke)\s*:\s*([^;"`]+)/gi;
  const JS_ASSIGN = /\.style\.(?:background|backgroundColor|color|borderLeft)\s*=\s*(`[^`]*`|"[^"]*")/g;

  const stray = [];
  lines.forEach((line, i) => {
    if (i >= hostStart && i <= hostEnd) return;
    // The startup banner in the browser console is not part of the card's UI.
    if (line.includes("padding:2px 4px")) return;

    for (const [, value] of [...line.matchAll(CSS_DECL), ...line.matchAll(JS_ASSIGN)]) {
      const v = value.trim().replace(/^[`"]|[`"]$/g, "").trim();
      if (!v || v.includes("var(") || v.includes("${") || KEYWORDS.test(v)) continue;
      stray.push(`  ${i + 1}: ${line.trim()}`);
    }
  });
  assert.deepEqual(stray, [], `colours not going through a token:\n${stray.join("\n")}`);
});

test("the progress label does not go back to mix-blend-mode", () => {
  // It inverts against the bar's empty track rather than contrasting with it,
  // which left the countdown almost invisible on a light theme.
  assert.ok(!CODE().includes("mix-blend-mode"),
            "use the card-background halo instead");
});

test("the skeleton contains every element the render path reaches for", () => {
  // The stub fabricates an element for any selector, so a typo'd id in the
  // skeleton is invisible to every other test here — `if (el)` is always
  // true and the card quietly patches nothing. Read the ids the card asks
  // for straight out of its own source and check the markup has them.
  const card = render(makeHass());
  const skeleton = card.shadowRoot.innerHTML;
  const code = CODE();
  const asked = new Set(
    [...code.matchAll(/querySelector\("#([\w-]+)"\)/g)].map((m) => m[1])
      .concat([...code.matchAll(/_set(?:Text|HTML|Style)\("([\w-]+)"/g)].map((m) => m[1]))
      .concat([...code.matchAll(/_setBtnDisabled\("([\w-]+)"/g)].map((m) => m[1]))
      // The probe rows are addressed by a built id, so no literal to find.
      .concat(["probe-1", "probe-2"])
  );
  assert.ok(asked.size > 15, `expected to find the id lookups, got ${asked.size}`);

  const missing = [...asked].filter((id) => !skeleton.includes(`id="${id}"`));
  // #ctl-temp and #ctl-temp-badge live in the slot the temp control builds,
  // not in the skeleton; #ctl-heat likewise.
  const inSlot = ["ctl-temp", "ctl-temp-badge", "ctl-heat"];
  assert.deepEqual(missing.filter((id) => !inSlot.includes(id)), []);

  // Class selectors too — `.probe-fill` is the element the original bug was
  // reaching for, and renaming it in the skeleton would be just as invisible.
  const classes = new Set(
    [...code.matchAll(/querySelector(?:All)?\("\.([\w-]+)"\)/g)].map((m) => m[1])
  );
  assert.ok(classes.size >= 4, `expected class lookups, got ${classes.size}`);
  assert.deepEqual(
    [...classes].filter((c) => !skeleton.includes(`class="${c}`)
                            && !skeleton.includes(` ${c}"`)),
    []);

  const slot = card.shadowRoot.querySelector("#ctl-temp-slot").innerHTML;
  assert.ok(slot.includes('id="ctl-heat"'), "the heat group is built into the slot");
});

test("the heat control's markup is a real radiogroup", () => {
  // Asserted against the markup the card wrote, not against stub elements:
  // the buttons this test reads are parsed back out of that markup.
  const slot = $(render(makeHass()), "#ctl-temp-slot");
  assert.match(slot.innerHTML, /role="radiogroup"/);
  const segs = slot.querySelectorAll("button.seg");
  assert.equal(segs.length, 3);
  assert.deepEqual(segs.map((b) => b.getAttribute("role")), ["radio", "radio", "radio"]);
  assert.deepEqual(segs.map((b) => b.dataset.val), ["1", "2", "3"]);
  assert.deepEqual(segs.map((b) => b.textContent), ["Lo", "Med", "High"]);
});

// --- the heat control commands a lit grill, so drive it for real ----------

/** A rendered card plus the three heat buttons and the service log. */
function heatControl(overrides = {}) {
  // Start from an empty queue and an empty log, so what a test asserts on is
  // only what the interaction it performs produced.
  pending.clear();
  const hass = makeHass(overrides);
  const card = render(hass);
  flushTimers();
  hass.calls.length = 0;
  return { card, hass, segs: $(card, "#ctl-temp-slot").querySelectorAll("button.seg") };
}

const levels = (hass) =>
  hass.calls.filter(c => c.service === "set_value").map(c => c.data.value);

test("clicking a heat level commands the grill once, straight away", () => {
  const { hass, segs } = heatControl();
  segs[2]._fire("click");
  assert.deepEqual(levels(hass), [3]);
  flushTimers();
  assert.deepEqual(levels(hass), [3], "nothing trailing behind it");
});

test("arrowing across the heat levels sends one command, not one per key", () => {
  // Each of these is a full cook re-issue mid-cook. At keyboard auto-repeat,
  // committing per keypress would be a burst of them at a lit grill.
  const { hass, segs } = heatControl();
  segs[1]._fire("keydown", { key: "ArrowLeft" });
  segs[0]._fire("keydown", { key: "ArrowRight" });
  segs[1]._fire("keydown", { key: "ArrowRight" });
  assert.deepEqual(levels(hass), [], "nothing sent while the keys are moving");
  flushTimers();
  assert.deepEqual(levels(hass), [3], "only where the user stopped");
});

test("a click beats a keypress the user has already moved on from", () => {
  // The click is the deliberate, final choice. If it did not cancel the
  // trailing keyboard commit, clicking High after arrowing to Med would send
  // 3 and then 2, and the grill would settle on Med — with the card agreeing,
  // because Home Assistant confirms whatever the stale timer sent.
  const { hass, segs } = heatControl();
  segs[0]._fire("keydown", { key: "ArrowRight" });   // queues Med
  segs[2]._fire("click");                            // means High
  flushTimers();
  assert.deepEqual(levels(hass), [3]);
});

test("arrow keys skip a level the current mode cannot use", () => {
  // Lo unusable: arrowing left off Med must land on High, not strand the user
  // on a disabled button.
  const { hass, segs } = heatControl({
    "number.cook_temp": { state: "2", attrs: { min: 2, max: 3, unit_of_measurement: "level" } },
  });
  assert.ok(segs[0].hasAttribute("disabled"), "Lo is out of range");
  segs[1]._fire("keydown", { key: "ArrowLeft" });
  flushTimers();
  assert.deepEqual(levels(hass), [3]);
});

test("the tab stop is never a disabled level", () => {
  // A setpoint outside the mode's range leaves its button checked *and*
  // disabled; handing it the group's only tab stop leaves the group with none.
  const { segs } = heatControl({
    "number.cook_temp": { state: "1", attrs: { min: 2, max: 3, unit_of_measurement: "level" } },
  });
  const stop = segs.find(b => b.getAttribute("tabindex") === "0");
  assert.ok(stop, "the group keeps exactly one tab stop");
  assert.ok(!stop.hasAttribute("disabled"));
  assert.equal(segs.filter(b => b.getAttribute("tabindex") === "0").length, 1);
});

test("leaving the dashboard cancels a queued heat command", () => {
  const { card, hass, segs } = heatControl();
  segs[0]._fire("keydown", { key: "ArrowRight" });
  card.disconnectedCallback();
  flushTimers();
  assert.deepEqual(levels(hass), [], "a card off-screen must not command the grill");
});

test("changing mode cancels a queued heat level", () => {
  // "3" means High in grill mode and 3 °C nowhere. The integration would
  // clamp it into a legal but unintended temperature.
  const { card, hass, segs } = heatControl();
  segs[2]._fire("keydown", { key: "ArrowRight" });
  card._hass = makeHass(SCENARIOS["temperature mode (smoker), not heat levels"]);
  card._hass.calls = hass.calls;
  card._render();
  flushTimers();
  assert.deepEqual(levels(hass), []);
});

// --- the render path must not churn an aria-live region -------------------

test("a live region is only rewritten when its text changes", () => {
  // `textContent =` replaces the node even for an identical string. At one
  // render per second that is a screen reader repeating "Grill unreachable"
  // once a second for as long as the grill is away.
  const card = new Card();
  card.setConfig({ type: "custom:woodfire-grill-card" });
  card._hass = makeHass({
    "sensor.grill_state": { state: "unavailable" },
    "sensor.cook_state": { state: "unavailable" },
  });
  card._render();

  let writes = 0;
  const banner = $(card, "#unavail-text");
  const text = banner.textContent;
  Object.defineProperty(banner, "textContent", {
    get: () => text,
    set: () => { writes++; },
  });
  for (let i = 0; i < 5; i++) card._render();
  assert.equal(writes, 0, "the banner said the same thing five times over");
});

test("the temperature tiles take their colour from the stylesheet", () => {
  // Both halves of the grey-out fix have to hold: the render path clears the
  // inline colour, and there has to be a rule underneath for that to reveal.
  for (const id of ["grill-temp", "air-temp", "smoke-temp"]) {
    assert.match(CODE(), new RegExp(`#${id} \\.temp-icon \\{ color: var\\(--wf-`),
                 `${id} needs its colour in CSS, not inline`);
  }
  const skeleton = render(makeHass()).shadowRoot.innerHTML;
  assert.equal((skeleton.match(/class="temp-icon"/g) || []).length, 4,
               "three tiles plus the lid icon carry the class the rules hang off");
});

test("the mode dropdown is populated from the select entity", () => {
  const sel = $(render(makeHass()), "#ctl-mode");
  assert.equal(sel.options.length, 7);
  assert.equal(sel.options[0].value, "grill");
  assert.equal(sel.value, "grill");
});

console.log(`\n${failures ? `${failures} failing` : "all passing"}`);
process.exit(failures ? 1 : 0);
