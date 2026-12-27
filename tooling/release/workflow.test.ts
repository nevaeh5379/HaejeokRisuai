import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(
  new URL(
    "../../.github/workflows/github-actions-builder.yml",
    import.meta.url,
  ),
  "utf8",
);

const releaseStep = workflow.slice(
  workflow.indexOf("      - name: Create or update draft release"),
  workflow.indexOf("\n\n  publish-tauri:"),
);

const publishStep = workflow.slice(
  workflow.indexOf("      - name: Publish release"),
  workflow.indexOf("  publish-channel:"),
);

const channelJob = workflow.slice(
  workflow.indexOf("  publish-channel:"),
  workflow.indexOf("  publish-stable-docker:"),
);

const downloadLinksStep = workflow.slice(
  workflow.indexOf(
    "      - name: Add platform download links to release notes",
  ),
  workflow.indexOf("      - name: Publish release"),
);

test("binds every draft release to the requested build tag", () => {
  assert.match(releaseStep, /target_commitish: \$target/);
  assert.match(releaseStep, /\.tag_name == \$tag or \.name == \$tag/);
  assert.match(
    releaseStep,
    /ACTUAL_TAG=.*?if \[ "\$ACTUAL_TAG" != "\$BUILD_TAG" \]/s,
  );
  assert.match(
    releaseStep,
    /gh api --method PATCH "repos\/\$\{GITHUB_REPOSITORY\}\/releases\/\$\{RELEASE_ID\}"/,
  );
  assert.match(releaseStep, /still associated with tag/);
});

test("gives Tauri a deterministic release commit target", () => {
  assert.match(
    workflow,
    /tagName: \$\{\{ needs\.prepare-release\.outputs\.build_tag \}\}\n\s+releaseCommitish: \$\{\{ github\.sha \}\}/,
  );
});

test("builds release-note download links with the requested build tag", () => {
  assert.match(
    downloadLinksStep,
    /BUILD_TAG: \$\{\{ needs\.prepare-release\.outputs\.build_tag \}\}/,
  );
  assert.match(
    downloadLinksStep,
    /python3 tooling\/release_downloads\.py release\.json release-body\.md "\$BUILD_TAG"/,
  );
});

test("preserves and verifies the build tag when publishing a release", () => {
  assert.match(
    publishStep,
    /BUILD_TAG: \$\{\{ needs\.prepare-release\.outputs\.build_tag \}\}/,
  );
  assert.match(publishStep, /tag_name: \$tag/);
  assert.match(publishStep, /target_commitish: \$target/);
  assert.match(publishStep, /draft: false/);
  assert.match(publishStep, /prerelease: \(\$tag \| startswith\("b"\)\)/);
  assert.match(
    publishStep,
    /make_latest: \(if \(\$tag \| startswith\("v"\)\) then "true" else "false" end\)/,
  );
  assert.match(
    publishStep,
    /ACTUAL_TAG=.*?if \[ "\$ACTUAL_TAG" != "\$BUILD_TAG" \]/s,
  );
  assert.match(publishStep, /Published release .* expected \$\{BUILD_TAG\}/);
});

test("reserves early Git tags for builds and requires both stable manifests", () => {
  assert.match(workflow, /elif \[\[ "\$BUILD_TAG" == b\* \]\]; then\s+git tag/);
  assert.match(
    downloadLinksStep,
    /contains\(\["latest.json", "android-update.json"\]\)/,
  );
});

test("retries channel uploads independently of release and package publication", () => {
  assert.match(channelJob, /needs: \[prepare-release, publish-release\]/);
  assert.match(channelJob, /\.draft == false and \.tag_name == \$tag/);
  assert.doesNotMatch(channelJob, /--method PATCH/);
  assert.doesNotMatch(
    workflow.slice(workflow.indexOf("  publish-stable-docker:")),
    /needs: .*publish-channel/,
  );
  assert.match(
    channelJob,
    /gh release upload update-channels "\$output" --clobber/,
  );
});

test("checks stable draft ownership before modifying or publishing assets", () => {
  const guard = releaseStep.indexOf(".target_commitish == $target");
  assert.ok(guard >= 0 && guard < releaseStep.indexOf("gh api --method PATCH"));
  assert.match(
    downloadLinksStep,
    /\.draft == true and \.target_commitish == \$target and \.tag_name == \$tag/,
  );
});

test("PPA release builds check out the complete history", () => {
  const ppa = readFileSync(
    new URL("../../.github/workflows/ppa-publish.yml", import.meta.url),
    "utf8",
  );
  assert.match(
    ppa.slice(ppa.indexOf("  publish:")),
    /actions\/checkout@v\d+\s+with:\s+fetch-depth: 0/,
  );
});
