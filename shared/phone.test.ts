import { describe, expect, test } from 'bun:test';
import {
  editPhoneInput,
  formatPhoneInput,
  formatRejectedPhone,
  formatStoredPhone,
  isStoredPhone,
  normalizePhone,
} from './phone.ts';

describe('formatPhoneInput', () => {
  test('formats digits progressively as ###-###-####', () => {
    expect(formatPhoneInput('')).toBe('');
    expect(formatPhoneInput('720')).toBe('720');
    expect(formatPhoneInput('7207')).toBe('720-7');
    expect(formatPhoneInput('720775')).toBe('720-775');
    expect(formatPhoneInput('7207755')).toBe('720-775-5');
    expect(formatPhoneInput('7207755473')).toBe('720-775-5473');
  });

  test('strips non-digits', () => {
    expect(formatPhoneInput('(720) 775-5473')).toBe('720-775-5473');
    expect(formatPhoneInput('720.775.5473')).toBe('720-775-5473');
    expect(formatPhoneInput('720-775-5473')).toBe('720-775-5473');
    expect(formatPhoneInput('abc')).toBe('');
  });

  test('caps the number at the first 10 digits', () => {
    expect(formatPhoneInput('17207755473')).toBe('172-077-5547');
    expect(formatPhoneInput('1-720-775-5473')).toBe('172-077-5547');
  });
});

describe('formatRejectedPhone', () => {
  test('formats a value made only of digits and phone punctuation', () => {
    expect(formatRejectedPhone('72077')).toBe('720-77');
    expect(formatRejectedPhone('(720) 77.5-5')).toBe('720-775-5');
  });

  test('shows the value as submitted when formatting would drop characters', () => {
    expect(formatRejectedPhone('abc7207755473')).toBe('abc7207755473');
    expect(formatRejectedPhone('720+775')).toBe('720+775');
  });

  test('shows the value as submitted when it has more than 10 digits', () => {
    expect(formatRejectedPhone('1-720-775-5473')).toBe('1-720-775-5473');
  });
});

describe('isStoredPhone', () => {
  test('accepts exactly 10 digits only', () => {
    expect(isStoredPhone('7207755473')).toBe(true);
    expect(isStoredPhone('720775547')).toBe(false);
    expect(isStoredPhone('17207755473')).toBe(false);
    expect(isStoredPhone('720-775-5473')).toBe(false);
  });
});

describe('formatStoredPhone', () => {
  test('formats a stored 10-digit phone number', () => {
    expect(formatStoredPhone('7207755473')).toBe('720-775-5473');
  });

  test('passes empty and unexpected legacy values through unchanged', () => {
    expect(formatStoredPhone(undefined)).toBe('');
    expect(formatStoredPhone('')).toBe('');
    expect(formatStoredPhone('555-12')).toBe('555-12');
    expect(formatStoredPhone('17207755473')).toBe('17207755473');
  });
});

describe('normalizePhone', () => {
  test('normalizes whitespace-only to empty and keeps other characters', () => {
    expect(normalizePhone('   ')).toBe('');
    expect(normalizePhone('abc7207755473')).toBe('abc7207755473');
  });
});

