import { z } from "zod";

const repoIdPattern = /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9])?$/;
const ownerPattern = /^(?!-)(?!.*--)[a-zA-Z0-9-]+(?<!-)$/;
const versionPattern =
  /^(?:[0-9a-f]{4,40}|(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\da-z-]+(?:\.[\da-z-]+)*)?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?)$/i;

/**
 * Validates a GitHub `owner/repo` node-pack identifier.
 * GitHub `owner/repo` 형식의 노드 팩 식별자를 검증함.
 */
function isValidAuxId(value: string): boolean {
  const parts = value.split("/");
  if (parts.length !== 2) return false;
  const [owner, repo] = parts;
  return (
    owner.length > 0 &&
    owner.length <= 39 &&
    ownerPattern.test(owner) &&
    repo.length > 0 &&
    repo.length <= 100 &&
    repoIdPattern.test(repo)
  );
}

export const nodePackMetadata = z.object({
  cnr_id: z.string().max(100).regex(repoIdPattern).optional(),
  aux_id: z.string().refine(isValidAuxId).optional(),
  ver: z
    .string()
    .transform((value) => value.replace(/^v/, ""))
    .refine((value) => value === "unknown" || versionPattern.test(value))
    .optional(),
});
