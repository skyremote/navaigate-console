/**
 * One in-flight `sdk.threads.context({ threadId })` per thread and SDK client.
 *
 * Several panels ask for the same thread's context at the same moment when a
 * thread opens. Those callers share the request that is still pending, and it
 * is forgotten the moment it settles, so nothing stale is cached. Keying on the
 * SDK client object keeps different hosts and users apart: each client only
 * ever shares with itself.
 */
const pendingByClient = new WeakMap<object, Map<string, Promise<unknown>>>();

export function sharedThreadContext<T>(sdk: { threads: { context(input: { threadId: string }): Promise<T> } }, threadId: string): Promise<T> {
  let byThread = pendingByClient.get(sdk);
  if (!byThread) {
    byThread = new Map();
    pendingByClient.set(sdk, byThread);
  }
  const waiting = byThread.get(threadId);
  if (waiting) return waiting as Promise<T>;

  let request: Promise<T>;
  try {
    request = sdk.threads.context({ threadId });
  } catch (error) {
    return Promise.reject(error);
  }
  const map = byThread;
  byThread.set(threadId, request);
  const forget = () => {
    if (map.get(threadId) === request) map.delete(threadId);
  };
  // Handled here so a failed shared request never surfaces as an unhandled rejection;
  // every caller still receives the original promise and its own error handling.
  request.then(forget, forget);
  return request;
}
