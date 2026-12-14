/** Turn an API error into the message the page should show. */
export function apiFailureMessage(error: string | undefined, status: number, statusText: string): string {
  if (error && /^No route\b/.test(error)) {
    return `${error}. The Armory server is older than this page. Restart pnpm dev / ia serve.`;
  }
  return error || `${status} ${statusText}`;
}
