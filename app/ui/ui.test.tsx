import { afterEach, expect, test } from 'bun:test';
import { type Handle, on } from 'remix/component';
import { renderToString } from 'remix/component/server';
import { render } from 'remix/component/test';
import type { InputMask } from '../../shared/input-mask.ts';
import { phoneMask } from '../../shared/phone.ts';
import { Alert } from './alert.tsx';
import { Button, ButtonLink, buttonClass } from './button.tsx';
import { Card } from './card.tsx';
import { Checkbox } from './checkbox.tsx';
import { Chip } from './chip.tsx';
import { Field, type FieldProps } from './field.tsx';
import { PageHeading } from './heading.tsx';
import { Spinner } from './spinner.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});
function mount(node: JSX.Element) {
  const view = render(node);
  cleanups.push(view.cleanup);
  return view;
}

test('each button variant keeps the old design classes', () => {
  expect(buttonClass('primary')).toContain('bg-blue-600');
  expect(buttonClass('secondary')).toContain('bg-white');
  expect(buttonClass('outline')).toContain('border-slate-300');
  expect(buttonClass('dark')).toContain('bg-slate-900');
  expect(buttonClass('primary')).toContain('disabled:bg-gray-300');
  expect(buttonClass('primary', 'ml-auto')).toEndWith(' ml-auto');
});

test('Button defaults to a non-submitting primary button and forwards mix and disabled', async () => {
  let clicks = 0;
  const view = mount(
    <Button
      disabled={false}
      mix={on('click', () => {
        clicks++;
      })}
    >
      Add
    </Button>,
  );
  const button = view.$('button') as HTMLButtonElement;
  expect(button.type).toBe('button');
  expect(button.className).toBe(buttonClass('primary'));
  await view.act(() => button.click());
  expect(clicks).toBe(1);
  const disabled = await renderToString(
    <Button type="submit" variant="dark" disabled>
      Save
    </Button>,
  );
  expect(disabled).toContain('type="submit"');
  expect(disabled).toContain('disabled');
  expect(disabled).toContain('bg-slate-900');
});

test('ButtonLink is a link styled as a button', async () => {
  const html = await renderToString(
    <ButtonLink href="/info" variant="secondary">
      Previous
    </ButtonLink>,
  );
  expect(html).toContain('<a');
  expect(html).toContain('href="/info"');
  expect(html).toContain(buttonClass('secondary'));
  const large = buttonClass('primary', undefined, 'lg');
  expect(large).toContain('px-8 py-4 text-lg');
  expect(large).not.toContain('px-4');
  expect(large).not.toContain('shadow-md');
});

test('an invalid Field shows red Field error text wired to the control', async () => {
  const html = await renderToString(
    <Field name="email" label="Email" value="x" errors={['Invalid email']} />,
  );
  expect(html).toContain('aria-invalid="true"');
  expect(html).toContain('aria-describedby="email-error"');
  expect(html).toContain('border-red-500');
  expect(html).toMatch(
    /id="email-error" role="alert" class="[^"]*text-red-600/,
  );
  expect(html).toContain('Invalid email');
  const valid = await renderToString(
    <Field name="email" label="Email" value="a@b.co" />,
  );
  expect(valid).not.toContain('aria-invalid');
  expect(valid).not.toContain('border-red-500');
  expect(valid).not.toContain('role="alert"');
});

test('a select Field marks the current value and offers a placeholder', async () => {
  const html = await renderToString(
    <Field
      name="state"
      label="State"
      value="TX"
      placeholder="Select a state"
      options={[
        { value: 'CA', label: 'California' },
        { value: 'TX', label: 'Texas' },
      ]}
    />,
  );
  expect(html).toContain('<option value="">Select a state</option>');
  expect(html).toContain('<option value="CA">California</option>');
  expect(html).toMatch(/<option value="TX" selected[^>]*>Texas<\/option>/);
  expect(html).toContain('for="state"');
});

test('a month Field can be disabled and is then greyed out', async () => {
  const html = await renderToString(
    <Field
      name="endDate"
      label="End Date"
      type="month"
      value="2024-06"
      disabled
    />,
  );
  expect(html).toMatch(/<input id="endDate"[^>]*\sdisabled[\s=/>]/);
  expect(html).toContain('type="month"');
  expect(html).toContain('value="2024-06"');
  expect(html).toContain('disabled:bg-gray-100');
  expect(
    await renderToString(<Field name="city" label="City" value="" />),
  ).not.toMatch(/\sdisabled[\s=/>]/);
});

