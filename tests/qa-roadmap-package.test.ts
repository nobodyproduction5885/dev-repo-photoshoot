import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

// Wiring checks complement the executable lifecycle regression tests. They do
// not qualify a native package or turn a launcher exit into Studio evidence.
describe("roadmap package lifecycle wiring", () => {
  it("uses the direct process transport and validates listener ownership before connecting", async () => {
    const qa = await fs.readFile("scripts/qa-roadmap-package.mjs", "utf8");
    expect(qa).not.toContain("electron.launch(");
    expect(qa).not.toContain("_electron");
    expect(qa).toContain("shell: false");
    expect(qa).toContain('"--remote-debugging-address=127.0.0.1"');
    const listenerCheck = qa.indexOf("await verifyDebugListener(port, child, launchIdentity.observed)");
    const nativeHandle = qa.indexOf("nativeWitness = await acquireNativeStudioWitness(");
    const connection = qa.indexOf("browser = await chromium.connectOverCDP");
    expect(listenerCheck).toBeGreaterThan(-1);
    expect(nativeHandle).toBeGreaterThan(listenerCheck);
    expect(connection).toBeGreaterThan(nativeHandle);
    expect(qa).toContain("previous: launchIdentity?.observed");
    expect(qa).toContain("authorityRow.CreationDate !== authorityIdentity.CreationDate");
    expect(qa).toContain('row.Name?.toLowerCase() === "repo photoshoot.exe"');
  });

  it("retains diagnostics and unchanged natural-exit acceptance requirements", async () => {
    const qa = await fs.readFile("scripts/qa-roadmap-package.mjs", "utf8");
    expect(qa).toContain("createStudioCloseSession({");
    expect(qa).toContain('studio-close-diagnostic.json');
    expect(qa).toContain('qa-progress.json');
    expect(qa).toContain('QA_ABSOLUTE_DEADLINE');
    expect(qa).toContain('timeoutMs: cleanup ? 10000 : 15000');
    expect(qa).toContain('studioExitProofs.length === 3');
    expect(qa).toContain('shutdownProofs.length === 2');
    expect(qa).toContain('proof.exitCode === 0 && proof.signalCode === null');
    expect(qa).toContain('proof.processRole === "studio"');
    expect(qa).toContain('PORTABLE_STUDIO_EXIT_UNVERIFIED');
    expect(qa).toContain('wrapperExitProofs.length === 3');
    expect(qa).toContain('await lifecycle.observeWrapperExit()');
    expect(qa).toContain('nativeEvidence.exit?.exitCode !== 0');
    expect(qa).toContain('nativeEvidence.monitorExit?.exitCode !== 0');
    expect(qa).toContain('exitFailure: () => nativeWitness?.failure()');
    expect(qa).toContain('proof.remainingOwned === 0 && proof.closeInvocations === 1');
    expect(qa).toContain('closeStudio({ cleanup: true })');
    expect(qa).toContain('sameAsPrimary: error === primaryFailure');
    expect(qa).toContain('if (error !== primaryFailure) errors.push(');
    expect(qa).not.toMatch(/taskkill|\.kill\(|Stop-Process/);
  });
});
