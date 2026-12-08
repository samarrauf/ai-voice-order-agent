import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { siteIcons } from "@/app/olive-n-spice/_lib/seo";
import { POS_HOST, routeForHost, SITE_BASE_PATH, SITE_HOST } from "@/lib/hosts";
import { NAPOLI_HOST, posBrandKey, posMetadata } from "@/lib/pos-brand";

const root = (...path: string[]) => join(process.cwd(), ...path);
const pub = (path: string) => root("public", path);

type Icon = { url: string; sizes: string; type: string };
const icons = siteIcons as { icon: Icon[]; apple: Icon[] };

describe("website icons", () => {
  it("the website host serves the website folder, whose layout sets these icons", () => {
    expect(routeForHost(SITE_HOST, "/")).toMatchObject({ action: "rewrite", pathname: SITE_BASE_PATH });
    expect(routeForHost(SITE_HOST, "/menu")).toMatchObject({ action: "rewrite", pathname: `${SITE_BASE_PATH}/menu` });
    expect(readFileSync(root("app", "olive-n-spice", "layout.tsx"), "utf8")).toContain("icons: siteIcons");
  });

  it("are Olive's 32px, 180px and 512px files, with the stated sizes", () => {
    expect([...icons.icon, ...icons.apple].map((i) => i.url)).toEqual([
      "/brand/pos/olive-32.png",
      "/brand/pos/olive-512.png",
      "/brand/pos/olive-180.png",
    ]);
    for (const icon of [...icons.icon, ...icons.apple]) {
      const png = readFileSync(pub(icon.url));
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
    }
  });

  it("POS hosts keep their own icons", () => {
    const apple = (host: string) => (posMetadata(posBrandKey(host, null)).icons as { apple: Icon[] }).apple[0].url;
    expect(apple(POS_HOST)).toBe("/brand/pos/olive-180.png");
    expect(apple(NAPOLI_HOST)).toBe("/brand/pos/napoli-180.png");
    expect(apple("localhost:3000")).toBe("/brand/pos/neutral-180.png");
  });

  it("the fallback /favicon.ico is the neutral POS icon, not the Next.js default", () => {
    expect(existsSync(pub("/favicon.ico"))).toBe(true);
    const ico = readFileSync(pub("/favicon.ico"));
    expect(ico.subarray(22).equals(readFileSync(pub("/brand/pos/neutral-32.png")))).toBe(true);
  });
});
