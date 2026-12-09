import { HeroIntro } from "./_components/hero/hero-intro";
import { MenuHero } from "./_components/hero/menu-hero";
import { AboutSection, EventsSection, GallerySection, ReserveSection, SpecialsSection } from "./_components/home-sections";
import { getSiteMenu } from "./_lib/site-menu";
import { menu as templateMenu } from "@/data/sites/olive-n-spice/menu";

// Home page, top to bottom: the intro curtain (first visit only), the
// interactive menu hero, then About, Chef's Specials, Events, an optional
// photo gallery (hidden until real photos exist) and Reserve / contact.
// The hero and the specials read the POS menu (D3). Only if the database cannot be reached and
// there is no earlier good copy does the decorative home page use the file copy, so it never breaks.
export default async function OliveHomePage() {
  const result = await getSiteMenu();
  const groups = result.ok ? result.groups : templateMenu;
  return (
    <>
      <HeroIntro />
      <MenuHero groups={groups} />
      <AboutSection />
      <SpecialsSection groups={groups} />
      <EventsSection />
      <GallerySection />
      <ReserveSection />
    </>
  );
}
