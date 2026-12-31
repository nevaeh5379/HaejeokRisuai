// Legacy file - not currently in use

import { z } from "zod";

const mmdLoaderModuleSchema = z.strictObject({
  MMDLoader: z.function(),
});

const mmdAnimationModuleSchema = z.strictObject({
  MMDAnimationHelper: z.function(),
});

type MmdLoaderExport = z.infer<typeof mmdLoaderModuleSchema>["MMDLoader"];
type MmdAnimationHelperExport = z.infer<
  typeof mmdAnimationModuleSchema
>["MMDAnimationHelper"];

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

const parsedMmdLoader = mmdLoaderModuleSchema.safeParse(mmdLoaderModule);
const MMDLoader: MmdLoaderExport | undefined = parsedMmdLoader.success
  ? parsedMmdLoader.data.MMDLoader
  : undefined;

const parsedMmdAnimation =
  mmdAnimationModuleSchema.safeParse(mmdAnimationModule);
const MMDAnimationHelper: MmdAnimationHelperExport | undefined =
  parsedMmdAnimation.success
    ? parsedMmdAnimation.data.MMDAnimationHelper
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
