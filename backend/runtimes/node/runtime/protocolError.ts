/**
 * Error carrying the HTTP status code the request layers report.
 * 요청 계층이 보고하는 HTTP 상태 코드를 담은 에러입니다.
 *
 * @remarks
 * The bulk and asset routes surface `statusCode` on thrown errors; a real
 * class keeps that field typed without type assertions.
 * 벌크·에셋 라우트는 던지는 에러의 `statusCode`를 노출합니다. 실제 클래스는
 * 타입 단언 없이도 해당 필드를 타입 안전하게 유지합니다.
 */
export class HttpStatusError extends Error {
  statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "HttpStatusError";
    this.statusCode = statusCode;
  }
}