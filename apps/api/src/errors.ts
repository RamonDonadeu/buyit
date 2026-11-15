/** Error with an HTTP status and a stable machine-readable code (sent as `{ error: code }`). */
export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
  ) {
    super(code);
  }
}
