import { type Handle, on } from 'remix/component';
import type { JobSearchResume } from '../../shared/schemas/jobs.ts';
import {
  ROLE_IDEA_INTERESTS_MAX_LENGTH,
  type RoleIdea,
} from '../../shared/schemas/role-ideas.ts';
import { brainstormRoleIdeas } from '../api.ts';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import {
  canRetryJobSearch,
  type JobSearchFailure,
  jobSearchFailure,
  ROLE_IDEAS_FAILURE_MESSAGES,
} from './failure.ts';

/** What the user typed and got back. The Split Workbench owns it. */
export interface RoleBrainstorm {
  interests: string;
  /** Undefined until a brainstorm has answered. */
  ideas: readonly RoleIdea[] | undefined;
}

interface BrainstormRoleIdeasProps {
  open: boolean;
  onToggle: () => void;
  brainstorm: RoleBrainstorm;
  onChange: (change: Partial<RoleBrainstorm>) => void;
  onPick: (idea: RoleIdea) => void;
  /** The chosen Sections; undefined while they cannot be sent. */
  resume: JobSearchResume | undefined;
  interestsId: string;
  /** The element that says why `resume` is missing. */
  guidanceId: string;
}

/** Owns only the request in flight, so a brainstorm never touches a search. */
export function BrainstormRoleIdeas(handle: Handle<BrainstormRoleIdeasProps>) {
  let generating = false;
  let failure: JobSearchFailure | undefined;

  async function generate() {
    const { resume, brainstorm } = handle.props;
    if (!resume || generating) return;
    generating = true;
    failure = undefined;
    void handle.update();
    const result = await brainstormRoleIdeas(
      { interests: brainstorm.interests.trim() || undefined, resume },
      handle.signal,
    );
    if (handle.signal.aborted) return;
    generating = false;
    if (result.ok) handle.props.onChange({ ideas: result.value.ideas });
    else failure = jobSearchFailure(result);
    void handle.update();
  }

  return () => {
    const {
      open,
      onToggle,
      brainstorm: { interests, ideas },
      onChange,
      onPick,
      resume,
      interestsId,
      guidanceId,
    } = handle.props;
    const panelId = `${handle.id}-panel`;
    const disabled = generating || !resume;
    const describedBy = resume ? undefined : guidanceId;
    return (
      <div className="rounded-lg border border-dashed border-slate-300 bg-white">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          className="w-full cursor-pointer rounded-lg px-4 py-2.5 text-left text-sm font-medium text-slate-700 hover:text-slate-950"
          mix={on('click', () => onToggle())}
        >
          <span aria-hidden="true">{open ? '▾ ' : '▸ '}</span>
          Brainstorm role ideas
        </button>
        <div id={panelId} hidden={!open}>
          {open ? (
            <div className="space-y-3 px-4 pb-4 text-sm text-slate-700">
              <p>
                See other kinds of work your skills could carry over to. These
                are ideas to search for, not live openings.
              </p>
              <div>
                <label htmlFor={interestsId} className="block font-medium">
                  Interests (optional)
                </label>
                <input
                  id={interestsId}
                  type="text"
                  autoComplete="off"
                  maxLength={ROLE_IDEA_INTERESTS_MAX_LENGTH}
                  value={interests}
                  placeholder="e.g. hands-on work, cars, being outdoors"
                  className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 shadow-xs"
                  mix={[
                    on('input', (event) =>
                      onChange({ interests: event.currentTarget.value }),
                    ),
                    // Enter would otherwise submit the search form around it.
                    on('keydown', (event) => {
                      if (event.key !== 'Enter' || event.isComposing) return;
                      event.preventDefault();
                      void generate();
                    }),
                  ]}
                />
              </div>
              <Button
                variant="outline"
                disabled={disabled}
                aria-describedby={describedBy}
                mix={on('click', () => void generate())}
              >
                {generating ? 'Generating…' : 'Generate role ideas'}
              </Button>
              {failure ? (
                <Alert tone="error">
                  <p>{ROLE_IDEAS_FAILURE_MESSAGES[failure]}</p>
                  {canRetryJobSearch(failure) ? (
                    <Button
                      variant="outline"
                      className="mt-3 bg-white"
                      disabled={disabled}
                      aria-describedby={describedBy}
                      mix={on('click', () => void generate())}
                    >
                      Retry role ideas
                    </Button>
                  ) : null}
                </Alert>
              ) : null}
              <div role="status">
                {ideas?.length === 0 ? (
                  <p>
                    We couldn't find role ideas this time. Try adding interests,
                    or match using more of your Resume.
                  </p>
                ) : null}
                {ideas?.length ? (
                  <p>
                    Pick an idea to put it in Role focus. You can edit it before
                    you search.
                  </p>
                ) : null}
              </div>
              {ideas?.length ? (
                <ul aria-label="Role ideas" className="space-y-2">
                  {ideas.map((idea) => (
                    <li key={`${idea.title}:${idea.whyItTransfers}`}>
                      <button
                        type="button"
                        className="w-full cursor-pointer rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-left transition-colors hover:border-slate-400"
                        mix={on('click', () => onPick(idea))}
                      >
                        <span className="block font-medium text-slate-900">
                          {idea.title}
                        </span>
                        <span className="block">{idea.whyItTransfers}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    );
  };
}
