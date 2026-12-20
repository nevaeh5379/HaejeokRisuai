/// <reference types="svelte" />
/// <reference types="vite/client" />
/// <reference types="node" />

interface Window {
  Buffer: typeof import("node:buffer").Buffer;
  userScriptFetch?: (url: string, arg: RequestInit) => Promise<Response>;
}

declare module "msgpackr/index-no-eval" {
  export * from "msgpackr";
}

declare module "@browsermt/bergamot-translator" {
  type BergamotJsonValue = import("@risuai/protocol/json.ts").JsonValue;
  export interface BergamotRegistryFile {
    modelType: string;
    name: string;
    [key: string]: BergamotJsonValue;
  }
  export interface BergamotRegistryEntry {
    from: string;
    to: string;
    files: Record<string, BergamotRegistryFile>;
  }
  export interface BergamotTranslateRequest {
    from: string;
    to: string;
    text: string;
    html?: boolean;
  }
  export interface BergamotTranslateResult {
    target: {
      text: string;
    };
  }
  export class TranslatorBacking {
    downloadTimeout?: number;
    constructor(options?: object);
    loadModelRegistery(): Promise<BergamotRegistryEntry[]>;
    fetch(
      url: string,
      checksum: string,
      extra?: unknown,
    ): Promise<ArrayBuffer>;
  }
  export class LatencyOptimisedTranslator {
    constructor(
      options?: object,
      backing?: TranslatorBacking,
    );
    translate(
      request: BergamotTranslateRequest,
    ): Promise<BergamotTranslateResult>;
  }
}

declare let safeStructuredClone: <T>(data: T) => T;
declare let userScriptFetch: (
  url: string,
  arg: RequestInit,
) => Promise<Response>;
