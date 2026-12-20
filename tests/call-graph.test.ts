import assert from "node:assert/strict";
import { test } from "node:test";
import { callGraphData, followCall } from "../src/callGraphData.ts";
import type { CodeSymbol, Edge } from "../server/types.ts";
const symbol = (id: string, name = id): CodeSymbol => ({
  id,
  name,
  path: id + ".c",
  line: 1,
  endLine: 99,
  column: 0,
  signature: name,
  hash: id,
  contextHash: id,
  brief: null,
  detail: null,
  analysisStatus: "missing",
  origin: null,
});
const edge = (from: string, to: string, line: number): Edge => ({
  from,
  to,
  line,
  kind: "call-candidate",
  label: "调用",
  path: from + ".c",
});
test("static sites distinguish registration, recursion and alternative definitions without inventing an order for the same line", () => {
  const center = symbol("center");
  const symbols = [
    center,
    symbol("a", "visit"),
    symbol("b", "visit"),
    symbol("helper"),
  ];
  const graph = callGraphData(
    symbols,
    [
      edge("center", "center", 21),
      edge("center", "a", 12),
      edge("center", "b", 12),
      edge("center", "helper", 12),
      edge("helper", "center", 8),
      {
        ...edge("callback:x", "center", 3),
        kind: "callback-registration",
        label: ".visit",
      },
    ],
    center.id,
  );
  assert.deepEqual(
    graph.outgoing.map((x) => [x.edge.line, x.alternatives, x.recursive]),
    [
      [12, 2, false],
      [12, 2, false],
      [12, 1, false],
      [21, 1, true],
    ],
  );
  assert.equal(graph.incoming.length, 2);
  assert.equal(graph.incoming[0].other, undefined);
  assert.equal(graph.incoming[0].edge.kind, "callback-registration");
  assert.equal(graph.incoming[1].other?.id, "helper");
});
test("graph paths collapse recursive visits and maintain a bounded history", () => {
  const a = symbol("a"),
    b = symbol("b");
  assert.deepEqual(followCall([a, b], a), [a]);
  assert.deepEqual(followCall([a], a), [a]);
  const path = Array.from({ length: 65 }, (_, i) => symbol(String(i))).reduce<
    CodeSymbol[]
  >(followCall, []);
  assert.equal(path.length, 32);
  assert.equal(path.at(-1)?.id, "64");
});
