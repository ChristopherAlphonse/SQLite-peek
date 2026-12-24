const test = require("node:test");
const assert = require("node:assert/strict");
const { bumpFor, nextVersion, prepend } = require("./scripts/release.js");

const feat = { subject: "feat: add" };
const fix = { subject: "fix(core): repair" };

test("release: the highest bump among the commits wins", () => {
  assert.equal(bumpFor([fix]), "patch");
  assert.equal(bumpFor([fix, feat, fix]), "minor");
  for (const type of ["perf", "refactor", "revert"]) assert.equal(bumpFor([{ subject: `${type}: x` }]), "patch");
});

test("release: a bang or a BREAKING CHANGE footer is major", () => {
  assert.equal(bumpFor([feat, { subject: "fix(api)!: rename" }]), "major");
  assert.equal(bumpFor([{ subject: "fix: x", body: "details\nBREAKING CHANGE: gone" }]), "major");
  assert.equal(bumpFor([{ subject: "fix: x", body: "mentions BREAKING CHANGE: mid-line" }]), "patch");
});

test("release: other commits propose nothing", () => {
  for (const subject of ["docs: x", "chore: x", "ci: x", "Merge branch main", "Add a view"]) {
    assert.equal(nextVersion("v1.2.3", [{ subject }]), null);
  }
  assert.equal(nextVersion("v1.2.3", []), null);
});

test("release: a bump resets the lower parts", () => {
  assert.equal(nextVersion("v1.2.3", [fix]), "1.2.4");
  assert.equal(nextVersion("v1.2.3", [feat]), "1.3.0");
  assert.equal(nextVersion("v1.2.3", [{ subject: "feat!: x" }]), "2.0.0");
});

test("release: the new section goes above the history, without release commits", () => {
  assert.equal(
    prepend("# Changelog\n\n## 1.0.0\n\n- first\n", "1.1.0", ["feat: a", "chore: release v1.0.0"]),
    "# Changelog\n\n## 1.1.0\n\n- feat: a\n\n## 1.0.0\n\n- first\n",
  );
  assert.match(prepend("", "1.0.1", []), /- Maintenance release\.\n$/);
});
