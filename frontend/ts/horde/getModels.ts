import { sleep } from "../util/util";
import {
  readJsonArray,
  readJsonProperty,
  readJsonNumber,
  readJsonString,
  type JsonValue,
} from "../model/unknownReader";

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
 * 읽습니다(오래된 제어 흐름 좁히기 방지).
 */
function currentModelList(): HordeModel[] | "loading" | null {
  return modelList;
}

/**
 * Converts one raw JSON entry of the Horde status response into a
 * `HordeModel`, falling back to neutral defaults for missing fields.
 * Horde 상태 응답의 원시 JSON 항목 하나를 `HordeModel`로 변환하며,
 * 누락된 필드에는 중립적인 기본값을 사용합니다.
 *
 * @param item - Raw JSON entry. 원시 JSON 항목입니다.
 * @returns Normalized model entry. 정규화된 모델 항목입니다.
 */
function toHordeModel(item: JsonValue): HordeModel {
  return {
    performance: readJsonNumber(readJsonProperty(item, "performance")) ?? 0,
    queued: readJsonNumber(readJsonProperty(item, "queued")) ?? 0,
    jobs: readJsonNumber(readJsonProperty(item, "jobs")) ?? 0,
    eta: readJsonNumber(readJsonProperty(item, "eta")) ?? 0,
    type: readJsonString(readJsonProperty(item, "type")) ?? "",
    name: readJsonString(readJsonProperty(item, "name")) ?? "",
    count: readJsonNumber(readJsonProperty(item, "count")) ?? 0,
  };
}

/**
 * Fetches the stable Horde text model list once and caches it for later
 * callers, which either await the in-flight load or reuse the cached list.
 * Stable Horde 텍스트 모델 목록을 한 번 가져와 캐싱하며, 이후 호출자는
 * 진행 중인 로드를 기다리거나 캐시된 목록을 재사용합니다.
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
    const res: unknown = await models.json();
    const parsed: HordeModel[] = [];
    for (const item of readJsonArray(res) ?? []) {
      parsed.push(toHordeModel(item));
    }
    modelList = parsed;
    return parsed;
  } catch {
    modelList = null;
    return [];
  }
}