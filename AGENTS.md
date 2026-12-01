# pi-image-context-trimmer

## Release benchmark documentation

For every new version release, update `README.md`, `README_zh.md`, and `assets/benchmark-comparison.svg` before creating the release commit and tag.

- Compare the new version with the preceding released version and a no-extension baseline under a matched, documented workflow. Use verified results from the release candidate; identify the versions, experiment date, model/transport, relevant configuration, and task acceptance outcomes.
- Replace the existing README comparison tables and chart with the latest results. Keep both README versions and the shared SVG numerically consistent. Clearly separate real-model observations from deterministic local SDK tests and simulated cache conditions; distinguish observed differences from isolated effects of the extension. Preserve previous experiment evidence in its benchmark records, not as the current README comparison.
- Verify the chart renders correctly, its values match the recorded measurements, both README links resolve, and `npm pack --dry-run --json` includes the updated chart. Complete the project's `npm run check` before publishing the release. Updating documentation alone does not authorize a new release or republishing an existing version.
