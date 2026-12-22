import { type Handle, on } from 'remix/component';
import { downloadDocument } from '../resume/download.ts';
import type { VariantA } from '../resume/job-research-prototype-variants.tsx';
import type { Outline } from '../resume/outline.ts';
import { Preview } from '../resume/preview.tsx';
import { reportExport } from '../resume/submission.ts';
import { editingPath } from '../steps.ts';
import { SaveDock } from '../timeline/save-dock.tsx';
import { Alert } from '../ui/alert.tsx';
import { Button, ButtonLink } from '../ui/button.tsx';
import { cardClass } from '../ui/card.tsx';
import { PageHeading } from '../ui/heading.tsx';
import type { User } from '../user.ts';
import { JobSearchLink } from './job-search-link.tsx';

export interface ResumeProps {
  outline: Outline;
  user?: User;
  workbench?: {
    component: typeof VariantA;
    user: User;
    usingSampleUser: boolean;
  };
  error?: string;
}

export function ResumePage(handle: Handle<ResumeProps>) {
  let pending = false;
  let exportError = '';
  async function exportDocument(format: 'pdf' | 'docx') {
    if (pending) return;
    pending = true;
    exportError = '';
    void handle.update();
    try {
      const outline = handle.props.outline;
      void reportExport(outline, format);
      let blob: Blob;
      if (format === 'pdf') {
        const { renderPdf } = await import('../resume/pdf.ts');
        blob = renderPdf(outline);
      } else {
        const { renderDocx } = await import('../resume/docx.ts');
        blob = await renderDocx(outline);
      }
      const name =
        outline
          .find((block) => block.kind === 'person-name')
          ?.text.replaceAll(' ', '_') || 'resume';
      downloadDocument(blob, `${name}_resume.${format}`);
    } catch {
      exportError = 'The Export could not be created. Please try again.';
    } finally {
      pending = false;
      void handle.update();
    }
  }
  return () => {
    const { outline, workbench, error } = handle.props;
    if (workbench) {
      const { component: Workbench, user, usingSampleUser } = workbench;
      return (
        <Workbench
          outline={outline}
          user={user}
          usingSampleUser={usingSampleUser}
          exportPending={pending}
          exportError={exportError}
          pageError={error}
          onExport={exportDocument}
        />
      );
    }

    const disabled = pending || !outline.length;
    return (
      <div className="mx-auto max-w-4xl">
        <PageHeading
          title="Preview"
          subtitle="Check your Resume, then export it as a PDF or Word document."
        />
        <div className="flex flex-wrap gap-4">
          {handle.props.user ? (
            <ButtonLink
              href={editingPath(handle.props.user)}
              variant="secondary"
            >
              Back to editing
            </ButtonLink>
          ) : null}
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
          <JobSearchLink />
        </div>
        <p role="status" aria-live="polite" className="mt-2 mb-4 text-sm">
          {pending ? 'Creating Export…' : ''}
        </p>
        {exportError || error ? (
          <div className="mb-4">
            <Alert tone="error">{exportError || error}</Alert>
          </div>
        ) : null}
        <div className={cardClass('outlined', 'p-8')}>
          <Preview outline={outline} />
        </div>
        {handle.props.user ? <SaveDock user={handle.props.user} /> : null}
      </div>
    );
  };
}
