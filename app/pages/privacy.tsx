import { ButtonLink } from '../ui/button.tsx';
import { PageHeading } from '../ui/heading.tsx';

const topics = [
  {
    title: 'Building your resume',
    text: 'You can create a resume without signing in. Your drafts and downloaded files stay on your device. If you ask for an AI suggestion, we send the relevant answers to our AI provider to generate it.',
  },
  {
    title: 'Saving your progress',
    text: 'If you choose to save online, we use your email address to verify your identity and help you return to your saved resumes. We use service providers to deliver sign-in codes and store your saved work.',
  },
  {
    title: 'Monitoring the service',
    text: 'When monitoring is enabled, we record new online saves and AI requests using the hour, section names, status and token counts. These records exclude resume text, prompts and account details. We clear records older than 30 days daily.',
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
