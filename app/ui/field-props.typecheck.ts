import type { InputMask } from '../../shared/input-mask.ts';
import type { FieldProps } from './field.tsx';

declare const mask: InputMask;
const base = { name: 'phone', label: 'Phone', mask };

export const onlyPlainInputFieldsAcceptAMask: FieldProps[] = [
  { ...base, type: 'tel' },
  // @ts-expect-error a textarea can't take a mask
  { ...base, textarea: true },
  // @ts-expect-error a select can't take a mask
  { ...base, options: [] },
  // @ts-expect-error a month input can't take a mask
  { ...base, type: 'month' },
];
