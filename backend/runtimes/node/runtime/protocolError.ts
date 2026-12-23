/**
 * Error carrying the HTTP status code reported by request layers.
 * 요청 계층이 보고하는 HTTP 상태 코드를 담은 에러.
 *
 * @remarks
 * Bulk and asset routes expose `statusCode` from thrown errors.
 * 벌크·에셋 라우트는 던져진 에러의 `statusCode`를 노출한다.
 */
export class HttpStatusError extends Error {
  statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "HttpStatusError";
    this.statusCode = statusCode;
  }
}