import { execFileSync } from "node:child_process";

const stableTag = /^v\d{2}\.([1-9]|1[0-2])\.[1-9]\d*$/;

export function nextStableTag(
  date: Date,
  tags: string[],
  current: string[],
): string {
  const existing = current.find((tag) => stableTag.test(tag));
  if (existing) return existing;

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Seoul",
    year: "2-digit",
    month: "numeric",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const prefix = `v${year}.${month}.`;
  let last = 0;
  for (const tag of tags) {
    if (tag.startsWith(prefix) && stableTag.test(tag)) {
      last = Math.max(last, Number(tag.slice(prefix.length)));
    }
  }
  return prefix + (last + 1);
}

if (import.meta.main) {
  const list = (...args: string[]) =>
    execFileSync("/usr/bin/git", ["tag", "--list", "v*", ...args], {
      encoding: "utf8",
    }).split("\n");
  console.log(nextStableTag(new Date(), list(), list("--points-at", "HEAD")));
}
