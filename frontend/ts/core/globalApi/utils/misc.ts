import { appVer, appSubVer } from "../../appVersion";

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
    .replace(/[^\x00-\x7F]/g, "")
    .replace(/ +/g, " ")
    .trim();
}

export function getLanguageCodes(languageCode: string = "en") {
  let languageCodes: {
    code: string;
    name: string;
  }[] = [];

  for (let i = 0x41; i <= 0x5a; i++) {
    for (let j = 0x41; j <= 0x5a; j++) {
      languageCodes.push({
        code: String.fromCharCode(i) + String.fromCharCode(j),
        name: "",
      });
    }
  }

  languageCodes = languageCodes
    .map((v) => {
      return {
        code: v.code.toLocaleLowerCase(),
        name: new Intl.DisplayNames(
          [
            languageCode === "cn"
              ? "zh"
              : languageCode,
          ],
          {
            type: "language",
            fallback: "none",
          },
        ).of(v.code),
      };
    })
    .filter((a): a is { code: string; name: string } => Boolean(a.name))
    .sort((a, b) => a.name.localeCompare(b.name));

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

export function toGetter<T extends object>(
  getterFn: () => T,
  args?: {
    //blocks this.children from being accessed
    restrictChildren: string[];
  },
): T {
  const dummyTarget = () => {};

  return new Proxy(dummyTarget, {
    get(target, prop, receiver) {
      const realInstance = getterFn();

      if (
        args?.restrictChildren &&
        args.restrictChildren.includes(prop as string)
      ) {
        throw new Error(`Access to property '${String(prop)}' is restricted`);
      }

      if (realInstance === null || realInstance === undefined) {
        return (realInstance as any)[prop];
      }

      const value = Reflect.get(realInstance as object, prop);

      if (typeof value === "function") return value.bind(realInstance);

      return value;
    },

    set(target, prop, value, receiver) {
      if (
        args?.restrictChildren &&
        args.restrictChildren.includes(prop as string)
      ) {
        throw new Error(`Access to property '${String(prop)}' is restricted`);
      }

      const realInstance = getterFn();
      return Reflect.set(realInstance as object, prop, value, receiver);
    },

    has(target, prop) {
      const realInstance = getterFn();
      return Reflect.has(realInstance as object, prop);
    },

    ownKeys(target) {
      const realInstance = getterFn();
      return Reflect.ownKeys(realInstance as object);
    },

    construct(target, argArray, newTarget) {
      const realInstance = getterFn() as any;
      return new realInstance(...argArray);
    },

    deleteProperty(target, prop) {
      const realInstance = getterFn();
      return Reflect.deleteProperty(realInstance as object, prop);
    },

    getPrototypeOf() {
      const realInstance = getterFn();
      return Reflect.getPrototypeOf(realInstance as object);
    },
  }) as unknown as T;
}
