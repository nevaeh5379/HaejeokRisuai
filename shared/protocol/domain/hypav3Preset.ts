import type { z } from "zod";
import type {
  hypaV3RuntimePresetSchema,
  hypaV3RuntimeSettingsSchema,
} from "./hypaMemory.ts";

/** Runtime Hypa V3 preset type without legacy `summarizationModel`. 레거시 `summarizationModel`을 제외한 런타임 Hypa V3 프리셋 타입. */
export type HypaV3Preset = z.infer<typeof hypaV3RuntimePresetSchema>;

/** Runtime Hypa V3 settings type without legacy `summarizationModel`. 레거시 `summarizationModel`을 제외한 런타임 Hypa V3 설정 타입. */
export type HypaV3Settings = z.infer<typeof hypaV3RuntimeSettingsSchema>;
