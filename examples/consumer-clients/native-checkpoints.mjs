import { randomUUID } from "node:crypto";
import { call, connectAuthority } from "../../dist-node/authority.js";

const portable = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);

/**
 * Example thin integration for an external native workflow driver.
 * Build Photoshoot first. The project must already be registered and its exact
 * native window explicitly reviewed through Studio or the native review API.
 * This module NEVER drives the consumer UI or approves its screenshot baseline.
 */
export async function connectNativeEvidenceSession({ projectId, sessionId = randomUUID(), expectedAuthorityInstanceId } = {}) {
  if (!portable(projectId) || !portable(sessionId)) throw new Error("Portable project and test-session IDs are required.");
  const endpoint = await connectAuthority();
  if (expectedAuthorityInstanceId && expectedAuthorityInstanceId !== endpoint.instanceId) throw new Error("Photoshoot authority changed; review the target again.");
  const started = await call("checkpoints.start", { sessionId, projectId, targetMode: "native-reviewed-window" }, endpoint);
  if (started.sessionId !== sessionId || started.projectId !== projectId || started.targetMode !== "native-reviewed-window") throw new Error("Unexpected checkpoint-session response.");
  let running = false, closed = false, lastSequence = 0;
  return {
    sessionId,
    authorityInstanceId: endpoint.instanceId,
    async checkpoint(name, shotId) {
      if (closed || running) throw new Error("Checkpoint session is closed or busy.");
      if (!portable(name) || !portable(shotId)) throw new Error("Portable checkpoint and shot IDs are required.");
      running = true;
      try {
        const result = await call("checkpoints.capture", { sessionId, input: { checkpoint: name, shotId } }, endpoint);
        if (result.sessionId !== sessionId || result.projectId !== projectId || result.checkpoint !== name || result.report?.shotId !== shotId || !Number.isInteger(result.sequence) || result.sequence <= lastSequence) throw new Error("Unexpected checkpoint result identity.");
        lastSequence = result.sequence;
        const report = result.report;
        const outcome = report.status === "failed" ? "failed" : !report.comparison?.baselineExists ? "unbaselined" : report.status === "changed" ? "changed" : "same";
        // Return portable associations; consumer owns app/build/Cargo/test identity.
        return { schemaVersion: 1, sessionId, checkpoint: name, sequence: result.sequence, projectId, shotId,
          runId: report.id, outcome, status: report.status, comparison: report.comparison,
          artifacts: ["raw", "framed", "final", ...(report.artifacts?.diff ? ["diff"] : []), "report"].map(kind => ({ runId: report.id, kind })),
          error: report.error };
      } finally { running = false; }
    },
    async close() {
      if (closed) return;
      if (running) throw new Error("Wait for the current checkpoint before closing.");
      const result = await call("checkpoints.stop", { sessionId }, endpoint);
      closed = true;
      return result;
    }
  };
}
