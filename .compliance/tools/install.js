#!/usr/bin/env node
/**
 * Installs the non-npm tools listed in .cursor/hooks/hooks-config.json.
 * Gitleaks and Opengrep (Semgrep-compatible CLI) are GitHub-release
 * binaries — no Python runtime or venv.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const https = require("https");

// The project root is the working directory; binaries live next to this file.
const ROOT = process.cwd();
const BIN = path.join(__dirname, "bin");
const GITLEAKS_VERSION = "8.24.3";
const OPENGREP_VERSION = "v1.27.1";

function run(cmd, args, opts) {
  const result = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: "inherit",
    windowsHide: true,
    ...opts,
  });
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed (${result.status})`);
  }
}

function gitleaksAsset() {
  const platform = process.platform;
  const arch = process.arch;
  if (platform === "linux" && arch === "arm64") {
    return `gitleaks_${GITLEAKS_VERSION}_linux_arm64.tar.gz`;
  }
  if (platform === "linux") {
    return `gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz`;
  }
  if (platform === "darwin" && arch === "arm64") {
    return `gitleaks_${GITLEAKS_VERSION}_darwin_arm64.tar.gz`;
  }
  if (platform === "darwin") {
    return `gitleaks_${GITLEAKS_VERSION}_darwin_x64.tar.gz`;
  }
  if (platform === "win32") {
    return `gitleaks_${GITLEAKS_VERSION}_windows_x64.zip`;
  }
  throw new Error(`unsupported platform for gitleaks: ${platform}/${arch}`);
}

function opengrepAsset() {
  const platform = process.platform;
  const arch = process.arch;
  if (platform === "linux" && arch === "arm64") {
    return "opengrep_manylinux_aarch64";
  }
  if (platform === "linux") {
    return "opengrep_manylinux_x86";
  }
  if (platform === "darwin" && arch === "arm64") {
    return "opengrep_osx_arm64";
  }
  if (platform === "darwin") {
    return "opengrep_osx_x86";
  }
  if (platform === "win32") {
    return "opengrep_windows_x86.exe";
  }
  throw new Error(`unsupported platform for opengrep: ${platform}/${arch}`);
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    https
      .get(url, (res) => {
        if (res.statusCode === 302 || res.statusCode === 301) {
          file.close();
          fs.unlinkSync(dest);
          download(res.headers.location, dest).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`download ${url} -> ${res.statusCode}`));
          return;
        }
        res.pipe(file);
        file.on("finish", () => file.close(resolve));
      })
      .on("error", reject);
  });
}

async function installGitleaks() {
  fs.mkdirSync(BIN, { recursive: true });
  const dest = path.join(
    BIN,
    process.platform === "win32" ? "gitleaks.exe" : "gitleaks",
  );
  if (fs.existsSync(dest)) {
    process.stdout.write(`gitleaks already at ${dest}\n`);
    return;
  }

  const asset = gitleaksAsset();
  const url = `https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/${asset}`;
  const archive = path.join(os.tmpdir(), asset);
  process.stdout.write(`downloading ${url}\n`);
  await download(url, archive);

  if (asset.endsWith(".zip")) {
    run("tar", ["-xf", archive, "-C", BIN, "gitleaks.exe"]);
  } else {
    run("tar", ["-xzf", archive, "-C", BIN, "gitleaks"]);
  }
  fs.chmodSync(dest, 0o755);
}

async function installOpengrep() {
  fs.mkdirSync(BIN, { recursive: true });
  const destName = process.platform === "win32" ? "semgrep.exe" : "semgrep";
  const dest = path.join(BIN, destName);
  if (fs.existsSync(dest)) {
    process.stdout.write(`semgrep (opengrep) already at ${dest}\n`);
    return;
  }

  const asset = opengrepAsset();
  const url = `https://github.com/opengrep/opengrep/releases/download/${OPENGREP_VERSION}/${asset}`;
  process.stdout.write(`downloading ${url}\n`);
  await download(url, dest);
  fs.chmodSync(dest, 0o755);
}

async function main() {
  await installGitleaks();
  await installOpengrep();
  process.stdout.write("tool setup complete\n");
}

main().catch((err) => {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
});
