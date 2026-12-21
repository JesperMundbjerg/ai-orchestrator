// Comment timing (founder decision on card 1452e7ce): the founder seeing a fix, reported by the office's own widget in
// his browser, never by an agent's. A browser under automation (Playwright, an agent's or a test's headless browser)
// says navigator.webdriver, and a page in a background tab is not being looked at: neither reports. The office keeps
// only the first report per comment and round, and only once its fix is on dev (PageComments.seen).

/** The parts of the browser the check reads. */
export interface ViewerEnv {
  navigator: { webdriver?: boolean };
  document: { visibilityState: string };
}

/** Is a person looking at this page now: not a browser under automation, and the tab in front. */
export function founderViewing(env: ViewerEnv = { navigator, document }): boolean {
  return env.navigator.webdriver !== true && env.document.visibilityState === "visible";
}

/**
 * The page widget's report that the page is open (`seen_how` page): each url once for the widget's life, sent when the
 * page is in front, or when it next comes to the front.
 */
export function pageSeenReporter(send: (url: string) => void, viewing: () => boolean = founderViewing): { page(url: string): void; visible(): void } {
  const sent = new Set<string>();
  let current: string | null = null;
  const report = () => {
    if (!current || sent.has(current) || !viewing()) return;
    sent.add(current);
    send(current);
  };
  return { page(url) { current = url; report(); }, visible: report };
}
