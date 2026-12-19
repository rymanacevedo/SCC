import { type Handle, on, ref } from 'remix/component';
import type { RemixNode } from 'remix/component/jsx-runtime';
import type { InputMask } from '../../shared/input-mask.ts';
import { classes } from './classes.ts';

export interface FieldOption {
  value: string;
  label: string;
}

interface FieldBaseProps {
  name: string;
  label: string;
  value?: string;
  errors?: readonly string[];
  type?: 'text' | 'tel' | 'email' | 'month';
  disabled?: boolean;
  options?: readonly FieldOption[];
  placeholder?: string;
  textarea?: boolean;
  capture?: (element: HTMLTextAreaElement) => void;
}

/** Only a plain text-like input takes a mask; textarea, select and month can't. */
interface MaskedInputProps {
  type?: 'text' | 'tel' | 'email';
  options?: undefined;
  textarea?: false;
  capture?: undefined;
  mask: InputMask;
}

export type FieldProps = FieldBaseProps &
  (MaskedInputProps | { mask?: undefined });

/** Field props without the per-render value and errors, keeping the union. */
export type FieldConfig = FieldProps extends infer Props
  ? Props extends FieldProps
    ? Omit<Props, 'value' | 'errors'>
    : never
  : never;

const control = 'mt-1 block w-full border px-3 py-3 text-lg shadow-sm';
const disabledControl =
  'disabled:cursor-not-allowed disabled:bg-gray-100 disabled:opacity-50';

export function controlClass(
  kind: 'input' | 'select' | 'textarea',
  invalid: boolean,
): string {
  const shape =
    kind === 'textarea'
      ? 'mt-1 block w-full rounded-md border p-3 shadow-sm'
      : control;
  return classes(
    shape,
    disabledControl,
    kind === 'select' && 'bg-white text-gray-900',
    invalid ? 'border-red-500' : kind === 'select' && 'border-gray-300',
  );
}

/** Input types whose setSelectionRange doesn't throw (HTML spec). */
const SELECTABLE_TYPES = new Set(['text', 'tel', 'search', 'url', 'password']);

function inputMaskMixins(mask: InputMask) {
  let previous = '';
  let hadSelection: boolean | undefined;
  const capture = (input: HTMLInputElement) => {
    previous = input.value;
    hadSelection = input.selectionStart !== input.selectionEnd;
  };
  const apply = (input: HTMLInputElement, inputType: string) => {
    const edit = mask.edit({
      previous,
      next: input.value,
      cursor: input.selectionStart ?? input.value.length,
      inputType,
      hadSelection,
    });
    input.value = edit.value;
    if (SELECTABLE_TYPES.has(input.type))
      input.setSelectionRange(edit.cursor, edit.cursor);
    previous = edit.value;
    hadSelection = undefined;
  };
  // Rewriting the value mid-composition breaks the IME, so composition
  // updates pass through and the mask runs once on compositionend, against
  // the value from before the composition started.
  const composing = (event: InputEvent) =>
    event.isComposing || event.inputType === 'insertCompositionText';
  return [
    ref((node: HTMLInputElement) => {
      previous = node.value;
    }),
    on<HTMLInputElement, 'compositionstart'>('compositionstart', (event) => {
      capture(event.currentTarget);
    }),
    on<HTMLInputElement, 'compositionend'>('compositionend', (event) => {
      apply(event.currentTarget, 'insertCompositionText');
    }),
    on<HTMLInputElement, 'beforeinput'>('beforeinput', (event) => {
      if (!composing(event)) capture(event.currentTarget);
    }),
    on<HTMLInputElement, 'input'>('input', (event) => {
      if (!composing(event)) apply(event.currentTarget, event.inputType);
    }),
  ];
}

export function Field(handle: Handle<FieldProps>) {
  const { mask } = handle.props;
  const maskMixins = mask ? inputMaskMixins(mask) : undefined;
  return () => {
    const {
      name,
      label,
      value = '',
      errors,
      type = 'text',
      options,
      placeholder,
      textarea,
      capture,
      disabled,
    } = handle.props;
    const invalid = Boolean(errors?.length);
    const attributes = {
      id: name,
      name,
      'aria-invalid': invalid ? ('true' as const) : undefined,
      'aria-describedby': invalid ? `${name}-error` : undefined,
      disabled,
    };
    let input: RemixNode;
    if (textarea) {
      input = (
        <textarea
          {...attributes}
          rows={8}
          defaultValue={value}
          placeholder={placeholder}
          className={controlClass('textarea', invalid)}
          mix={ref((node) => {
            capture?.(node);
          })}
        />
      );
    } else if (options) {
      input = (
        <select {...attributes} className={controlClass('select', invalid)}>
          <option value="" selected={!value}>
            {placeholder ?? 'Select an option'}
          </option>
          {options.map((option) => (
            <option
              key={option.value}
              value={option.value}
              selected={value === option.value}
            >
              {option.label}
            </option>
          ))}
        </select>
      );
    } else if (type === 'month') {
      input = (
        <input
          {...attributes}
          type="month"
          defaultValue={value}
          className={controlClass('input', invalid)}
        />
      );
    } else {
      input = (
        <input
          {...attributes}
          type={type}
          list={undefined}
          defaultValue={
            mask
              ? invalid
                ? mask.formatRejected(value)
                : mask.format(value)
              : value
          }
          placeholder={placeholder}
          className={controlClass('input', invalid)}
          mix={maskMixins}
        />
      );
    }
    return (
      <div>
        <label
          htmlFor={name}
          className="block text-sm font-medium text-gray-700"
        >
          {label}
        </label>
        {input}
        {invalid ? <FieldError id={`${name}-error`} errors={errors} /> : null}
      </div>
    );
  };
}

export function FieldError(
  handle: Handle<{ id: string; errors?: readonly string[] }>,
) {
  return () => (
    <p id={handle.props.id} role="alert" className="mt-1 text-sm text-red-600">
      {handle.props.errors?.join(' ')}
    </p>
  );
}
