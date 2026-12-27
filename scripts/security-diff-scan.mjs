#!/usr/bin/env node
/**
 * Automated security diff scanner for upstream CipherGap updates.
 * Scans unified git diff text (only added `+` lines, ignoring `+++` headers)
 * for network calls, permission changes, dynamic code execution, obfuscation,
 * DOM-XSS sinks, and suspicious Android permissions/WebView APIs.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ALLOWED_EXTERNAL_HOSTS = new Set([
  "web.eitaa.com",
  "web.bale.ai",
  "web.telegram.org",
  "web.rubika.ir",
  "web.splus.ir",
  "github.com",
  "alisharify7.github.io",
  "api.github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
  "www.w3.org",
  "schemas.android.com",
  "scripts.sil.org",
  "fontsource.org",
  "services.gradle.org",
  "www.apache.org",
  "www.opensource.org",
]);

const RULES = [
  {
    id: "dynamic-code-exec",
    severity: "critical",
    pattern: /\b(?:eval|new\s+Function|document\.write(?:ln)?|DexClassLoader|PathClassLoader|Runtime\.getRuntime|ProcessBuilder)\s*\(|\bset(?:Timeout|Interval)\s*\(\s*['"`]|createElement\s*\(\s*['"`]script['"`]\s*\)/,
    message: "Dynamic code execution or runtime script injection detected.",
  },
  {
    id: "webview-js-interface",
    severity: "critical",
    pattern: /\baddJavascriptInterface\s*\(|onReceivedSslError[\s\S]{0,80}\.proceed\s*\(|setAllowUniversalAccessFromFileURLs\s*\(\s*true\s*\)|setAllowFileAccessFromFileURLs\s*\(\s*true\s*\)/,
    message: "Unsafe Android WebView bridge, SSL bypass, or file-URL access detected.",
  },
  {
    id: "suspicious-android-permission",
    severity: "critical",
    pattern: /android\.permission\.(?:READ_SMS|RECEIVE_SMS|SEND_SMS|READ_CONTACTS|WRITE_CONTACTS|READ_CALL_LOG|RECORD_AUDIO|ACCESS_FINE_LOCATION|ACCESS_COARSE_LOCATION|READ_PHONE_STATE|SYSTEM_ALERT_WINDOW|BIND_ACCESSIBILITY_SERVICE|QUERY_ALL_PACKAGES)/,
    message: "High-risk Android permission added.",
  },
  {
    id: "android-install-permission",
    severity: "high",
    pattern: /android\.permission\.REQUEST_INSTALL_PACKAGES/,
    message: "Android package installation permission detected (review carefully).",
  },
  {
    id: "obfuscation-pattern",
    severity: "critical",
    pattern: /_0x[a-f0-9]{4,}|(?:\\x[0-9a-fA-F]{2}){8,}|(?:\\u[0-9a-fA-F]{4}){8,}|(?:atob|btoa)\s*\(\s*['"`][A-Za-z0-9+/=]{120,}['"`]\s*\)|String\.fromCharCode\s*\((?:\s*\d+\s*,){12,}/,
    message: "Potentially obfuscated code block detected.",
  },
  {
    id: "network-api-added",
    severity: "high",
    pattern: /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|RTCPeerConnection|HttpURLConnection|HttpsURLConnection|OkHttpClient|Socket|DownloadManager|importScripts)\b/,
    message: "Network API call added — verify it is strictly same-origin or documented.",
  },
  {
    id: "dom-xss-sink",
    severity: "high",
    pattern: /\.(?:innerHTML|outerHTML|srcdoc)\s*=|\binsertAdjacentHTML\s*\(/,
    message: "HTML injection sink added (CipherGap uses safe DOM APIs only).",
  },
  {
    id: "cookie-or-token-access",
    severity: "high",
    pattern: /\b(?:document\.cookie|chrome\.cookies|browser\.cookies|chrome\.tabs\.executeScript|chrome\.scripting)\b/,
    message: "Cookie or broad script-injection API added.",
  },
  {
    id: "manifest-permission-change",
    severity: "high",
    fileFilter: (file) => file.endsWith("manifest.json"),
    pattern: /"(?:permissions|host_permissions|optional_permissions|externally_connectable|content_security_policy)"|"https?:\/\//,
    message: "Extension manifest permission, host match, or CSP changed.",
  },
  {
    id: "weak-rng",
    severity: "medium",
    pattern: /\bMath\.random\s*\(/,
    message: "Non-cryptographic Math.random() introduced.",
  },
];

const URL_RE = /https?:\/\/([a-zA-Z0-9.-]+)(?::\d+)?[^\s'"`<>)\]]*/g;

