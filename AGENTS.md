# pi-session-trimmer

## Documentation scope

Keep internal development notes, design discussions, investigation logs, and implementation progress records in the coordinating Home repository, not in this open-source project or its distribution artifacts. Public documentation describes current verified behavior, integration, contribution workflows, release information, and reproducible benchmark results. Do not copy internal notes or private Home paths into public documentation.

## README scope

Treat `README.md` and `README_zh.md` as a quick-start page, not a reference manual. Keep the same section order, features, commands, compatibility, version, and benchmark claims in both languages; link them at the top.

- Limit each README to 50 nonblank lines (the English version to 250 words) and five level-two sections: installation, features, usage, benchmark, and contributing. Use a one-sentence introduction, one installation command, and at most five one-sentence feature bullets.
- Keep usage to the default setup, essential commands, and links. Put configuration defaults, advanced behavior, integration contracts, and upgrade instructions in [usage](docs/usage.md) or [artifact manifest integration](docs/artifact-manifest.md); put development and PR procedures in [CONTRIBUTING.md](CONTRIBUTING.md).
- Show only the latest benchmark chart and one short explanatory paragraph. Keep measurement tables, methodology, test counts, detailed limitations, and supplementary experiments in [benchmarks](docs/benchmarks.md). Use release notes for version-specific changes.
- Verify relative links and include linked user-facing documentation in the npm package. Do not turn the README into a changelog or duplicate detailed documentation there.

## Release benchmark documentation

For every new version release, update both READMEs, `docs/benchmarks.md`, and `assets/benchmark-comparison.svg` before creating the release commit and tag.

- Compare the candidate with the preceding released version and a no-extension baseline under a matched, documented workflow. Record the versions, experiment date, model/transport, configuration, and task acceptance outcomes in the benchmark guide.
- Replace the current comparison chart, benchmark details, and concise README takeaway with verified results. Distinguish real-model observations, local mock tests, simulated cache conditions, and measured differences. Preserve previous experiment evidence in benchmark records.
- Verify the chart renders, its values match the measurements and README takeaway, both README versions agree, and `npm pack --dry-run --json` includes the chart and linked guides. Complete `npm run check` before publishing. Documentation-only changes do not authorize a new release or republishing an existing version.
