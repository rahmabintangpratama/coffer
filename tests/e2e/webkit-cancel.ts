/**
 * WebKit cancels a page's cross-origin requests itself when the page reloads or a download starts, and writes this line to
 * the console for each (OQ-46). It is the browser's message: no promise of the app's is left unhandled, and nothing the app
 * does can catch it. Playwright hands a WebKit console error to a test as a page error, split at its first colon.
 */
export const cancelledMessage = (url: string): string => `Fetch API cannot load ${url} due to access control checks.`;

/** The messages a reload or download under way may cause: one for each request it can cancel, matched as whole text. */
export class Cancellations {
  private allowed: string[] = [];

  expect(urls: readonly string[]): void {
    this.allowed.push(...urls.map(cancelledMessage));
  }

  /** Whether this page error is one of them; it is then used up. */
  take(error: { name: string; message: string }): boolean {
    const found = this.allowed.findIndex((text) => {
      const colon = text.indexOf(":");
      return error.name === text.slice(0, colon) && error.message === text.slice(colon + 2);
    });
    if (found === -1) return false;
    this.allowed.splice(found, 1);
    return true;
  }

  clear(): void {
    this.allowed = [];
  }
}
