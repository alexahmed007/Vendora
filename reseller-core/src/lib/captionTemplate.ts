/**
 * A reseller's caption header and footer ("🔥 NEW ARRIVAL" / "Order today: {contact}"). Plain text with three
 * placeholders. The vendor's name is deliberately NOT one of them: resellers keep their sources private.
 */
export const TEMPLATE_PLACEHOLDERS = ['price', 'brand', 'contact'] as const;
export type TemplateVars = Record<(typeof TEMPLATE_PLACEHOLDERS)[number], string>;

const MAX_LEN = 200;
const MAX_LINES = 5;

export type TemplateCheck = { ok: true; value: string } | { ok: false; error: string };

export function validateTemplate(raw: string): TemplateCheck {
  const value = raw.replace(/\r/g, '').trim();
  if (value.length > MAX_LEN) return { ok: false, error: `That is ${value.length} characters; the most is ${MAX_LEN}.` };
  if (value.split('\n').length > MAX_LINES) return { ok: false, error: `Use at most ${MAX_LINES} lines.` };
  const unknown = [...new Set([...value.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1].trim().toLowerCase()))].filter((n) => !(TEMPLATE_PLACEHOLDERS as readonly string[]).includes(n));
  if (unknown.length) return { ok: false, error: `I don't know {${unknown.join('}, {')}}. You can use {price}, {brand} and {contact}.` };
  return { ok: true, value };
}

/**
 * Fill in the placeholders. A line whose placeholder has nothing to show (e.g. {price} on an item with no price,
 * {contact} before a contact line is set) is dropped whole rather than left as "Only  today".
 */
export function applyTemplate(template: string | null | undefined, vars: TemplateVars): string {
  if (!template || !template.trim()) return '';
  const out: string[] = [];
  for (const line of template.replace(/\r/g, '').split('\n')) {
    let empty = false;
    const filled = line.replace(/\{([^{}]*)\}/g, (whole, name: string) => {
      const key = name.trim().toLowerCase() as keyof TemplateVars;
      if (!(key in vars)) return whole;
      if (!vars[key]) empty = true;
      return vars[key];
    });
    if (!empty && filled.trim()) out.push(filled.trimEnd());
  }
  return out.join('\n');
}
