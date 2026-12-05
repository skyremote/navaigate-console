/**
 * A link from a brief file is opened only when it is a web address. Anything else (a
 * `javascript:` or `file:` address, say) comes back null and is shown as plain text, so a brief
 * file written outside `bb daily-brief save` still cannot put a live script link on the page.
 */
export const webLink = (link: string | null | undefined): string | null => (typeof link === "string" && /^https?:\/\//i.test(link) ? link : null);
