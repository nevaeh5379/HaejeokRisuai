import { z } from "zod";
import type { loreBook } from "@risuai/protocol/domain/database.ts";
import { convertExternalLorebook, type CCLorebook } from "src/ts/process/lorebook/lorebook.svelte";

const loreBookSchema = z.looseObject({
    key: z.string().default(""),
    secondkey: z.string().default(""),
    insertorder: z.number().default(0),
    comment: z.string().default(""),
    content: z.string().default(""),
    mode: z
        .enum(["multiple", "constant", "normal", "child", "folder"])
        .default("normal"),
    alwaysActive: z.boolean().default(false),
    selective: z.boolean().default(false),
    extentions: z
        .looseObject({ risu_case_sensitive: z.boolean() })
        .optional(),
    activationPercent: z.number().optional(),
    loreCache: z
        .looseObject({ key: z.string(), data: z.array(z.string()) })
        .optional(),
    useRegex: z.boolean().optional(),
    bookVersion: z.number().optional(),
    id: z.string().optional(),
    folder: z.string().optional(),
});

const risuLorebookFileSchema = z.looseObject({
    type: z.literal("risu"),
    data: z.array(loreBookSchema),
});

const ccContextConfigSchema = z.object({
    budgetPriority: z.number().optional(),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
});

const ccLorebookEntrySchema = z.object({
    key: z.array(z.string()).optional(),
    comment: z.string().optional(),
    content: z.string().optional(),
    order: z.number().optional(),
    constant: z.boolean().optional(),
    name: z.string().optional(),
    keywords: z.array(z.string()).optional(),
    priority: z.number().optional(),
    entry: z.string().optional(),
    secondary_keys: z.array(z.string()).optional(),
    selective: z.boolean().optional(),
    forceActivation: z.boolean().optional(),
    keys: z.array(z.string()).optional(),
    displayName: z.string().optional(),
    text: z.string().optional(),
    contextConfig: ccContextConfigSchema.optional(),
});

const externalLorebookFileSchema = z.looseObject({
    entries: z.record(z.string(), ccLorebookEntrySchema),
});

type RawCcLorebookEntry = z.infer<typeof ccLorebookEntrySchema>;

/**
 * Picks the first truthy string among candidate values.
 * 후보 값 중 첫 번째 truthy 문자열을 선택합니다.
 *
 * @param values - Candidate strings in priority order. 우선순위 순서의 후보 문자열입니다.
 * @returns First truthy value or an empty string. 첫 번째 truthy 값 또는 빈 문자열입니다.
 */
function firstNonEmpty(...values: Array<string | undefined>): string {
    for (const value of values) {
        if (value) return value;
    }
    return "";
}

/**
 * Picks the first defined number among candidate values.
 * 후보 값 중 첫 번째 defined 숫자를 선택합니다.
 *
 * @param values - Candidate numbers in priority order. 우선순위 순서의 후보 숫자입니다.
 * @param fallback - Value used when none is defined. 정의된 값이 없을 때 사용하는 값입니다.
 * @returns First defined number or the fallback. 첫 번째 defined 숫자 또는 대체값입니다.
 */
function firstDefined(values: Array<number | undefined>, fallback: number): number {
    for (const value of values) {
        if (value !== undefined) return value;
    }
    return fallback;
}

/**
 * Builds the key-list fields of a CCLorebook from a raw entry.
 * 원본 엔트리로부터 CCLorebook의 키 목록 필드를 작성합니다.
 *
 * @param raw - Validated raw entry. 검증된 원본 엔트리입니다.
 * @returns Key list fields. 키 목록 필드입니다.
 */
function buildListFields(raw: RawCcLorebookEntry) {
    return {
        key: raw.key ?? raw.keys ?? raw.keywords ?? [],
        keywords: raw.keywords ?? [],
        keys: raw.keys ?? [],
        secondary_keys: raw.secondary_keys ?? [],
    };
}

/**
 * Builds the text fields of a CCLorebook from a raw entry.
 * 원본 엔트리로부터 CCLorebook의 텍스트 필드를 작성합니다.
 *
 * @param raw - Validated raw entry. 검증된 원본 엔트리입니다.
 * @returns Text fields. 텍스트 필드입니다.
 */
