import { z } from "zod";
import { appVer, appSubVer } from "../../appVersion";
import { objectProperty } from "../../../../../shared/protocol/objectProperty.ts";

const re = /\\/g;

/**
 * Gets the basename of a given path.
 *
 * @param {string} data - The path to get the basename from.
 * @returns {string} - The basename of the path.
 */
export function getBasename(data: string) {
  const splited = data.replace(re, "/").split("/");
  const lasts = splited[splited.length - 1];
  return lasts;
}

/**
 * Removes non-Latin characters from a string, replaces multiple spaces with a single space, and trims the string.
 *
 * @param {string} data - The input string to be processed.
 * @returns {string} The processed string with non-Latin characters removed, multiple spaces replaced by a single space, and trimmed.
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
 * 언어 표시 이름을 조회하며, 로케일이 주어진 코드를 표현할 수 없으면
 * undefined를 반환합니다.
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

const constructorSchema = z.custom<new (...args: never[]) => object>(
  (value) => typeof value === "function",
);

/**
 * Writes a value onto a runtime object by walking its prototype chain:
 * accessor setters are invoked, and plain writable data slots are reported
 * without type assertions or `Reflect.set`.
 * 프로토타입 체인을 순회하며 런타임 객체에 값을 씁니다: 접근자 세터는
 * 호출하며, 단순한 데이터 슬롯은 타입 단언이나 `Reflect.set` 없이
 * 보고합니다.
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
  const dummyTarget = () => {};

  const handler: ProxyHandler<() => void> = {
    get(_target, prop) {
      const realInstance = getterFn();

      if (typeof prop === "string" && args?.restrictChildren.includes(prop)) {
        throw new Error(`Access to property '${String(prop)}' is restricted`);
      }

      const value = objectProperty(realInstance, String(prop));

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

    construct(_target, argArray: readonly never[]) {
      const Ctor = constructorSchema.parse(getterFn());
      return new Ctor(...argArray);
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

  const proxy = new Proxy(dummyTarget, handler);
  const proxySchema = z.custom<T>(
    (value) => typeof value === "object" && value !== null,
  );
  return proxySchema.parse(proxy);
}