describe('editPhoneInput', () => {
  test('typing a digit inserts the dash and keeps the cursor after the digit', () => {
    expect(
      editPhoneInput({
        previous: '720',
        next: '7207',
        cursor: 4,
        inputType: 'insertText',
      }),
    ).toEqual({ value: '720-7', cursor: 5 });
  });

  test('a mid-number insertion keeps the cursor beside the typed digit', () => {
    expect(
      editPhoneInput({
        previous: '720-775-547',
        next: '7201-775-547',
        cursor: 4,
        inputType: 'insertText',
      }),
    ).toEqual({ value: '720-177-5547', cursor: 5 });
  });

  test('typing an 11th digit into a full number is dropped', () => {
    expect(
      editPhoneInput({
        previous: '720-775-5473',
        next: '720-775-54739',
        cursor: 13,
        inputType: 'insertText',
      }),
    ).toEqual({ value: '720-775-5473', cursor: 12 });
    expect(
      editPhoneInput({
        previous: '720-775-5473',
        next: '7201-775-5473',
        cursor: 4,
        inputType: 'insertText',
      }),
    ).toEqual({ value: '720-775-5473', cursor: 3 });
  });

  test('typing over a selection in a full number replaces it and keeps the first 10 digits', () => {
    expect(
      editPhoneInput({
        previous: '720-775-5473',
        next: '7209775-5473',
        cursor: 4,
        inputType: 'insertText',
        hadSelection: true,
      }),
    ).toEqual({ value: '720-977-5547', cursor: 5 });
  });

  test('typing into a full number at a collapsed caret keeps the existing digits', () => {
    expect(
      editPhoneInput({
        previous: '720-775-5473',
        next: '720-9775-5473',
        cursor: 5,
        inputType: 'insertText',
        hadSelection: false,
      }),
    ).toEqual({ value: '720-775-5473', cursor: 3 });
  });

  test('any insertion into a full number without a selection is dropped', () => {
    for (const inputType of [
      'insertFromPaste',
      'insertReplacementText',
      'insertCompositionText',
      'insertFromDrop',
    ])
      expect(
        editPhoneInput({
          previous: '720-775-5473',
          next: '720-9998-775-5473',
          cursor: 8,
          inputType,
          hadSelection: false,
        }),
      ).toEqual({ value: '720-775-5473', cursor: 3 });
  });

  test('a paste over a selection or into a non-full number keeps the first 10 digits', () => {
    expect(
      editPhoneInput({
        previous: '720-775-5473',
        next: '720-99987-5473',
        cursor: 9,
        inputType: 'insertFromPaste',
        hadSelection: true,
      }),
    ).toEqual({ value: '720-999-8754', cursor: 10 });
    expect(
      editPhoneInput({
        previous: '720-775-547',
        next: '720-775-5479999',
        cursor: 15,
        inputType: 'insertFromPaste',
        hadSelection: false,
      }),
    ).toEqual({ value: '720-775-5479', cursor: 12 });
  });

  test('a mid-number deletion keeps the cursor where the digit was', () => {
    expect(
      editPhoneInput({
        previous: '720-775-5473',
        next: '720-75-5473',
        cursor: 5,
        inputType: 'deleteContentBackward',
      }),
    ).toEqual({ value: '720-755-473', cursor: 5 });
  });

  test('Backspace across an auto-inserted dash deletes the digit before it', () => {
    expect(
      editPhoneInput({
        previous: '720-775-5473',
        next: '720775-5473',
        cursor: 3,
        inputType: 'deleteContentBackward',
        hadSelection: false,
      }),
    ).toEqual({ value: '727-755-473', cursor: 2 });
  });

  test('Delete across an auto-inserted dash deletes the digit after it', () => {
    expect(
      editPhoneInput({
        previous: '720-775-5473',
        next: '720775-5473',
        cursor: 3,
        inputType: 'deleteContentForward',
        hadSelection: false,
      }),
    ).toEqual({ value: '720-755-473', cursor: 4 });
  });

  test('word and soft-line deletes that only remove a dash delete the next digit', () => {
    for (const inputType of ['deleteWordBackward', 'deleteSoftLineBackward'])
      expect(
        editPhoneInput({
          previous: '720-775-5473',
          next: '720775-5473',
          cursor: 3,
          inputType,
          hadSelection: false,
        }),
      ).toEqual({ value: '727-755-473', cursor: 2 });
    for (const inputType of ['deleteWordForward', 'deleteSoftLineForward'])
      expect(
        editPhoneInput({
          previous: '720-775-5473',
          next: '720775-5473',
          cursor: 3,
          inputType,
          hadSelection: false,
        }),
      ).toEqual({ value: '720-755-473', cursor: 4 });
  });

  test('deleting a selected dash removes no digit', () => {
    for (const [inputType, cursor] of [
      ['deleteContentBackward', 3],
      ['deleteContentForward', 4],
    ] as const)
      expect(
        editPhoneInput({
          previous: '720-775',
          next: '720775',
          cursor: 3,
          inputType,
          hadSelection: true,
        }),
      ).toEqual({ value: '720-775', cursor });
  });

  test('correcting a rejected value deletes only the character removed', () => {
    expect(
      editPhoneInput({
        previous: '7207755473x',
        next: '7207755473',
        cursor: 10,
        inputType: 'deleteContentBackward',
        hadSelection: false,
      }),
    ).toEqual({ value: '720-775-5473', cursor: 12 });
    expect(
      editPhoneInput({
        previous: '720 775',
        next: '720775',
        cursor: 3,
        inputType: 'deleteContentForward',
        hadSelection: false,
      }),
    ).toEqual({ value: '720-775', cursor: 4 });
  });

  test('an unknown pre-edit selection keeps the digits when a dash is deleted', () => {
    expect(
      editPhoneInput({
        previous: '720-775',
        next: '720775',
        cursor: 3,
        inputType: 'deleteContentBackward',
      }),
    ).toEqual({ value: '720-775', cursor: 3 });
  });

  test('pasting formatted input formats it with the cursor at the end', () => {
    expect(
      editPhoneInput({
        previous: '',
        next: '(720) 775-5473',
        cursor: 14,
        inputType: 'insertFromPaste',
      }),
    ).toEqual({ value: '720-775-5473', cursor: 12 });
  });

  test('pasting more than 10 digits keeps the first 10', () => {
    for (const next of ['17207755473', '1-720-775-5473'])
      expect(
        editPhoneInput({
          previous: '',
          next,
          cursor: next.length,
          inputType: 'insertFromPaste',
        }),
      ).toEqual({ value: '172-077-5547', cursor: 12 });
  });

  test('letters are dropped without moving the cursor', () => {
    expect(
      editPhoneInput({
        previous: '720-7',
        next: '720-7a',
        cursor: 6,
        inputType: 'insertText',
      }),
    ).toEqual({ value: '720-7', cursor: 5 });
  });
});
