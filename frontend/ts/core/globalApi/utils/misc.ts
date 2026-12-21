import { appVer, appSubVer } from "../../appVersion";

const re = /\\/g;

/**
 * Gets the basename of a given path.
 * 주어진 경로의 파일명(basename)을 반환함.
 *
 * @param data - Path to extract the basename from. 파일명을 추출할 경로.
 * @returns Basename of the path. 경로의 파일명.
 */
export function getBasename(data: string) {
  const splited = data.replace(re, "/").split("/");
  const lasts = splited[splited.length - 1];
  return lasts;
}

/**
 * Removes non-Latin characters from a string, replaces multiple spaces with a single space, and trims the string.
 * 비라틴 문자를 제거하고 연속 공백을 하나로 줄여 앞뒤 공백을 제거함.
 *
 * @param data - Input string to process. 처리할 입력 문자열.
 * @returns Normalized ASCII string. 정규화된 ASCII 문자열.
 */
export function trimNonLatin(data: string) {
  return data
    .split("")
    .filter((c) => c.charCodeAt(0) < 0x80)
    .join("")
    .replace(/ +/g, " ")
    .trim();
}

/**
 * Looks up a language display name, returning undefined when the locale
 * cannot represent the given code.
 * 언어 표시 이름을 조회하고, 로케일이 주어진 코드를 표현할 수 없으면
 * undefined를 반환함.
 */
function lookupLanguageDisplayName(
  displayNames: Intl.DisplayNames,
  code: string,
): string | undefined {
  return displayNames.of(code);
}

export function getLanguageCodes(languageCode: string = "en") {
  const displayNames = new Intl.DisplayNames(
    [languageCode === "cn" ? "zh" : languageCode],
    {
      type: "language",
      fallback: "none",
    },
  );
  const languageCodes: {
    code: string;
    name: string;
  }[] = [];

  for (let i = 0x41; i <= 0x5a; i++) {
    for (let j = 0x41; j <= 0x5a; j++) {
      const code = String.fromCharCode(i) + String.fromCharCode(j);
      const name = lookupLanguageDisplayName(displayNames, code);
      if (!name) continue;
      languageCodes.push({
        code: code.toLocaleLowerCase(),
        name,
      });
    }
  }

  languageCodes.sort((a, b) => a.name.localeCompare(b.name));

  return languageCodes;
}

export function getVersionString(): string {
  let versionString = appVer;
  if (appSubVer) versionString += "-" + appSubVer;

  if (window.location.hostname === "nightly.risuai.xyz") {
    versionString += " (Nightly)";
  }

  if (window.location.hostname === "stable.risuai.xyz") {
    versionString += " (Stable)";
  }

  return versionString;
}

const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Reads a value from a runtime object by walking its prototype chain while
 * blocking `Object.prototype` keys.
 * `Object.prototype` 키를 차단하며 프로토타입 체인을 순회해 런타임 객체에서
 * 값을 읽음.
 */
function getInstanceProperty(target: object, key: string): unknown {
  if (BLOCKED_KEYS.has(key)) return undefined;
  let current: object | null = target;
  while (current !== null && current !== Object.prototype) {
    const desc = Object.getOwnPropertyDescriptor(current, key);
    if (desc) {
      const value: unknown = desc.get ? desc.get.call(target) : desc.value;
      return value;
    }
    current = Reflect.getPrototypeOf(current);
  }
  return undefined;
}

/**
 * Writes a value onto a runtime object by walking its prototype chain:
 * accessor setters are invoked, and plain writable data slots are reported.
 * 프로토타입 체인을 순회하며 런타임 객체에 값을 씀. 접근자 세터는 호출하고
 * 일반 쓰기 가능 데이터 슬롯은 쓰기 가능 여부를 반환함.
 */
function setInstanceProperty(
  target: object,
  key: string | symbol,
  value: unknown,
): boolean {
  let current: object | null = target;
  while (current !== null && current !== Object.prototype) {
    const desc = Object.getOwnPropertyDescriptor(current, key);
    if (desc) {
      if (desc.set) {
        desc.set.call(target, value);
        return true;
      }
      if (desc.get) return false;
      return desc.writable === true;
    }
    current = Reflect.getPrototypeOf(current);
  }
  return false;
}

export function toGetter<T extends object>(
  getterFn: () => T,
  args?: {
    //blocks this.children from being accessed
    restrictChildren: string[];
  },
): T {
  const target = getterFn();

  const handler: ProxyHandler<T> = {
    get(_target, prop) {
      const realInstance = getterFn();

      if (typeof prop === "string" && args?.restrictChildren.includes(prop)) {
        throw new Error(`Access to property '${String(prop)}' is restricted`);
      }

      const value = getInstanceProperty(realInstance, String(prop));

      if (typeof value === "function") {
        const bound: unknown = value.bind(realInstance);
        return bound;
      }

      return value;
    },

    set(_target, prop, value) {
      if (typeof prop === "string" && args?.restrictChildren.includes(prop)) {
        throw new Error(`Access to property '${String(prop)}' is restricted`);
      }

      const realInstance = getterFn();
      const newValue: unknown = value;
      return setInstanceProperty(realInstance, prop, newValue);
    },

    has(_target, prop) {
      const realInstance = getterFn();
      return Reflect.has(realInstance, prop);
    },

    ownKeys() {
      const realInstance = getterFn();
      return Reflect.ownKeys(realInstance);
    },

    deleteProperty(_target, prop) {
      const realInstance = getterFn();
      return Reflect.deleteProperty(realInstance, prop);
    },

    getPrototypeOf() {
      const realInstance = getterFn();
      return Reflect.getPrototypeOf(realInstance);
    },
  };

  return new Proxy(target, handler);
}
