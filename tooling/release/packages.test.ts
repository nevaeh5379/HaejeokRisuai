import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

function packageMetadata(stableTag: string) {
  return execFileSync(
    "bash",
    [
      "-eu",
      "-c",
      'source packaging/channel.sh; printf "%s" "$PACKAGE_NAME $OTHER_PACKAGE $PACKAGE_VERSION $ARCH_PKGVER"',
    ],
    {
      cwd: new URL("../../", import.meta.url),
      env: { ...process.env, BUILD_NUMBER: "8502", STABLE_TAG: stableTag },
      encoding: "utf8",
      stdio: "pipe",
    },
  );
}

test("Arch and Debian use distinct package names with reciprocal conflicts", () => {
  assert.equal(
    packageMetadata("v26.12.1"),
    "haejeok-risuai haejeok-risuai-git 26.12.1 26.12.1",
  );
  assert.match(
    packageMetadata(""),
    /^haejeok-risuai-git haejeok-risuai 0\.0\.8502 r8502\.g/,
  );
});

test("invalid stable tags cannot silently select a package channel", () => {
  for (const value of ["b8502", "v26.13.1", "v26.1.0", "v26.1.1-rc"]) {
    assert.throws(() => packageMetadata(value), /Invalid stable tag/);
  }
});
