// Clear titles for estimate line items.
// QuickBooks PDFs often put a row number ("2.") or a type ("Service", "materials") where the
// item name should be, with the real work in the description. This builds a readable title
// from the description in those cases. The stored item is never changed.

const GENERIC = /^(#?\d{1,3}[.)]?|services?|labou?r|materials?|products?|items?|misc\.?|other)$/i;
const KIND = /^(services?|labou?r|materials?|products?)\b[\s:–-]*/i;

function shorten(t, max = 70) {
  let s = t.split(/\s[-*•]\s?|\n/)[0];          // stop at the first bullet ("Family Room Demo: -remove …")
  s = s.split(/(?<=[a-z0-9)])\.\s/i)[0];         // or the first sentence
  s = s.replace(/[\s:;,–-]+$/, "").trim();
  if (s.length > max) s = s.slice(0, s.lastIndexOf(" ", max) > 30 ? s.lastIndexOf(" ", max) : max).replace(/[\s:;,(–-]+$/, "") + "…";
  return s;
}

export function itemLabel(it) {
  const name = String(it?.name || "").replace(/\s+/g, " ").trim();
  const desc = String(it?.description || "").replace(/[ \t]+/g, " ").trim();
  if (name && !GENERIC.test(name)) return { title: name, detail: desc };
  let kind = name && !/^#?\d/.test(name) ? name : "";
  let rest = desc;
  const m = rest.match(KIND);
  if (m) { kind = m[1]; rest = rest.slice(m[0].length); }
  if (!rest) return { title: name || "Item", detail: "" };
  rest = rest.charAt(0).toUpperCase() + rest.slice(1);
  const short = shorten(rest);
  return { title: /^materials?$/i.test(kind) ? "Materials: " + short : short, detail: rest };
}
