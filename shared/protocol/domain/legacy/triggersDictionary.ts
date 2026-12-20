export type triggerV2MakeDictVar = {
  type: "v2MakeDictVar";
  var: string;
  indent: number;
};

export type triggerV2GetDictVar = {
  type: "v2GetDictVar";
  var: string;
  varType: "var" | "value";
  key: string;
  keyType: "var" | "value";
  outputVar: string;
  indent: number;
};

export type triggerV2SetDictVar = {
  type: "v2SetDictVar";
  var: string;
  varType: "var" | "value";
  key: string;
  keyType: "var" | "value";
  value: string;
  valueType: "var" | "value";
  indent: number;
};

export type triggerV2DeleteDictKey = {
  type: "v2DeleteDictKey";
  var: string;
  varType: "var" | "value";
  key: string;
  keyType: "var" | "value";
  indent: number;
};

export type triggerV2HasDictKey = {
  type: "v2HasDictKey";
  var: string;
  varType: "var" | "value";
  key: string;
  keyType: "var" | "value";
  outputVar: string;
  indent: number;
};

export type triggerV2ClearDict = {
  type: "v2ClearDict";
  var: string;
  indent: number;
};

export type triggerV2GetDictSize = {
  type: "v2GetDictSize";
  var: string;
  varType: "var" | "value";
  outputVar: string;
  indent: number;
};

export type triggerV2GetDictKeys = {
  type: "v2GetDictKeys";
  var: string;
  varType: "var" | "value";
  outputVar: string;
  indent: number;
};

export type triggerV2GetDictValues = {
  type: "v2GetDictValues";
  var: string;
  varType: "var" | "value";
  outputVar: string;
  indent: number;
};

export type triggerV2Calculate = {
  type: "v2Calculate";
  expression: string;
  expressionType: "var" | "value";
  outputVar: string;
  indent: number;
};

export type triggerV2ReplaceString = {
  type: "v2ReplaceString";
  source: string;
  sourceType: "var" | "value";
  regex: string;
  regexType: "var" | "value";
  result: string;
  resultType: "var" | "value";
  replacement: string;
  replacementType: "var" | "value";
  flags: string;
  flagsType: "var" | "value";
  outputVar: string;
  indent: number;
};

export type triggerV2Comment = {
  type: "v2Comment";
  value: string;
  indent: number;
};

export type triggerV2DeclareLocalVar = {
  type: "v2DeclareLocalVar";
  var: string;
  value: string;
  valueType: "var" | "value";
  indent: number;
};
