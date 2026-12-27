import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { createErrorArtwork } from "../src/server/composer";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe("error artwork", () => {
  it("renders failure messages containing ANSI and XML control bytes", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "repo-photoshoot-error-artwork-"));
    temporaryDirectories.push(directory);
    const output = path.join(directory, "error.png");

    await createErrorArtwork(output, 640, 360, "\u001b[31mTimed out\u001b[0m\u0007 <target>");

    await expect(fs.stat(output)).resolves.toMatchObject({ size: expect.any(Number) });
    await expect(sharp(output).metadata()).resolves.toMatchObject({ width: 640, height: 360, format: "png" });
  });
});
