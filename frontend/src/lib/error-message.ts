/** The shape axios gives a failed request, without depending on axios. */
interface RequestError {
  response?: { status: number; data?: { error?: unknown; code?: unknown } };
  code?: string;
  request?: unknown;
}

/** The server's own name for what went wrong, such as "WRONG_PASSWORD" */
export function errorCode(error: unknown): unknown {
  const { response, code } = (error ?? {}) as RequestError;
  return response ? response.data?.code : code;
}

/** One sentence for people. The server writes its own, and this covers the cases in which it couldn't. */
export function errorMessage(error: unknown): string {
  const { response, code, request } = (error ?? {}) as RequestError;
  if (typeof response?.data?.error === "string") return response.data.error;
  if (response?.status === 413) return "This is larger than the server accepts.";
  if (response?.status === 404) return "There is nothing at this address.";
  if (response) return `The server answered with an error (${response.status}).`;
  if (code === "ECONNABORTED" || code === "ETIMEDOUT") return "The server took too long to answer.";
  if (request) return "Can't reach the Fylo server.";
  return error instanceof Error && error.message ? error.message : "Something went wrong.";
}