test('a Checkbox keeps its label wired and reports each toggle', async () => {
  const toggles: boolean[] = [];
  const view = mount(
    <Checkbox
      name="currentlyEnrolled"
      label="I am currently studying here"
      defaultChecked
      onToggle={(checked) => toggles.push(checked)}
    />,
  );
  const box = view.$('#currentlyEnrolled') as HTMLInputElement;
  expect(box.checked).toBe(true);
  expect(view.$('label[for="currentlyEnrolled"]')?.textContent).toBe(
    'I am currently studying here',
  );
  await view.act(() => box.click());
  expect(toggles).toEqual([false]);
});

test('a textarea Field hands its element to capture', () => {
  let captured: HTMLTextAreaElement | undefined;
  mount(
    <Field
      name="summary"
      label="Summary"
      value="Hello"
      textarea
      capture={(node) => {
        captured = node;
      }}
    />,
  );
  expect(captured?.value).toBe('Hello');
});

test('a masked Field formats its value and each edit through the mask', async () => {
  const view = mount(
    <Field name="phone" label="Phone" value="7207755473" mask={phoneMask} />,
  );
  const input = view.$('#phone') as HTMLInputElement;
  expect(input.value).toBe('720-775-5473');
  const edit = async (
    value: string,
    selection: [number, number],
    cursor: number,
    inputType: string,
  ) => {
    input.setSelectionRange(...selection);
    input.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, inputType }),
    );
    input.value = value;
    input.setSelectionRange(cursor, cursor);
    await view.act(() => {
      input.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType }),
      );
    });
  };
  await edit('720775-5473', [3, 4], 3, 'deleteContentBackward');
  expect(input.value).toBe('720-775-5473');
  expect(input.selectionStart).toBe(3);
  await edit('720775-5473', [4, 4], 3, 'deleteContentBackward');
  expect(input.value).toBe('727-755-473');
  await edit('1-720-775-5473', [0, 11], 14, 'insertFromPaste');
  expect(input.value).toBe('172-077-5547');
});

test('a Field follows its current mask when the mask prop changes', async () => {
  const upperMask: InputMask = {
    format: (value) => value.toUpperCase(),
    formatRejected: (value) => value.toUpperCase(),
    edit: ({ next, cursor }) => ({ value: next.toUpperCase(), cursor }),
  };
  let showMask!: (mask: InputMask | undefined) => Promise<unknown>;
  function Host(handle: Handle) {
    let mask: InputMask | undefined;
    showMask = (next) => {
      mask = next;
      return handle.update();
    };
    return () =>
      mask ? (
        <Field name="contact" label="Contact" mask={mask} />
      ) : (
        <Field name="contact" label="Contact" />
      );
  }
  const view = mount(<Host />);
  const type = async (value: string) => {
    const input = view.$('#contact') as HTMLInputElement;
    input.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText' }),
    );
    input.value = value;
    input.setSelectionRange(value.length, value.length);
    await view.act(() => {
      input.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText' }),
      );
    });
    return input.value;
  };
  expect(await type('7207a')).toBe('7207a');
  await view.act(() => showMask(phoneMask));
  expect(await type('7207')).toBe('720-7');
  await view.act(() => showMask(upperMask));
  expect(await type('abc')).toBe('ABC');
  await view.act(() => showMask(undefined));
  expect(await type('7207a')).toBe('7207a');
});

test('a masked Field replaces a selected dash with the typed digit', async () => {
  const view = mount(
    <Field name="phone" label="Phone" value="7207755473" mask={phoneMask} />,
  );
  const input = view.$('#phone') as HTMLInputElement;
  input.setSelectionRange(3, 4);
  input.dispatchEvent(
    new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText' }),
  );
  input.value = '7209775-5473';
  input.setSelectionRange(4, 4);
  await view.act(() => {
    input.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText' }),
    );
  });
  expect(input.value).toBe('720-977-5547');
  expect(input.selectionStart).toBe(5);
});

test('a masked Field on an input without a text selection still formats edits', async () => {
  const view = mount(
    <Field name="contact" label="Contact" type="email" mask={phoneMask} />,
  );
  const input = view.$('#contact') as HTMLInputElement;
  input.setSelectionRange = () => {
    throw new DOMException('No selection on email', 'InvalidStateError');
  };
  const errors: unknown[] = [];
  const onError = (event: ErrorEvent) => {
    errors.push(event.error);
    event.preventDefault();
  };
  window.addEventListener('error', onError);
  input.value = '7207';
  try {
    await view.act(() => {
      input.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText' }),
      );
    });
  } finally {
    window.removeEventListener('error', onError);
  }
  expect(errors).toEqual([]);
  expect(input.value).toBe('720-7');
});

