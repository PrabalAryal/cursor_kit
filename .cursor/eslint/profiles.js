/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain CommonJS, no type annotations */
/* eslint-disable security/detect-non-literal-fs-filename -- path is the config root plus a constant file name */
/**
 * Per-stack profiles — the ONE place layer folders and layer rules live.
 * Used by `project-rules.js`, `eslint.config.js` and `.dependency-cruiser.cjs`.
 *
 * The active profile is read from the tracked file
 * `.compliance/compliance.profile.json` (`{"profile": "angular" | "express" |
 * "generic"}`); a legacy root `compliance.profile.json` is used when the new
 * file is absent. No file means "generic"; anything else invalid throws.
 */
const fs = require("fs");
const path = require("path");

const PROFILE_FILE = "compliance.profile.json";
const KIT_DIR = ".compliance";

/** Profile file location: the kit folder first, then the legacy project root. */
function profilePath(rootDir) {
  const kitFile = path.join(rootDir, KIT_DIR, PROFILE_FILE);
  return fs.existsSync(kitFile) ? kitFile : path.join(rootDir, PROFILE_FILE);
}

/**
 * layers:   name -> folder (a layer matches the folder and everything below).
 * forbidden: [from, to] layer pairs that must not import (default allow).
 * isolated: layers made of sibling units (one folder per unit) that must not
 *           import each other; a unit may import itself.
 * angular:  Angular TS and template rules on.
 * naming:   file and folder naming (check-file) on.
 */
const PROFILES = {
  generic: {
    layers: {},
    forbidden: [],
    isolated: [],
    angular: false,
    naming: false,
  },
  express: {
    layers: {
      controllers: "src/controllers",
      services: "src/services",
      repositories: "src/repositories",
    },
    forbidden: [
      ["controllers", "repositories"],
      ["services", "controllers"],
      ["repositories", "controllers"],
      ["repositories", "services"],
    ],
    isolated: [],
    angular: false,
    naming: true,
  },
  angular: {
    layers: {
      core: "src/app/core",
      shared: "src/app/shared",
      features: "src/app/features",
    },
    forbidden: [
      ["shared", "core"],
      ["shared", "features"],
      ["core", "features"],
    ],
    isolated: ["features"],
    angular: true,
    naming: true,
  },
};

/** Reads the profile file for project root `rootDir`; throws on anything invalid. */
function loadProfile(rootDir) {
  const file = profilePath(rootDir);
  const valid = Object.keys(PROFILES).join(", ");
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return { name: "generic", ...PROFILES.generic };
    }
    throw new Error(`${PROFILE_FILE}: cannot read ${file}: ${error.message}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`${PROFILE_FILE}: invalid JSON in ${file}: ${error.message}`);
  }
  const name = data && typeof data === "object" ? data.profile : undefined;
  if (typeof name !== "string" || !Object.hasOwn(PROFILES, name)) {
    throw new Error(
      `${PROFILE_FILE}: unknown profile ${JSON.stringify(name)} in ${file}. Valid values: ${valid}.`,
    );
  }
  return { name, ...PROFILES[name] };
}

module.exports = { PROFILE_FILE, KIT_DIR, PROFILES, loadProfile, profilePath };
