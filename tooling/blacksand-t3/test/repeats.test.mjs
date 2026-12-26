// node --test: a hold says when exactly the same addresses held an earlier release, never on odd or partial evidence.
import { test } from "node:test";
import assert from "node:assert/strict";

import { comparableHosts, rememberHosts, repeatOf } from "../lib/repeats.mjs";

const v = (n, track = "nightly") => `0.1.18-${track}.20261225.${n}`;
const proxy = ["proxy.new.dev"], both = ["docs.new.dev", "proxy.new.dev"];

test("a repeat names the newest earlier release held for exactly the same addresses", () => {
  let history;
  const hold = (n, hosts) => {
    history = rememberHosts({ version: v(n), hosts }, history);
    return repeatOf({ version: v(n), hosts }, history);
  };
  assert.deepEqual([hold(6761, proxy), hold(6774, both), hold(6787, both), hold(6787, both)], ["", "", " They held Nightly 6774 too.", " They held Nightly 6774 too."]);
  // An older fallback that fails afterwards isn't a later repeat, and doesn't change the newest one's.
  assert.deepEqual([hold(6746, both), hold(6787, both)], ["", " They held Nightly 6774 too."]);
  assert.deepEqual([hold(6790, null), hold(6791, ["docs.new.dev"]), hold(6792, proxy)], ["", "", " It held Nightly 6761 too."]);
  assert.equal(repeatOf({ version: v(9, "preview"), hosts: both }, history), "", "another track");
  for (let n = 6800; n < 6820; n++) hold(n, both);
  assert.deepEqual(history.map(({ version }) => version), [6819, 6818, 6817, 6816, 6815].map((n) => v(n)));
});

test("a recheck of the same release says what the first check said, also when the history is full", () => {
  for (let between = 0; between < 7; between++) {
    let history = rememberHosts({ version: v(1), hosts: proxy }, []);
    for (let n = 0; n < between; n++) history = rememberHosts({ version: v(2 + n), hosts: both }, history);
    const said = [1, 2, 3].map(() => repeatOf({ version: v(20), hosts: proxy }, (history = rememberHosts({ version: v(20), hosts: proxy }, history))));
    assert.deepEqual(said, Array(3).fill(between < 4 ? " It held Nightly 1 too." : ""), `${between} between`);
  }
});

test("odd or partial evidence compares with nothing and never throws", () => {
  assert.deepEqual(comparableHosts([{ host: "b.dev" }, { host: "a.dev" }, { host: "b.dev" }]), ["a.dev", "b.dev"]);
  const odd = { toString: null };
  for (const found of [undefined, null, "a.dev", [], [null], [{}], [{ host: 123 }], [{ host: odd }], [{ host: "a.dev" }, { host: odd }], [{ host: "a.dev" }, { host: "b dev" }], Array.from({ length: 51 }, (_, i) => ({ host: `h${i}.dev` }))]) {
    assert.equal(comparableHosts(found), null);
  }
  for (const history of [undefined, null, "x", {}, [null], [{ hosts: both }], [{ version: odd, hosts: both }], [{ version: "6774; rm", hosts: both }], [{ version: "00.1.18", hosts: both }], [{ version: "0.1.18-nightly.20260231.6711", hosts: both }], [{ version: "0.1.18-nightly.01231225.6711", hosts: both }], [{ version: `0.1.${"9".repeat(80)}`, hosts: both }], [{ version: "0.1.18-nightly.00001225.1", hosts: both }], [{ version: v(6774) }],
    [{ version: v(6774), hosts: ["docs.new.dev,proxy.new.dev"] }], [{ version: v(6774), hosts: [odd, odd] }], [{ version: v(6774), hosts: [both] }]]) {
    assert.equal(repeatOf({ version: v(6787), hosts: both }, history), "");
    assert.deepEqual(rememberHosts({ version: v(6787), hosts: both }, history), [{ version: v(6787), hosts: both }]);
    assert.deepEqual(rememberHosts({ version: v(6787), hosts: null }, history), []);
  }
  for (const version of [null, "", odd, "main"]) assert.equal(repeatOf({ version, hosts: both }, [{ version: v(6774), hosts: both }]), "");
});
