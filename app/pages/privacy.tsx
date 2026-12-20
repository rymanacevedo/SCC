import { ButtonLink } from '../ui/button.tsx';
import { PageHeading } from '../ui/heading.tsx';

const topics = [
  {
    title: 'What we keep',
    text: 'Nothing leaves this browser until you choose Save my progress and enter your code. After that we keep your Sign-in email and your saved Resume versions. Unfinished entries and Exports stay on your device.',
  },
  {
    title: 'Who handles it',
    text: 'SCC runs on Cloudflare, which stores saved Resume versions. Resend delivers the email with your code. If you ask for a Suggestion, the answers for that Section go to our AI provider to write it.',
  },
  {
    title: 'How long we keep it',
    text: 'Saved progress is deleted after 6 months without a sign-in or a save. If you sign in and save nothing, your Sign-in email is deleted when you sign out or your session ends. We send no reminder emails.',
  },
  {
    title: 'Deleting it yourself',
    text: 'Delete all saved data removes your Resume versions, your Sign-in email and every signed-in session right away. Cloudflare’s automated backups roll off within 30 days.',
  },
];

export function PrivacyPage() {
  return () => (
    <section className="mx-auto max-w-2xl">
      <PageHeading
        title="Privacy"
        subtitle="What SCC remembers when you save your progress."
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
