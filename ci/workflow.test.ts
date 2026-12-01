import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Step {
	name?: string;
	if?: string;
	uses?: string;
	run?: string;
	with?: Record<string, string | number | boolean>;
}

const workflow = Bun.YAML.parse(
	readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"),
) as {
	jobs: Record<
		string,
		{ steps: Step[]; needs?: string | string[]; if?: string; environment?: { name: string } }
	>;
};

const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);

// Under Node 24 Wandalen/wretry.action reports success and never runs the action it wraps, so
// a release silently stops. Release steps are called directly, SHA-pinned.
const DIRECT = ["googleapis/release-please-action", "actions/attest-build-provenance"];

test("no step runs inside Wandalen/wretry.action", () => {
	expect(steps.filter((s) => s.uses?.startsWith("Wandalen/wretry.action@"))).toEqual([]);
});

test.each(DIRECT)("%s is a direct, SHA-pinned step", (action) => {
	const direct = steps.filter((s) => s.uses?.startsWith(`${action}@`));
	expect(direct).toHaveLength(1);
	expect(direct[0]?.uses).toMatch(/@[0-9a-f]{40}$/);
});

test("the lint job reports unit-test coverage in the job summary", () => {
	const lint = workflow.jobs.lint;
	const runs = (lint?.steps ?? []).map((s) => s.run ?? "");
	const coverage = runs.find((r) => r.includes("bun test --coverage ./ci"));
	expect(coverage, "no coverage step").toBeDefined();
	expect(coverage).toContain("$GITHUB_STEP_SUMMARY");
});

test("the lint job uploads the lcov report to Codecov, and a failed upload fails the job", () => {
	const lint = workflow.jobs.lint;
	const steps = lint?.steps ?? [];
	const tests = steps.find((s) => s.run?.includes("bun test --coverage"));
	expect(tests?.run).toContain("--coverage-reporter=lcov");
	const upload = steps.find((s) => s.uses?.startsWith("codecov/codecov-action@"));
	expect(upload?.uses).toMatch(/^codecov\/codecov-action@[0-9a-f]{40}$/);
	expect(upload?.with?.token).toBe(`\${{ secrets.CODECOV_TOKEN }}`);
	expect(upload?.with?.fail_ci_if_error).toBe(true);
	expect(upload?.with?.files).toBe("coverage/lcov.info");
});

test("Codecov adds no status checks and no PR comment", () => {
	const codecov = Bun.YAML.parse(
		readFileSync(new URL("../codecov.yml", import.meta.url), "utf8"),
	) as { coverage: { status: Record<string, unknown> }; comment: unknown };
	expect(codecov.coverage.status.project).toBe("off");
	expect(codecov.coverage.status.patch).toBe("off");
	expect(codecov.comment).toBe(false);
});

// rules/dependencies.md: a pull request fails only on advisories it introduces, and a scan
// keeps everything already on main in one ticket (#73). No ignore list, anywhere.
// readdirSync, not Bun's Glob: bun 1.3's scan skips the dot directory unless asked.
const workflowDir = new URL("../.github/workflows/", import.meta.url);
const workflowTexts = readdirSync(workflowDir)
	.filter((name) => /\.ya?ml$/.test(name))
	.map((name) => readFileSync(new URL(name, workflowDir), "utf8"));

test("no workflow ignores an advisory", () => {
	expect(workflowTexts.length).toBeGreaterThan(0);
	for (const text of workflowTexts) expect(text).not.toMatch(/--ignore[= ]/);
});

const advisoryScan = (s: Step) => /^alrayyes\/advisory-scan@[0-9a-f]{40}$/.test(s.uses ?? "");

test("the audit job gates on what the change introduces, when the lockfile changes", () => {
	const audit = workflow.jobs.audit as unknown as { if?: string; needs?: string; steps: Step[] };
	expect(audit.needs).toBe("changes");
	expect(audit.if).toContain("needs.changes.outputs.deps");
	const gate = audit.steps.filter(advisoryScan);
	expect(gate).toHaveLength(1);
	expect(gate[0]?.with?.mode).toBe("gate");
	expect(gate[0]?.with?.command).toBe("bun audit");
});

test("a scan of main keeps the advisory ticket, daily, on lockfile pushes and on dispatch", () => {
	const scan = Bun.YAML.parse(
		readFileSync(new URL("../.github/workflows/advisory-scan.yml", import.meta.url), "utf8"),
	) as {
		on: {
			schedule: { cron: string }[];
			push: { branches: string[]; paths: string[] };
			workflow_dispatch: unknown;
		};
		jobs: Record<string, { permissions?: Record<string, string>; steps: Step[] }>;
	};
	expect(scan.on.schedule).toHaveLength(1);
	expect(scan.on.push.branches).toEqual(["main"]);
	expect(scan.on.push.paths).toEqual(expect.arrayContaining(["package.json", "bun.lock"]));
	expect("workflow_dispatch" in scan.on).toBe(true);
	const job = Object.values(scan.jobs)[0];
	expect(job?.permissions).toEqual({ contents: "read", issues: "write" });
	const step = job?.steps.find(advisoryScan);
	expect(step?.with?.mode).toBe("scan");
	expect(step?.with?.command).toBe("bun audit");
});

