// The recording `--record` writes and `--replay` reads: a header line, then each `Observed` as one
// JSON line, written by the owner's recorder and rebuilt into a hub's reads by a replay.
import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { Observed } from "../src/hub";
import { recorder, replay } from "../src/recording";
import { eventFrame, failureOf, readsClient, successOf } from "./hubTestFixtures";

const directories: Array<string> = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const scratch = (): string => {
  const directory = mkdtempSync(join(tmpdir(), "frond-hub-recording-"));
  directories.push(directory);
  return directory;
};

const line = (value: unknown) => `${JSON.stringify(value)}\n`;

const header = (fields: Record<string, unknown> = {}) =>
  line({ _tag: "Recording", format: 1, protocol: 2, ringSize: 10, ...fields });

const received = (connection: number, frame: unknown): Observed => ({
  _tag: "Received",
  connection,
  at: 1_700_000_000_000,
  frame: JSON.stringify(frame),
});

const hello = {
  _tag: "Hello",
  version: 2,
  name: "shop",
  runtimeId: "runtime_1",
  values: "full",
  actions: ["Desk"],
};

const replayed = (text: string) => readsClient(Effect.runSync(replay(text)));

const unreadable = (text: string) => Effect.runSync(Effect.flip(replay(text)));

describe("the recorder", () => {
  test("writes the header and then each Observed, opened only when told", () => {
    const directory = scratch();
    const path = join(directory, "session.jsonl");
    const recording = recorder(path);
    const [a, b, c] = [received(1, hello), received(1, eventFrame(1)), received(1, eventFrame(2))];
    const closed: Observed = { _tag: "Closed", connection: 1, at: 1_700_000_000_001 };
    // The header, written exactly so.
    const first = '{"_tag":"Recording","format":1,"protocol":2,"ringSize":3}\n';
    recording.observe(a);
    expect(existsSync(path)).toBe(false);
    recording.open(3);
    expect(readFileSync(path, "utf8")).toBe(`${first}${line(a)}`);
    recording.observe(b);
    recording.observe(closed);
    recording.close();
    expect(() => recording.observe(c)).not.toThrow();
    expect(readFileSync(path, "utf8")).toBe(`${first}${line(a)}${line(b)}${line(closed)}`);

    // A file that was there before is emptied and narrowed to its owner.
    const existing = join(directory, "existing.jsonl");
    writeFileSync(existing, "an earlier session\n".repeat(20));
    chmodSync(existing, 0o644);
    const again = recorder(existing);
    again.observe(a);
    again.open(3);
    again.close();
    expect(readFileSync(existing, "utf8")).toBe(`${first}${line(a)}`);
    expect(statSync(existing).mode & 0o777).toBe(0o600);
  });
});

describe("a replay", () => {
  test("ends every connection the recording left open, and drops a torn last line", async () => {
    const whole =
      header() +
      line(received(1, hello)) +
      line(received(1, eventFrame(1))) +
      line(received(1, eventFrame(2, "AcquireEnded")));
    const torn = `${whole}{"_tag":"Received","connection":1,"at":17`;
    for (const text of [torn, whole]) {
      const client = replayed(text);
      expect(successOf(await client.call("list_runtimes"))).toStrictEqual({
        ringSize: 10,
        runtimes: [
          {
            runtime: "shop",
            runtimeId: "runtime_1",
            values: "full",
            actions: ["Desk"],
            writes: false,
            attached: false,
            fill: 2,
            dropped: 0,
          },
        ],
      });
      expect(successOf(await client.call("read_events", { runtime: "shop" }))).toStrictEqual({
        events: [eventFrame(1).event, eventFrame(2, "AcquireEnded").event],
        lastIndex: 2,
        fill: 2,
        dropped: 0,
      });
      const state = await client.call("read_state", { runtime: "shop" });
      expect(failureOf(state)).toBe("RuntimeDetached");
      expect(state.ok ? "" : state.failure.message).toContain("is not attached now");
      expect(failureOf(await client.call("read_state", { runtime: "nowhere" }))).toBe(
        "RuntimeNotFound"
      );
      for (const runtimeId of ["runtime_9", "runtime_1"]) {
        expect(
          failureOf(
            await client.call("evict", { runtime: "shop", runtimeId, node: "Desk", keyText: "" })
          )
        ).toBe("RuntimeDetached");
      }
    }
  });

  test("answers an action aimed at a runtime another replaced RuntimeDetached", async () => {
    const closed: Observed = { _tag: "Closed", connection: 1, at: 1_700_000_000_000 };
    const text =
      header() +
      line(received(1, hello)) +
      line(closed) +
      line(received(2, { ...hello, runtimeId: "runtime_2" }));
    const client = replayed(text);
    for (const runtimeId of ["runtime_1", "runtime_2"]) {
      const answer = await client.call("evict", {
        runtime: "shop",
        runtimeId,
        node: "Desk",
        keyText: "",
      });
      expect(failureOf(answer)).toBe("RuntimeDetached");
      expect(answer.ok ? "" : answer.failure.message).toContain("is not attached now");
    }
  });

  test("refuses what it cannot rebuild", async () => {
    for (const [text, at] of [
      [line(received(1, hello)), "Line 1"],
      ["", "Line 1"],
      [header({ protocol: 1 }), "Line 1"],
      [header({ ringSize: 0 }), "Line 1"],
      [`${header()}not json\n${line(received(1, hello))}`, "Line 2"],
      [
        `${header()}${line(received(1, hello))}${line({ _tag: "Opened", connection: 1 })}`,
        "Line 3",
      ],
    ] as const) {
      const failure = unreadable(text);
      expect(failure._tag).toBe("RecordingUnreadable");
      expect(failure.message).toContain(at);
    }

    // A byte that is not UTF-8 fails with its line, where reading the file as text would have
    // turned it into U+FFFD inside a string the line still reads as.
    const bytes = (...parts: ReadonlyArray<string | ReadonlyArray<number>>) =>
      Buffer.concat(parts.map((part) => Buffer.from(part as string)));
    const damaged = bytes(
      header(),
      `{"_tag":"Received","connection":1,"at":1,"frame":"`,
      [0xff],
      `"}\n`,
      line(received(1, hello))
    );
    const failure = Effect.runSync(Effect.flip(replay(damaged)));
    expect(failure._tag).toBe("RecordingUnreadable");
    expect(failure.message).toContain("Line 2 is not UTF-8");

    // A kill can cut the last line inside a character, and that line is dropped like any torn one.
    const cut = bytes(header(), line(received(1, hello)), `{"frame":"`, [0xc3]);
    expect(
      successOf(await readsClient(Effect.runSync(replay(cut))).call("list_runtimes"))
    ).toMatchObject({
      runtimes: [{ runtime: "shop" }],
    });

    // A connection whose Hello was refused is read no further, as the live hub stops reading it.
    const refused =
      header() + line(received(1, { ...hello, version: 1 })) + line(received(1, hello));
    expect(successOf(await replayed(refused).call("list_runtimes"))).toStrictEqual({
      ringSize: 10,
      runtimes: [],
    });
  });
});
