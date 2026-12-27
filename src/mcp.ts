#!/usr/bin/env node
import readline from "node:readline";
import { APP_VERSION } from "./shared/version.js";
import { operationCatalogue, operationSchemas, isOperation, type Operation } from "./shared/operations.js";
import { call, createAuthoritySession } from "./client/authority.js";

const authority = createAuthoritySession();
const aliases: Record<string, Operation> = {
  photoshoot_list_projects: "projects.list", photoshoot_get_project: "projects.get",
  photoshoot_inspect_repository: "onboarding.inspect", photoshoot_preview_onboarding: "onboarding.preview",
  photoshoot_test_onboarding_launch: "onboarding.test", photoshoot_apply_onboarding: "onboarding.apply",
  photoshoot_run_shot: "run.shot", photoshoot_run_pack: "run.pack", photoshoot_approve_run: "runs.approve",
  photoshoot_recent_runs: "runs.recent", photoshoot_get_run: "runs.get", photoshoot_get_artifact: "runs.artifact", photoshoot_capabilities: "capabilities"
};
const reverse = new Map<Operation, string>(Object.entries(aliases).map(([name, operation]) => [operation, name]));
function description(name: string) {
  if (name === "onboarding.apply") return "Apply an explicitly confirmed onboarding plan through the shared authority; does not approve screenshots.";
  if (name === "onboarding.test") return "Test an explicitly confirmed launch plan and clean up its target; does not approve screenshots.";
  if (name === "runs.approve" || name === "assets.promote") return `Execute ${name} only with explicit approval of the exact reviewed image(s). This changes approved repository assets.`;
  return `Execute ${name} through the shared local authority. No implicit screenshot approval.`;
}
const tools = operationCatalogue().map(entry => {
  const name = reverse.get(entry.name as Operation) ?? "photoshoot_" + entry.name.replaceAll(".", "_");
  aliases[name] = entry.name as Operation;
  return { name, description: description(entry.name), inputSchema: entry.inputSchema };
});
function success(id: unknown, result: unknown) { return { jsonrpc: "2.0", id, result }; }
function failure(id: unknown, code: number, message: string) { return { jsonrpc: "2.0", id: id ?? null, error: { code, message } }; }
async function handle(request: { id?: string | number | null; method: string; params?: Record<string, unknown> }) {
  if (request.id === undefined) return undefined;
  switch (request.method) {
    case "initialize": return success(request.id, { protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "dev-repo-photoshoot", version: APP_VERSION } });
    case "ping": return success(request.id, {});
    case "tools/list": return success(request.id, { tools });
    case "tools/call": {
      const name = String(request.params?.name ?? ""), operation = aliases[name];
      if (!operation || !isOperation(operation)) return failure(request.id, -32602, "Unknown Photoshoot tool.");
      const input = operationSchemas[operation].parse(request.params?.arguments ?? {});
      const value = await call(operation, input, await authority());
      if (operation === "runs.artifact") {
        const artifact = value as { metadata: { mimeType: string }; data: string };
        return success(request.id, { content: [
          { type: "text", text: JSON.stringify({ artifact: artifact.metadata }) },
          artifact.metadata.mimeType === "image/png" ? { type: "image", data: artifact.data, mimeType: "image/png" } : { type: "text", text: Buffer.from(artifact.data, "base64").toString("utf8") }
        ] });
      }
      return success(request.id, { content: [{ type: "text", text: JSON.stringify(value) }] });
    }
    default: return failure(request.id, -32601, "Method not found.");
  }
}
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let queue = Promise.resolve();
input.on("line", line => {
  queue = queue.then(async () => {
    if (!line.trim()) return;
    if (Buffer.byteLength(line) > 24 * 1024 * 1024) { process.stdout.write(JSON.stringify(failure(null, -32600, "Request too large.")) + "\n"); return; }
    let request;
    try { request = JSON.parse(line); } catch { process.stdout.write(JSON.stringify(failure(null, -32700, "Parse error")) + "\n"); return; }
    try {
      if (!request || request.jsonrpc !== "2.0" || typeof request.method !== "string") throw new Error("Invalid JSON-RPC request.");
      const response = await handle(request); if (response) process.stdout.write(JSON.stringify(response) + "\n");
    } catch (error) { process.stdout.write(JSON.stringify(failure(request?.id, -32000, error instanceof Error ? error.message : String(error))) + "\n"); }
  }).catch(error => { process.stderr.write(String(error) + "\n"); });
});
