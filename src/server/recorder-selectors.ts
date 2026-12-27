import type { ElementHandle, Page } from "playwright";
import type { SelectorCandidate, SelectorKind } from "../shared/recording.js";
import { fingerprint } from "./fingerprint.js";

// Never export field values, page HTML, cookies, or network request metadata.
export const SENSITIVE_FIELDS = 'input[type="password"],input[type="hidden"],input[autocomplete*="password"],input[autocomplete="one-time-code"],[data-sensitive],input[name*="token" i],input[id*="token" i],input[name*="secret" i],input[id*="secret" i],input[name*="password" i],input[id*="password" i],textarea[name*="token" i],[contenteditable="true"]';
export const PREVIEW_MASK = 'input,textarea,[contenteditable="true"],[data-sensitive],[id*="token" i],[id*="secret" i],[id*="password" i],[name*="token" i],[name*="secret" i]';
const secretPattern = /password|passwd|secret|token|authorization|cookie|api.?key|credential|bearer\s|eyJ[\w-]{12,}|sk-[\w-]{12,}/i;

export function sensitiveText(value: string): boolean { return secretPattern.test(value); }
export function redactDiagnostic(value: string): string {
  if (secretPattern.test(value) || /<\/?[a-z][^>]*>|https?:\/\/[^\s]+[?#]/i.test(value)) return "[redacted diagnostic]";
  return value.slice(0, 240);
}
export function publicRoute(value: string): string {
  try {
    const url = new URL(value);
    // Query values never leave the session, including hash-router query values.
    const route = url.pathname + url.hash.split("?")[0];
    return sensitiveText(route) ? "/[redacted]" : route.slice(0, 300);
  } catch { return "/"; }
}

interface ElementFacts {
  tag: string; testId: string; role: string; name: string; label: string;
  formName: string; id: string; title: string; placeholder: string; sensitive: boolean;
}

export function rankSelectors(facts: ElementFacts): Array<Omit<SelectorCandidate, "count" | "actionable">> {
  if (facts.sensitive) return [];
  const output: Array<Omit<SelectorCandidate, "count" | "actionable">> = [];
  const add = (selector: string, kind: SelectorKind, confidence: SelectorCandidate["confidence"], warning?: string) => {
    if (!sensitiveText(selector) && !output.some(item => item.selector === selector)) output.push({ id: fingerprint(selector).slice(0, 16), selector, kind, confidence, warning });
  };
  const quote = (value: string) => JSON.stringify(value);
  const dynamic = (value: string) => /(?:\d{4,}|[a-f0-9]{8,}|^:r|^react-|^radix-)/i.test(value);
  if (facts.testId) add(`[data-testid=${quote(facts.testId)}]`, "testId", "high");
  if (facts.role && facts.name) add(`role=${facts.role}[name=${quote(facts.name)}s]`, "role", dynamic(facts.name) ? "low" : "high", dynamic(facts.name) ? "The accessible name looks generated or time-dependent." : undefined);
  if (facts.label) add(`internal:label=${quote(facts.label)}s`, "label", "high");
  if (facts.formName) add(`${facts.tag}[name=${quote(facts.formName)}]`, "label", "medium");
  if (facts.title) add(`${facts.tag}[title=${quote(facts.title)}]`, "attribute", "medium");
  if (facts.placeholder) add(`${facts.tag}[placeholder=${quote(facts.placeholder)}]`, "attribute", "medium", "Placeholder text can change with copy or locale.");
  if (facts.id) add(`[id=${quote(facts.id)}]`, "css", dynamic(facts.id) ? "low" : "medium", dynamic(facts.id) ? "Generated IDs often change on restart." : undefined);
  add(facts.tag, "css", "low", "A tag alone is weak when the page adds another element. Positional selectors and deep class chains are intentionally omitted.");
  return output;
}

export async function elementFacts(element: ElementHandle<Element>): Promise<ElementFacts> {
  return element.evaluate((node, sensitiveSelector) => {
    const text = {
      clean(value: string | null | undefined) { return (value ?? "").trim().replace(/\s+/g, " ").slice(0, 160); },
      attr(key: string) { return this.clean(node.getAttribute(key)); }
    };
    const tag = node.tagName.toLowerCase();
    const labels = "labels" in node ? Array.from((node as HTMLInputElement).labels ?? []).map(label => label.textContent).join(" ") : "";
    const labelled = text.attr("aria-labelledby").split(" ").filter(Boolean).slice(0, 4).map(id => document.getElementById(id)?.textContent ?? "").join(" ");
    const type = text.attr("type").toLowerCase();
    const role = text.attr("role") || ({ button: "button", a: node.hasAttribute("href") ? "link" : "", select: "combobox", textarea: "textbox", input: ["checkbox", "radio"].includes(type) ? type : ["button", "submit"].includes(type) ? "button" : "textbox" }[tag] ?? "");
    const name = text.clean(labelled || text.attr("aria-label") || labels || (["button", "a"].includes(tag) || ["tab", "option", "menuitem", "treeitem", "heading"].includes(role) ? node.textContent : "") || text.attr("alt") || text.attr("title"));
    const sensitive = Boolean(node.closest(sensitiveSelector)) || /password|passwd|secret|token|authorization|cookie|api.?key|credential/i.test([text.attr("id"), text.attr("name"), text.attr("autocomplete"), name].join(" "));
    if (sensitive) return { tag, sensitive, testId: "", role: "", name: "", label: "", formName: "", id: "", title: "", placeholder: "" };
    return { tag, sensitive, testId: text.attr("data-testid"), role, name, label: text.clean(labels), formName: text.attr("name"), id: text.attr("id"), title: text.attr("title"), placeholder: text.attr("placeholder") };
  }, SENSITIVE_FIELDS);
}

export async function inspectElement(page: Page, element: ElementHandle<Element>): Promise<{ tag: string; sensitive: boolean; candidates: SelectorCandidate[] }> {
  const facts = await elementFacts(element);
  const candidates: SelectorCandidate[] = [];
  for (const candidate of rankSelectors(facts)) {
    const locator = page.locator(candidate.selector);
    const count = await locator.count().catch(() => 0);
    const same = count === 1 && await locator.evaluate((node, chosen) => node === chosen, element).catch(() => false);
    const actionable = same && await locator.isVisible() && await locator.isEnabled() && await locator.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return Boolean(hit && (hit === node || node.contains(hit)));
    });
    candidates.push({ ...candidate, count, actionable, warning: count !== 1 ? `Matches ${count} elements; choose a unique selector.` : candidate.warning });
  }
  return { tag: facts.tag, sensitive: facts.sensitive, candidates };
}
