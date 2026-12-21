/** Onboarding stage identifier. 온보딩 단계 식별자입니다. */
export type WelcomeStage = "gateway" | "migration" | "quick-setup" | "done";

/** Language option shown during onboarding. 온보딩 중 표시되는 언어 옵션입니다. */
export interface WelcomeLanguage {
  code: string;
  label: string;
  flag: string;
}

/** Desktop AI provider option. 데스크톱 AI 제공자 옵션입니다. */
export interface WelcomeProvider {
  id: string;
  name: string;
  sub: string;
  defaultModel: string;
  models: string[];
  keyLink: string;
  keyPlaceholder: string;
}

/** Mobile AI provider option with compact badge text. 간단한 배지 문구가 있는 모바일 AI 제공자 옵션입니다. */
export interface WelcomeMobileProvider {
  id: string;
  name: string;
  badge: string;
  sub: string;
  defaultModel: string;
  keyLink: string;
  keyPlaceholder: string;
}

/** Context token preset option. 컨텍스트 토큰 프리셋 옵션입니다. */
export interface WelcomeContextPreset {
  label: string;
  value: number;
}

/** Languages available during onboarding. 온보딩에서 사용할 수 있는 언어 목록입니다. */
export const WELCOME_LANGUAGES: readonly WelcomeLanguage[] = [
  { code: "ko", label: "한국어", flag: "🇰🇷" },
  { code: "en", label: "English", flag: "🇺🇸" },
  { code: "zh-Hant", label: "繁體中文", flag: "🇹🇼" },
  { code: "cn", label: "简体中文", flag: "🇨🇳" },
  { code: "de", label: "Deutsch", flag: "🇩🇪" },
  { code: "vi", label: "Tiếng Việt", flag: "🇻🇳" },
  { code: "es", label: "Español", flag: "🇪🇸" },
];

/** Language codes accepted for browser language auto-selection. 브라우저 언어 자동 선택에 허용되는 언어 코드입니다. */
export const WELCOME_USABLE_LANGS = [
  "de",
  "en",
  "ko",
  "cn",
  "vi",
  "zh-Hant",
  "es",
];

/** Common context token quick chips. 공통 컨텍스트 토큰 빠른 선택 칩입니다. */
export const WELCOME_CONTEXT_PRESETS: readonly WelcomeContextPreset[] = [
  { label: "8k", value: 8192 },
  { label: "16k", value: 16384 },
  { label: "32k", value: 32768 },
  { label: "64k", value: 65536 },
  { label: "128k", value: 128000 },
  { label: "200k", value: 200000 },
];

