import type { InputMask, MaskChange, MaskEdit } from './input-mask.ts';

const PHONE_DIGITS = 10;
/** Separators a typed phone number may contain besides its digits. */
const PHONE_PUNCTUATION = /[\s().-]/g;

function stripPunctuation(value: string): string {
  return value.replace(PHONE_PUNCTUATION, '');
}

const BACKWARD_DELETES = new Set([
  'deleteContentBackward',
  'deleteWordBackward',
  'deleteSoftLineBackward',
]);
const FORWARD_DELETES = new Set([
  'deleteContentForward',
  'deleteWordForward',
  'deleteSoftLineForward',
]);

function digitsOf(value: string): string {
  return value.replace(/\D/g, '');
}

function formatDigits(digits: string): string {
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
}

function positionAfterDigits(value: string, count: number): number {
  if (count <= 0) return 0;
  let seen = 0;
  for (let index = 0; index < value.length; index++) {
    if (/\d/.test(value[index]) && ++seen === count) return index + 1;
  }
  return value.length;
}

/** Whether the edit removed only an auto-inserted dash from a canonical masked value. */
function removedMaskDash(previous: string, next: string, cursor: number) {
  return (
    previous === formatPhoneInput(previous) &&
    previous[cursor] === '-' &&
    next === previous.slice(0, cursor) + previous.slice(cursor + 1)
  );
}

/**
 * Whether an insertion into a full number keeps the existing digits instead
 * of capping. Typing always does; other insertions (paste, drop, autocorrect,
 * IME) only when nothing was known to be selected, so a paste over a
 * selection, or where the selection is unknown, still keeps the first 10.
 */
function keepsFullNumber(
  inputType: string | undefined,
  hadSelection: boolean | undefined,
) {
  if (inputType === 'insertText') return true;
  return Boolean(inputType?.startsWith('insert')) && hadSelection === false;
}

export function isStoredPhone(value: string): boolean {
  return value.length === PHONE_DIGITS && /^\d+$/.test(value);
}

export function formatPhoneInput(value: string): string {
  return formatDigits(digitsOf(value).slice(0, PHONE_DIGITS));
}

export function formatRejectedPhone(value: string): string {
  return /^\d*$/.test(stripPunctuation(value)) &&
    digitsOf(value).length <= PHONE_DIGITS
    ? formatPhoneInput(value)
    : value;
}

export function formatStoredPhone(value: string | undefined): string {
  if (!value) return '';
  return isStoredPhone(value) ? formatDigits(value) : value;
}

export function normalizePhone(value: string): string {
  return value.trim() ? stripPunctuation(value) : '';
}

export function editPhoneInput({
  previous,
  next,
  cursor,
  inputType,
  hadSelection,
}: MaskChange): MaskEdit {
  const previousDigits = digitsOf(previous);
  let digits = digitsOf(next);
  let digitsBeforeCursor = digitsOf(next.slice(0, cursor)).length;
  if (
    keepsFullNumber(inputType, hadSelection) &&
    previousDigits.length >= PHONE_DIGITS &&
    digits.length > previousDigits.length
  ) {
    digitsBeforeCursor -= digits.length - previousDigits.length;
    digits = previousDigits;
  } else if (
    hadSelection === false &&
    removedMaskDash(previous, next, cursor)
  ) {
    if (BACKWARD_DELETES.has(inputType ?? '') && digitsBeforeCursor > 0) {
      digits =
        digits.slice(0, digitsBeforeCursor - 1) +
        digits.slice(digitsBeforeCursor);
      digitsBeforeCursor--;
    } else if (FORWARD_DELETES.has(inputType ?? '')) {
      digits =
        digits.slice(0, digitsBeforeCursor) +
        digits.slice(digitsBeforeCursor + 1);
    }
  }
  const value = formatDigits(digits.slice(0, PHONE_DIGITS));
  let caret = positionAfterDigits(
    value,
    Math.min(digitsBeforeCursor, PHONE_DIGITS),
  );
  // A forward delete leaves the caret after a dash so the next Delete
  // reaches a digit instead of the same restored dash.
  if (FORWARD_DELETES.has(inputType ?? '') && value[caret] === '-') caret++;
  return { value, cursor: caret };
}

export const phoneMask: InputMask = {
  format: formatStoredPhone,
  formatRejected: formatRejectedPhone,
  edit: editPhoneInput,
};
