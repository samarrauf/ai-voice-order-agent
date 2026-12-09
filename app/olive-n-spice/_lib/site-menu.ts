import { cacheLife } from "next/cache";
import { SITE_SLUG } from "@/lib/hosts";
import { fetchPublicMenu } from "@/lib/public-menu-data";
import { withLastGood } from "@/lib/public-menu";

// The website's menu, read from the POS database (D3). Next caches the database read for 60 seconds,
// so a POS change shows up on the site within about a minute and pages stay fast. A failed read is
// never cached; the last good menu (or a plain "ok: false") is returned instead of an error page.

async function cachedMenu() {
  "use cache";
  cacheLife({ revalidate: 60 });
  return fetchPublicMenu(SITE_SLUG);
}

export const getSiteMenu = withLastGood(cachedMenu, (line) => console.error(line));
