#!/usr/bin/env node
import path from "node:path";
import fs from "node:fs/promises";
import { Command } from "commander";
import { APP_VERSION } from "./shared/version.js";
import { call, ensureAuthority, connectAuthority, publicEndpoint, requestAuthority } from "./client/authority.js";
import type { LoadedProject, RunReport } from "./shared/types.js";
import type { OnboardingProjectDraft, ProjectConfigurationPreview, RepositoryInspection } from "./shared/onboarding.js";

const program = new Command().name("repo-photoshoot").description("Thin client for the local Photoshoot authority.").version(APP_VERSION);
async function invoke<T = unknown>(name: string, value: unknown = {}) { return call<T>(name, value, await ensureAuthority()); }
async function output(value: unknown, file?: string) {
  const text = JSON.stringify(value, null, 2) + "\n";
  if (file) { await fs.mkdir(path.dirname(path.resolve(file)), { recursive: true }); await fs.writeFile(path.resolve(file), text); }
  process.stdout.write(text);
}
async function inputJson(text?: string, file?: string): Promise<Record<string, unknown>> {
  if (text && file) throw new Error("Choose --input or --file, not both.");
  if (file && (await fs.stat(file)).size > 24 * 1024 * 1024) throw new Error("Input file too large.");
  const value: unknown = JSON.parse(file ? await fs.readFile(file, "utf8") : text ?? "{}");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object.");
  return value as Record<string, unknown>;
}
const service = program.command("service").description("Manage the single local authority; does not launch a target app.");
service.command("start").action(async () => output(publicEndpoint(await ensureAuthority())));
service.command("status").action(async () => output(publicEndpoint(await connectAuthority())));
service.command("stop").requiredOption("--confirm <instanceId>", "Exact instance ID from service status").action(async options => {
  const endpoint = await connectAuthority();
  if (endpoint.instanceId !== options.confirm) throw new Error("Authority confirmation mismatch.");
  await output(await requestAuthority(endpoint, "/api/platform/stop", { instanceId: endpoint.instanceId, confirmed: true }));
});
service.command("recover").requiredOption("--confirm <staleInstanceId>", "Exact stale lease ID; live owners are refused").action(async options => {
  const { recoverAuthority } = await import("./server/authority-host.js");
  await output(await recoverAuthority(options.confirm));
});
program.command("serve").option("--port <port>", "Loopback port", "0").option("--static <directory>", "Studio build", "dist").action(async options => {
  process.env.PHOTOSHOOT_API_PORT = options.port;
  process.env.PHOTOSHOOT_STATIC_DIR = path.resolve(options.static);
  await import("./server/standalone.js");
});
program.command("capabilities").option("--json").action(async () => output(await invoke("capabilities")));
program.command("call").argument("<operation>").option("--input <json>").option("--file <path>").option("--output <path>").action(async (operation, options) => {
  await output(await invoke(operation, await inputJson(options.input, options.file)), options.output);
});
program.command("inspect").argument("[root]", "Repository", ".").action(async root => output(await invoke("onboarding.inspect", { root: path.resolve(root) })));
program.command("register").argument("<root>").action(async root => output(await invoke("projects.register", { root: path.resolve(root) })));
program.command("list").option("--json").action(async () => output(await invoke("projects.list")));
program.command("doctor").action(async () => output(await requestAuthority(await ensureAuthority(), "/api/doctor")));
program.command("init").argument("[root]", "Repository", ".").requiredOption("-n, --name <name>").requiredOption("-u, --url <url>")
  .option("--id <id>").option("-c, --command <command>").option("-w, --working-directory <dir>", "Directory", ".")
  .option("--ready-path <path>", "Readiness", "/").option("--initial-path <path>", "Scene route", "/")
  .action(async (root, o) => output(await invoke("projects.init", { root: path.resolve(root), name: o.name, id: o.id, url: o.url, startCommand: o.command, workingDirectory: o.workingDirectory, readyPath: o.readyPath, initialPath: o.initialPath })));
