import { ButtonLink } from '../ui/button.tsx';
import { PageHeading } from '../ui/heading.tsx';

const topics = [
  {
    title: 'Building your resume',
    text: 'You can create a resume without signing in. Your drafts and downloaded files stay on your device. If you ask for an AI suggestion, we send the relevant answers to our AI provider to generate it.',
  },
  {
    title: 'Searching for jobs',
    text: 'If you search for jobs, we send job boards only the Colorado area, work arrangement and any role focus you choose. We never send them your resume text, personal details or IP address. To compare openings with your resume, or to brainstorm role ideas, we send the resume sections you select, without your contact details, to our AI provider. We also send it your role focus or any interests you enter. We keep your job search choices, saved openings and role ideas only in this browser tab, until you close it, sign out or open a saved resume.',
  },
  {
    title: 'Opening job and job board links',
    text: "Links to job openings and job boards open third-party sites, which have their own privacy policies. We don't send them your resume. You choose what to share there.",
  },
  {
    title: 'Saving your progress',
    text: 'If you choose to save online, we use your email address to verify your identity and help you return to your saved resumes. We use service providers to deliver sign-in codes and store your saved work.',
  },
  {
    title: 'Monitoring the service',
    text: 'We count distinct exported versions and record AI token usage. Export clicks send the format, a pseudonymous user code and section fingerprints that let us detect edits. We group exports by signed-in account or guest tab. These reports exclude resume text, prompts, emails and files. We clear individual monitoring records older than 30 days daily. We retain anonymous monthly usage statistics for up to 24 completed months plus the current month to understand and improve the service.',
  },
  {
    title: 'Counting job search activity',
    text: 'We keep anonymous totals of job search visits, searches that find openings, saved openings, and clicks on job and fair-chance board links. Saves and job clicks are grouped by how well the opening fits. These totals never include resume text, web addresses, employer names, emails or anything that identifies you. We clear totals older than 30 days daily.',
  },
  {
    title: 'How long we keep your information',
    text: 'We delete saved resumes after a period of inactivity. If you sign in without saving, we delete your sign-in email when your last session ends.',
  },
  {
    title: 'Deleting your data',
    text: 'Choose “Delete all saved data” in your Resume timeline to remove your saved resumes and sign-in email and sign out on all devices. Backup copies expire separately. Files you downloaded stay on your device.',
  },
];

export function PrivacyPage() {
  return () => (
    <section className="mx-auto max-w-2xl">
      <PageHeading
        title="Privacy policy"
        subtitle="How we use your information and what you can control."
      />
      <div className="space-y-6">
        {topics.map(({ title, text }) => (
          <div key={title}>
            <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
            <p className="mt-1 text-gray-700">{text}</p>
          </div>
        ))}
      </div>
      <div className="mt-8">
        <ButtonLink href="/" variant="secondary">
          Return home
        </ButtonLink>
      </div>
    </section>
  );
}
