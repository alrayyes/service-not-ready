// Works out which CI checks a change touches, from the changed file names on stdin
// (one per line). Prints `<group>=true|false` lines for $GITHUB_OUTPUT.
// Each group lists the files its job reads, its tool config and the workflow itself.

const groups = {
	// pages/ and src/ are in lint because the drift test (bun test ./ci) compares them, and
	// README.md and codecov.yml because that suite checks them.
	lint: [
		/\.(ts|json)$/,
		/^bun\.lock$/,
		/^\.editorconfig$/,
		/^README\.md$/,
		/^codecov\.yml$/,
		/^lefthook\.yml$/,
		// The title workflow, which the same suite reads.
		/^\.github\/workflows\/semantic-pr\.yml$/,
		/^(pages|src)\//,
		// The wrapper that runs the hooks' images, its test, and the ShellCheck image that lints both.
		/^scripts\/(test-)?hook-tool\.sh$/,
		/^\.github\/shellcheck\//,
	],
	dockerfile: [
		/^Dockerfile$/,
		/^\.dockerignore$/,
		/^\.hadolint\.yaml$/,
		/^scripts\/hook-tool\.sh$/,
		/^\.github\/hadolint\//,
	],
	// The docs Vale reads (scripts/lint-prose.sh), its config, vocabulary and image pin.
	prose: [
		/^(README|CONTRIBUTING|SECURITY)\.md$/,
		/^\.vale\.ini$/,
		/^styles\//,
		/^scripts\/(lint-prose|vale)\.sh$/,
		/^\.github\/vale\//,
	],
	// Every Markdown file the three tiers lint (not the generated changelog or tool-installed
	// files), their configs and the scripts they run.
	markdown: [
		/^(?!CHANGELOG\.md$|\.claude\/|openspec\/).*\.md$/,
		/^(biome\.json|\.markdownlint-cli2\.yaml|\.ltex\.json)$/,
		/^scripts\/lint-grammar\.sh$/,
		/^\.github\/ltex\//,
		/^(package\.json|bun\.lock)$/,
	],
	// Every YAML file Biome checks, and its config.
	yaml: [/\.ya?ml$/, /^biome\.json$/],
	// Lighthouse audits the committed pages, so it reads them, the template they come from
	// and its own config.
	lighthouse: [
		/^(pages|src)\//,
		/^scripts\/build-pages\.ts$/,
		/^lighthouserc\.json$/,
		/^(package\.json|bun\.lock)$/,
	],
	test: [
		/^(Dockerfile|Caddyfile|\.dockerignore)$/,
		/^(pages|src)\//,
		/^scripts\/build-pages\.ts$/,
		/^test\//,
		/^playwright\.config\.ts$/,
		/^package\.json$/,
		/^bun\.lock$/,
	],
	// The dependency audit gate (advisory-scan) reads only the manifest and the lockfile.
	deps: [/^(package\.json|bun\.lock)$/],
};

const workflow = ".github/workflows/ci.yml";

export function changedGroups(files: string[]) {
	const all = files.includes(workflow);
	return Object.fromEntries(
		Object.entries(groups).map(([name, patterns]) => [
			name,
			all || files.some((file) => patterns.some((p) => p.test(file))),
		]),
	) as Record<keyof typeof groups, boolean>;
}

if (import.meta.main) {
	const files = (await Bun.stdin.text()).split("\n").filter(Boolean);
	for (const [name, changed] of Object.entries(changedGroups(files))) {
		console.log(`${name}=${changed}`);
	}
}
