import { z } from "zod";
import { sleep } from "../util/util";
import { safeReadJsonResponseWithSchema } from "@risuai/protocol/boundaries/json.ts";

const hordeModelItemSchema = z.strictObject({
  performance: z.number().optional(),
  queued: z.number().optional(),
  jobs: z.number().optional(),
  eta: z.number().optional(),
  type: z.string().optional(),
  name: z.string().optional(),
  count: z.number().optional(),
});

const hordeModelListSchema = z.array(hordeModelItemSchema);

interface HordeModel {
  performance: number;
  queued: number;
  jobs: number;
  eta: number;
  type: string;
  name: string;
  count: number;
}

let modelList: HordeModel[] | "loading" | null = null;

//until horde is ready
// modelList = []

/**
 * Reads the current module-level model list snapshot so callers can observe
 * concurrent updates without stale control-flow narrowing.
 * 동시 업데이트를 관찰할 수 있도록 모듈 레벨 모델 목록의 현재 스냅샷을
 * 읽음(오래된 제어 흐름 좁히기 방지).
 */
function currentModelList(): HordeModel[] | "loading" | null {
  return modelList;
}

/**
 * Fetches the stable Horde text model list once and caches it for later
 * callers, which either await the in-flight load or reuse the cached list.
 * Stable Horde 텍스트 모델 목록을 한 번 가져와 캐싱하며, 이후 호출자는
 * 진행 중인 로드를 기다리거나 캐시된 목록을 재사용함.
 */
export async function getHordeModels(): Promise<HordeModel[]> {
  const state = currentModelList();
  if (state === "loading") {
    while (currentModelList() === "loading") {
      await sleep(10);
    }
    return getHordeModels();
  }
  if (state !== null) return state;

  modelList = "loading";
  try {
    const models = await fetch(
      "https://stablehorde.net/api/v2/status/models?type=text",
    );
    const validated = await safeReadJsonResponseWithSchema(
      models,
      hordeModelListSchema,
    );
    const parsed: HordeModel[] = validated?.success
      ? validated.data.map((item) => ({
          performance: item.performance ?? 0,
          queued: item.queued ?? 0,
          jobs: item.jobs ?? 0,
          eta: item.eta ?? 0,
          type: item.type ?? "",
          name: item.name ?? "",
          count: item.count ?? 0,
        }))
      : [];
    modelList = parsed;
    return parsed;
  } catch {
    modelList = null;
    return [];
  }
}