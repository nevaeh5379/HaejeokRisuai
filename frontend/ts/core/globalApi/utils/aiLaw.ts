export const countriesWithAiLaw = new Set<string>([
  // EU
  // AI Act
  // https://artificialintelligenceact.eu/

  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "EL",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",

  //China
  //Measures for Labeling of AI-Generated Synthetic Content
  // 关于印发《人工智能生成合成内容标识办法》的通知
  // https://www.cac.gov.cn/2025-03/14/c_1743654684782215.htm
  "CN",

  //Although CN Law doesn't apply, just in case
  "HK",
  "MO",

  //TW isn't under mainland china jurisdiction
  //de facto, de jure in TW law, unlike HK and MO,
  //So we don't include it for now
  //"TW",

  // Republic of Korea
  // AI Basic Act
  // 인공지능 발전과 신뢰 기반 조성 등에 관한 기본법
  // https://www.law.go.kr/%EB%B2%95%EB%A0%B9/%EC%9D%B8%EA%B3%B5%EC%A7%80%EB%8A%A5%20%EB%B0%9C%EC%A0%84%EA%B3%BC%20%EC%8B%A0%EB%A2%B0%20%EA%B8%B0%EB%B0%98%20%EC%A1%B0%EC%84%B1%20%EB%93%B1%EC%97%90%20%EA%B4%80%ED%95%9C%20%EA%B8%B0%EB%B3%B8%EB%B2%95/(20676,20250121)
  "KR",

  // Vietnam
  // Digital Tech Law
  // Luật Công nghệ số
  "VN",
]);

export function aiLawApplies(): boolean {
  //TODO: implement actual logic
  //lets now assume it always applies
  //so we don't have legal issues later

  return true;
}

export function aiWatermarkingLawApplies(): boolean {
  //TODO: implement actual logic
  //lets now assume it is false for now,
  //becuase very few countries have it for now
  return false;
}
