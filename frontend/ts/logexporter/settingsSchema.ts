import { z } from "zod";

/**
 * Valid Log Exporter theme keys.
 * 유효한 Log Exporter 테마 키 스키마.
 */
export const themeKeySchema = z.enum([
  "basic",
  "custom",
  "modern",
  "smart",
  "simple",
  "log",
  "raw",
]);

/**
 * Theme key inferred from {@link themeKeySchema}.
 * {@link themeKeySchema}에서 추론한 테마 키 타입.
 */
export type ThemeKey = z.infer<typeof themeKeySchema>;

/**
 * Valid Log Exporter color palette keys.
 * 유효한 Log Exporter 색상 팔레트 키 스키마.
 */
export const colorKeySchema = z.enum([
  "dark",
  "classic",
  "light",
  "sepia",
  "ocean",
  "forest",
  "sunset",
  "cyberpunk",
  "monochrome",
  "highcontrast",
  "darkcontrast",
]);

/**
 * Color palette key inferred from {@link colorKeySchema}.
 * {@link colorKeySchema}에서 추론한 색상 팔레트 키 타입.
 */
export type ColorKey = z.infer<typeof colorKeySchema>;

/**
 * Valid Log Exporter export format values.
 * 유효한 Log Exporter 내보내기 형식 스키마.
 */
export const exportFormatSchema = z.enum(["basic", "html", "markdown", "text"]);
/** Export format type. 내보내기 형식 타입. */
export type ExportFormat = z.infer<typeof exportFormatSchema>;

/**
 * Valid Log Exporter header layout values.
 * 유효한 Log Exporter 헤더 레이아웃 스키마.
 */
export const headerLayoutSchema = z.enum([
  "default",
  "compact",
  "banner",
  "smart",
  "cover",
]);
/** Header layout type. 헤더 레이아웃 타입. */
export type HeaderLayout = z.infer<typeof headerLayoutSchema>;

/**
 * Valid Log Exporter avatar position values.
 * 유효한 Log Exporter 아바타 위치 스키마.
 */
export const avatarPositionSchema = z.enum([
  "left",
  "right",
  "opposite",
  "top-left",
  "top-right",
  "opposite-top",
]);
/** Avatar position type. 아바타 위치 타입. */
export type AvatarPosition = z.infer<typeof avatarPositionSchema>;

/**
 * Valid Log Exporter avatar shape values.
 * 유효한 Log Exporter 아바타 모양 스키마.
 */
export const avatarShapeSchema = z.enum([
  "theme",
  "circle",
  "square",
  "rounded",
  "squircle",
]);
/** Avatar shape type. 아바타 모양 타입. */
export type AvatarShape = z.infer<typeof avatarShapeSchema>;

/**
 * Valid Log Exporter HTML scale mode values.
 * 유효한 Log Exporter HTML 스케일 모드 스키마.
 */
export const htmlScaleModeSchema = z.enum(["font", "full"]);
/** HTML scale mode type. HTML 스케일 모드 타입. */
export type HtmlScaleMode = z.infer<typeof htmlScaleModeSchema>;

/**
 * Valid Log Exporter image output format values.
 * 유효한 Log Exporter 이미지 출력 형식 스키마.
 */
export const imageFormatSchema = z.enum(["png", "jpeg", "webp"]);
/** Image format type. 이미지 형식 타입. */
export type ImageFormat = z.infer<typeof imageFormatSchema>;

/**
 * Valid Log Exporter image splitting mode values.
 * 유효한 Log Exporter 이미지 분할 모드 스키마.
 */
export const splitImageModeSchema = z.enum(["none", "chunk", "message"]);
/** Image splitting mode type. 이미지 분할 모드 타입. */
export type SplitImageMode = z.infer<typeof splitImageModeSchema>;

/**
 * Valid Log Exporter image alignment values.
 * 유효한 Log Exporter 이미지 정렬 스키마.
 */
