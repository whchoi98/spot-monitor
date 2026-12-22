import { en } from './en.js';
import { ko } from './ko.js';

export { en, ko };

export type Lang = 'ko' | 'en';
export type MessageKey = keyof typeof ko;
export type MessageParams = Record<string, string | number>;

export const LANGS: readonly Lang[] = ['ko', 'en'];
/** Each language in its own words, for the language switch. These are names, not translated text. */
export const LANG_NAMES: Readonly<Record<Lang, string>> = { ko: '한국어', en: 'English' };

const MESSAGES: Record<Lang, Record<MessageKey, string>> = { ko, en };

export function isLang(value: unknown): value is Lang {
  return value === 'ko' || value === 'en';
}

/**
 * The text of a key with each {name} replaced; a name without a value stays as written. A key
 * without a text comes back as it is: a key built from a code of the server can be one this
 * screen was loaded too early to know, and a screen that shows the key is still a screen.
 */
export function translate(lang: Lang, key: MessageKey, params?: MessageParams): string {
  const text: string | undefined = Object.hasOwn(MESSAGES[lang], key) ? MESSAGES[lang][key] : undefined;
  if (text === undefined) return key;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(params, name) ? String(params[name]) : whole));
}
