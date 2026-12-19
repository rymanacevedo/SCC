import { describe, expect, test } from 'bun:test';
import {
  editPhoneInput,
  formatPhoneInput,
  formatStoredPhone,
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

  test('strips non-digits and caps at 10 digits', () => {
    expect(formatPhoneInput('(720) 775-5473')).toBe('720-775-5473');
    expect(formatPhoneInput('720.775.5473')).toBe('720-775-5473');
    expect(formatPhoneInput('720-775-5473')).toBe('720-775-5473');
    expect(formatPhoneInput('72077554739999')).toBe('720-775-5473');
    expect(formatPhoneInput('abc')).toBe('');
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
  test('strips standard phone punctuation', () => {
    for (const input of [
      '720-775-5473',
      '(720) 775-5473',
      '720 775 5473',
      '720.775.5473',
      '7207755473',
    ])
      expect(normalizePhone(input)).toBe('7207755473');
  });

  test('normalizes whitespace-only to empty and keeps other characters', () => {
    expect(normalizePhone('   ')).toBe('');
    expect(normalizePhone('abc7207755473')).toBe('abc7207755473');
  });
});

describe('editPhoneInput', () => {
  test('typing a digit inserts the dash and keeps the cursor after the digit', () => {
    expect(editPhoneInput('720', '7207', 4)).toEqual({
      value: '720-7',
      cursor: 5,
    });
  });

  test('a mid-number insertion keeps the cursor beside the typed digit', () => {
    expect(editPhoneInput('720-775-547', '7201-775-547', 4)).toEqual({
      value: '720-177-5547',
      cursor: 5,
    });
  });

  test('a mid-number deletion keeps the cursor where the digit was', () => {
    expect(
      editPhoneInput('720-775-5473', '720-75-5473', 5, 'deleteContentBackward'),
    ).toEqual({ value: '720-755-473', cursor: 5 });
  });

  test('Backspace across an auto-inserted dash deletes the digit before it', () => {
    expect(
      editPhoneInput('720-775-5473', '720775-5473', 3, 'deleteContentBackward'),
    ).toEqual({ value: '727-755-473', cursor: 2 });
  });

  test('Delete across an auto-inserted dash deletes the digit after it', () => {
    expect(
      editPhoneInput('720-775-5473', '720775-5473', 3, 'deleteContentForward'),
    ).toEqual({ value: '720-755-473', cursor: 3 });
  });

  test('pasting formatted input formats and caps it with the cursor at the end', () => {
    expect(editPhoneInput('', '(720) 775-5473', 14)).toEqual({
      value: '720-775-5473',
      cursor: 12,
    });
    expect(editPhoneInput('', '1-720-775-5473', 14)).toEqual({
      value: '172-077-5547',
      cursor: 12,
    });
  });

  test('letters are dropped without moving the cursor', () => {
    expect(editPhoneInput('720-7', '720-7a', 6)).toEqual({
      value: '720-7',
      cursor: 5,
    });
  });
});
