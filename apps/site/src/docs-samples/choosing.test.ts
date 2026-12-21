/// <reference types="bun" />
// Tests the claims of docs/public/work/choosing.md; its printed sample is `nickname`.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Accounts, Nickname, NicknameTaken } from "./choosing";

const taken = new Set(["ada"]);
const accounts: Accounts = {
  nickname: () => Effect.succeed("guest"),
  rename: (name) =>
    taken.has(name) ? Effect.fail(new NicknameTaken({ name })) : Effect.succeed(name),
};

const start = () =>
  Effect.runPromise(Testing.start().pipe(Effect.provideService(Accounts, accounts)));

test("a rename the server accepts lands the saved name", async () => {
  await using runtime = await start();
  const nickname = runtime.handle(Nickname);
  const { result } = await Effect.runPromise(nickname.read);

  expect(await Frond.runEffect(nickname.operations.rename("grace"))).toEqual({
    _tag: "Success",
    value: "grace",
  });
  expect(Realm.untracked(runtime.realm, (read) => read(result.$name))).toBe("grace");
});

test("a rename the server refuses fails with its tag and lands nothing", async () => {
  await using runtime = await start();
  const nickname = runtime.handle(Nickname);
  const { result } = await Effect.runPromise(nickname.read);

  const outcome = await Frond.runEffect(nickname.operations.rename("ada"));
  expect(outcome).toMatchObject({ _tag: "Failure", error: { _tag: "NicknameTaken" } });
  expect(Realm.untracked(runtime.realm, (read) => read(result.$name))).toBe("guest");
});

test("the draft shows at once, with no call", async () => {
  await using runtime = await start();
  const instance = await Effect.runPromise(runtime.handle(Nickname).read);

  instance.setDraft("gr");
  expect(Realm.untracked(runtime.realm, (read) => read(instance.result.$draft))).toBe("gr");
});
