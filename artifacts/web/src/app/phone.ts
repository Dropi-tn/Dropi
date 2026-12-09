// Tunisian phone numbers in the sign-in UI (the API accepts only +216 and 8 digits, #130).

/** "20 123 456", "+216 20123456" or "21620123456" -> "20123456"; null if not 8 digits. */
export function nationalDigits(input: string): string | null {
  let digits = input.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("216")) digits = digits.slice(3);
  return /^[0-9]{8}$/.test(digits) ? digits : null;
}

/** "20123456" -> "+216 20 123 456" */
export const formatPhone = (digits: string) => `+216 ${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5)}`;

/** Wraps text in a left-to-right isolate so numbers keep their order inside Arabic sentences. */
export const ltr = (text: string) => `⁦${text}⁩`;
