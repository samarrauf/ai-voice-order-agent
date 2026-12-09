import type { Metadata } from "next";
import { SiteLink } from "../_components/site-link";
import { ArrowRight } from "lucide-react";
import { phoneHref, routes, site } from "@/data/sites/olive-n-spice/config";
import { menuFootnote } from "@/data/sites/olive-n-spice/menu";
import { MenuBrowser } from "../_components/menu-browser";
import { ChefMark, Divider, SpiceMark } from "../_components/ornaments";
import { PageHero } from "../_components/page-hero";
import { pageMetadata } from "../_lib/seo";
import { OrderProvider } from "../_components/order/order-provider";
import { SITE_SLUG } from "@/lib/hosts";
import { getSiteMenu } from "../_lib/site-menu";

// The Menu page. The whole menu text is rendered on the server (good for
// search engines); tabs and search are added on top in the browser.

export const metadata: Metadata = pageMetadata({
  title: "Menu",
  description: `The full ${site.name} menu: starters and soups, pasta and continental, Chinese, pizza and burgers, desserts and drinks. Prices in rupees.`,
  path: routes.menu,
});

export default async function MenuPage() {
  // The menu comes from the POS database (D3). If it cannot be read (and there is no earlier good copy), show a plain message.
  const result = await getSiteMenu();
  const groups = result.ok ? result.groups : [];
  const tel = phoneHref();
  return (
    <>
      <PageHero
        eyebrow="The menu"
        title={
          <>
            Chinese, Continental, <em>Fast Food &amp; Desi.</em>
          </>
        }
        intro="Everything we serve, with prices in rupees. Tap a category to jump straight to it, or search for a dish."
      >
        {/* What the little marks mean. */}
        <ul className="ons-legend" aria-label="Key to the marks on the menu">
          <li>
            <ChefMark size={15} /> Chef&apos;s special
          </li>
          <li>
            <SpiceMark level={1} /> Mild
          </li>
          <li>
            <SpiceMark level={2} /> Medium
          </li>
          <li>
            <SpiceMark level={3} /> Hot
          </li>
        </ul>
      </PageHero>

      {groups.length > 0 ? (
        <OrderProvider slug={SITE_SLUG} liveItemIds={groups.flatMap((g) => g.categories.flatMap((c) => c.items.map((i) => i.id)))}>
          <MenuBrowser groups={groups} />
        </OrderProvider>
      ) : (
        <section className="ons-menu-end" role="status">
          <div className="ons-container ons-container-narrow">
            <p className="ons-menu-footnote">
              {result.ok ? "Our menu is being updated. Please check back soon." : "We could not load the menu just now. Please try again in a minute."}
            </p>
            {tel && (
              <a href={tel} className="ons-btn ons-btn-olive">
                Call us
              </a>
            )}
          </div>
        </section>
      )}

      <section className="ons-menu-end">
        <div className="ons-container ons-container-narrow">
          <Divider />
          <p className="ons-menu-footnote">{menuFootnote}</p>
          <SiteLink href={routes.reserve} className="ons-btn ons-btn-gold">
            Reserve a table
            <ArrowRight size={16} className="ons-btn-arrow" aria-hidden />
          </SiteLink>
        </div>
      </section>
    </>
  );
}
