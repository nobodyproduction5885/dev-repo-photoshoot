# Repo Photoshoot · Current scope

Stage repeatable screenshots of software projects and compare visual changes.

Capture only a staged test window. Review every image for private data before export. Windows package validation is separate from source checks.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../examples/demo-repo/.photoshoot/shots/automation-control-room.json). Compare the observed result with the expected behavior before relying on it.

The build includes native components. Use the test suite separately from desktop packaging and screenshot capture.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Test references

- [`tests/api-onboarding.test.ts`](../tests/api-onboarding.test.ts)
- [`tests/approvalProvenance.test.ts`](../tests/approvalProvenance.test.ts)
- [`tests/artifact-scope.test.ts`](../tests/artifact-scope.test.ts)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.

## Desktop packaging

The lock includes archive-handling tools through the desktop builder and native module build chain. Review those dependencies before creating an installer. Use only trusted inputs in an isolated build directory and verify the artifact contents and provenance before distribution. A renderer or source check does not validate the installer.