function buildTextFields(raw: RawCcLorebookEntry) {
    return {
        comment: firstNonEmpty(raw.comment, raw.name, raw.displayName),
        content: firstNonEmpty(raw.content, raw.entry, raw.text),
        name: raw.name ?? "",
        displayName: raw.displayName ?? "",
        entry: raw.entry ?? "",
        text: raw.text ?? "",
    };
}

/**
 * Builds the numeric fields of a CCLorebook from a raw entry.
 * 원본 엔트리로부터 CCLorebook의 숫자 필드를 작성합니다.
 *
 * @param raw - Validated raw entry. 검증된 원본 엔트리입니다.
 * @returns Numeric fields. 숫자 필드입니다.
 */
function buildNumericFields(raw: RawCcLorebookEntry) {
    return {
        order: firstDefined([raw.order, raw.priority, raw.contextConfig?.budgetPriority], 0),
        priority: raw.priority ?? 0,
    };
}

/**
 * Builds the boolean flag fields of a CCLorebook from a raw entry.
 * 원본 엔트리로부터 CCLorebook의 불리언 플래그 필드를 작성합니다.
 *
 * @param raw - Validated raw entry. 검증된 원본 엔트리입니다.
 * @returns Boolean flag fields. 불리언 플래그 필드입니다.
 */
function buildFlagFields(raw: RawCcLorebookEntry) {
    return {
        constant: raw.constant ?? raw.forceActivation ?? false,
        forceActivation: raw.forceActivation ?? false,
        selective: raw.selective ?? false,
    };
}

/**
 * Builds the optional context config of a CCLorebook from a raw entry.
 * 원본 엔트리로부터 CCLorebook의 선택적 컨텍스트 설정을 작성합니다.
 *
 * @param raw - Validated raw entry. 검증된 원본 엔트리입니다.
 * @returns Context config or undefined. 컨텍스트 설정 또는 undefined입니다.
 */
function toContextConfig(raw: RawCcLorebookEntry): CCLorebook['contextConfig'] {
    if (!raw.contextConfig) return undefined;
    return {
        budgetPriority: raw.contextConfig.budgetPriority ?? 0,
        prefix: raw.contextConfig.prefix ?? "",
        suffix: raw.contextConfig.suffix ?? "",
    };
}

/**
 * Fills missing fields of a raw external entry with conversion-equivalent defaults.
 * 원본 외부 엔트리의 누락 필드를 변환 결과와 동일한 기본값으로 채웁니다.
 *
 * @param raw - Validated raw entry. 검증된 원본 엔트리입니다.
 * @returns A complete CCLorebook value. 완성된 CCLorebook 값입니다.
 */
function toCCLorebook(raw: RawCcLorebookEntry): CCLorebook {
    return {
        ...buildListFields(raw),
        ...buildTextFields(raw),
        ...buildNumericFields(raw),
        ...buildFlagFields(raw),
        contextConfig: toContextConfig(raw),
    };
}

/**
 * Parses one imported lorebook file into Risu lorebook entries.
 * 가져온 로어북 파일 하나를 Risu 로어북 항목으로 파싱합니다.
 *
 * @param text - Raw file text. 원본 파일 텍스트입니다.
 * @returns Parsed lorebook entries; empty when the file matches no known shape. 파싱된 로어북 항목이며, 알려진 형식이 없으면 비어 있습니다.
 * @throws Propagates JSON syntax errors. JSON 구문 오류를 전파합니다.
 */
export function parseImportedLorebooks(text: string): loreBook[] {
    const parsed: unknown = JSON.parse(text);
    const risu = risuLorebookFileSchema.safeParse(parsed);
    if (risu.success) return [...risu.data.data];
    const external = externalLorebookFileSchema.safeParse(parsed);
    if (!external.success) return [];
    const converted = convertExternalLorebook(
        Object.fromEntries(
            Object.entries(external.data.entries).map(([key, entry]) => [key, toCCLorebook(entry)]),
        ),
    );
    return converted;
}