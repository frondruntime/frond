import { describe, expect, test } from "bun:test";
import type { Frond } from "@frondruntime/core";
import * as Protocol from "../src/protocol";

const started: Frond.RuntimeEvent = {
  _tag: "AcquireStarted",
  seq: 1,
  at: 1_700_000_000_000,
  node: "Desk",
  keyText: "",
  incarnation: 1,
  job: 1,
};

// A report as the runtime builds it: plain data, which crosses as it is.
const report: Frond.Report = {
  id: "runtime_1_000000:1",
  code: "frond/defect",
  outcome: "Defect",
  recovery: "retry",
  report: "report",
  runtime: "runtime_1_000000",
  node: { name: "Till", incarnation: 1 },
  work: { kind: "acquire", call: null, run: null, job: 1 },
  workflow: null,
  cause: [{ name: "Error", message: "drawer jammed", frames: [] }],
  truncated: false,
  fingerprint: "frond/defect|Till|acquire",
  trace: null,
  at: 1,
};

describe("the protocol", () => {
  test("names the default port, path and url a hub listens on", () => {
    expect(Protocol.version).toBe(2);
    expect(Protocol.defaultPort).toBe(17391);
    expect(Protocol.attachPath).toBe("/attach");
    expect(Protocol.defaultAttachUrl).toBe("ws://127.0.0.1:17391/attach");
  });

  test("decodes each message the attachment sends as it was encoded", () => {
    const messages: ReadonlyArray<Protocol.AttachMessage> = [
      {
        _tag: "Hello",
        version: Protocol.version,
        name: "shop",
        runtimeId: "runtime_1_000000",
        values: "full",
        actions: [],
        writes: false,
      },
      {
        _tag: "Hello",
        version: Protocol.version,
        name: "shop",
        runtimeId: "runtime_1_000000",
        values: "full",
        actions: ["Desk"],
        writes: false,
        catalog: {
          nodes: [
            {
              name: "Desk",
              operations: [
                { name: "book", input: { dialect: "draft-2020-12", schema: { type: "number" } } },
                { name: "clear", input: "unknown" },
              ],
            },
          ],
          workflows: [{ name: "signOut", input: "unknown" }],
        },
      },
      { _tag: "Event", event: started, dropped: 0 },
      { _tag: "Reported", report, dropped: 1 },
      {
        _tag: "Written",
        write: {
          at: 1_700_000_000_000,
          stages: ["book", null],
          boxes: [
            {
              places: [{ node: "Desk", keyText: "", incarnation: 1, path: "$seats" }],
              before: 4,
              after: 5,
            },
          ],
          collections: [],
          atoms: [],
        },
        dropped: 2,
      },
      { _tag: "ActionAnswer", requestId: "a1", outcome: { _tag: "Done" } },
      {
        _tag: "ActionAnswer",
        requestId: "a2",
        outcome: { _tag: "Failure", error: { _tag: "Defect" }, report: "runtime_1_000000:1" },
      },
      {
        _tag: "Logged",
        log: { level: "ERROR", at: 2, message: "spilled", annotations: {}, cause: "Error: x" },
        dropped: 0,
      },
      {
        _tag: "SnapshotAnswer",
        requestId: "r1",
        entries: [{ node: "Desk", keyText: "", value: { _tag: "EncodedBigInt", value: "1" } }],
      },
    ];
    for (const message of messages) {
      expect(Protocol.decodeAttachFrame(Protocol.encodeFrame(message))).toStrictEqual(message);
    }
  });

  test("decodes the message the hub sends as it was encoded", () => {
    const requests: ReadonlyArray<Protocol.HubMessage> = [
      { _tag: "SnapshotRequest", requestId: "r2" },
      { _tag: "SnapshotRequest", requestId: "r3", values: "full" },
      { _tag: "SnapshotRequest", requestId: "r4", sources: true },
      {
        _tag: "ActionRequest",
        requestId: "a1",
        action: { _tag: "Evict", node: "Desk", keyText: "" },
      },
      {
        _tag: "ActionRequest",
        requestId: "a2",
        action: { _tag: "Refresh", node: "Shop", keyText: '{"id":"a"}' },
      },
      {
        _tag: "ActionRequest",
        requestId: "a3",
        action: {
          _tag: "Call",
          node: "Desk",
          keyText: "",
          operation: "book",
          input: { seats: 2 },
        },
      },
      {
        _tag: "ActionRequest",
        requestId: "a4",
        action: { _tag: "OpenNode", node: "Seat", key: { row: "A", number: 1 } },
      },
      { _tag: "ActionRequest", requestId: "a5", action: { _tag: "OpenNode", node: "Desk" } },
      {
        _tag: "ActionRequest",
        requestId: "a6",
        action: { _tag: "RunWorkflow", workflow: "signOut", input: { reason: "idle" } },
      },
      { _tag: "ActionRequest", requestId: "a7", action: { _tag: "RunWorkflow", workflow: "x" } },
    ];
    for (const request of requests) {
      expect(Protocol.decodeHubFrame(Protocol.encodeFrame(request))).toStrictEqual(request);
    }
  });

  test("carries an event whose tag it does not know unchanged", () => {
    const later = { _tag: "WorkflowStarted", seq: 7, at: 2, workflow: "signOut", run: 1 };
    const frame = JSON.stringify({ _tag: "Event", event: later, dropped: 3 });
    // The decoded event is typed as the events core knows, so it is compared as plain data.
    expect<unknown>(Protocol.decodeAttachFrame(frame)).toStrictEqual({
      _tag: "Event",
      event: later,
      dropped: 3,
    });
  });

  test("decodes a frame that is not a message to nothing", () => {
    const garbage = [
      "",
      "not json",
      "null",
      "[]",
      "42",
      JSON.stringify({ _tag: "Unknown" }),
      JSON.stringify({ _tag: "Hello", version: "1", name: "shop" }),
      JSON.stringify({ _tag: "Hello", version: 1 }),
      JSON.stringify({ _tag: "Hello", version: 1, name: "shop" }),
      JSON.stringify({ _tag: "Event", event: { seq: 1, at: 1 }, dropped: 0 }),
      JSON.stringify({ _tag: "Event", event: started, dropped: -1 }),
      JSON.stringify({ _tag: "Event", event: { ...started, seq: "1" }, dropped: 0 }),
      JSON.stringify({ _tag: "SnapshotAnswer", requestId: "r", entries: {} }),
      JSON.stringify({ _tag: "SnapshotRequest", requestId: 1 }),
      JSON.stringify({ _tag: "ActionRequest", requestId: "a", action: { _tag: "Evict" } }),
      // An action of the first version, which named the instance by a number.
      JSON.stringify({
        _tag: "ActionRequest",
        requestId: "a",
        action: { _tag: "Evict", instance: 1 },
      }),
      JSON.stringify({
        _tag: "ActionRequest",
        requestId: "a",
        action: { _tag: "Call", node: "Desk", keyText: "" },
      }),
      JSON.stringify({
        _tag: "ActionRequest",
        requestId: "a",
        action: { _tag: "Drop", node: "Desk", keyText: "" },
      }),
      JSON.stringify({
        _tag: "ActionRequest",
        requestId: "a",
        action: { _tag: "OpenNode", key: 1 },
      }),
      JSON.stringify({
        _tag: "ActionRequest",
        requestId: "a",
        action: { _tag: "RunWorkflow", name: "signOut" },
      }),
      JSON.stringify({
        _tag: "Hello",
        version: 2,
        name: "shop",
        runtimeId: "r",
        catalog: { nodes: [{ name: "Desk" }], workflows: [] },
      }),
      JSON.stringify({
        _tag: "Hello",
        version: 2,
        name: "shop",
        runtimeId: "r",
        catalog: { nodes: [], workflows: [{ name: "x", input: 1 }] },
      }),
      JSON.stringify({ _tag: "ActionAnswer", requestId: "a", outcome: { _tag: "Maybe" } }),
      JSON.stringify({ _tag: "SnapshotRequest", requestId: "r", values: "everything" }),
      JSON.stringify({ _tag: "Hello", version: 1, name: "shop", runtimeId: "r", values: "x" }),
      JSON.stringify({ _tag: "Reported", report: { id: 1, code: "x" }, dropped: 0 }),
      JSON.stringify({ _tag: "Reported", report, dropped: -1 }),
      JSON.stringify({ _tag: "Logged", log: { level: "ERROR", at: 1 }, dropped: 0 }),
    ];
    for (const frame of garbage) {
      expect(Protocol.decodeAttachFrame(frame)).toBeUndefined();
      expect(Protocol.decodeHubFrame(frame)).toBeUndefined();
    }
    // Each side decodes only what the other sends.
    const request = Protocol.encodeFrame({ _tag: "SnapshotRequest", requestId: "r" });
    expect(Protocol.decodeAttachFrame(request)).toBeUndefined();
    const hello = Protocol.encodeFrame({
      _tag: "Hello",
      version: 1,
      name: "shop",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
      writes: false,
    });
    expect(Protocol.decodeHubFrame(hello)).toBeUndefined();
  });

  test("reads a Hello from before the value policy and actions as full values and no actions", () => {
    const older = JSON.stringify({ _tag: "Hello", version: 1, name: "shop", runtimeId: "r" });
    expect(Protocol.decodeAttachFrame(older)).toMatchObject({
      _tag: "Hello",
      values: "full",
      actions: [],
      writes: false,
    });
    expect(Protocol.decodeAttachFrame(older)).not.toHaveProperty("catalog");
  });
});
