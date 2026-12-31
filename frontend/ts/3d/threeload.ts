// Legacy file - not currently in use

type MmdLoaderCtor = new () => object;
type MmdAnimationHelperCtor = new () => object;

interface MmdLoaderModule {
  MMDLoader?: MmdLoaderCtor;
}

interface MmdAnimationModule {
  MMDAnimationHelper?: MmdAnimationHelperCtor;
}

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
async function loadOptionalModule(specifier: string): Promise<object | null> {
  const moduleValue: unknown = await import(/* @vite-ignore */ specifier);
  return moduleValue !== null && typeof moduleValue === "object"
    ? moduleValue
    : null;
}

const mmdLoaderModule: MmdLoaderModule | null = await loadOptionalModule(
  "three/examples/jsm/loaders/MMDLoader",
);
const mmdAnimationModule: MmdAnimationModule | null = await loadOptionalModule(
  "three/examples/jsm/animation/MMDAnimationHelper",
);

const MMDLoader: MmdLoaderCtor | undefined =
  typeof mmdLoaderModule?.MMDLoader === "function"
    ? mmdLoaderModule.MMDLoader
    : undefined;

const MMDAnimationHelper: MmdAnimationHelperCtor | undefined =
  typeof mmdAnimationModule?.MMDAnimationHelper === "function"
    ? mmdAnimationModule.MMDAnimationHelper
    : undefined;

export {
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
  AmbientLight,
  DirectionalLight,
  MMDLoader,
  MMDAnimationHelper,
};
