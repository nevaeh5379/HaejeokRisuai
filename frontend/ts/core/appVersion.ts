// HaejeokRisuAI uses the Git commit count as its public build number (bNNNN).
const buildTag: unknown = import.meta.env.VITE_HAEJEOK_BUILD_TAG;
export const appVer =
  typeof buildTag === "string" && buildTag !== "" ? buildTag : "bunknown";
export const appSubVer: string = "";
