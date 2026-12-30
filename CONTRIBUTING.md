# Contributing

The [README](README.md) is for whoever runs the image. This file is for whoever changes it.

## Getting set up

- [bun](https://bun.sh) 1.3.14, for the test tooling. `package.json`, CI and the lockfile pin it, and it stays below 1.4 until Dependabot can read the newer lockfile format (`rules/javascript.md`; `bun test ./ci` checks they agree).
- Docker, running. The tests build the image and start containers, and `scripts/hook-tool.sh` runs `hadolint` and `shellcheck`, in hooks and CI, from the images `.github/hadolint` and `.github/shellcheck` pin.

```sh
bun install
bunx playwright install chromium
```

## Everyday commands

```sh
bun run test      # build the image, run it hardened, check headers, hardening and the page
bun run lint      # biome check .
bun run knip      # unused files, exports and dependencies (CI fails on them)
bun run knip:production  # what only tests reach, report-only
bun run format    # biome check --write .

./scripts/hook-tool.sh hadolint hadolint Dockerfile
```

## Git hooks

`bun install` installs [lefthook](https://lefthook.dev) hooks that run what CI runs. On commit, Biome and `sort-package-json` fix the staged files and restage them, and commitlint checks the message. On push, nothing is written: Biome, `sort-package-json`, the type-check, `bun test ./ci`, hadolint, the image build and the image tests run in check mode over the whole tree, about 20 seconds. They print nothing when they pass. `LEFTHOOK=0 git push` skips them for one command; CI sets it for every job. A change to `lefthook.yml` is covered by `bun test ./ci`.

`bun run test` builds `service-not-ready:test` from the working tree. Set `IMAGE=<ref>` to test an image you already built or pulled instead.

## How it fits together

The image is the `Dockerfile`, the `Caddyfile` and the pages in `pages/`. The `Caddyfile` serves `/<name>.html` for the nine known names with a 200, and raises a 503 for every other request, serving `pages/503.html` from `handle_errors`, which is the only place Caddy lets a file go out with a non-200 status.

`pages/` is generated and committed. Edit `src/` (`template.html` for the layout, `poll.js`, `countdown.js` and `reload.js` for behavior, `pages.ts` for each page's text), then run `bun run build`. `bun test ./ci` fails if `pages/` is stale. A bun script and not a site generator, so the image stays a plain `COPY` and the build needs nothing pinned beyond the base image.

The tests in `test/` start the image with the same flags the README documents (read-only root, tmpfs, `cap_drop: ALL` plus `NET_BIND_SERVICE`, 64 MB of memory and half a CPU). If a change needs another runtime setting, the tests fail until the README and `test/container.ts` both say so.

Each page must stay one file with no external requests. A test fails on any request that leaves the origin. It also runs an axe-core scan in dark and light, with and without reduced motion.

## The README screenshots

`bun run screenshot [dir]` shoots every page from the image (`IMAGE`, default `service-not-ready:test`) into `dir` (default `.`) as `screenshot-<name>.png`, at a fixed size, dark scheme and reduced motion. The release job runs it against the image it just published and attaches all nine to the release. The README embeds `releases/latest/download/screenshot-<name>.png`, so the screenshots update on release with no commit. Change `test/screenshot.ts` if they should look different, and add a page's name to `NAMES` there (and to the test's own list) when you add a page.

## Coverage

The `lint` job runs `bun test --coverage ./ci` and writes the table to the job summary, so a drop is visible, and uploads the lcov report to [Codecov](https://codecov.io/gh/alrayyes/service-not-ready) with the `CODECOV_TOKEN` repository secret. A failed upload fails the job, except on Dependabot's runs, which get no secrets. `codecov.yml` turns off its status checks and PR comment, so coverage never gates a merge. It's a number to look at, not a target. Only the unit tests in `ci/` are measured. The Playwright tests are not measured: they drive a running container, so there are no lines of the code here for a tool to count.

## Markdown

Three checks run as separate CI jobs, so a red run says which. They run in `lefthook` hooks too: Biome fixes staged Markdown on commit, and all three check on push.

- **Layout: Biome** (`bun run lint:md:format`, `bun run format:md` to fix). It formats Markdown and YAML and never moves a line break. Tables are why: it pads every cell and lines up the pipes.
- **Structure: markdownlint-cli2** (`bun run lint:md:structure`), on top of its `markdownlint/style/prettier` preset. `line-length` is re-enabled under its alias, not `MD013`, with a generous limit because paragraphs are one line each. A test (`ci/markdown.test.ts`) proves the limit still fails on a long line.
- **Grammar: LTeX** (`bun run lint:md:grammar`) from the `ghcr.io/alrayyes/ltex-cli-plus` image, so it needs Docker. `.github/ltex/Dockerfile` is the one place that image is pinned, by tag and digest, and Dependabot bumps it there. It exits 3 on a finding, and the CI job runs a canary (`an university`) to prove that. A term LTeX doesn't know goes in `.ltex.json`'s dictionary, and the same term goes in Vale's `accept.txt`: neither reads the other. Passive voice is off here because Vale covers it, and so is the capital-letter rule, which fires on the repository name in the title.

Biome formats YAML the same way (`bun run lint:yaml:format`, `bun run format:yaml` to fix), in its own `yaml-format` job that runs when a YAML file changes.

The three read every Markdown file except `CHANGELOG.md` (generated) and the tool-installed `.claude/` and `openspec/`. They run only when Markdown or their config files change.

## Prose style

`scripts/lint-prose.sh` runs [Vale](https://vale.sh) over `README.md`, `CONTRIBUTING.md` and `SECURITY.md`, from the [alrayyes/vale](https://github.com/alrayyes/vale) image, which carries the Google and proselint styles, so it needs Docker. `.github/vale/Dockerfile` is the one place the image is pinned, and Dependabot bumps it there. Style is advice, so warnings print and only error-level rules, such as a misspelled product name, fail. A new product name or term goes in `styles/config/vocabularies/House/accept.txt`. The pre-push hook and the `prose` CI job run the same script.

## CI path filtering

On a pull request, `lint`, `dockerfile`, `test`, `prose` and `audit` run only when files they cover change, so a README edit builds nothing. `ci/changed-groups.ts` holds the file lists (`bun test ./ci` covers them), and editing `ci.yml` runs all of them. The secret scan and commit lint always run, and a push to `main` runs everything. Add a file a job reads to its list, or the job skips a change that could break it.

## Dependency advisories

Two jobs share the work, both through [advisory-scan](https://github.com/alrayyes/advisory-scan). The `audit` job runs `bun audit` on the pull request and on its base, and fails only on advisories the pull request adds, so an advisory published overnight doesn't turn unrelated pull requests red. `advisory-scan.yml` audits `main` daily, on every push that changes `package.json` or `bun.lock`, and on demand, and keeps one open issue titled "Dependency advisories" listing what it finds. It closes that issue when the audit is clean. There's no ignore list: an advisory with no fix stays in that issue until one ships.

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/), checked by commitlint in CI. Only changes to `Dockerfile`, `Caddyfile`, `pages/` and `src/` ship, so only those take `feat:`, `fix:` or `perf:`. Tests, docs and CI changes are `test:`, `docs:` or `ci:` and cut no release.

## Branching, review and release

Every change goes through a pull request. Branch protection is on for `main`. Squash-merge once checks are green and delete the branch. The pull request title has to be a Conventional Commit too.

[release-please](https://github.com/googleapis/release-please) keeps a release pull request open. Merging it tags the release, and the same workflow run builds and pushes the image to `ghcr.io/alrayyes/service-not-ready` with that tag and `latest`. Nobody picks a version by hand. The release and attestation steps are called directly, never inside `Wandalen/wretry.action`: under Node 24 it reports success without running the action, so releases silently stop. `bun test ./ci` fails if either is wrapped.
