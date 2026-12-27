#!/usr/bin/env node
import path from "node:path";
import { Command } from "commander";
import { call, ensureAuthority } from "./client/authority.js";
import { APP_VERSION } from "./shared/version.js";
import type { LoadedProject } from "./shared/types.js";

const commands = new Set(["refresh", "verify", "freshness", "profiles", "capture-set"]);
if (!commands.has(process.argv[2])) {
  if (process.argv.includes("--help") && process.argv.length <= 3) process.stdout.write("Visual assets: refresh | verify | freshness | profiles | capture-set\n");
  await import("./cli-basic.js");
} else {
  const cli = new Command().name("repo-photoshoot").version(APP_VERSION).description("Visual asset clients for the single Photoshoot service.");
  const emit = (value: unknown) => process.stdout.write(JSON.stringify(value, null, 2) + "\n");
  async function invoke<T = unknown>(name: string, input: unknown = {}) { return call<T>(name, input, await ensureAuthority()); }
  for (const mode of ["refresh", "verify", "freshness"] as const) {
    cli.command(mode).option("--root <directory>", "Repository root").option("-p, --project <id>", "Registered project ID").requiredOption("--pack <id>", "Saved pack ID").option("--json")
      .action(async options => {
        if (Boolean(options.root) === Boolean(options.project)) throw new Error("Choose exactly one of --root or --project.");
        const projectId = options.project ?? (await invoke<LoadedProject>("projects.register", { root: path.resolve(options.root) })).manifest.id;
        const result = await invoke<{ exitCode?: number }>("assets." + mode, { projectId, packId: options.pack });
        emit(result); process.exitCode = result.exitCode ?? 0;
      });
  }
  cli.command("profiles").option("--json").action(async () => { emit(await invoke("profiles.list")); });
  const sets = cli.command("capture-set").description("Inspect candidates, then approve only an exact reviewed fingerprint.");
  sets.command("get").argument("<id>").action(async id => { emit(await invoke("assets.get", { setId: id })); });
  sets.command("review").argument("<id>").action(async id => { emit(await invoke("assets.review", { setId: id })); });
  sets.command("approve").argument("<id>").requiredOption("--confirm <sha256>", "Fingerprint returned by capture-set review")
    .action(async (id, options) => { emit(await invoke("assets.promote", { setId: id, fingerprint: options.confirm, approvalConfirmed: true })); });
  await cli.parseAsync(process.argv).catch(error => { process.stderr.write(String(error) + "\n"); process.exitCode = 2; });
}
