import { expect, test } from "bun:test";
import { searchLinkHeader } from "@frondruntime/site-kit/agent-search";
import vercel from "../vercel.json";
import { search, site } from "./site";

// The host sets the Link header from `vercel.json`, which cannot import the endpoint, so this
// holds it to the one constant in `site.ts`.
test("every page's Link header names the search endpoint from site.ts", () => {
  const everyPage = vercel.headers.find((rule) => rule.source === "/(.*)");
  const link = everyPage?.headers.find((header) => header.key === "Link")?.value;
  expect(link).toBe(`</llms.txt>; rel="describedby", ${searchLinkHeader(search, site.url)}`);
});
