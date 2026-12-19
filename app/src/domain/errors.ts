export class HttpError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown>;
  constructor(status: number, code: string, details: Record<string, unknown> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const badRequest = (code: string, details?: Record<string, unknown>) => new HttpError(400, code, details);
export const conflict = (code: string, details?: Record<string, unknown>) => new HttpError(409, code, details);
export const notFound = (code = 'not_found') => new HttpError(404, code);
export const forbidden = (code = 'forbidden') => new HttpError(403, code);