/** Desktop provider catalog. 데스크톱 제공자 목록입니다. */
export const WELCOME_PROVIDERS: readonly WelcomeProvider[] = [
  {
    id: "claude",
    name: "Anthropic Claude",
    sub: "Claude Sonnet 4.6, Opus 5",
    defaultModel: "claude-sonnet-4-6",
    models: [
      "claude-sonnet-4-6",
      "claude-sonnet-4-5-20250929",
      "claude-haiku-4-5-20251001",
      "claude-opus-5",
    ],
    keyLink: "https://console.anthropic.com/settings/keys",
    keyPlaceholder: "sk-ant-api03-...",
  },
  {
    id: "openai",
    name: "OpenAI (ChatGPT)",
    sub: "GPT-4o, o3-mini, o1",
    defaultModel: "gpt-4o",
    models: ["gpt-4o", "gpt-4o-mini", "o3-mini", "o1"],
    keyLink: "https://platform.openai.com/api-keys",
    keyPlaceholder: "sk-proj-...",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    sub: "Gemini 2.5 Flash, 2.5 Pro",
    defaultModel: "gemini-2.5-flash",
    models: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
    keyLink: "https://aistudio.google.com/app/apikey",
    keyPlaceholder: "AIzaSy...",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    sub: "Multi-Model Hub",
    defaultModel: "anthropic/claude-sonnet-4.6",
    models: [
      "anthropic/claude-sonnet-4.6",
      "deepseek/deepseek-r1",
      "meta-llama/llama-3.3-70b-instruct",
      "google/gemini-2.5-flash",
    ],
    keyLink: "https://openrouter.ai/keys",
    keyPlaceholder: "sk-or-v1-...",
  },
  {
    id: "reverse_proxy",
    name: "커스텀 / 리버스 프록시",
    sub: "OpenAI 호환 엔드포인트 / 프록시",
    defaultModel: "gpt-4o",
    models: ["gpt-4o", "claude-3-7-sonnet", "deepseek-chat"],
    keyLink: "",
    keyPlaceholder: "API 키 또는 프록시 비밀번호 (선택)",
  },
  {
    id: "ollama",
    name: "Ollama / 로컬 LLM",
    sub: "오프라인 로컬 서버",
    defaultModel: "llama3.3",
    models: ["llama3.3", "qwen2.5:32b", "mistral", "deepseek-r1:14b"],
    keyLink: "",
    keyPlaceholder: "",
  },
  {
    id: "horde",
    name: "AI Horde",
    sub: "무료 분산형 커뮤니티",
    defaultModel: "horde:::auto",
    models: ["horde:::auto"],
    keyLink: "https://aihorde.net/register",
    keyPlaceholder: "0000000000 또는 Horde API Key",
  },
  {
    id: "self",
    name: "나중에 설정하기",
    sub: "설정 화면에서 직접 구성",
    defaultModel: "",
    models: [],
    keyLink: "",
    keyPlaceholder: "",
  },
];

/** Mobile provider catalog. 모바일 제공자 목록입니다. */
export const WELCOME_MOBILE_PROVIDERS: readonly WelcomeMobileProvider[] = [
  {
    id: "claude",
    name: "Anthropic Claude",
    badge: "Claude 4.6 / 5",
    sub: "Claude Sonnet 4.6, Opus 5",
    defaultModel: "claude-sonnet-4-6",
    keyLink: "https://console.anthropic.com/settings/keys",
    keyPlaceholder: "sk-ant-api03-...",
  },
  {
    id: "openai",
    name: "OpenAI (ChatGPT)",
    badge: "GPT-4o",
    sub: "GPT-4o, o3-mini, o1",
    defaultModel: "gpt-4o",
    keyLink: "https://platform.openai.com/api-keys",
    keyPlaceholder: "sk-proj-...",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    badge: "Gemini 2.5",
    sub: "Gemini 2.5 Flash, 2.5 Pro",
    defaultModel: "gemini-2.5-flash",
    keyLink: "https://aistudio.google.com/app/apikey",
    keyPlaceholder: "AIzaSy...",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    badge: "다양한 모델",
    sub: "Claude, DeepSeek, Llama 등",
    defaultModel: "anthropic/claude-sonnet-4.6",
    keyLink: "https://openrouter.ai/keys",
    keyPlaceholder: "sk-or-v1-...",
  },
  {
    id: "reverse_proxy",
    name: "커스텀 / 프록시",
    badge: "프록시",
    sub: "외부/사설 리버스 프록시",
    defaultModel: "gpt-4o",
    keyLink: "",
    keyPlaceholder: "API 키 또는 프록시 비밀번호 (선택)",
  },
  {
    id: "ollama",
    name: "Ollama (로컬 LLM)",
    badge: "로컬",
    sub: "127.0.0.1:11434 로컬",
    defaultModel: "llama3.3",
    keyLink: "",
    keyPlaceholder: "",
  },
  {
    id: "horde",
    name: "AI Horde",
    badge: "무료",
    sub: "무료 분산형 AI 네트워크",
    defaultModel: "horde:::auto",
    keyLink: "https://aihorde.net/register",
    keyPlaceholder: "0000000000 또는 Horde API Key",
  },
  {
    id: "self",
    name: "나중에 설정하기",
    badge: "건너뛰기",
    sub: "설정 화면에서 직접 구성",
    defaultModel: "",
    keyLink: "",
    keyPlaceholder: "",
  },
];
