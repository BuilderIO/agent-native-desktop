/**
 * What the built-in browser's agent may not do on the user's own pages. A page is untrusted input, so
 * the rules sit in front of the page action rather than in the model's instructions: a page that talks
 * the agent into typing a secret, or submitting, sending or buying, still cannot.
 */

export interface FieldDescription {
  readonly type: string;
  readonly autocomplete: string;
  readonly name: string;
  readonly id: string;
  /** Accessible name, placeholder, title and the text of an associated label, joined. */
  readonly label: string;
}

export type SensitiveFieldKind = "password" | "one-time-code" | "payment";

export interface ClickTargetDescription {
  readonly label: string;
  /** A submit control inside a form. */
  readonly submits: boolean;
  /** The fields of that form. */
  readonly fields: ReadonlyArray<FieldDescription>;
}

const PASSWORD_AUTOCOMPLETE = new Set(["current-password", "new-password"]);
const PAYMENT_AUTOCOMPLETE =
  /^cc-(?:number|csc|exp|exp-month|exp-year|name|given-name|additional-name|family-name|type)$/u;

const PASSWORD_WORDS = /pass(?:word|code|phrase)|\b(?:pwd|pin)\b/iu;
const ONE_TIME_WORDS =
  /\b(?:otp|2fa|mfa|totp|one[- ]?time|verification code|security code|authenticator|authentication code|auth code|sms code|backup code|recovery code)\b/iu;
const PAYMENT_WORDS =
  /\b(?:card[ _-]?(?:number|no|num)|credit card|debit card|cvv|cvc|csc|iban|routing number|account number|expiry|expiration|exp(?:iry)? date|ssn|social security)\b/iu;

// Field names are written otp_code, otpCode or otp-code; word boundaries only see the last as words.
const spaced = (text: string) =>
  text.replace(/([a-z\d])([A-Z])/gu, "$1 $2").replace(/[_\-.[\]]+/gu, " ");

/** The kind of secret a field holds, or null for an ordinary field. */
export function classifySensitiveField(field: FieldDescription): SensitiveFieldKind | null {
  const type = field.type.toLowerCase();
  const tokens = field.autocomplete.toLowerCase().split(/\s+/u);
  if (type === "password" || tokens.some((token) => PASSWORD_AUTOCOMPLETE.has(token))) {
    return "password";
  }
  if (tokens.includes("one-time-code")) return "one-time-code";
  if (tokens.some((token) => PAYMENT_AUTOCOMPLETE.test(token))) return "payment";
  const text = spaced(`${field.name} ${field.id} ${field.label}`);
  if (ONE_TIME_WORDS.test(text)) return "one-time-code";
  if (PAYMENT_WORDS.test(text)) return "payment";
  if (PASSWORD_WORDS.test(text)) return "password";
  return null;
}

const RISKY_ACTION =
  /\b(?:buy(?: now)?|purchase|place (?:your |my )?order|pay(?: now)?|checkout|check out|complete (?:order|purchase|payment)|confirm (?:order|purchase|payment|transfer)|send(?: message| email)?|submit|post(?: reply| comment)?|publish|tweet|reply all|delete (?:account|forever)|close account|deactivate|transfer(?: funds| money)?|wire|donate|change (?:password|email)|reset password|save password)\b/iu;

/** Whether pressing this control would submit, send, buy or change an account. */
export function isRiskyClick(target: ClickTargetDescription): boolean {
  if (RISKY_ACTION.test(target.label)) return true;
  // A plain submit button on a sign-in or checkout form says "Continue" or "Next", not what it does.
  return target.submits && target.fields.some((field) => classifySensitiveField(field) !== null);
}

/** A key that types a character, as opposed to moving focus or editing. */
export function isTypingKey(key: string, modifiers: ReadonlyArray<string> = []): boolean {
  if (modifiers.includes("Control") || modifiers.includes("Meta") || modifiers.includes("Alt")) {
    return false;
  }
  return [...key].length === 1;
}

export const SENSITIVE_FIELD_MESSAGE =
  "Blocked: this field takes a password, one-time code or payment detail, and the browser never lets the agent type into one. Ask the user to fill it in themselves, then continue.";

/** One line naming a risky step for the user to approve. The label is the page's own text. */
export const riskyStepSummary = (action: "click" | "enter", label: string) => {
  if (action === "click") {
    return label === "" ? "Click a control that submits or changes an account" : `Click "${label}"`;
  }
  return label === "" ? "Press Enter to submit the form" : `Press Enter on "${label}"`;
};

export const SCRIPT_AND_UPLOAD_MESSAGE =
  "Blocked: page scripts and file uploads are not available in the browser chat. Use the snapshot and the page actions instead.";

// Page-side describers are passed as source: the server compiles without DOM types.
const ATTRIBUTES = `(element) => {
  const text = (value) => String(value ?? "").replace(/\\s+/g, " ").trim().slice(0, 160);
  const labelled = element.getAttribute("aria-labelledby");
  const referenced = labelled
    ? labelled.split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ")
    : "";
  const associated = element.labels ? Array.from(element.labels).map((label) => label.textContent).join(" ") : "";
  return {
    type: text(element.getAttribute("type") ?? element.type),
    autocomplete: text(element.getAttribute("autocomplete")),
    name: text(element.getAttribute("name")),
    id: text(element.id),
    label: text([element.getAttribute("aria-label"), referenced, associated, element.getAttribute("placeholder"), element.getAttribute("title")].filter(Boolean).join(" ")),
  };
}`;

/** Source of a function from an element (or null for the focused one) to a `FieldDescription`, or null. */
export const DESCRIBE_FIELD_SOURCE = `(target) => {
  const describe = ${ATTRIBUTES};
  let element = target ?? document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement) element = element.shadowRoot.activeElement;
  if (!element || !["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName)) return null;
  return describe(element);
}`;

/** Source of a function from an element (or null for the focused one) to a `ClickTargetDescription`. */
export const DESCRIBE_CLICK_SOURCE = `(target) => {
  const describe = ${ATTRIBUTES};
  const element = target ?? document.activeElement;
  if (!element) return null;
  const control = element.closest("button,a,[role=button],[role=link],input,summary,label") ?? element;
  const form = control.form ?? control.closest("form");
  const own = describe(control);
  const label = (control.getAttribute("aria-label") || control.value || control.innerText || control.textContent || control.title || "").replace(/\\s+/g, " ").trim().slice(0, 160);
  const submits = Boolean(form) && control.matches("button:not([type]),button[type=submit],input[type=submit],input[type=image]");
  const fields = form ? Array.from(form.querySelectorAll("input,textarea")).slice(0, 60).map(describe) : [];
  return { label: label || own.label, submits, fields };
}`;