// The three Markdown tiers (rules/markdown.md) are separate jobs, so a red run names the tier,
// and each is skipped when no Markdown changed.
test.each(["markdown-format", "markdown-structure", "markdown-grammar"])(
	"%s is its own job, gated on the markdown path group",
	(name) => {
		const job = workflow.jobs[name] as unknown as { if?: string; needs?: string };
		expect(job, name).toBeDefined();
		expect(job.needs).toBe("changes");
		expect(job.if).toContain("needs.changes.outputs.markdown");
	},
);

test("the grammar job proves LTeX fails on a real error", () => {
	const steps = (workflow.jobs["markdown-grammar"]?.steps ?? []).map((s) => s.run ?? "");
	expect(steps.some((r) => r.includes("an university"))).toBe(true);
});

test("yaml-format is its own job, gated on the yaml path group", () => {
	const job = workflow.jobs["yaml-format"] as unknown as { if?: string; needs?: string };
	expect(job).toBeDefined();
	expect(job.needs).toBe("changes");
	expect(job.if).toContain("needs.changes.outputs.yaml");
});

// The reports (alrayyes.github.io#158): one Pages deployment, behind every other check.
const asList = (needs: string | string[] | undefined) => (Array.isArray(needs) ? needs : [needs]);

test("the lint job writes JUnit and converts lcov to Cobertura, on pull requests too", () => {
	const steps = workflow.jobs.lint?.steps ?? [];
	const tests = steps.find((s) => s.run?.includes("bun test --coverage"));
	expect(tests?.run).toContain("--reporter=junit");
	expect(tests?.run).toContain("reports/unit.xml");
	const convert = steps.find((s) => s.run?.includes("lcov_cobertura"));
	expect(convert?.run).toMatch(/lcov_cobertura==\d+\.\d+\.\d+/);
	expect(convert?.if).toBeUndefined();
});

test("the report jobs upload what they write", () => {
	for (const job of ["lint", "test"]) {
		const names = (workflow.jobs[job]?.steps ?? [])
			.filter((s) => s.uses?.startsWith("actions/upload-artifact@"))
			.map((s) => s.with?.name);
		expect(
			names.some((n) => String(n).startsWith("report-")),
			job,
		).toBe(true);
	}
});

test("the reports job needs every other job and assembles on pull requests too", () => {
	const reports = workflow.jobs.reports;
	expect(reports).toBeDefined();
	const others = Object.keys(workflow.jobs).filter(
		(name) => !["changes", "reports", "pages", "release", "image", "commits"].includes(name),
	);
	for (const name of others) expect(asList(reports?.needs), name).toContain(name);
	expect(reports?.if).toContain("always()");
	expect(reports?.if).not.toContain("github.event_name == 'push'");
});

test("only a push to main uploads the Pages artifact and only the pages job deploys", () => {
	const upload = workflow.jobs.reports?.steps.find((s) =>
		s.uses?.startsWith("actions/upload-pages-artifact@"),
	);
	expect(upload?.if).toContain("github.ref == 'refs/heads/main'");
	const pages = workflow.jobs.pages;
	expect(asList(pages?.needs)).toEqual(["reports"]);
	expect(pages?.if).toContain("github.event_name == 'push'");
	expect(pages?.environment?.name).toBe("github-pages");
	const all = Object.values(workflow.jobs).flatMap((j) => j.steps);
	expect(all.filter((s) => s.uses?.startsWith("actions/deploy-pages@"))).toHaveLength(1);
});

test("the pages job checks the live coverage.xml after the deploy", () => {
	const steps = workflow.jobs.pages?.steps ?? [];
	const deploy = steps.findIndex((s) => s.uses?.startsWith("actions/deploy-pages@"));
	const check = steps.findIndex((s) => s.run?.includes("reports/coverage/coverage.xml"));
	expect(deploy).toBeGreaterThanOrEqual(0);
	expect(check).toBeGreaterThan(deploy);
	expect(steps[check]?.run).toContain("grep -q '<coverage '");
});

test("every Pages action is pinned by SHA", () => {
	const pinned = steps.filter((s) =>
		/^actions\/(deploy-pages|upload-pages-artifact|download-artifact|configure-pages)@/.test(
			s.uses ?? "",
		),
	);
	expect(pinned.length).toBeGreaterThan(0);
	for (const s of pinned) expect(s.uses).toMatch(/@[0-9a-f]{40}$/);
});

