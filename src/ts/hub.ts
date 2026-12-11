import { isNodeServer } from "./platform";

const EXTERNAL_HUB_URL = "https://sv.risuai.xyz";
const NIGHTLY_HUB_URL = "https://nightly.sv.risuai.xyz";

export const hubURL = isNodeServer
  ? "/hub-proxy"
  : (typeof window !== "undefined" &&
        window.location?.hostname === "nightly.risuai.xyz") ||
      (typeof localStorage !== "undefined" &&
        localStorage?.getItem("hub") === "nightly")
    ? NIGHTLY_HUB_URL
    : EXTERNAL_HUB_URL;

export function isTrustedHubOrigin(origin: string) {
  if (
    origin === EXTERNAL_HUB_URL ||
    origin === NIGHTLY_HUB_URL ||
    (typeof window !== "undefined" && origin === window.location.origin)
  ) {
    return true;
  }
  return (
    import.meta.env.DEV &&
    (origin === "http://127.0.0.1" || origin.startsWith("http://127.0.0.1:"))
  );
}
