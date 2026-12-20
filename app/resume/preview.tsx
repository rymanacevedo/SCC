import type { Handle } from 'remix/component';
import { hrefWithReturn, stepPath } from '../steps.ts';
import { TextLink } from '../ui/link.tsx';
import type { Block, Outline } from './outline.ts';

const editPaths = {
  info: stepPath('info'),
  experience: stepPath('experience-summary'),
  education: stepPath('education-summary'),
  skills: stepPath('skills'),
  summary: stepPath('summary'),
};
function PreviewBlock(handle: Handle<{ block: Block }>) {
  return () => {
    const { kind, text } = handle.props.block;
    switch (kind) {
      case 'person-name':
        return (
          <h1 className="text-2xl font-bold text-center my-4 text-gray-900">
            {text}
          </h1>
        );
      case 'section-title':
        return <h2 className="text-xl font-semibold text-gray-900">{text}</h2>;
      case 'job-heading':
        return <h3 className="text-lg font-semibold text-gray-900">{text}</h3>;
      case 'contact-line':
        return <p className="text-center my-2 leading-normal">{text}</p>;
      case 'spacer':
        return (
          <p className="my-2 leading-normal" aria-hidden="true">
            <br />
          </p>
        );
      default:
        return (
          <p className="my-2 leading-normal whitespace-pre-wrap">
            {kind === 'bullet' ? '• ' : ''}
            {text}
          </p>
        );
    }
  };
}
// `readOnly` drops the links back to the Builder pages, for a Resume that is
// not the one being edited (a saved Resume version).
export function Preview(
  handle: Handle<{ outline: Outline; readOnly?: boolean }>,
) {
  return () => (
    <article aria-label="Resume Preview">
      {handle.props.outline.map((block, index, blocks) => (
        <div>
          {!handle.props.readOnly &&
            blocks[index - 1]?.section !== block.section && (
              <div className="flex justify-end">
                <TextLink
                  href={hrefWithReturn(
                    editPaths[block.section],
                    stepPath('resume'),
                  )}
                >
                  Edit{' '}
                  {block.section === 'info'
                    ? 'Info'
                    : block.section.charAt(0).toUpperCase() +
                      block.section.slice(1)}
                </TextLink>
              </div>
            )}
          <PreviewBlock block={block} />
        </div>
      ))}
    </article>
  );
}
