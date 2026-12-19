import type { Handle } from 'remix/component';
import { phoneMask } from '../../shared/phone.ts';
import { usStates } from '../../shared/usStates.ts';
import {
  BuilderField,
  BuilderLayout,
  type BuilderPageProps,
} from '../builder/layout.tsx';
import type { FieldProps } from '../ui/field.tsx';

const fields: readonly Pick<
  FieldProps,
  'name' | 'label' | 'type' | 'options' | 'placeholder' | 'mask'
>[] = [
  { name: 'firstName', label: 'First Name' },
  { name: 'lastName', label: 'Last Name' },
  { name: 'city', label: 'City' },
  {
    name: 'state',
    label: 'State',
    options: usStates,
    placeholder: 'Select a state',
  },
  { name: 'zipCode', label: 'Zip Code' },
  { name: 'phone', label: 'Phone', type: 'tel', mask: phoneMask },
  { name: 'email', label: 'Email', type: 'email' },
];
export function InfoPage(handle: Handle<BuilderPageProps>) {
  return () => (
    <BuilderLayout
      {...handle.props}
      step="info"
      title="Tell us a bit about yourself"
      subtitle="Let's start with your basic information."
    >
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        {fields.map((field) => (
          <BuilderField
            {...field}
            values={handle.props.values}
            errors={handle.props.errors}
          />
        ))}
      </div>
    </BuilderLayout>
  );
}
