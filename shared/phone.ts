const PHONE_DIGITS = 10;

export interface PhoneEdit {
  value: string;
  cursor: number;
}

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

export function formatPhoneInput(value: string): string {
  return formatDigits(digitsOf(value).slice(0, PHONE_DIGITS));
}

export function formatStoredPhone(value: string | undefined): string {
  if (!value) return '';
  return /^\d{10}$/.test(value) ? formatDigits(value) : value;
}

export function normalizePhone(value: string): string {
  return value.trim() ? value.replace(/[\s().-]/g, '') : '';
}

export function editPhoneInput(
  previous: string,
  next: string,
  cursor: number,
  inputType?: string,
): PhoneEdit {
  let digits = digitsOf(next);
  let before = digitsOf(next.slice(0, cursor)).length;
  if (digits === digitsOf(previous)) {
    if (inputType === 'deleteContentBackward' && before > 0) {
      digits = digits.slice(0, before - 1) + digits.slice(before);
      before--;
    } else if (inputType === 'deleteContentForward') {
      digits = digits.slice(0, before) + digits.slice(before + 1);
    }
  }
  const value = formatDigits(digits.slice(0, PHONE_DIGITS));
  return {
    value,
    cursor: positionAfterDigits(value, Math.min(before, PHONE_DIGITS)),
  };
}

export const phoneMask = { format: formatPhoneInput, edit: editPhoneInput };