// The Lighthouse report (service-not-ready#65): audited from the committed pages, published
// beside the others, and proved at its live URL.
test("the lighthouse job runs Lighthouse CI on the path group and uploads its report", () => {
	const job = workflow.jobs.lighthouse as unknown as { if?: string; needs?: string; steps: Step[] };
	expect(job).toBeDefined();
	expect(job.needs).toBe("changes");
	expect(job.if).toContain("needs.changes.outputs.lighthouse");
	expect(job.steps.some((s) => s.run?.includes("lhci autorun"))).toBe(true);
	const upload = job.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
	expect(upload?.with?.name).toBe("report-lighthouse");
	expect(upload?.with?.path).toBe("reports/lighthouse/");
});

test("the lighthouse job renames the reports to stable names before uploading them", () => {
	const job = workflow.jobs.lighthouse as unknown as { steps: Step[] };
	const rename = job.steps.findIndex((s) => s.run?.includes("scripts/lighthouse-names.ts"));
	const upload = job.steps.findIndex((s) => s.uses?.startsWith("actions/upload-artifact@"));
	const collect = job.steps.findIndex((s) => s.run?.includes("lhci autorun"));
	expect(rename).toBeGreaterThan(collect);
	expect(rename).toBeLessThan(upload);
	expect(job.steps[rename]?.run).toContain("reports/lighthouse");
});

// A failed score gate is the run whose report matters most (service-not-ready#86).
test("the lighthouse job renames and uploads the reports even when the score gate fails", () => {
	const job = workflow.jobs.lighthouse as unknown as { steps: Step[] };
	const rename = job.steps.find((s) => s.run?.includes("scripts/lighthouse-names.ts"));
	const upload = job.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
	expect(rename?.if).toContain("!cancelled()");
	expect(upload?.if).toContain("!cancelled()");
});

test("the reports job puts the Lighthouse report under site/reports/lighthouse", () => {
	const download = (workflow.jobs.reports?.steps ?? []).find(
		(s) => s.uses?.startsWith("actions/download-artifact@") && s.with?.name === "report-lighthouse",
	);
	expect(download?.with?.path).toBe("site/reports/lighthouse");
});

test("the pages job checks the live Lighthouse index after the deploy", () => {
	const steps = workflow.jobs.pages?.steps ?? [];
	const deploy = steps.findIndex((s) => s.uses?.startsWith("actions/deploy-pages@"));
	const check = steps.findIndex((s) => s.run?.includes("reports/lighthouse/"));
	expect(check).toBeGreaterThan(deploy);
	expect(steps[check]?.run).toContain("report.html");
});

// release-please opens its pull request and adds `autorelease: pending` in a second call. The
// job is gated on that label, so without `labeled` the opened run skips and nothing re-checks it.
test("release-auto-merge re-runs when a label is added", () => {
	const autoMerge = Bun.YAML.parse(
		readFileSync(new URL("../.github/workflows/release-auto-merge.yml", import.meta.url), "utf8"),
	) as { on: { pull_request: { types: string[] } } };
	expect(autoMerge.on.pull_request.types).toEqual(["opened", "synchronize", "reopened", "labeled"]);
});

// Runs the step that diffs the pull request, as GitHub would, against a stub git.
function runDiffStep(git: string, cwd = new URL("..", import.meta.url).pathname) {
	const step: { run?: string; shell?: string } | undefined = workflow.jobs.changes?.steps.find(
		(s) => s.run?.includes("git diff"),
	);
	const dir = mkdtempSync(join(tmpdir(), "diff-step-"));
	writeFileSync(join(dir, "git"), `#!/bin/sh\n${git}\n`, { mode: 0o755 });
	const output = join(dir, "output");
	writeFileSync(output, "");
	// GitHub's default shell is `bash -e`; `shell: bash` adds `-o pipefail`.
	const flags = step?.shell === "bash" ? ["-eo", "pipefail"] : ["-e"];
	const script = (step?.run ?? "exit 127")
		.replace(/\$\{\{ github\.event_name \}\}/g, "pull_request")
		.replace(/\$\{\{[^}]*\}\}/g, "base");
	const { exitCode } = Bun.spawnSync(["bash", ...flags, "-c", script], {
		cwd,
		env: {
			...process.env,
			PATH: `${dir}:${process.env.PATH}`,
			EVENT: "pull_request",
			BASE: "base",
			GITHUB_OUTPUT: output,
		},
	});
	return { exitCode, output: readFileSync(output, "utf8") };
}

// In a pipe, or in an `if`, a failed diff reads as "nothing changed" and the
// checks it gates are skipped, which GitHub counts as a pass.
test("a failed git diff fails the step", () => {
	expect(runDiffStep('[ "$1" != diff ]').exitCode).not.toBe(0);
});

test("the step still reads the diff", () => {
	const changed = runDiffStep('[ "$1" != diff ] || echo package.json');
	expect(changed.exitCode).toBe(0);
	expect(changed.output).toContain("deps=true");
	const unrelated = runDiffStep('[ "$1" != diff ] || echo LICENSE');
	expect(unrelated.exitCode).toBe(0);
	expect(unrelated.output).not.toContain("deps=true");
});
