// Shared SEO helpers. The public pages are server-rendered, so everything here
// runs during SSR as well as in the browser. VITE_SITE_URL is optional: when it
// is unset every URL stays root-relative (portable self-hosted builds), and when
// it is set canonical, Open Graph and JSON-LD URLs become absolute.
export const SITE_URL = (() => {
  const raw = import.meta.env["VITE_SITE_URL"];
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin + url.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
})();

export const GITHUB_URL = "https://github.com/DivijShetty/FinLedger-open-source";
export const LICENSE_URL = `${GITHUB_URL}/blob/main/LICENSE`;
export const OG_IMAGE = SITE_URL ? `${SITE_URL}/og-image.png` : "/og-image.png";

export const HOME_TITLE = "FinLedger — Open-source personal finance ledger";
export const HOME_DESCRIPTION =
  "Track accounts, transactions, budgets, loans and investments in one private ledger. FinLedger is free, open source and signs in with Google.";

/** Absolute when VITE_SITE_URL is configured; root-relative otherwise. */
export function canonicalHref(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return SITE_URL ? `${SITE_URL}${normalized}` : normalized;
}

/** Open Graph URLs must be absolute, so they are omitted without a site origin. */
export function socialUrl(path: string): string | null {
  return SITE_URL ? canonicalHref(path) : null;
}

export function requestOrigin(request: Request): string {
  return SITE_URL ?? new URL(request.url).origin;
}

/** WebSite + WebApplication structured data for the public landing page. */
export function structuredDataJsonLd() {
  const home = SITE_URL ? `${SITE_URL}/` : null;
  const website: Record<string, unknown> = {
    "@type": "WebSite",
    name: "FinLedger",
    description: HOME_DESCRIPTION,
    inLanguage: "en",
  };
  const application: Record<string, unknown> = {
    "@type": "WebApplication",
    name: "FinLedger",
    description: HOME_DESCRIPTION,
    applicationCategory: "FinanceApplication",
    operatingSystem: "Any",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    license: LICENSE_URL,
    sameAs: [GITHUB_URL],
    featureList: [
      "Double-entry ledger with derived account balances",
      "Expenses, income, transfers and refunds in one composer",
      "Budgets, recurring activity, loans, investments and goals",
      "Google sign-in with row-level security between users",
      "Open-source, self-hostable and MIT licensed",
    ],
  };
  if (home) {
    website["url"] = home;
    application["url"] = home;
  }
  return { "@context": "https://schema.org", "@graph": [website, application] };
}
