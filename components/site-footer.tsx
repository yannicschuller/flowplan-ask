import { pageT } from "@/lib/page";
import { config } from "@/lib/config";

export async function SiteFooter() {
  const { t, locale } = await pageT();
  // The website's legal pages, in the visitor's language (/de/…, /en/…).
  const site = `https://flowplan.org/${locale}`;
  return (
    <footer className="site-footer">
      <div className="footer-inner">
        <span className="footer-note">{t("Flo für Flowplan – keine Cookies, keine Tracker, keine Werbung.", "Flo for Flowplan – no cookies, no trackers, no ads.")}</span>
        <nav className="footer-links" aria-label={t("Weitere Seiten", "More pages")}>
          <a href={config.docsUrl()}>{t("Doku", "Docs")}</a>
          <a href="https://flowplan.org">flowplan.org</a>
          <a href="https://github.com/yannicschuller/flowplan-ask">{t("Quellcode", "Source code")}</a>
          <a href={`${site}/impressum`}>{t("Impressum", "Legal notice")}</a>
          <a href={`${site}/datenschutz`}>{t("Datenschutz", "Privacy")}</a>
        </nav>
      </div>
    </footer>
  );
}
