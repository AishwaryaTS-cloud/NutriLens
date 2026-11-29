const GENERIC = 'Something went wrong. Please try again.';
const NETWORK = 'Can’t reach the server. Check your connection and try again.';
const TIMED_OUT = 'The server took too long to answer. Please try again in a moment.';
const TOO_LARGE = 'That upload is too large to send. Try a smaller file.';

/** Message for a failure that has no API error body (for example a timeout answered by a proxy). */
function messageForStatus(status) {
  if (status === 504 || status === 408) return TIMED_OUT;
  if (status === 413) return TOO_LARGE;
  return GENERIC;
}

/**
 * Turns any request failure into one shape the UI can render:
 * { status, code, message, fieldErrors }. fieldErrors maps field names to messages.
 */
export function toApiError(error) {
  const response = error?.response;
  if (response) {
    const body = response.data?.error;
    const details = body?.details;
    return {
      status: response.status,
      code: body?.code ?? 'UNKNOWN_ERROR',
      message: body?.message ?? messageForStatus(response.status),
      fieldErrors: details && typeof details === 'object' ? details : {},
    };
  }
  if (error?.request || error?.code === 'ECONNABORTED' || error?.code === 'ERR_NETWORK') {
    // Axios reports its own timeout as ECONNABORTED: the server was reached but never answered in time.
    const timedOut = error?.code === 'ECONNABORTED' && /timeout/i.test(String(error?.message ?? ''));
    return { status: 0, code: 'NETWORK_ERROR', message: timedOut ? TIMED_OUT : NETWORK, fieldErrors: {} };
  }
  return { status: 0, code: 'CLIENT_ERROR', message: GENERIC, fieldErrors: {} };
}
