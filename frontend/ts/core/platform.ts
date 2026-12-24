import { Capacitor } from "@capacitor/core";
import { isTauri as detectTauri } from "@tauri-apps/api/core";
import * as tauriOs from "@tauri-apps/plugin-os";
import { z } from "zod";

const ChromeWebViewHostSchema = z.object({
  chrome: z.object({
    webview: z.unknown(),
  }),
});

const NodeServerGlobalSchema = z.object({
  __NODE__: z.unknown(),
});

const TauriInternalsSchema = z.object({
  __TAURI_INTERNALS__: z.object({
    invoke: z.unknown(),
  }),
});

type UserAgentDataLike = {
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<{
    platformVersion?: string;
  }>;
};

type BrowserNavigator = Pick<
  Navigator,
  "userAgent" | "platform" | "maxTouchPoints"
> &
  UserAgentDataLike & {
    userAgentData?: UserAgentDataLike;
    standalone?: boolean;
  };

export type RisuEnvironmentLabel = "local" | "node" | "web" | "web(dev)";

const emptyBrowserNavigator: BrowserNavigator = {
  userAgent: "",
  platform: "",
  maxTouchPoints: 0,
};

const browserNavigator: BrowserNavigator =
  typeof navigator !== "undefined" ? navigator : emptyBrowserNavigator;

/**
 * Reads the nested `chrome.webview` flag from the global window object and
 * returns whether the Windows WebView host marker exists.
 * 전역 window 객체에서 중첩된 `chrome.webview` 플래그를 읽어 Windows
 * WebView 호스트 마커의 존재 여부를 반환함.
 */
function isWindowsWebViewHost(): boolean {
  if (typeof window === "undefined") return false;
  const parsed = ChromeWebViewHostSchema.safeParse(window);
  return parsed.success && Boolean(parsed.data.chrome.webview);
}

export const isTauri: boolean = detectTauri() || isWindowsWebViewHost();

function getTauriOsTypeSafe(): string | null {
  if (!isTauri) return null;
  try {
    return tauriOs.type();
  } catch {
    const osName = getBrowserOSName();
    if (osName === "Windows") return "windows";
    if (osName === "macOS") return "macos";
    if (osName === "Linux") return "linux";
    return null;
  }
}

const tauriOsType = getTauriOsTypeSafe();
export const isTauriMacOS: boolean = tauriOsType === "macos";
export const isTauriWindows: boolean = tauriOsType === "windows";
export const isTauriLinux: boolean = tauriOsType === "linux";
export const isCapacitor: boolean = !isTauri && Capacitor.isNativePlatform();
export const isCapacitorAndroid: boolean =
  isCapacitor && Capacitor.getPlatform() === "android";
const nodeGlobalParsed = NodeServerGlobalSchema.safeParse(globalThis);
export const isNodeServer: boolean =
  nodeGlobalParsed.success && Boolean(nodeGlobalParsed.data.__NODE__);
export const isWeb: boolean =
  typeof location !== "undefined" &&
  !isTauri &&
  !isCapacitor &&
  !isNodeServer &&
  location.hostname === "risuai.xyz";
export const isMobile: boolean =
  typeof browserNavigator.userAgent === "string" &&
  /Android|iPhone|iPad|iPod|webOS/i.test(browserNavigator.userAgent);

export const isFirefox: boolean =
  typeof browserNavigator.userAgent === "string" &&
  browserNavigator.userAgent.includes("Firefox");

/**
 * Reads the Tauri `invoke` function from the private `__TAURI_INTERNALS__`
 * bridge attached to the window object.
 * window 객체에 부착된 `__TAURI_INTERNALS__` 브리지에서 Tauri `invoke`
 * 함수를 읽음.
 */
function getTauriInvoke(): unknown {
  if (typeof window === "undefined") return undefined;
  const parsed = TauriInternalsSchema.safeParse(window);
  return parsed.success ? parsed.data.__TAURI_INTERNALS__.invoke : undefined;
}

export function isTauriRuntimeReady(): boolean {
  if (!isTauri) return true;
  if (typeof window === "undefined") return false;
  return typeof getTauriInvoke() === "function";
}

export async function waitForTauriRuntimeReady(
  timeoutMs = 2_000,
): Promise<boolean> {
  if (isTauriRuntimeReady()) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (isTauriRuntimeReady()) return true;
  }
  return false;
}

function normalizeOSVersion(version?: string | null): string | null {
  if (!version) return null;

  const normalized = version.trim().replace(/_/g, ".");
  return normalized && normalized !== "0.0.0" ? normalized : null;
}

function formatOSName(osName: string): string {
  switch (osName.toLowerCase()) {
    case "macos":
      return "macOS";
    case "ios":
      return "iOS";
    case "windows":
      return "Windows";
    case "android":
      return "Android";
    case "linux":
      return "Linux";
    case "chromeos":
      return "ChromeOS";
    default:
      return osName;
  }
}