function extractHostname(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Scan a unified git diff string and return structured findings + verdict.
 * @param {string} diffText
 * @param {{ allowedHosts?: Set<string> }} [options]
 */
export function scanUnifiedDiff(diffText, options = {}) {
  const allowedHosts = options.allowedHosts ?? ALLOWED_EXTERNAL_HOSTS;
  const findings = [];
  const changedFiles = new Set();
  let currentFile = "";
  let newLine = 0;

  for (const rawLine of String(diffText ?? "").split(/\r?\n/)) {
    if (rawLine.startsWith("diff --git ")) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(rawLine);
      currentFile = match ? match[2] : "";
      if (currentFile) changedFiles.add(currentFile);
      newLine = 0;
      continue;
    }
    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice(6);
      changedFiles.add(currentFile);
      continue;
    }
    if (rawLine.startsWith("@@ ")) {
      const hunk = /\+(\d+)/.exec(rawLine);
      newLine = hunk ? Number(hunk[1]) : 0;
      continue;
    }
    if (rawLine.startsWith("+++") || rawLine.startsWith("---")) continue;
    if (rawLine.startsWith("+")) {
      const line = rawLine.slice(1);
      const isDoc = /\.(?:md|txt)$/i.test(currentFile) || currentFile.startsWith("docs/");
      const isTest = currentFile.startsWith("tests/");
      const isVendorBundle = currentFile.includes("share/vendor/") && currentFile.endsWith(".js");

      // Flag huge single added lines outside known vendored bundles/CSS/SVG
      if (
        !isVendorBundle &&
        !isDoc &&
        !currentFile.endsWith(".svg") &&
        !currentFile.endsWith(".css") &&
        line.length > 2000
      ) {
        findings.push({
          rule: "minified-blob-line",
          severity: "high",
          file: currentFile,
          line: newLine,
          message: `Added single line of ${line.length} chars (possible minified/obfuscated code).`,
          excerpt: line.slice(0, 140),
        });
      }

      if (!isDoc && !isTest) {
        for (const rule of RULES) {
          if (rule.fileFilter && !rule.fileFilter(currentFile)) continue;
          if (isVendorBundle && rule.id === "weak-rng") continue;
          if (rule.pattern.test(line)) {
            findings.push({
              rule: rule.id,
              severity: rule.severity,
              file: currentFile,
              line: newLine,
              message: rule.message,
              excerpt: line.trim().slice(0, 160),
            });
          }
        }
      }

      if (!isDoc && !isTest) {
        for (const m of line.matchAll(URL_RE)) {
          const url = m[0];
          const host = extractHostname(url);
          if (host && !allowedHosts.has(host)) {
            findings.push({
              rule: "new-external-url",
              severity: "high",
              file: currentFile,
              line: newLine,
              message: `New external URL host detected: ${host}`,
              excerpt: url.slice(0, 160),
            });
          }
        }
      }

      newLine += 1;
    } else if (!rawLine.startsWith("-")) {
      newLine += 1;
    }
  }

  const criticalCount = findings.filter((f) => f.severity === "critical").length;
  const highCount = findings.filter((f) => f.severity === "high").length;
  const mediumCount = findings.filter((f) => f.severity === "medium").length;
  const verdict = criticalCount > 0 ? "FAIL" : highCount > 0 ? "REVIEW_REQUIRED" : "PASS";

  return {
    verdict,
    changedFiles: [...changedFiles].sort(),
    counts: { critical: criticalCount, high: highCount, medium: mediumCount },
    findings,
  };
}

/**
 * Classify upstream commit messages & changed paths per project policy.
 * @param {string[]} commitMessages
 * @param {string[]} changedFiles
 */
