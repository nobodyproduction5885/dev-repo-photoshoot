# Repo Photoshoot

**Test project · Evaluation lab** · Source under review

Stage repeatable screenshots of software projects and compare visual changes.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Try a small example

Start with [`examples/demo-repo/.photoshoot/shots/automation-control-room.json`](examples/demo-repo/.photoshoot/shots/automation-control-room.json).

Use the staged project and compare two images at the same display scale. Exclude unrelated windows and notifications. See [Windows checks](docs/WINDOWS-VALIDATION.md).

## Scope and data

Capture only a staged test window. Review every image for private data before export. Windows package validation is separate from source checks.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use Node 24.18 or a compatible later 24.x release and npm. See [package scripts](package.json) for the available checks. Start in a clean checkout at the repository root.

```sh
npm ci --ignore-scripts
npm run check:public
```

Checks types, builds the studio and runs source tests for composition, capture plans, approval rules and dependencies. Full Windows packaging and live screenshot capture are separate. This command uses the checked-out source and its declared dependencies. It needs no additional repository access.

The build includes native components. Use the test suite separately from desktop packaging and screenshot capture.

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[MIT](LICENSE) applies to the original project material. Third-party components retain their own terms.
