/** A refusal the service answers with its HTTP status (and, for some, a stable code the CLI and UI branch on). */
export class InboxError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
