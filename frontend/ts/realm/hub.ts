import { isNodeServer } from "../core/platform";

const EXTERNAL_HUB_URL = "https://sv.risuai.xyz";
const NIGHTLY_HUB_URL = "https://nightly.sv.risuai.xyz";

/**
 * Resolves the hub base URL: the Node server proxies it, nightly hosts and
 * the nightly storage flag select the nightly hub, otherwise the public hub.
 * 허브 기본 URL을 결정합니다: Node 서버는 프록시하고, nightly 호스트와 nightly 저장소
 * 플래그가 있으면 nightly 허브를 선택하며, 그 외에는 공개 허브를 사용합니다.
 */
function resolveHubURL(): string {
  if (isNodeServer) return "/hub-proxy";
  const nightlyHost =
    typeof window !== "undefined" &&
    window.location.hostname === "nightly.risuai.xyz";
  const nightlyStored =
    typeof localStorage !== "undefined" &&
    localStorage.getItem("hub") === "nightly";
  if (nightlyHost || nightlyStored) return NIGHTLY_HUB_URL;
  return EXTERNAL_HUB_URL;
}

export const hubURL = resolveHubURL();
