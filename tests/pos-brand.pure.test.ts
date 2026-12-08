import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { POS_HOST, SITE_HOST } from "@/lib/hosts";
import { NAPOLI_HOST, POS_BRANDS, posBrandKey, posMetadata } from "@/lib/pos-brand";

const pub = (path: string) => join(process.cwd(), "public", path);
/** Width and height from a PNG file's header. */
const pngSize = (path: string) => {
  const b = readFileSync(pub(path));
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
};

describe("posBrandKey, logged out (the host decides)", () => {
  it("Olive POS host = Olive", () => {
    expect(posBrandKey(POS_HOST, null)).toBe("olive");
    expect(posBrandKey(`${POS_HOST.toUpperCase()}:443`, null)).toBe("olive");
  });
  it("the Napoli demo host = Napoli", () => {
    expect(posBrandKey(NAPOLI_HOST, null)).toBe("napoli");
  });
  it("any other host = neutral", () => {
    for (const h of ["localhost:3000", "some-preview.vercel.app", SITE_HOST, `x${POS_HOST}`, "", null, undefined]) {
      expect(posBrandKey(h, null)).toBe("neutral");
    }
  });
});

describe("posBrandKey, logged in (the session's restaurant decides)", () => {
  it("wins over the host", () => {
    expect(posBrandKey("localhost:3000", "Olive 'n Spice")).toBe("olive");
    expect(posBrandKey("localhost:3000", "Napoli Pizza & Grill")).toBe("napoli");
    expect(posBrandKey(POS_HOST, "Napoli Pizza & Grill")).toBe("napoli");
    expect(posBrandKey(NAPOLI_HOST, "Olive 'n Spice")).toBe("olive");
  });
  it("another restaurant is neutral, even on a branded host", () => {
    expect(posBrandKey(POS_HOST, "vitest-run-other")).toBe("neutral");
    expect(posBrandKey(POS_HOST, "Restaurant")).toBe("neutral");
  });
});

describe("posMetadata", () => {
  it("gives each brand its own tab title, icons and manifest", () => {
    expect(posMetadata("olive").title).toBe("Olive 'n Spice POS");
    expect(posMetadata("napoli").title).toBe("Napoli POS");
    expect(posMetadata("neutral").title).toBe("Restaurant POS");
    expect(posMetadata("olive").manifest).toBe("/brand/pos/olive.webmanifest");
    expect(posMetadata("napoli").manifest).toBe("/brand/pos/napoli.webmanifest");
    expect(posMetadata("neutral").manifest).toBe("/manifest.webmanifest");
    expect(posMetadata("olive").icons).toEqual({
      icon: [
        { url: "/brand/pos/olive-32.png", sizes: "32x32", type: "image/png" },
        { url: "/brand/pos/olive.svg", sizes: "any", type: "image/svg+xml" },
      ],
      apple: [{ url: "/brand/pos/olive-180.png", sizes: "180x180", type: "image/png" }],
    });
  });

  it("points only at files that exist, with the stated sizes", () => {
    for (const b of Object.values(POS_BRANDS)) {
      for (const path of [b.svg, b.png32, b.apple, b.manifest]) expect(existsSync(pub(path)), path).toBe(true);
      expect(pngSize(b.png32)).toBe("32x32");
      expect(pngSize(b.apple)).toBe("180x180");
    }
  });

  it("each manifest installs under the brand's name with a real 512px icon and the same POS start page", () => {
    for (const key of ["olive", "napoli", "neutral"] as const) {
      const m = JSON.parse(readFileSync(pub(POS_BRANDS[key].manifest), "utf8"));
      expect(m.name).toBe(POS_BRANDS[key].title);
      expect([m.start_url, m.scope, m.display]).toEqual(["/dashboard/pos", "/dashboard/", "standalone"]);
      for (const icon of m.icons) {
        expect(existsSync(pub(icon.src)), icon.src).toBe(true);
        if (icon.type === "image/png") expect(pngSize(icon.src)).toBe(icon.sizes);
      }
      if (key !== "neutral") expect(m.icons.some((i: { sizes: string }) => i.sizes === "512x512")).toBe(true);
    }
  });

  it("no app/favicon.ico: Next would add it to every page, next to the restaurant's icon", () => {
    expect(existsSync(join(process.cwd(), "app", "favicon.ico"))).toBe(false);
    expect(existsSync(pub("/favicon.ico"))).toBe(true);
  });
});
