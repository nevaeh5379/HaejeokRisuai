import { z } from "zod";
import type { UpdateChannel } from "./updateChannel";

const releasesUrl =
  "https://api.github.com/repos/nevaeh5379/HaejeokRisuai/releases";
const releaseSchema = z.strictObject({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(z.strictObject({ name: z.string() })),
});
const releasePage = z.array(releaseSchema);
type Release = z.infer<typeof releaseSchema>;
type Manifest = "latest.json" | "android-update.json";

function hasManifest(release: Release, name: Manifest): boolean {
  return !release.draft && release.assets.some((asset) => asset.name === name);
}

async function request(path: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const response = await fetch(releasesUrl + path, {signal: controller.signal}).finally(() => clearTimeout(timer));

  if (!response.ok && !(path === "/latest" && response.status === 404)) {
    throw new Error(`GitHub release lookup failed (HTTP ${response.status})`);
  }
  return response;
}

export async function findUpdateTag(
  channel: UpdateChannel,
  manifest: Manifest,
): Promise<string | null> {
  if (channel === "stable") {
    const response = await request("/latest");
    if (response.status === 404) return null;
    const release = releaseSchema.parse(await response.json());
    if (
      release.prerelease ||
      !/^v\d{2}\.([1-9]|1[0-2])\.[1-9]\d*$/.test(release.tag_name)
    ) {
      return null;
    }
    return hasManifest(release, manifest) ? release.tag_name : null;
  }

  return findBuildTag(manifest);
}

function newestBuild(releases: Release[], manifest: Manifest): string | null {
  let newest = 0;
  for (const release of releases) {
    if (
      /^b[1-9]\d*$/.test(release.tag_name) &&
      hasManifest(release, manifest)
    ) {
      const number = Number(release.tag_name.slice(1));
      if (Number.isSafeInteger(number)) newest = Math.max(newest, number);
    }
  }
  return newest > 0 ? `b${newest}` : null;
}

async function findBuildTag(manifest: Manifest): Promise<string | null> {
  for (let page = 1; ; page++) {
    const response = await request(`?per_page=100&page=${page}`);
    const tag = newestBuild(releasePage.parse(await response.json()), manifest);
    if (tag || !response.headers.get("link")?.includes('rel="next"')) {
      return tag;
    }
  }
}
