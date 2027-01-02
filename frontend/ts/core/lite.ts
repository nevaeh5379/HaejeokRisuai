import { writable } from "svelte/store";

if (import.meta.env.DEV) {
  console.log(`Lite Mode: ${import.meta.env.HAEJEOK_VITE_LITE}`);
}

export const isLite = writable(import.meta.env.HAEJEOK_VITE_LITE === "TRUE");
