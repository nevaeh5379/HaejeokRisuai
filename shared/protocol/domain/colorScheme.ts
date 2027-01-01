import { z } from "zod";

export const colorSchemeSchema = z.strictObject({
  bgcolor: z.string(),
  darkbg: z.string(),
  borderc: z.string(),
  selected: z.string(),
  draculared: z.string(),
  textcolor: z.string(),
  textcolor2: z.string(),
  darkBorderc: z.string(),
  darkbutton: z.string(),
  type: z.enum(["light", "dark"]),
});

export type ColorScheme = z.infer<typeof colorSchemeSchema>;

export const defaultColorScheme: ColorScheme = {
  bgcolor: "#282a36",
  darkbg: "#21222c",
  borderc: "#6272a4",
  selected: "#44475a",
  draculared: "#ff5555",
  textcolor: "#f8f8f2",
  textcolor2: "#64748b",
  darkBorderc: "#4b5563",
  darkbutton: "#374151",
  type: "dark",
};
