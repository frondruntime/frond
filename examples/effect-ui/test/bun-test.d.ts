// The two calls this example takes from `bun:test`. `@types/bun` is left out of the type check:
// it redeclares DOM types such as `EventTarget`, and Effect UI's source, which the check reads,
// fails against them.
declare module "bun:test" {
  export function test(name: string, run: () => Promise<void> | void): void;
  export function expect(actual: unknown): { toEqual(expected: unknown): void };
}
