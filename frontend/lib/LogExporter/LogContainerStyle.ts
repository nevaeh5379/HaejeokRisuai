import { effectiveFontSize } from "src/ts/logexporter/messageRenderer";
import type { ColorPalette, LogExporterSettings } from "src/ts/logexporter/types";

/** Inputs required to build the exported container's inline style. */
/** 내보내기 컨테이너의 인라인 스타일을 구성하는 데 필요한 입력값입니다. */
export interface ContainerStyleInput {
  containerWidth?: number;
  settings: LogExporterSettings;
  fontSize?: number;
  palette: ColorPalette;
  isLogTheme: boolean;
  isForImageExport: boolean;
}

/**
 * Resolves the effective HTML scale factor.
 * 유효한 HTML 스케일 배율을 계산합니다.
 */
function resolveScale(settings: LogExporterSettings): number {
  return Number(settings.htmlScaleFactor) || 1;
}

/**
 * Resolves the layout width, compensating for full-mode transforms.
 * 전체 모드 변환을 보정한 레이아웃 너비를 계산합니다.
 */
function resolveWidthPx(baseWidth: number, scale: number, isFull: boolean): number {
  return isFull ? baseWidth / scale : baseWidth;
}

/**
 * Resolves the container margin for preview and image export layouts.
 * 미리보기 및 이미지 내보내기 레이아웃의 컨테이너 여백을 계산합니다.
 */
function resolveMargin(isForImageExport: boolean, isFull: boolean): string {
  if (isForImageExport) return "0";
  if (isFull) return "16px 0";
  return "16px auto";
}

/**
 * Builds the optional transform rule used by full HTML scale mode.
 * 전체 HTML 스케일 모드에서 사용하는 선택적 변환 규칙을 생성합니다.
 */
function resolveScaleRule(isFull: boolean, scale: number): string {
  if (!isFull) return "";
  return `transform:scale(${scale});transform-origin:top left;--log-scale:${scale}`;
}

/**
 * Resolves the container border radius for the selected theme.
 * 선택된 테마의 컨테이너 모서리 반경을 계산합니다.
 */
function resolveBorderRadius(isLogTheme: boolean): string {
  return isLogTheme ? "8px" : "12px";
}

/**
 * Resolves the container padding for the selected theme.
 * 선택된 테마의 컨테이너 안쪽 여백을 계산합니다.
 */
function resolvePadding(isLogTheme: boolean): string {
  return isLogTheme ? "0" : "24px 32px";
}

/**
 * Resolves the container border for the selected theme and palette.
 * 선택된 테마와 팔레트의 컨테이너 테두리를 계산합니다.
 */
function resolveBorder(isLogTheme: boolean, palette: ColorPalette): string {
  return isLogTheme ? "border:none" : `border:1px solid ${palette.border}`;
}

/**
 * Resolves the container shadow for the selected theme and palette.
 * 선택된 테마와 팔레트의 컨테이너 그림자를 계산합니다.
 */
function resolveShadow(isLogTheme: boolean, palette: ColorPalette): string {
  return isLogTheme ? "box-shadow:none" : `box-shadow:${palette.shadow || "none"}`;
}

/**
 * Builds the complete inline style string for the rendered log container.
 * 렌더링된 로그 컨테이너의 전체 인라인 스타일 문자열을 생성합니다.
 */
export function buildContainerStyle(input: ContainerStyleInput): string {
  const { containerWidth, settings, fontSize, palette, isLogTheme, isForImageExport } = input;
  const baseWidth = containerWidth ? Number(containerWidth) : 900;
  const scale = resolveScale(settings);
  const isFull = settings.htmlScaleMode === "full";
  const fontPx = effectiveFontSize(fontSize, settings.htmlScaleMode, settings.htmlScaleFactor);
  const widthPx = resolveWidthPx(baseWidth, scale, isFull);
  return [
    `margin:${resolveMargin(isForImageExport, isFull)}`,
    `width:${widthPx}px`,
    "max-width:none",
    "box-sizing:border-box",
    `font-size:${fontPx}px`,
    `background-color:${palette.background}`,
    `color:${palette.text}`,
    `border-radius:${resolveBorderRadius(isLogTheme)}`,
    isFull ? "overflow:visible" : "overflow:hidden",
    `padding:${resolvePadding(isLogTheme)}`,
    resolveBorder(isLogTheme, palette),
    resolveShadow(isLogTheme, palette),
    resolveScaleRule(isFull, scale),
  ]
    .filter(Boolean)
    .join(";");
}
