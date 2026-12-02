// The cause chain of a report, read from the value a failure or a defect carried: each entry holds
// only its name, the fields its `failures` entry lists that hold plain values, its message, and its
// stack's own frame lines, never the value itself. The walk follows `.cause`, stops at a cycle, at
// its cap, or at a value that throws when read, and never throws itself: every value is the
// author's, and reading one can run a getter.
import type { FailureMap } from "./operation";
import type { CauseEntry } from "./report";

type FieldValue = string | number | boolean | null;

/** A chain of entries, head first, and whether the walk was cut short. */
export interface CauseChain {
  readonly entries: ReadonlyArray<CauseEntry>;
  readonly truncated: boolean;
}

const depthCap = 32;
const stringCap = 256;
const lineCap = 1024;

// A field so named is dropped even when its entry lists it, the last guard for a credential.
const credential = /authorization|cookie|password|secret|token/i;

/** The string `_tag` of `value`, if it has one. A getter that throws, throws. */
export const tagOf = (value: unknown): string | undefined => {
  if (typeof value !== "object" || value === null || !("_tag" in value)) {
    return undefined;
  }
  const tag = value._tag;
  return typeof tag === "string" ? tag : undefined;
};

const nameOf = (value: unknown): string => {
  const tag = tagOf(value);
  if (tag !== undefined) {
    return tag;
  }
  return value instanceof Error ? value.name : "NonError";
};

const capped = (text: string): string =>
  text.length > stringCap ? text.slice(0, stringCap) : text;

const fieldValueOf = (value: unknown): FieldValue | undefined => {
  if (typeof value === "string") {
    return capped(value);
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return value;
  }
  return undefined;
};

/** The listed fields of `value` that hold plain values, none when there are none. */
const fieldsOf = (
  value: unknown,
  listed: ReadonlyArray<string> | undefined
): Readonly<Record<string, FieldValue>> | undefined => {
  if (listed === undefined || typeof value !== "object" || value === null) {
    return undefined;
  }
  const own = new Map<string, unknown>(Object.entries(value));
  const kept: Array<readonly [string, FieldValue]> = [];
  for (const field of listed) {
    const fieldValue = credential.test(field) ? undefined : fieldValueOf(own.get(field));
    if (fieldValue !== undefined) {
      kept.push([field, fieldValue]);
    }
  }
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
};

// An error's message is the author's to keep clean, so it is sent, and so is a bare string a body
// failed or died with. A tagged error declared with no message has an empty one, which says
// nothing, so it is none.
const messageOf = (value: unknown): string | undefined => {
  const text = value instanceof Error ? value.message : value;
  return typeof text === "string" && text !== "" ? capped(text) : undefined;
};

// A frame line as V8 and Bun write it (`    at fn (url:line:column)`), or as JavaScriptCore and
// Gecko write it (`fn@url:line:column`), which always carry both the line and the column.
const v8Frame = /^\s+at \S/;
const engineFrame = /^(?:[^\s@][^@]*)?@.*(?::\d+:\d+|\[native code\])$/;

const isFrame = (line: string): boolean => v8Frame.test(line) || engineFrame.test(line);

// The engine formats a stack when it is first read, through a hook a host may have installed; a
// hook that throws leaves no stack.
const stackOf = (value: Error): string | undefined => {
  try {
    const { stack } = value;
    return typeof stack === "string" ? stack : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The frame lines of `value`'s stack. An engine copies the message into the stack's header, so
 * no header line is kept: the frames are the trailing run of frame-shaped lines after the message.
 */
export const framesOf = (value: unknown): ReadonlyArray<string> => {
  const stack = value instanceof Error ? stackOf(value) : undefined;
  if (!(value instanceof Error) || stack === undefined) {
    return [];
  }
  const message = typeof value.message === "string" ? value.message : "";
  const found = message === "" ? -1 : stack.indexOf(message);
  const headerEnd = found === -1 ? -1 : stack.indexOf("\n", found + message.length - 1);
  if (found !== -1 && headerEnd === -1) {
    return [];
  }
  const lines = stack
    .slice(headerEnd + 1)
    .trimEnd()
    .split("\n");
  let start = lines.length;
  while (start > 0 && isFrame(lines[start - 1] ?? "")) {
    start -= 1;
  }
  return lines.slice(start).map((line) => line.slice(0, lineCap));
};

const listedFor = (
  tag: string | undefined,
  failures: FailureMap | undefined
): ReadonlyArray<string> | undefined => {
  const entry = tag === undefined ? undefined : failures?.[tag];
  const fields: unknown = entry !== undefined && "fields" in entry ? entry.fields : undefined;
  return Array.isArray(fields) ? fields.filter((field) => typeof field === "string") : undefined;
};

const entryOf = (value: unknown, listed: ReadonlyArray<string> | undefined): CauseEntry => {
  const named: CauseEntry = { name: nameOf(value), frames: framesOf(value) };
  const fields = fieldsOf(value, listed);
  const withFields: CauseEntry = fields === undefined ? named : { ...named, fields };
  const message = messageOf(value);
  return message === undefined ? withFields : { ...withFields, message };
};

const nextOf = (value: unknown): unknown =>
  typeof value === "object" && value !== null && "cause" in value ? value.cause : undefined;

/**
 * The chain `head` carries through `.cause`, head first, each value's listed fields read from the
 * `failures` entry of its tag. A failure's head may list fields; a defect's never does.
 */
export const causeChainOf = (head: unknown, failures: FailureMap | undefined): CauseChain => {
  const entries: Array<CauseEntry> = [];
  const visited = new Set<unknown>();
  let value = head;
  // A thrown `undefined` is one entry, as any other value is.
  let isHead = true;
  while (isHead || value !== undefined) {
    isHead = false;
    if (visited.has(value) || entries.length === depthCap) {
      return { entries, truncated: true };
    }
    visited.add(value);
    try {
      entries.push(entryOf(value, listedFor(tagOf(value), failures)));
      value = nextOf(value);
    } catch {
      return { entries: [...entries, { name: "NonError", frames: [] }], truncated: true };
    }
  }
  return { entries, truncated: false };
};
