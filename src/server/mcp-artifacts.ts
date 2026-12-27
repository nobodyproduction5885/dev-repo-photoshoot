import crypto from "node:crypto";
import fs from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import type { RunReport } from "../shared/types.js";
import { RUN_ARTIFACT_KINDS, type RunArtifactKind } from "../shared/urls.js";
import { HttpError } from "./errors.js";
import type { RunStore } from "./run-store.js";

const IMAGE_MAX_BYTES = 16 * 1024 * 1024;
const REPORT_MAX_BYTES = 2 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface McpArtifactMetadata {
  runId: string;
  kind: RunArtifactKind;
  available: boolean;
  retrievable: boolean;
  mimeType: "image/png" | "application/json";
  maxBytes: number;
  bytes?: number;
  sha256?: string;
}

export interface LoadedMcpArtifact {
  metadata: McpArtifactMetadata;
  data: Buffer;
}

function mimeType(kind: RunArtifactKind): McpArtifactMetadata["mimeType"] {
  return kind === "report" ? "application/json" : "image/png";
}

function byteLimit(kind: RunArtifactKind): number {
  return kind === "report" ? REPORT_MAX_BYTES : IMAGE_MAX_BYTES;
}

function assertArtifactKind(value: string): asserts value is RunArtifactKind {
  if (!(RUN_ARTIFACT_KINDS as readonly string[]).includes(value)) {
    throw new HttpError(`Unsupported run artifact kind: ${value}`, 400, "INVALID_ARTIFACT_KIND");
  }
}

function portableRun(report: RunReport) {
  const { artifacts: _artifacts, comparison, ...rest } = report;
  const { diffPath: _diffPath, ...portableComparison } = comparison;
  return {
    ...rest,
    comparison: portableComparison
  };
}

function validateBytes(kind: RunArtifactKind, data: Buffer): void {
  if (kind === "report") {
    let value: unknown;
    try {
      value = JSON.parse(data.toString("utf8"));
    } catch {
      throw new HttpError("Run report artifact is not valid JSON.", 409, "ARTIFACT_TYPE_MISMATCH");
    }
    if (!value || typeof value !== "object") {
      throw new HttpError("Run report artifact has an invalid JSON shape.", 409, "ARTIFACT_TYPE_MISMATCH");
    }
    return;
  }
  if (data.length < PNG_SIGNATURE.length || !data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new HttpError("Run image artifact is not a PNG.", 409, "ARTIFACT_TYPE_MISMATCH");
  }
}

async function loadOwnedArtifact(
  runs: RunStore,
  runId: string,
  kind: RunArtifactKind,
  includeBytes: boolean
): Promise<{ metadata: McpArtifactMetadata; data?: Buffer }> {
  const limit = byteLimit(kind);
  const candidate = await runs.artifactPath(runId, kind);
  if (!candidate) {
    return {
      metadata: {
        runId,
        kind,
        available: false,
        retrievable: false,
        mimeType: mimeType(kind),
        maxBytes: limit
      }
    };
  }

  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(candidate, "r");
    const before = await handle.stat();
    if (!before.isFile()) {
      throw new HttpError("Run artifact is not a regular file.", 409, "ARTIFACT_TYPE_MISMATCH");
    }
    if (before.size > limit) {
      return {
        metadata: {
          runId,
          kind,
          available: true,
          retrievable: false,
          mimeType: mimeType(kind),
          maxBytes: limit,
          bytes: before.size
        }
      };
    }

    const data = await handle.readFile();
    const after = await handle.stat();
    if (after.size !== before.size || data.length !== before.size) {
      throw new HttpError("Run artifact changed while it was being read.", 409, "ARTIFACT_CHANGED");
    }
    validateBytes(kind, data);
    const metadata: McpArtifactMetadata = {
      runId,
      kind,
      available: true,
      retrievable: true,
      mimeType: mimeType(kind),
      maxBytes: limit,
      bytes: data.length,
      sha256: crypto.createHash("sha256").update(data).digest("hex")
    };
    return { metadata, data: includeBytes ? data : undefined };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        metadata: {
          runId,
          kind,
          available: false,
          retrievable: false,
          mimeType: mimeType(kind),
          maxBytes: limit
        }
      };
    }
    throw error;
  } finally {
    await handle?.close();
  }
}

export async function mcpRunView(runs: RunStore, runId: string) {
  const report = await runs.get(runId);
  const artifacts = [];
  for (const kind of RUN_ARTIFACT_KINDS) {
    artifacts.push((await loadOwnedArtifact(runs, runId, kind, false)).metadata);
  }
  return {
    report: portableRun(report),
    artifacts
  };
}

export async function mcpRunArtifact(
  runs: RunStore,
  runId: string,
  kindValue: string
): Promise<LoadedMcpArtifact> {
  assertArtifactKind(kindValue);
  const loaded = await loadOwnedArtifact(runs, runId, kindValue, true);
  if (!loaded.metadata.available) {
    throw new HttpError(`Run artifact is not available: ${kindValue}`, 404, "ARTIFACT_NOT_FOUND");
  }
  if (!loaded.metadata.retrievable || !loaded.data) {
    throw new HttpError(
      `Run artifact exceeds the MCP transfer limit of ${loaded.metadata.maxBytes} bytes.`,
      413,
      "ARTIFACT_TOO_LARGE",
      loaded.metadata
    );
  }
  return { metadata: loaded.metadata, data: loaded.data };
}
