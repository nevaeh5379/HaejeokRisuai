export type sidebarToggleGroup = {
  key?: string;
  value?: string;
  type: "group";
  children: sidebarToggle[];
};

export type sidebarToggleGroupEnd = {
  key?: string;
  value?: string;
  type: "groupEnd";
};

export type sidebarToggle =
  | sidebarToggleGroup
  | sidebarToggleGroupEnd
  | {
      key?: string;
      value?: string;
      type: "caption";
    }
  | {
      key?: string;
      value?: string;
      type: "divider";
    }
  | {
      key: string;
      value: string;
      type: "select";
      options: string[];
    }
  | {
      key: string;
      value: string;
      type: "text" | "textarea" | undefined;
      options?: string[];
    };

/**
 * Maps a raw type token to a supported input type.
 * 원시 타입 토큰을 지원되는 입력 타입으로 매핑합니다.
 */
function toInputType(
  type: string | undefined,
): "select" | "text" | "textarea" | undefined {
  if (type === "select" || type === "text" || type === "textarea") return type;
  return undefined;
}

/**
 * Builds one sidebar toggle entry from split "key=value" line parts.
 * 분할된 "key=value" 행 부분에서 사이드바 토글 항목 하나를 만듭니다.
 */
function toToggleEntry(
  parts: readonly (string | undefined)[],
): sidebarToggle | null {
  const [key, value, type, option] = parts;
  if (type === "group" || type === "groupEnd" || type === "divider") {
    return { key, value, type, children: [] };
  }
  if (type === "caption" && value) {
    return { key, value, type };
  }
  if (key && value) {
    return {
      key,
      value,
      type: toInputType(type),
      options: option?.split(",") ?? [],
    };
  }
  return null;
}

export function parseToggleSyntax(template: string) {
  try {
    if (!template) return [];

    const keyValue: sidebarToggle[] = [];

    for (const line of template.split("\n")) {
      const parts: readonly (string | undefined)[] = line.split("=");
      const entry = toToggleEntry(parts);
      if (entry) keyValue.push(entry);
    }

    return keyValue;
  } catch (error) {
    console.error(error);
    return [];
  }
}
