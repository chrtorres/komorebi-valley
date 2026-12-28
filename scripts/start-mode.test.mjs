import test from "node:test";
import assert from "node:assert/strict";
import { resolveStartMode } from "../src/start-mode.js";

const q = (s = "") => new URLSearchParams(s);
test("Celestial Storm is the default for players; the Veiled Pass is the tutorial", () => {
  assert.equal(resolveStartMode({ params: q() }), "storm");
  assert.equal(resolveStartMode({ params: q(), stormSave: '{"active":true}' }), "storm");
  assert.equal(resolveStartMode({ params: q(), stormSave: '{"active":false}' }), "pass");
  assert.equal(resolveStartMode({ params: q(), stormSave: "{not json" }), "storm");
});
test("?start overrides everything; automation keeps its Veiled Pass contracts", () => {
  assert.equal(resolveStartMode({ params: q("start=pass") }), "pass");
  assert.equal(resolveStartMode({ params: q("start=storm"), webdriver: true }), "storm");
  assert.equal(resolveStartMode({ params: q("start=pass"), stormSave: '{"active":true}' }), "pass");
  assert.equal(resolveStartMode({ params: q(), webdriver: true }), "pass");
  assert.equal(resolveStartMode({ params: q("start=moon"), webdriver: true }), "pass");
  assert.equal(resolveStartMode({ params: q("start=moon") }), "storm");
  assert.equal(resolveStartMode({ params: q("start=player"), webdriver: true }), "storm");
  assert.equal(resolveStartMode({ params: q("start=player"), webdriver: true, stormSave: '{"active":false}' }), "pass");
});
