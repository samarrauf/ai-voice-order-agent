import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatMoney } from "@/lib/money";

// Network-free, source-level guard. Bug: the Tables "Clear anyway" popup called formatMoney
// without a currency, so every restaurant saw pounds. Money on screen must always use the
// restaurant's currency, and no component may write a pound sign of its own.

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );

/** Source without comments (comments may mention "£8.99" as an example). */
const code = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

const files = ["app", "components", "lib"].flatMap(walk).filter((f) => f !== join("lib", "money.ts"));

/** The argument text of every formatMoney call that has no second argument. */
function callsWithoutCurrency(source: string): string[] {
  return [...source.matchAll(/formatMoney\(/g)].flatMap((m) => {
    const from = m.index + m[0].length;
    let depth = 1;
    let args = 1;
    let i = from;
    for (; i < source.length && depth > 0; i++) {
      if ("([{".includes(source[i])) depth++;
      else if (")]}".includes(source[i])) depth--;
      // A trailing comma before ")" is not a second argument.
      else if (source[i] === "," && depth === 1 && !/^\s*\)/.test(source.slice(i + 1))) args++;
    }
    return args < 2 ? [source.slice(from, i - 1).trim()] : [];
  });
}

describe("currency on screen", () => {
  it("every formatMoney call passes the restaurant's currency", () => {
    const bad = files.flatMap((f) => callsWithoutCurrency(code(f)).map((args) => `${f}: formatMoney(${args})`));
    expect(bad).toEqual([]);
  });

  it("no file outside lib/money.ts writes a pound sign", () => {
    expect(files.filter((f) => /£|\\u00a3|&pound;/i.test(code(f)))).toEqual([]);
  });

  it("a rupee restaurant sees rupees", () => {
    expect(formatMoney(850, "PKR")).toBe("Rs 850");
  });
});
