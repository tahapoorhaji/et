#!/usr/bin/env node
/**
 * Zero-Touch Upstream Sync Watcher for alisharify7/CipherGap.
 *
 * Modes:
 *   --check-only        Check upstream main/android/releases & run diff audit (no edits).
 *   --apply             Stage vendor/ciphergap/ refresh + apply patches/*.patch + run tests
 *                       on a new branch `sync/ciphergap-<version-or-sha>`. NEVER auto-merges.
 *   --local-repo <dir>  Use a local git clone instead of hitting GitHub (offline/test).
 *   --json              Emit machine-readable JSON summary (plus report file if --report-out).
 *   --report-out <path> Write Markdown PR summary to file.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  scanUnifiedDiff,
  classifyUpstreamChange,
  checkBridgeContract,
  formatAuditMarkdown,
} from "./security-diff-scan.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCK_PATH = path.join(REPO_ROOT, "upstream.lock.json");
const PATCHES_DIR = path.join(REPO_ROOT, "patches");

function parseArgs(argv) {
  const opts = { checkOnly: false, apply: false, json: false, localRepo: null, reportOut: null, createBranch: true, skipTests: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check-only") opts.checkOnly = true;
    else if (a === "--apply") opts.apply = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--no-branch") opts.createBranch = false;
    else if (a === "--skip-tests") opts.skipTests = true;
    else if (a === "--local-repo") opts.localRepo = argv[++i];
    else if (a === "--report-out") opts.reportOut = argv[++i];
    else throw new Error(`Unknown flag: ${a}`);
  }
  if (!opts.checkOnly && !opts.apply) opts.checkOnly = true;
  return opts;
}

function git(cwd, args, opts = {}) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function readGitHubReleaseNotes(githubRepo) {
  if (!githubRepo || process.env.CIPHERGAP_SKIP_API === "1") return "";
  try {
    return execFileSync(
      "curl",
      ["-fsSL", "--max-time", "10", "-H", "Accept: application/vnd.github+json", `https://api.github.com/repos/${githubRepo}/releases/latest`],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    );
  } catch {
    return "";
  }
}

function extractManifestVersion(mirrorDir) {
  const manifestPath = path.join(mirrorDir, "CipherGap", "manifest.json");
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, "utf8")).version ?? null;
  } catch {
    return null;
  }
}

function syncArchive(gitDir, commitSha, relPaths, destDir) {
  const tmpTar = path.join(os.tmpdir(), `cg-sync-${Date.now()}-${Math.random().toString(16).slice(2)}.tar`);
  try {
    git(gitDir, ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "archive", "--format=tar", `--output=${tmpTar}`, commitSha, ...relPaths]);
    fs.mkdirSync(destDir, { recursive: true });
    execFileSync("tar", ["-xf", tmpTar, "-C", destDir], { stdio: ["ignore", "pipe", "pipe"] });
  } finally {
    if (fs.existsSync(tmpTar)) fs.unlinkSync(tmpTar);
  }
}

function applyPatches() {
  if (!fs.existsSync(PATCHES_DIR)) return [];
  const patches = fs.readdirSync(PATCHES_DIR).filter((f) => f.endsWith(".patch")).sort();
  const applied = [];
  for (const file of patches) {
    const full = path.join(PATCHES_DIR, file);
    git(REPO_ROOT, ["apply", "--check", full]);
    git(REPO_ROOT, ["apply", full]);
    applied.push(file);
  }
  return applied;
}

function verifyIntegrity(lock) {
  const mismatches = [];
  for (const [rel, expected] of Object.entries(lock.integrity ?? {})) {
    const full = path.join(REPO_ROOT, "vendor", "ciphergap", rel);
    if (!fs.existsSync(full)) {
      mismatches.push({ file: rel, expected, actual: "MISSING" });
      continue;
    }
    const content = fs.readFileSync(full);
    let actual;
    if (rel.endsWith(".pem")) {
      const text = content.toString("utf8");
      const b64 = text.split(/\r?\n/).filter((l) => !l.startsWith("---")).join("");
      actual = crypto.createHash("sha256").update(Buffer.from(b64, "base64")).digest("hex");
    } else {
      actual = crypto.createHash("sha256").update(content).digest("hex");
    }
    if (actual.toLowerCase() !== expected.toLowerCase()) {
      mismatches.push({ file: rel, expected, actual });
    }
  }
  return mismatches;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const lock = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
  const tempRoot = opts.localRepo ? null : fs.mkdtempSync(path.join(os.tmpdir(), "ciphergap-upstream-"));
  const upstreamDir = opts.localRepo ? path.resolve(opts.localRepo) : tempRoot;

  try {
    if (!opts.localRepo) {
      git(os.tmpdir(), ["clone", "--no-checkout", "--no-single-branch", lock.repository, upstreamDir]);
    } else {
      // Ensure refs exist locally
      git(upstreamDir, ["rev-parse", "--git-dir"]);
    }

    let releaseSummary = "";
    if (!opts.localRepo) {
      const rawRelease = readGitHubReleaseNotes(lock.githubRepo);
      if (rawRelease) {
        try {
          const parsed = JSON.parse(rawRelease);
          releaseSummary = `Latest release: **${parsed.tag_name ?? "unknown"}** (${parsed.published_at ?? ""})\n\n${parsed.body ?? ""}`;
        } catch { /* ignore malformed JSON */ }
      }
    }

    const branchReports = [];
    let hasUpdates = false;
    let hasCriticalFailure = false;

    for (const [branch, meta] of Object.entries(lock.branches)) {
      const refCandidates = [`origin/${branch}`, branch];
      let remoteSha = null;
      for (const ref of refCandidates) {
        try {
          remoteSha = git(upstreamDir, ["rev-parse", ref]).trim();
          break;
        } catch { /* try next ref */ }
      }
      if (!remoteSha) {
        branchReports.push({ branch, error: `Ref ${branch} not found` });
        continue;
      }
      const oldSha = meta.sha;
      if (remoteSha === oldSha) {
        branchReports.push({ branch, status: "up-to-date", oldSha, newSha: remoteSha });
        continue;
      }
      hasUpdates = true;
      const diffText = git(upstreamDir, ["diff", `${oldSha}..${remoteSha}`, "--", ...meta.paths]);
      const logText = git(upstreamDir, ["log", "--format=%s", `${oldSha}..${remoteSha}`]);
      const commitMessages = logText.split(/\r?\n/).filter(Boolean);
      const scan = scanUnifiedDiff(diffText);
      if (scan.verdict === "FAIL") hasCriticalFailure = true;
      const labels = classifyUpstreamChange(commitMessages, scan.changedFiles);

      // Extract into temp dir first to inspect bridge contract before mutating vendor/
      const previewDir = fs.mkdtempSync(path.join(os.tmpdir(), `cg-preview-${branch}-`));
      let bridgeCheck = { ok: true, missing: [] };
      try {
        syncArchive(upstreamDir, remoteSha, meta.paths, previewDir);
        if (branch === "main" && lock.bridgeContract) {
          bridgeCheck = checkBridgeContract(previewDir, lock.bridgeContract);
        }
      } finally {
        fs.rmSync(previewDir, { recursive: true, force: true });
      }

      const markdown = formatAuditMarkdown({
        branch,
        oldSha,
        newSha: remoteSha,
        labels,
        scan,
        bridgeCheck,
        releaseNotes: branch === "main" ? releaseSummary : "",
      });

      branchReports.push({
        branch,
        status: "update-available",
        oldSha,
        newSha: remoteSha,
        commitCount: commitMessages.length,
        labels,
        scan,
        bridgeCheck,
        markdown,
      });
    }

    const integrityMismatches = verifyIntegrity(lock);
    const localBridgeCheck = checkBridgeContract(path.join(REPO_ROOT, "vendor", "ciphergap"), lock.bridgeContract);

    const reportLines = [
      `# CipherGap Upstream Sync Report`,
      "",
      `- **Upstream:** ${lock.repository}`,
      `- **Checked At:** ${new Date().toISOString()}`,
      `- **Current Integrity:** ${integrityMismatches.length === 0 ? "VERIFIED" : `MISMATCH (${integrityMismatches.length})`}`,
      `- **Local Bridge Contract:** ${localBridgeCheck.ok ? "COMPATIBLE" : "BROKEN"}`,
      `- **Updates Detected:** ${hasUpdates ? "YES" : "NO"}`,
      `- **Security Gate:** ${hasCriticalFailure ? "FAIL (blocked)" : "CLEAR"}`,
      "",
    ];
    for (const r of branchReports) {
      if (r.markdown) reportLines.push(r.markdown, "");
      else if (r.status === "up-to-date") reportLines.push(`- \`${r.branch}\`: up to date at \`${r.oldSha.slice(0, 7)}\`.`);
      else reportLines.push(`- \`${r.branch}\`: ${r.error}`);
    }
    reportLines.push("", "> **Policy:** This automation never auto-merges into `main`. Human security review is mandatory.");
    const fullMarkdown = reportLines.join("\n");

    let stagingBranch = null;
    let appliedPatches = [];
    if (opts.apply && hasUpdates) {
      if (hasCriticalFailure) {
        if (opts.reportOut) fs.writeFileSync(opts.reportOut, fullMarkdown, "utf8");
        console.error("CRITICAL security diff findings detected! Halting staging update.");
        console.error(fullMarkdown);
        process.exit(2);
      }

      const mainReport = branchReports.find((r) => r.branch === "main" && r.status === "update-available");
      const androidReport = branchReports.find((r) => r.branch === "android" && r.status === "update-available");
      const tagSuffix = (mainReport?.newSha ?? androidReport?.newSha).slice(0, 7);
      stagingBranch = `sync/ciphergap-${tagSuffix}`;

      if (opts.createBranch) {
        git(REPO_ROOT, ["checkout", "-B", stagingBranch]);
      }

      for (const r of [mainReport, androidReport].filter(Boolean)) {
        const meta = lock.branches[r.branch];
        const destDir = path.join(REPO_ROOT, meta.mirrorDir);
        syncArchive(upstreamDir, r.newSha, meta.paths, destDir);
        meta.sha = r.newSha;
        if (r.branch === "main") {
          const detectedVersion = extractManifestVersion(destDir);
          if (detectedVersion) meta.version = detectedVersion;
        }
      }
      appliedPatches = applyPatches();
      lock.syncedAt = new Date().toISOString();
      fs.writeFileSync(LOCK_PATH, JSON.stringify(lock, null, 2) + "\n", "utf8");

      if (!opts.skipTests) {
        execFileSync(process.execPath, ["--test", ...fs.readdirSync(path.join(REPO_ROOT, "tests")).filter((f) => f.endsWith(".test.js")).map((f) => path.join("tests", f))], {
          cwd: REPO_ROOT,
          stdio: "inherit",
        });
      }
    }

    if (opts.reportOut) {
      fs.mkdirSync(path.dirname(path.resolve(opts.reportOut)), { recursive: true });
      fs.writeFileSync(opts.reportOut, fullMarkdown, "utf8");
    }

    const summary = {
      hasUpdates,
      hasCriticalFailure,
      stagingBranch,
      appliedPatches,
      integrityMismatches,
      localBridgeCheck,
      branches: branchReports.map(({ markdown, ...rest }) => rest),
    };

    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(fullMarkdown);
    }

    if (hasCriticalFailure) process.exit(2);
  } finally {
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error(`[sync-upstream] ${err.message}`);
  process.exit(1);
});
