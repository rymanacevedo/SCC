export type SkillFixture = {
  label: string;
  prompt: string;
  smoke?: boolean;
};

function job(title: string, employer = '', detail = '') {
  const details = detail ? `<detail1>${detail}</detail1>` : '';
  return `<job><jobTitle>${title}</jobTitle><employer>${employer}</employer><details>${details}</details></job>`;
}

export const skillFixtures: SkillFixture[] = [
  { label: 'janitor', smoke: true, prompt: job('Janitor') },
  { label: 'campus-janitor', prompt: job('Janitor', 'Google') },
  {
    label: 'maintenance',
    prompt: job(
      'Maintenance assistant',
      'North Apartments',
      'Kept track of requests from tenants.',
    ),
  },
  { label: 'cashier', prompt: job('Cashier') },
  {
    label: 'retail',
    smoke: true,
    prompt: job(
      'Sales associate',
      'Corner Shop',
      'Helped shoppers find gifts.',
    ),
  },
  {
    label: 'hospitality',
    prompt: job(
      'Front desk clerk',
      'Lake Hotel',
      'Answered calls and welcomed guests.',
    ),
  },
  {
    label: 'software-engineer',
    prompt: job(
      'Software engineer',
      'Example Software',
      'Reviewed TypeScript changes with teammates.',
    ),
  },
  { label: 'electrician', prompt: job('Electrician') },
  {
    label: 'mechanic',
    prompt: job('Mechanic', 'Town Garage', 'Explained repairs to customers.'),
  },
  {
    label: 'administration',
    prompt: job(
      'Administrative assistant',
      'Central School',
      'Organized appointments.',
    ),
  },
  {
    label: 'manager',
    prompt: job('Manager', 'Market', 'Coached new team members.'),
  },
  {
    label: 'mixed-shifts',
    smoke: true,
    prompt: job('Janitor') + job('Cashier') + job('Warehouse associate'),
  },
  { label: 'career-change', prompt: job('Server') + job('Office assistant') },
  { label: 'vague-title', smoke: true, prompt: job('Helper') },
  {
    label: 'unclear-work',
    prompt: job('N/A', 'Local business', 'Various tasks.'),
  },
];
