import type { Handle } from 'remix/component';

const paths = {
  add: 'M7 12h10M12 7v10',
  search: 'M15 11a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM14 14l3.5 3.5',
};

interface ActionIconProps {
  name: keyof typeof paths;
}

export function ActionIcon(handle: Handle<ActionIconProps>) {
  return () => (
    <svg
      aria-hidden="true"
      className="size-6 shrink-0 rounded-full bg-blue-600 text-white"
      fill="none"
      viewBox="0 0 24 24"
    >
      <path
        d={paths[handle.props.name]}
        stroke="currentColor"
        strokeWidth="2"
      />
    </svg>
  );
}