export function classifyUpstreamChange(commitMessages, changedFiles) {
  const labels = new Set();
  const joinedMsgs = commitMessages.join("\n").toLowerCase();
  const joinedFiles = changedFiles.join("\n").toLowerCase();

  if (
    /\b(sec|security|crypto|cve|vuln|xss|kem|pq|ml-kem|hkdf|aes|gcm|pbkdf2|ratchet|keystore|vault|backup|audit|fix.*leak|sandbox|permission)\b/.test(joinedMsgs) ||
    /(share\/(?:crypto|keyring|post_quantum|dh_crypto|file_crypto|group_protocol|vault|key_transfer)\.js|share\/vendor\/noble-pq\.js|securestore\.java|androidmanifest\.xml|mainactivity\.java)/.test(joinedFiles)
  ) {
    labels.add("[SECURITY / CRYPTO]");
  }
  if (
    /\b(eitaa|adapter|selector|cache|download|iframe|blob|composer|dom|scroller)\b/.test(joinedMsgs) ||
    /(content\/eitaa\.js|content\/main_world_bridge\.js|content\/chat_runtime\.js)/.test(joinedFiles)
  ) {
    labels.add("[EITAA ADAPTER FIX]");
  }
  if (
    labels.size === 0 ||
    /\b(feat|ui|theme|style|icon|popup|i18n|translation|docs|release|sticker|qr)\b/.test(joinedMsgs) ||
    /(popup\/|share\/(?:chat_ui|exchange_ui|translations|i18n)|\.css$|\.md$)/.test(joinedFiles)
  ) {
    labels.add("[FEATURE / UI]");
  }

  return [...labels];
}

/**
 * Check bridge contract tokens inside vendored CipherGap files.
 * @param {string} vendorDir
 * @param {{ file: string, requiredTokens: string[], runtimeFile?: string, requiredRuntimeMarkers?: string[] }} contract
 */
export function checkBridgeContract(vendorDir, contract) {
  const missing = [];
  const checkFile = (rel, tokens) => {
    const full = path.join(vendorDir, rel);
    if (!fs.existsSync(full)) {
      missing.push({ file: rel, token: "<FILE_MISSING>" });
      return;
    }
    const content = fs.readFileSync(full, "utf8");
    for (const token of tokens ?? []) {
      if (!content.includes(token)) {
        missing.push({ file: rel, token });
      }
    }
  };
  checkFile(contract.file, contract.requiredTokens);
  if (contract.runtimeFile && contract.requiredRuntimeMarkers) {
    checkFile(contract.runtimeFile, contract.requiredRuntimeMarkers);
  }
  return { ok: missing.length === 0, missing };
}

/**
 * Format Markdown report suitable for PR bodies and CLI output.
 */
export function formatAuditMarkdown({ branch, oldSha, newSha, labels, scan, bridgeCheck, releaseNotes }) {
  const lines = [
    `### Upstream Sync Audit: \`${branch}\` (\`${oldSha.slice(0, 7)}\` → \`${newSha.slice(0, 7)}\`)`,
    "",
    `- **Classification:** ${labels.join(" ")}`,
    `- **Automated Security Diff Audit:** **\`${scan.verdict}\`** (critical: ${scan.counts.critical}, high: ${scan.counts.high}, medium: ${scan.counts.medium})`,
    `- **Bridge Contract Check:** **\`${bridgeCheck.ok ? "COMPATIBLE" : "BREAKING_CHANGES"}\`**`,
    `- **Changed Files:** ${scan.changedFiles.length}`,
  ];
  if (releaseNotes) {
    lines.push("", "#### Upstream Release / Changelog Summary", releaseNotes.slice(0, 1200));
  }
  if (scan.findings.length > 0) {
    lines.push("", "#### Security Diff Findings", "| Severity | Rule | File:Line | Detail |", "| --- | --- | --- | --- |");
    for (const f of scan.findings.slice(0, 40)) {
      lines.push(`| ${f.severity} | \`${f.rule}\` | \`${f.file}:${f.line}\` | ${f.message.replace(/\|/g, "\\|")} |`);
    }
  }
  if (!bridgeCheck.ok) {
    lines.push("", "#### Bridge Compatibility Warnings");
    for (const m of bridgeCheck.missing) {
      lines.push(`- Missing \`${m.token}\` in \`${m.file}\``);
    }
  }
  return lines.join("\n");
}

// CLI mode: node scripts/security-diff-scan.mjs <diff-file-or-stdin>
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.argv[2];
  const diffText = target ? fs.readFileSync(target, "utf8") : fs.readFileSync(0, "utf8");
  const result = scanUnifiedDiff(diffText);
  console.log(JSON.stringify(result, null, 2));
  if (result.verdict === "FAIL") process.exit(2);
}
