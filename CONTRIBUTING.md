# Contributing to pi-image-context-trimmer

Contributions are welcome. Bug fixes, tests, documentation improvements, and feature proposals are all useful. For larger changes, open an [issue](https://github.com/yoonshilee/pi-image-context-trimmer/issues) first to discuss the intended behavior.

## Set up your development environment

You need Git and Node.js 22.19.0 or later. Fork the [repository](https://github.com/yoonshilee/pi-image-context-trimmer) on GitHub, then clone your fork. Replace `YOUR-USERNAME` with your GitHub username.

```sh
git clone https://github.com/YOUR-USERNAME/pi-image-context-trimmer.git
cd pi-image-context-trimmer
git switch -c fix/image-recall
npm ci --ignore-scripts
```

To try the extension during development, use an installed version of Pi compatible with the requirements in the [README](README.md):

```sh
pi -e ./src/index.ts
```

This loads the local extension without changing your global installation.

## Make and verify your changes

- Keep each pull request focused on one issue or improvement and follow the existing TypeScript style.
- Add regression tests in `test/` for bug fixes and tests for new behavior. Preserve active visual evidence, image recall, original session history, and transport compatibility.
- For changes to artifact manifests, preserve explicit file registration and keep file disposition outside the extension.
- Update the relevant documentation when behavior or configuration changes. Keep the English and Chinese READMEs consistent.
- If you make performance claims, provide measured results, test conditions, and limitations. Distinguish local mock results from real-provider observations.
- Do not include credentials, private session data, or generated benchmark output. Do not bump the package version or publish a release as part of a regular contribution.

Run the project checks before submitting:

```sh
npm run check
```

This runs TypeScript type checking and the unit and Pi SDK integration tests. The automated tests use local fixtures and mock HTTP servers rather than paid model calls.

## Open a pull request

Review your changes with `git status` and `git diff`, then stage only the files relevant to your contribution. Use a descriptive commit message in the `type(scope): subject` format, for example:

```sh
git commit -m "fix(recall): Preserve original image references"
git push -u origin fix/image-recall
```

Use your actual branch name in the push command. On GitHub, open a pull request from your fork's branch into the original repository's `main` branch.

Include the following in your pull request description:

- **Summary:** what changed and why.
- **Related issue:** link an issue if one exists.
- **Verification:** which checks you ran and their results.
- **Additional context:** reproduction steps for bug fixes, screenshots for visible changes, or benchmark evidence for performance changes, when applicable. Note any limitations or checks that could not be completed.

Respond to review feedback and push any requested revisions to the same branch; the pull request will update automatically.
