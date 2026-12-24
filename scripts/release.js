const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

const PATCH_TYPES = new Set(["fix", "perf", "refactor", "revert"]);
const RELEASE_COMMIT = /^chore(\([^)]*\))?: release /;

const bumpFor = (commits) => {
  let bump = null;
  for (const { subject, body = "" } of commits) {
    const match = /^(\w+)(?:\([^)]*\))?(!)?:/.exec(subject);
    if (!match) continue;
    const [, type, breaking] = match;
    if (breaking || /^BREAKING[ -]CHANGE:/m.test(body)) return "major";
    if (type === "feat") bump = "minor";
    else if (PATCH_TYPES.has(type)) bump ??= "patch";
  }
  return bump;
};

const nextVersion = (lastTag, commits) => {
  const [major, minor, patch] = lastTag.replace(/^v/, "").split(".").map(Number);
  const next = {
    major: `${major + 1}.0.0`,
    minor: `${major}.${minor + 1}.0`,
    patch: `${major}.${minor}.${patch + 1}`,
  };
  return next[bumpFor(commits)] ?? null;
};

const prepend = (changelog, version, subjects) => {
  const lines = subjects.filter((subject) => !RELEASE_COMMIT.test(subject)).map((subject) => `- ${subject}`);
  const history = changelog.replace(/^# Changelog\s*/, "");
  return `# Changelog\n\n## ${version}\n\n${lines.join("\n") || "- Maintenance release."}\n${history ? `\n${history}` : ""}`;
};

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

const lastReleaseTag = () => {
  const [tag] = git("tag", "--list", "v[0-9]*", "--sort=-version:refname").split("\n");
  if (!tag) throw new Error("No v* tag found. Fetch the tags first.");
  return tag;
};

const commitsSince = (tag) =>
  git("log", "--no-merges", "--format=%s%x1f%b%x1e", `${tag}..HEAD`)
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [subject, body] = entry.split("\x1f");
      return { subject, body };
    });

const main = ([command, version]) => {
  const tag = lastReleaseTag();
  const commits = commitsSince(tag);
  if (command === "version") {
    process.stdout.write(nextVersion(tag, commits) ?? "");
  } else if (command === "changelog" && version) {
    const subjects = commits.map(({ subject }) => subject);
    fs.writeFileSync("CHANGELOG.md", prepend(fs.readFileSync("CHANGELOG.md", "utf8"), version, subjects));
  } else {
    throw new Error("Usage: node scripts/release.js version | changelog VERSION");
  }
};

if (require.main === module) main(process.argv.slice(2));

module.exports = { bumpFor, nextVersion, prepend };
