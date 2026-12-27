import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import type { LoadedProject, RunReport } from "../shared/types.js";
import type { RunProvenance } from "../shared/assets.js";
import { recipeFingerprint } from "./asset-provenance.js";
import { resolveInsideReal } from "./contained-path.js";
import { writeJson } from "./json.js";

export interface ApprovalExpectation { finalSha256?: string; baselineSha256?: string | null; captureSetId?: string; }
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
/** Used only by RunStore's approval owner under a destination-scoped lock. */
export async function writeApprovedRun(project: LoadedProject, report: RunReport, source: string, expectation: ApprovalExpectation = {}): Promise<string> {
  if (report.status === "failed" || report.projectId !== project.manifest.id) throw new Error("Run cannot be approved for this project.");
  const shot = project.shots.find(item => item.id === report.shotId);
  if (!shot) throw new Error("Approved shot no longer exists.");
  const bytes = await fs.readFile(source), finalSha256 = hash(bytes);
  const provenance: RunProvenance | undefined = report.provenance;
  if (provenance && (provenance.finalSha256 !== finalSha256 || provenance.recipeFingerprint !== recipeFingerprint(project, shot))) throw new Error("Run image or recipe changed after capture; recapture before approval.");
  if (expectation.finalSha256 !== undefined && expectation.finalSha256 !== finalSha256) throw new Error("Reviewed final image changed before promotion.");
  const directory = await resolveInsideReal(project.root, shot.output.approvedDirectory);
  const destination = await resolveInsideReal(project.root, path.join(shot.output.approvedDirectory, shot.output.filename));
  const metadata = await resolveInsideReal(project.root, `.photoshoot/approved/${shot.id}.json`);
  if (Object.hasOwn(expectation, "baselineSha256")) {
    let baseline: string | null = null;
    try { baseline = hash(await fs.readFile(destination)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (baseline !== expectation.baselineSha256) throw new Error("Reviewed baseline changed before promotion.");
  }
  await fs.mkdir(directory, { recursive: true });
  // Write the exact checked byte snapshot, not a second read of a mutable source.
  await fs.writeFile(destination, bytes);
  await writeJson(metadata, { version: 1, projectId: project.manifest.id, shotId: shot.id, runId: report.id, approvedAt: new Date().toISOString(), commit: report.commit,
    sourceArtifact: path.basename(source), destination: path.relative(project.root, destination).split(path.sep).join("/"),
    ...(provenance ? { provenance } : {}), ...(expectation.captureSetId ? { captureSetId: expectation.captureSetId } : {}) });
  return destination;
}
