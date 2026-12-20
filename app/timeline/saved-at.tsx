import type { Handle } from 'remix/component';

const savedAtFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function SavedAt(handle: Handle<{ createdAt: string }>) {
  return () => {
    const { createdAt } = handle.props;
    return (
      <time dateTime={createdAt}>
        {savedAtFormat.format(new Date(createdAt))}
      </time>
    );
  };
}
