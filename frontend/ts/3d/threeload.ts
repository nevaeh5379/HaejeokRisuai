// Legacy file - not currently in use

import { objectProperty } from "@risuai/protocol/objectProperty.ts";

const {
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
  AmbientLight,
  DirectionalLight,
} = await import("three");

/**
 * Loads an optional module by runtime specifier without bundler resolution.
 * 번들러 해석 없이 런타임 지정자로 선택적 모듈을 불러옵니다.
 *
 * @param specifier - Module specifier. 모듈 지정자.
 * @returns The loaded module namespace. 불러온 모듈 네임스페이스.
 */
async function loadOptionalModule(specifier: string): Promise<unknown> {
  const moduleValue: unknown = await import(/* @vite-ignore */ specifier);
  return moduleValue;
}

const mmdLoaderModule: unknown = await loadOptionalModule(
  "three/examples/jsm/loaders/MMDLoader",
);
const mmdAnimationModule: unknown = await loadOptionalModule(
  "three/examples/jsm/animation/MMDAnimationHelper",
);

/**
 * Reads a named member from a module namespace object.
 * 모듈 네임스페이스 객체에서 이름이 지정된 멤버를 읽음.
 */
function moduleMember(value: unknown, name: string): unknown {
  if (typeof value === "object" && value !== null) {
    return objectProperty(value, name);
  }
  return undefined;
}

const MMDLoader = moduleMember(mmdLoaderModule, "MMDLoader");
const MMDAnimationHelper = moduleMember(mmdAnimationModule, "MMDAnimationHelper");

export {
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
  AmbientLight,
  DirectionalLight,
  MMDLoader,
  MMDAnimationHelper,
};
