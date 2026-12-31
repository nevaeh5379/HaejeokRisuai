import type { JsonSchemaDocument } from "../../templates/jsonSchema";

export type GoogleFunctionCallPayload = {
  id?: string;
  name: string;
  args: object | null;
};

export type GoogleFunctionResponsePayload = {
  id?: string;
  name: string;
  response: string | object;
};

export type GooglePartPayload = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: {
    mimeType: string;
    data: string;
  };
  functionCall?: GoogleFunctionCallPayload;
  functionResponse?: GoogleFunctionResponsePayload;
};

export type GoogleChatPayload = {
  role?: "user" | "model";
  parts: GooglePartPayload[];
};

export type GoogleSafetySettingPayload = {
  category: string;
  threshold: string;
};

export type GoogleGenerationConfigBody = {
  thinkingBudget?: number;
  thinkingConfig?: {
    thinkingBudget?: number;
    thinkingLevel?: string;
    includeThoughts?: boolean;
  };
  responseModalities?: string[];
  mediaResolution?: string;
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  response_mime_type?: string;
  response_schema?: JsonSchemaDocument;
};

export type GoogleFunctionDeclarationPayload = {
  name: string;
  description: string;
  parameters?: object | null;
};

export type GoogleRequestBody = {
  contents: GoogleChatPayload[];
  generation_config: GoogleGenerationConfigBody;
  safetySettings: GoogleSafetySettingPayload[];
  systemInstruction?: {
    parts: {
      text: string;
    }[];
  };
  tools?: {
    functionDeclarations: GoogleFunctionDeclarationPayload[];
  };
};
