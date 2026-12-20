/**
 * An error text as a public page may show it: an ARN and a 12-digit account number are replaced.
 * The collector stores the text of AWS errors, and those name the role and the account.
 */
export function maskIdentifiers(text: string): string {
  return text.replace(/arn:aws[a-z-]*:[^\s"',)]+/g, '<arn>').replace(/(?<!\d)\d{12}(?!\d)/g, '<account>');
}

/**
 * The name in front of an error text and nothing of its sentence. The collector stores
 * `<name>: <message>`, and a message can hold a private address, a host name of an endpoint or a
 * table name: a page that anyone can read shows the name only.
 */
export function errorName(text: string): string {
  return /^([A-Za-z][A-Za-z0-9]{0,63}):/.exec(text)?.[1] ?? 'Error';
}
