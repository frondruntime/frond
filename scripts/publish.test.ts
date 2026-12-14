import { expect, test } from "bun:test";
import { shippedPackages } from "./packages";
import { checkManifests, distTagOf, type PackageManifest } from "./publish";

test("a prerelease is published under next, a release under latest", () => {
  expect(distTagOf("1.0.0-alpha.1")).toBe("next");
  expect(distTagOf("1.0.0")).toBe("latest");
  expect(distTagOf("1.0.0+build-1")).toBe("latest");
  expect(distTagOf("1.0.0-alpha.1+build-1")).toBe("next");
});

const manifests = (versionOf: (key: string) => string, privateKey?: string) =>
  shippedPackages.map(
    (shipped) =>
      [
        shipped,
        {
          name: shipped.name,
          version: versionOf(shipped.key),
          private: shipped.key === privateKey,
        } satisfies PackageManifest,
      ] as const
  );

test("the packages share one version, and none is private", () => {
  expect(checkManifests(manifests(() => "1.0.0-alpha.1"))).toBe("1.0.0-alpha.1");
  expect(() =>
    checkManifests(manifests((key) => (key === "hub" ? "1.0.0-alpha.0" : "1.0.0-alpha.1")))
  ).toThrow("@frondruntime/hub is at 1.0.0-alpha.0");
  expect(() => checkManifests(manifests(() => "1.0.0-alpha.1", "react"))).toThrow(
    "@frondruntime/react is private"
  );
});
