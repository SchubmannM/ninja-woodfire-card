/**
 * Tests for grill auto-discovery.
 *
 *   node test/discovery.test.mjs
 *
 * `dsn` used to be mandatory. It is now only needed when an account has more
 * than one grill, so these cover the three shapes that matter: one grill found
 * silently, several reported rather than guessed, and an explicit `dsn` always
 * winning.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "..", "dist", "woodfire-grill-card.js"), "utf8");

const sandbox = {
  HTMLElement: class { attachShadow() { return {}; } },
  customElements: { define() {} },
  window: {}, console: { info() {} },
  setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {},
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(source + "\n;globalThis.__Card = WoodfireGrillCard;", sandbox);
const Card = sandbox.__Card;

/** A card instance with the constructor's DOM work bypassed. */
function makeCard(config, hass) {
  const card = Object.create(Card.prototype);
  card._config = { ...(config || {}) };
  if (card._config.dsn != null) card._config.dsn = String(card._config.dsn);
  card._resolvedDsn = null;
  card._dsnAmbiguity = null;
  card._entityCache = new Map();
  card._hass = hass;
  return card;
}

function hassWith(grills) {
  const entities = {}, devices = {}, states = {};
  grills.forEach(({ dsn, deviceId, withSerial = true }) => {
    devices[deviceId] = { id: deviceId, name: "WoodNinja",
                          serial_number: withSerial ? dsn : undefined };
    for (const key of ["grill_temp", "grill_state", "cook_state"]) {
      const eid = `sensor.${deviceId.slice(0, 4)}_${key}`;
      entities[eid] = { entity_id: eid, platform: "ninja_woodfire",
                        device_id: deviceId, translation_key: key,
                        unique_id: `${dsn}_${key}` };
      states[eid] = { entity_id: eid, state: "1", attributes: {} };
    }
  });
  // An unrelated integration must never be mistaken for a grill.
  entities["sensor.kitchen_temp"] = { entity_id: "sensor.kitchen_temp",
    platform: "shelly", device_id: "other", translation_key: "temp" };
  devices["other"] = { id: "other", serial_number: "SHELLY123" };
  return { entities, devices, states };
}

let failures = 0;
const test = (name, fn) => {
  try { fn(); console.log(`  ok   ${name}`); }
  catch (err) { failures++; console.log(`  FAIL ${name}\n       ${err.message}`); }
};

console.log("grill discovery\n");

test("a single grill is found with no dsn configured", () => {
  const card = makeCard({}, hassWith([{ dsn: "AC000W000000001", deviceId: "devaaaa1" }]));
  assert.equal(card._resolveDsn(), "AC000W000000001");
  assert.equal(card._dsnAmbiguity, null);
});

test("discovery falls back to the unique_id when serial_number is absent", () => {
  // Older Home Assistant does not expose serial_number on hass.devices.
  const card = makeCard({}, hassWith([
    { dsn: "AC000W000000002", deviceId: "devbbbb2", withSerial: false }]));
  assert.equal(card._resolveDsn(), "AC000W000000002");
});

test("two grills are reported, not guessed", () => {
  const card = makeCard({}, hassWith([
    { dsn: "AC000W000000001", deviceId: "devaaaa1" },
    { dsn: "AC000W000000002", deviceId: "devbbbb2" }]));
  assert.equal(card._resolveDsn(), "", "must not pick one at random");
  // Spread first: the sandbox has its own Array realm, so a strict deep-equal
  // against an array built out here fails on prototype rather than contents.
  assert.deepEqual([...card._dsnAmbiguity],
                   ["AC000W000000001", "AC000W000000002"]);
});

test("an explicit dsn wins and clears ambiguity", () => {
  const card = makeCard({ dsn: "AC000W000000002" }, hassWith([
    { dsn: "AC000W000000001", deviceId: "devaaaa1" },
    { dsn: "AC000W000000002", deviceId: "devbbbb2" }]));
  assert.equal(card._resolveDsn(), "AC000W000000002");
  assert.equal(card._dsnAmbiguity, null);
});

test("other integrations are not mistaken for grills", () => {
  const card = makeCard({}, hassWith([{ dsn: "AC000W000000001", deviceId: "devaaaa1" }]));
  const grills = card._discoverGrills();
  assert.equal(grills.length, 1);
  assert.ok(!grills.some(g => g.dsn === "SHELLY123"));
});

test("no grills at all resolves to empty without throwing", () => {
  const card = makeCard({}, { entities: {}, devices: {}, states: {} });
  assert.equal(card._resolveDsn(), "");
  assert.equal(card._dsnAmbiguity, null);
});

test("entities resolve without a dsn (single grill)", () => {
  const hass = hassWith([{ dsn: "AC000W000000001", deviceId: "devaaaa1" }]);
  const card = makeCard({}, hass);
  const eid = card._findEntity("sensor", "grill_temp");
  assert.ok(eid, "should find the entity with no dsn configured");
  assert.ok(hass.entities[eid].platform === "ninja_woodfire");
});

test("setConfig no longer requires a dsn", () => {
  const card = Object.create(Card.prototype);
  card._render = () => {};
  assert.doesNotThrow(() => card.setConfig({ type: "custom:woodfire-grill-card" }));
  assert.doesNotThrow(() => card.setConfig({}));
});

console.log(`\n${failures ? `${failures} failing` : "all passing"}`);
process.exit(failures ? 1 : 0);
