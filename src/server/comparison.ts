import fs from "node:fs/promises";
import sharp from "sharp";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import type { ComparisonResult } from "../shared/types.js";
import { pathExists } from "./json.js";

export async function compareImages(
  baselinePath: string,
  currentPath: string,
  diffPath: string,
  changedThreshold = 0.005
): Promise<ComparisonResult> {
  if (!(await pathExists(baselinePath))) {
    return {
      baselineExists: false,
      changedPixels: 0,
      totalPixels: 0,
      changedRatio: 0,
      threshold: changedThreshold,
      passed: true
    };
  }

  const currentResult = await sharp(await fs.readFile(currentPath)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = currentResult.info;
  const baseline = await sharp(await fs.readFile(baselinePath))
    .resize(width, height, { fit: "fill" })
    .ensureAlpha()
    .raw()
    .toBuffer();

  const diff = new PNG({ width, height });
  const changedPixels = pixelmatch(
    baseline,
    currentResult.data,
    diff.data,
    width,
    height,
    {
      threshold: 0.1,
      includeAA: false,
      alpha: 0.6,
      diffColor: [234, 86, 91],
      aaColor: [242, 181, 80]
    }
  );
  await fs.writeFile(diffPath, PNG.sync.write(diff));
  const totalPixels = width * height;
  const changedRatio = totalPixels ? changedPixels / totalPixels : 0;

  return {
    baselineExists: true,
    changedPixels,
    totalPixels,
    changedRatio,
    threshold: changedThreshold,
    passed: changedRatio <= changedThreshold,
    diffPath
  };
}
