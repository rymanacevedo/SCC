import { type Handle, on } from 'remix/component';
import { Button } from '../ui/button.tsx';
import { TextLink } from '../ui/link.tsx';
import { JOBS_PAGE } from './paths.ts';

export function NextStepCallout(handle: Handle<{ onDismiss: () => void }>) {
  return () => (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md bg-blue-50 px-4 py-3">
      <TextLink href={JOBS_PAGE} className="font-medium">
        Next step: Find matching jobs
      </TextLink>
      <Button
        variant="outline"
        mix={on('click', () => handle.props.onDismiss())}
      >
        Dismiss
      </Button>
    </div>
  );
}
