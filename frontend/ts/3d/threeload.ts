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
import { loadOptionalModule } from "../boundaries/runtime";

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
