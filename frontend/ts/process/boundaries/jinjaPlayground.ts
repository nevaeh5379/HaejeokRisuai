import { Template } from "@huggingface/jinja";

/**
 * Renders a user-authored Jinja playground template against an arbitrary JSON object context.
 * 사용자 작성 Jinja 플레이그라운드 템플릿을 임의 JSON 객체 컨텍스트로 렌더링함.
 *
 * @param templateText - Raw Jinja template source. 원시 Jinja 템플릿 소스.
 * @param jsonText - Raw JSON object text supplying template variables. 템플릿 변수를 제공하는 원시 JSON 객체 텍스트.
 * @returns Rendered output text. 렌더링된 출력 텍스트.
 */
export function renderJinjaPlayground(
  templateText: string,
  jsonText: string,
): string {
  const parsed: unknown = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError("Jinja playground data must be a JSON object");
  }
  return new Template(templateText).render(
    Object.fromEntries(Object.entries(parsed)),
  );
}
