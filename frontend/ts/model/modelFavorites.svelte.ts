import { safeParseJsonWithSchema } from "@risuai/protocol/boundaries/json.ts";
import { z } from "zod";

const FAVORITES_STORAGE_KEY = "risu_favorite_models";
const RECENT_STORAGE_KEY = "risu_recent_models";
const MAX_RECENT_MODELS = 10;

const stringListSchema = z.array(z.string());

/**
 * Validates a persisted JSON payload and returns its string entries, or an
 * empty list when the payload is missing, malformed, or not a string array.
 * 저장된 JSON 페이로드를 검증해 문자열 항목을 반환하며, 페이로드가
 * 없거나 잘못되었거나 문자열 배열이 아니면 빈 목록을 반환함.
 *
 * @param item - Raw JSON text from localStorage. localStorage의 원시 JSON 텍스트.
 * @returns Validated string list. 검증된 문자열 목록.
 */
function parseStringList(item: string): string[] {
  const parsed = safeParseJsonWithSchema(item, stringListSchema);
  return parsed?.success ? parsed.data : [];
}

function loadFromStorage(key: string): string[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const item = localStorage.getItem(key);
    if (!item) return [];
    return parseStringList(item);
  } catch {
    return [];
  }
}

function saveToStorage(key: string, data: string[]) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Ignore storage errors (e.g. quota exceeded or private mode)
  }
}

class ModelFavoritesStore {
  favorites = $state<string[]>(loadFromStorage(FAVORITES_STORAGE_KEY));
  recent = $state<string[]>(loadFromStorage(RECENT_STORAGE_KEY));

  isFavorite(modelId: string): boolean {
    if (!modelId) return false;
    return this.favorites.includes(modelId);
  }

  toggleFavorite(modelId: string) {
    if (!modelId) return;
    if (this.favorites.includes(modelId)) {
      this.favorites = this.favorites.filter((id) => id !== modelId);
    } else this.favorites = [...this.favorites, modelId];

    saveToStorage(FAVORITES_STORAGE_KEY, $state.snapshot(this.favorites));
  }

  addRecent(modelId: string) {
    if (!modelId) return;
    const filtered = this.recent.filter((id) => id !== modelId);
    this.recent = [modelId, ...filtered].slice(0, MAX_RECENT_MODELS);
    saveToStorage(RECENT_STORAGE_KEY, $state.snapshot(this.recent));
  }

  removeRecent(modelId: string) {
    this.recent = this.recent.filter((id) => id !== modelId);
    saveToStorage(RECENT_STORAGE_KEY, $state.snapshot(this.recent));
  }

  clearRecent() {
    this.recent = [];
    saveToStorage(RECENT_STORAGE_KEY, []);
  }
}

export const modelFavoritesStore = new ModelFavoritesStore();
