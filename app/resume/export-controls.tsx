import { type Handle, on } from 'remix/component';
import type { RemixNode } from 'remix/component/jsx-runtime';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import { completionTimer } from './completion-timer.ts';
import { downloadDocument } from './download.ts';
import type { Outline } from './outline.ts';
import { reportExport } from './submission.ts';

interface ExportControlsProps {
  outline: Outline;
  leading?: RemixNode;
  trailing?: RemixNode;
  onExported?: () => void;
}

export function ExportControls(handle: Handle<ExportControlsProps>) {
  let pending = false;
  let exportError = '';
  async function exportDocument(format: 'pdf' | 'docx') {
    if (pending) return;
    pending = true;
    exportError = '';
    void handle.update();
    try {
      const outline = handle.props.outline;
      const durationMinutes = completionTimer.stop();
      void reportExport(outline, format, durationMinutes);
      let blob: Blob;
      if (format === 'pdf') {
        const { renderPdf } = await import('./pdf.ts');
        blob = renderPdf(outline);
      } else {
        const { renderDocx } = await import('./docx.ts');
        blob = await renderDocx(outline);
      }
      const name =
        outline
          .find((block) => block.kind === 'person-name')
          ?.text.replaceAll(' ', '_') || 'resume';
      downloadDocument(blob, `${name}_resume.${format}`);
      handle.props.onExported?.();
    } catch {
      exportError = 'The Export could not be created. Please try again.';
    } finally {
      pending = false;
      void handle.update();
    }
  }
  return () => {
    const { outline, leading, trailing } = handle.props;
    const disabled = pending || !outline.length;
    return (
      <div>
        <div className="flex flex-wrap gap-4">
          {leading}
          <Button
            disabled={disabled}
            mix={on('click', () => exportDocument('pdf'))}
          >
            Export PDF
          </Button>
          <Button
            disabled={disabled}
            mix={on('click', () => exportDocument('docx'))}
          >
            Export DOCX
          </Button>
          {trailing}
        </div>
        <p role="status" aria-live="polite" className="mt-2 mb-4 text-sm">
          {pending ? 'Creating Export…' : ''}
        </p>
        {exportError ? (
          <div className="mb-4">
            <Alert tone="error">{exportError}</Alert>
          </div>
        ) : null}
      </div>
    );
  };
}
