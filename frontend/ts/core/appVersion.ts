import { z } from "zod";

const buildTag: unknown = import.meta.env.HAEJEOK_VITE_BUILD_TAG;
const stableTag = z
  .union([
    z.literal(""),
    z.string().regex(/^v\d{2}\.([1-9]|1[0-2])\.[1-9]\d*$/),
  ])
  .optional()
  .parse(import.meta.env.HAEJEOK_VITE_STABLE_TAG);

export const appVer =
  stableTag ||
  (typeof buildTag === "string" && buildTag !== "" ? buildTag : "bunknown");
export const appSubVer: string = "";