export const imageAlignSchema = z.enum(["left", "center", "right"]);
/** Image alignment type. 이미지 정렬 타입. */
export type ImageAlign = z.infer<typeof imageAlignSchema>;

/**
 * Valid Log Exporter image presentation style values.
 * 유효한 Log Exporter 이미지 표시 스타일 스키마.
 */
export const imageStyleSchema = z.enum(["none", "gallery", "modern", "tape"]);
/** Image presentation style type. 이미지 표시 스타일 타입. */
export type ImageStyle = z.infer<typeof imageStyleSchema>;

/**
 * Text/regex replacement rule applied during log export rendering.
 * 로그 내보내기 렌더링 중 적용되는 텍스트/정규식 치환 규칙 스키마.
 */
export const replacementRuleSchema = z.strictObject({
  id: z.string(),
  pattern: z.string(),
  replacement: z.string(),
  flags: z.string().optional(),
  isRegex: z.boolean().optional(),
  isEnabled: z.boolean().optional(),
});
/** Text/regex replacement rule type. 텍스트/정규식 치환 규칙 타입. */
export type ReplacementRule = z.infer<typeof replacementRuleSchema>;

/**
 * Non-strict Log Exporter settings patch schema used when importing external
 * JSON backup files that may carry extra keys from other versions.
 * 다른 버전의 추가 키를 포함할 수 있는 외부 JSON 백업 파일 가져오기용 비엄격 설정 패치 스키마.
 */
export const logExporterSettingsPatchSchema = z.object({
  format: exportFormatSchema.optional(),
  theme: themeKeySchema.optional(),
  color: colorKeySchema.optional(),
  customCss: z.string().optional(),
  showHeader: z.boolean().optional(),
  showHeaderIcon: z.boolean().optional(),
  headerTags: z.string().optional(),
  headerLayout: headerLayoutSchema.optional(),
  headerBannerUrl: z.string().optional(),
  headerBannerBlur: z.boolean().optional(),
  headerBannerAlign: z.number().optional(),
  showFooter: z.boolean().optional(),
  footerLeft: z.string().optional(),
  footerCenter: z.string().optional(),
  footerRight: z.string().optional(),
  showAvatar: z.boolean().optional(),
  avatarPosition: avatarPositionSchema.optional(),
  avatarShape: avatarShapeSchema.optional(),
  showBubble: z.boolean().optional(),
  expandHover: z.boolean().optional(),
  embedImages: z.boolean().optional(),
  replacementRules: z.array(replacementRuleSchema).optional(),
  disableAnimations: z.boolean().optional(),
  rawHtmlView: z.boolean().optional(),
  isEditable: z.boolean().optional(),
  allowHtmlRendering: z.boolean().optional(),
  customFilters: z.record(z.string(), z.boolean()).optional(),
  htmlScaleMode: htmlScaleModeSchema.optional(),
  htmlScaleFactor: z.number().optional(),
  previewFontSize: z.number().optional(),
  previewWidth: z.number().optional(),
  imageResolution: z.union([z.number(), z.literal("auto")]).optional(),
  imageLibrary: z.literal("html-to-image").optional(),
  imageFormat: imageFormatSchema.optional(),
  splitImage: splitImageModeSchema.optional(),
  maxImageHeight: z.number().optional(),
  convertWebM: z.boolean().optional(),
  imageScale: z.number().optional(),
  imageAlign: imageAlignSchema.optional(),
  imageStyle: imageStyleSchema.optional(),
  imageCropActive: z.boolean().optional(),
  imageCropAspectRatio: z.string().optional(),
  imageCropVAlign: z.number().optional(),
  imageCropHAlign: z.number().optional(),
  imageCropHeight: z.number().optional(),
});

/**
 * Strict Log Exporter settings patch schema for persisted plugin storage.
 * 영속 플러그인 저장소에 보관되는 엄격 Log Exporter 설정 패치 스키마.
 */
export const strictLogExporterSettingsPatchSchema = z.strictObject(
  logExporterSettingsPatchSchema.shape,
);