function joinOSLabel(osName: string, version: string | null): string {
  return version ? `${osName} ${version}` : osName;
}

export function isIOS(): boolean {
  const ua = browserNavigator.userAgent || "";
  const isAppleMobile = /iPad|iPhone|iPod/.test(ua);

  // iPadOS 13+
  const isIpadOS =
    browserNavigator.platform === "MacIntel" &&
    browserNavigator.maxTouchPoints > 1;

  return isAppleMobile || isIpadOS;
}

/**
 * Returns true on mobile phones, tablets (including iPadOS), Capacitor, or coarse-pointer touch devices.
 * 모바일, 태블릿(iPadOS 포함), Capacitor 또는 터치 포인터 환경 여부를 반환함.
 */
export function isMobileOrTablet(): boolean {
  if (isMobile || isIOS() || isCapacitor) {
    return true;
  }
  if (typeof window !== "undefined") {
    return Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
  }
  return false;
}

/**
 * Detects the OS name from user agent and platform strings using ordered
 * pattern matching, returning null when no known OS matches.
 * 사용자 에이전트와 플랫폼 문자열에서 순차적 패턴 매칭으로 OS 이름을 감지하고,
 * 알려진 OS와 일치하지 않으면 null을 반환함.
 */
function matchUserAgentOSName(ua: string, platform: string): string | null {
  if (/Windows/i.test(ua)) return "Windows";
  if (/Android/i.test(ua)) return "Android";
  if (isIOS()) return "iOS";
  if (/CrOS/i.test(ua)) return "ChromeOS";
  if (/Mac/i.test(platform) || /Mac OS X/i.test(ua)) return "macOS";
  if (/Linux/i.test(platform) || /Linux/i.test(ua)) return "Linux";
  return null;
}

function getBrowserOSName(): string {
  const uaPlatform = browserNavigator.userAgentData?.platform;
  if (uaPlatform) return formatOSName(uaPlatform);

  const ua = browserNavigator.userAgent || "";
  const platform = browserNavigator.platform || "";

  return matchUserAgentOSName(ua, platform) ?? (platform || "Unknown");
}

/**
 * Reads the Windows NT version from the user agent string, formatting it with
 * the `NT ` prefix when present.
 * 사용자 에이전트 문자열에서 Windows NT 버전을 읽고, 존재하면 `NT ` 접두사를
 * 붙여 형식화함.
 */
function getWindowsOSVersion(ua: string): string | null {
  const windowsVersion = normalizeOSVersion(
    ua.match(/Windows NT ([\d.]+)/i)?.[1],
  );
  return windowsVersion ? `NT ${windowsVersion}` : null;
}

function getUserAgentOSVersion(osName: string): string | null {
  const ua = browserNavigator.userAgent || "";

  switch (osName) {
    case "Android":
      return normalizeOSVersion(ua.match(/Android ([\d.]+)/i)?.[1]);
    case "iOS":
      return normalizeOSVersion(
        ua.match(/(?:CPU (?:iPhone )?OS|iPhone OS|CPU OS) ([\d_]+)/i)?.[1],
      );
    case "ChromeOS":
      return normalizeOSVersion(ua.match(/CrOS [^ ]+ ([\d.]+)/i)?.[1]);
    case "Windows":
      return getWindowsOSVersion(ua);
    default:
      return null;
  }
}

async function getBrowserHighEntropyOSVersion(): Promise<string | null> {
  try {
    const values = await browserNavigator.userAgentData?.getHighEntropyValues?.(
      ["platformVersion"],
    );
    return normalizeOSVersion(values?.platformVersion);
  } catch (error) {
    console.warn("Failed to read browser platformVersion:", error);
    return null;
  }
}

export function getRisuEnvironmentLabel(): RisuEnvironmentLabel {
  if (isTauri || isCapacitor) return "local";

  if (import.meta.env.DEV) return "web(dev)";

  if (isNodeServer) return "node";

  return "web";
}

export function getFallbackOSLabel(): string {
  const osName = getBrowserOSName();
  return joinOSLabel(osName, getUserAgentOSVersion(osName));
}

export async function getDetailedOSLabel(): Promise<string> {
  if (isTauri) {
    try {
      return joinOSLabel(
        formatOSName(tauriOs.type()),
        normalizeOSVersion(tauriOs.version()),
      );
    } catch (error) {
      console.warn("Failed to read native OS details:", error);
    }
  }

  const osName = getBrowserOSName();
  const browserVersion = await getBrowserHighEntropyOSVersion();

  return joinOSLabel(osName, browserVersion ?? getUserAgentOSVersion(osName));
}

export const isInStandaloneMode: boolean =
  typeof window !== "undefined"
    ? window.matchMedia("(display-mode: standalone)").matches ||
      !!browserNavigator.standalone ||
      (typeof document !== "undefined" &&
        Boolean(document.referrer.includes("android-app://")))
    : false;
