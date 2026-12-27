import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

function meetsFloor(version: string, floor: string): boolean {
  const parse = (value: string): number[] => {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
    expect(match, "A stable semantic version is required").not.toBeNull();
    return match!.slice(1).map(Number);
  };
  const actual = parse(version);
  const required = parse(floor);
  for (let index = 0; index < 3; index++) {
    if (actual[index] !== required[index]) return actual[index] > required[index];
  }
  return true;
}

describe("production dependency advisory floors", () => {
  it("locks patched body-parser and Zod with valid compatible transitive packages", async () => {
    const [packageText, lockText] = await Promise.all([
      fs.readFile("package.json", "utf8"),
      fs.readFile("package-lock.json", "utf8")
    ]);
    const manifest = JSON.parse(packageText);
    const lock = JSON.parse(lockText);
    const packages = lock.packages as Record<string, {
      version?: string; resolved?: string; integrity?: string;
      dependencies?: Record<string, string>;
    }>;

    expect(manifest.dependencies.zod).toBe("^4.6.7");
    expect(manifest.overrides["body-parser"]).toBe("^2.4.0");
    expect(packages[""].dependencies?.zod).toBe(manifest.dependencies.zod);

    for (const [name, floor] of [
      ["body-parser", "2.4.0"],
      ["zod", "4.6.6"],
      ["qs", "6.16.1"]
    ] as const) {
      const entry = packages["node_modules/" + name];
      expect(meetsFloor(entry.version!, floor), name + " should not regress").toBe(true);
      expect(entry.resolved).toBe(
        "https://registry.npmjs.org/" + name + "/-/" + name + "-" + entry.version + ".tgz"
      );
      expect(entry.integrity).toMatch(/^sha512-[A-Za-z0-9+/]+={0,2}$/);
    }

    expect(meetsFloor(packages["node_modules/iconv-lite"].version!, "0.7.3")).toBe(true);
    expect(meetsFloor(packages["node_modules/body-parser/node_modules/content-type"].version!, "2.1.0")).toBe(true);
    expect(packages["node_modules/body-parser"].dependencies?.qs).toBe("^6.16.1");
    expect(packages["node_modules/body-parser"].dependencies?.["content-type"]).toBe("^2.1.0");
    expect(packages["node_modules/body-parser"].dependencies?.["iconv-lite"]).toBe("^0.7.3");
    // Live npm audit --omit=dev remains a required independent source gate.
  });
});