program.command("onboard").argument("[input]", "Repository root or reviewed draft/preview JSON", ".")
  .option("--candidate <id>").option("-n, --name <name>").option("--id <id>").option("--description <description>")
  .option("-c, --command <command>").option("--connect-existing").option("-u, --url <url>").option("-w, --working-directory <dir>")
  .option("--ready-path <path>").option("--initial-path <path>").option("--environment <json>")
  .option("--inspection-fingerprint <sha>").option("--accept-plan <sha>").option("--expected-revision <sha>")
  .option("--test-launch").option("--test").option("--apply").option("--confirm <sha>").option("-o, --output <path>")
  .action(async (input, o) => {
    if ((o.test || o.testLaunch) && o.apply) throw new Error("--test and --apply are separate operations.");
    const stat = await fs.stat(path.resolve(input)).catch(() => undefined);
    let prior: ProjectConfigurationPreview | undefined;
    let draft: OnboardingProjectDraft;
    if (stat?.isFile()) {
      const value = await inputJson(undefined, path.resolve(input));
      prior = value.draft ? value as unknown as ProjectConfigurationPreview : undefined;
      draft = (prior?.draft ?? value) as OnboardingProjectDraft;
    } else {
      const inspection = await invoke<RepositoryInspection>("onboarding.inspect", { root: path.resolve(input) });
      const candidate = o.candidate ? inspection.candidates.find(c => c.id === o.candidate) : inspection.candidates[0];
      if (o.candidate && !candidate) throw new Error("Unknown launch candidate.");
      const environment = o.environment ? await inputJson(o.environment) : candidate?.environment;
      if (environment && Object.values(environment).some(v => typeof v !== "string")) throw new Error("Environment values must be strings.");
      draft = { root: path.resolve(input), name: o.name ?? inspection.repositoryName, id: o.id, description: o.description, plan: {
        candidateId: candidate?.id, candidateFingerprint: candidate?.candidateFingerprint, framework: candidate?.framework ?? "custom",
        startCommand: o.connectExisting ? undefined : o.command ?? candidate?.startCommand,
        workingDirectory: o.workingDirectory ?? candidate?.workingDirectory ?? ".", url: o.url ?? candidate?.url ?? "http://127.0.0.1:8000",
        readyPath: o.readyPath ?? candidate?.readyPath ?? "/", initialPath: o.initialPath ?? candidate?.initialPath ?? "/", environment: environment as Record<string, string> | undefined
      } };
    }
    const preview = await invoke<ProjectConfigurationPreview>("onboarding.preview", { draft });
    if (!o.test && !o.testLaunch && !o.apply) { await output(preview, o.output); return; }
    const confirmedPlan = o.confirm ?? o.acceptPlan, inspectionFingerprint = o.inspectionFingerprint ?? prior?.inspectionFingerprint;
    if (!confirmedPlan || !inspectionFingerprint) throw new Error("A prior preview and exact --confirm are required.");
    if (o.confirm && prior?.planFingerprint !== o.confirm) throw new Error("--confirm does not match the reviewed preview fingerprint.");
    const common = { draft: preview.draft, inspectionFingerprint, planFingerprint: confirmedPlan, trustConfirmed: true };
    if (o.test || o.testLaunch) {
      const launchTest = await invoke<{ passed: boolean }>("onboarding.test", common);
      await output({ launchTest }, o.output); if (!launchTest.passed) process.exitCode = 1;
    } else {
      const expectedRevision = o.expectedRevision ?? prior?.revision;
      if (!expectedRevision) throw new Error("--apply requires the prior destination revision.");
      await output({ result: await invoke("onboarding.apply", { ...common, expectedRevision }) }, o.output);
    }
  });
async function projectId(o: { project?: string; root?: string }): Promise<string> {
  if (Boolean(o.project) === Boolean(o.root)) throw new Error("Choose exactly one of --project or --root.");
  if (o.project) return o.project;
  return (await invoke<LoadedProject>("projects.register", { root: path.resolve(o.root!) })).manifest.id;
}
program.command("run").option("-p, --project <id>").option("--root <directory>").option("-s, --shot <id>").option("--pack <id>").option("--json").option("--approve")
  .action(async o => {
    if (o.approve) throw new Error("run --approve is retired: review the run, then call approve explicitly.");
    if (Boolean(o.shot) === Boolean(o.pack)) throw new Error("Choose exactly one of --shot or --pack.");
    const project = await projectId(o);
    const reports = o.shot ? [await invoke<RunReport>("run.shot", { projectId: project, shotId: o.shot })] : await invoke<RunReport[]>("run.pack", { projectId: project, packId: o.pack });
    await output(reports);
    process.exitCode = reports.some(r => r.status === "failed") ? 2 : reports.some(r => r.status === "changed") ? 1 : 0;
  });
program.command("approve").argument("<runId>").action(async runId => output(await invoke("runs.approve", { runId, approvalConfirmed: true })));
program.parseAsync(process.argv).catch(error => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n"); process.exitCode = 2;
});