test('a masked Field leaves IME composition alone and masks once it ends', async () => {
  const view = mount(<Field name="phone" label="Phone" mask={phoneMask} />);
  const input = view.$('#phone') as HTMLInputElement;
  const compose = async (value: string, isComposing: boolean) => {
    const inputType = 'insertCompositionText';
    input.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, inputType, isComposing }),
    );
    input.value = value;
    input.setSelectionRange(value.length, value.length);
    await view.act(() => {
      input.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType, isComposing }),
      );
    });
  };
  input.dispatchEvent(
    new CompositionEvent('compositionstart', { bubbles: true }),
  );
  await compose('7207', true);
  expect(input.value).toBe('7207');
  await compose('72077', false);
  expect(input.value).toBe('72077');
  await view.act(() => {
    input.dispatchEvent(
      new CompositionEvent('compositionend', { bubbles: true, data: '72077' }),
    );
  });
  expect(input.value).toBe('720-77');
  expect(input.selectionStart).toBe(6);
});

test('a masked Field without beforeinput keeps the digits when a selected dash is deleted', async () => {
  const view = mount(
    <Field name="phone" label="Phone" value="7207755473" mask={phoneMask} />,
  );
  const input = view.$('#phone') as HTMLInputElement;
  input.setSelectionRange(3, 4);
  input.value = '720775-5473';
  input.setSelectionRange(3, 3);
  await view.act(() => {
    input.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'deleteContentBackward',
      }),
    );
  });
  expect(input.value).toBe('720-775-5473');
  expect(input.selectionStart).toBe(3);
});

test('a masked Field without beforeinput lets repeated Delete step past a dash', async () => {
  const view = mount(
    <Field name="phone" label="Phone" value="7207755473" mask={phoneMask} />,
  );
  const input = view.$('#phone') as HTMLInputElement;
  const forwardDelete = async () => {
    const caret = input.selectionStart ?? 0;
    input.value = input.value.slice(0, caret) + input.value.slice(caret + 1);
    input.setSelectionRange(caret, caret);
    await view.act(() => {
      input.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          inputType: 'deleteContentForward',
        }),
      );
    });
  };
  input.setSelectionRange(3, 3);
  await forwardDelete();
  expect(input.value).toBe('720-775-5473');
  expect(input.selectionStart).toBe(4);
  await forwardDelete();
  expect(input.value).toBe('720-755-473');
  expect(input.selectionStart).toBe(4);
});

test('PageHeading renders the title and an optional subtitle', async () => {
  const html = await renderToString(
    <PageHeading title="Tell us" subtitle="Basics first." />,
  );
  expect(html).toContain('<h1');
  expect(html).toContain('Basics first.');
  expect(await renderToString(<PageHeading title="Only" />)).not.toContain(
    '<p',
  );
});

test('a Chip offers a labelled remove button only when removable', async () => {
  let removed = 0;
  const view = mount(
    <Chip
      onRemove={() => {
        removed++;
      }}
      removeLabel="Remove Leadership"
    >
      Leadership
    </Chip>,
  );
  const remove = view.$('button[aria-label="Remove Leadership"]');
  await view.act(() => (remove as HTMLButtonElement).click());
  expect(removed).toBe(1);
  expect(await renderToString(<Chip>Static</Chip>)).not.toContain('<button');
});

test('Card, Alert and Spinner render their variants', async () => {
  expect(await renderToString(<Card>Entry</Card>)).toContain('border');
  expect(await renderToString(<Card variant="raised">Panel</Card>)).toContain(
    'shadow',
  );
  const error = await renderToString(<Alert tone="error">Form error</Alert>);
  expect(error).toContain('role="alert"');
  expect(error).toContain('bg-rose-50');
  const tips = await renderToString(
    <Alert tone="tips" title="Writing Tips">
      Keep it short
    </Alert>,
  );
  expect(tips).not.toContain('role="alert"');
  expect(tips).toContain('Writing Tips');
  const spinner = await renderToString(
    <Spinner label="Loading Suggestions…" />,
  );
  expect(spinner).toContain('role="status"');
  expect(spinner).toContain('Loading Suggestions…');
  expect(spinner).toContain('animate-spin');
});

test('only a plain input Field accepts a mask', () => {
  const base = { name: 'phone', label: 'Phone', mask: phoneMask };
  const masked: FieldProps[] = [
    { ...base, type: 'tel' },
    // @ts-expect-error a textarea can't take a mask
    { ...base, textarea: true },
    // @ts-expect-error a select can't take a mask
    { ...base, options: [] },
    // @ts-expect-error a month input can't take a mask
    { ...base, type: 'month' },
  ];
  expect(masked).toHaveLength(4);
});
