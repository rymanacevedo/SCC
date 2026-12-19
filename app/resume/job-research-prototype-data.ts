// THROWAWAY PROTOTYPE DATA FOR ISSUE #273 (resume-based job research).
// Stubbed in-memory data and helpers so all UI variants can be explored without a live job API.

import type { User } from '../user.ts';

export type WorkModePreference = 'any' | 'remote' | 'hybrid' | 'onsite';
export type ResearchOutcomeMode =
  | 'matches'
  | 'no-results'
  | 'source-unavailable';
export type ResearchPhase =
  | 'idle'
  | 'searching'
  | 'results'
  | 'empty'
  | 'error';

export interface SharedResumeFields {
  experience: boolean;
  skills: boolean;
  education: boolean;
  summary: boolean;
}

export interface JobSearchPreferences {
  location: string;
  workMode: WorkModePreference;
  targetRole: string;
  radiusMiles: '15' | '25' | '50' | 'any';
}

export interface JobMatch {
  id: string;
  title: string;
  employer: string;
  location: string;
  workMode: 'Remote' | 'Hybrid' | 'On-site';
  compensation: string;
  source: string;
  sourceUrl: string;
  checkedAt: string;
  fitLevel: 'Strong fit' | 'Good fit' | 'Stretch fit';
  matchedSkills: string[];
  matchedExperience: string;
  whyItFits: string;
  qualificationGaps: string[];
  gapActionSection?: 'skills' | 'experience' | 'education' | 'summary';
  sourceNote: string;
}

export interface ResumeResearchProfile {
  candidateName: string;
  defaultLocation: string;
  primaryRole: string;
  experienceHighlights: string[];
  skills: string[];
  educationSummary: string;
  summaryText: string;
  excludedPrivateFields: string[];
}

export const COLORADO_AREAS = [
  'All of Colorado',
  'Denver Metro',
  'Boulder / Broomfield',
  'Colorado Springs',
  'Fort Collins / Northern CO',
  'Pueblo',
  'Grand Junction',
] as const;

export const SAMPLE_PROTOTYPE_USER: User = {
  info: {
    firstName: 'Jordan',
    lastName: 'Morales',
    city: 'Denver',
    state: 'CO',
    zipCode: '80202',
    phone: '303-555-0194',
    email: 'jordan.morales@example.com',
  },
  summary: {
    summary:
      'Detail-oriented Operations & Customer Support Coordinator with 4+ years of experience managing inventory workflows, resolving escalated customer inquiries, and training new team members in fast-paced service environments.',
  },
  skills: {
    expertRecommended: [
      'Customer Support',
      'Inventory Management',
      'Scheduling',
      'Microsoft Excel',
      'Team Training',
    ],
    other: ['Zendesk', 'Order Fulfillment', 'Bilingual (Spanish)'],
  },
  experience: [
    {
      jobId: 'proto-job-1',
      jobTitle: 'Operations & Support Lead',
      employer: 'Front Range Logistics Co.',
      city: 'Denver',
      state: 'CO',
      startDate: '2023-03',
      currentlyEmployed: true,
      details: [
        'Coordinated daily dispatch and order-tracking updates for 180+ commercial deliveries per week.',
        'Resolved billing and shipment escalations in Zendesk with a 96% customer satisfaction rating.',
        'Trained 9 new support associates on inventory reconciliation and QA checklists.',
      ],
    },
    {
      jobId: 'proto-job-2',
      jobTitle: 'Customer Service Representative',
      employer: 'Mile High Home Supply',
      city: 'Lakewood',
      state: 'CO',
      startDate: '2021-01',
      endDate: '2023-02',
      currentlyEmployed: false,
      details: [
        'Assisted 45+ daily phone and walk-in customers with product orders, returns, and delivery scheduling.',
        'Maintained daily Excel stock sheets to flag low-inventory items before weekend rushes.',
      ],
    },
  ],
  education: [
    {
      educationId: 'proto-edu-1',
      schoolName: 'Community College of Denver',
      educationLevel: 'Associates',
      degree: 'Business Administration',
      location: 'Denver, CO',
      graduationDate: '2020-05',
      currentlyEnrolled: false,
    },
  ],
};

export function buildResumeResearchProfile(user: User): ResumeResearchProfile {
  const candidateName = user.info
    ? `${user.info.firstName} ${user.info.lastName}`.trim()
    : 'Your Resume';
  const defaultLocation =
    user.info?.state?.toUpperCase() === 'CO' && user.info.city
      ? `${user.info.city}, CO`
      : 'Denver Metro';
  const primaryRole =
    user.experience?.[0]?.jobTitle?.trim() || 'Operations & Support';
  const experienceHighlights = (user.experience ?? []).map(
    (job) =>
      `${job.jobTitle} at ${job.employer}${job.details?.length ? ` (${job.details.length} bullets)` : ''}`,
  );
  const skills = [
    ...(user.skills?.expertRecommended ?? []),
    ...(user.skills?.other ?? []),
  ];
  const educationSummary =
    user.education
      ?.map((entry) =>
        [entry.educationLevel, entry.degree, entry.schoolName]
          .filter(Boolean)
          .join(' — '),
      )
      .filter(Boolean)
      .join('; ') || 'No education listed';
  const summaryText = user.summary?.summary?.trim() || 'No summary listed';

  const excludedPrivateFields: string[] = [];
  if (user.info?.firstName || user.info?.lastName)
    excludedPrivateFields.push('Full name');
  if (user.info?.email) excludedPrivateFields.push('Email address');
  if (user.info?.phone) excludedPrivateFields.push('Phone number');
  if (user.info?.zipCode) excludedPrivateFields.push('ZIP code');
  if (!excludedPrivateFields.length)
    excludedPrivateFields.push('Contact details (name, email, phone)');

  return {
    candidateName,
    defaultLocation,
    primaryRole,
    experienceHighlights,
    skills,
    educationSummary,
    summaryText,
    excludedPrivateFields,
  };
}

export function defaultPreferences(
  profile: ResumeResearchProfile,
): JobSearchPreferences {
  const location = profile.defaultLocation.toLowerCase().includes('denver')
    ? 'Denver Metro'
    : 'All of Colorado';
  return {
    location,
    workMode: 'any',
    targetRole: '',
    radiusMiles: '25',
  };
}

export function defaultSharedFields(): SharedResumeFields {
  return {
    experience: true,
    skills: true,
    education: true,
    summary: true,
  };
}

export function describeSharedPayload(
  profile: ResumeResearchProfile,
  shared: SharedResumeFields,
  preferences: JobSearchPreferences,
): { sent: string[]; withheld: string[] } {
  const sent: string[] = [];
  const withheld: string[] = [...profile.excludedPrivateFields];

  if (shared.experience) {
    sent.push(
      profile.experienceHighlights.length
        ? `Job titles & work bullets (${profile.experienceHighlights.length} roles)`
        : 'Work experience (none entered)',
    );
  } else {
    withheld.push('Work experience');
  }

  if (shared.skills) {
    sent.push(
      profile.skills.length
        ? `Skills (${profile.skills.slice(0, 4).join(', ')}${profile.skills.length > 4 ? ` +${profile.skills.length - 4} more` : ''})`
        : 'Skills (none entered)',
    );
  } else {
    withheld.push('Skills');
  }

  if (shared.education) {
    sent.push(`Education (${profile.educationSummary})`);
  } else {
    withheld.push('Education');
  }

  if (shared.summary) {
    sent.push('Professional summary');
  } else {
    withheld.push('Professional summary');
  }

  sent.push(
    `Search preferences (${preferences.location || 'Any location'}, ${workModeLabel(preferences.workMode)})`,
  );

  return { sent, withheld };
}

export function workModeLabel(mode: WorkModePreference): string {
  switch (mode) {
    case 'remote':
      return 'Remote only';
    case 'hybrid':
      return 'Hybrid';
    case 'onsite':
      return 'On-site';
    default:
      return 'Remote, hybrid, or on-site';
  }
}

function checkedTimestamp(minutesAgo: number): string {
  const date = new Date(Date.now() - minutesAgo * 60_000);
  return `Checked ${date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} today`;
}

export function generateStubJobMatches(
  profile: ResumeResearchProfile,
  preferences: JobSearchPreferences,
): JobMatch[] {
  const area = preferences.location.trim() || 'All of Colorado';
  const localCity =
    area === 'All of Colorado'
      ? 'Denver, CO'
      : area === 'Denver Metro'
        ? 'Denver, CO'
        : area === 'Boulder / Broomfield'
          ? 'Boulder, CO'
          : area === 'Fort Collins / Northern CO'
            ? 'Fort Collins, CO'
            : area.includes(', CO')
              ? area
              : `${area}, CO`;
  const topSkills = profile.skills.length
    ? profile.skills
    : ['Customer Support', 'Scheduling', 'Microsoft Excel', 'Operations'];
  const skill = (index: number, fallback: string) =>
    topSkills[index % topSkills.length] ?? fallback;
  const latestRole = profile.primaryRole || 'Operations & Support';

  const allMatches: JobMatch[] = [
    {
      id: 'job-1',
      title: 'Customer Operations Coordinator',
      employer: 'Front Range Freight & Parcel',
      location: `${localCity} (Hybrid — 2 days/wk)`,
      workMode: 'Hybrid',
      compensation: '$56,000 – $64,000 / yr',
      source: 'Greenhouse',
      sourceUrl:
        'https://boards.greenhouse.io/example/jobs/co-customer-ops-coordinator',
      checkedAt: checkedTimestamp(2),
      fitLevel: 'Strong fit',
      matchedSkills: [
        skill(0, 'Customer Support'),
        skill(1, 'Inventory Management'),
        skill(3, 'Microsoft Excel'),
      ],
      matchedExperience: latestRole,
      whyItFits: `Directly builds on your ${latestRole} background—combining shipment escalation handling, daily reporting, and cross-team coordination in Colorado.`,
      qualificationGaps: [],
      sourceNote:
        'Direct Colorado employer job board listing (prototype stub).',
    },
    {
      id: 'job-2',
      title: 'Remote Client Support Specialist (Tier 2)',
      employer: 'PeakView Health Systems',
      location: 'Remote (Colorado)',
      workMode: 'Remote',
      compensation: '$54,000 – $62,000 / yr',
      source: 'Lever',
      sourceUrl: 'https://jobs.lever.co/example/co-remote-client-support-tier2',
      checkedAt: checkedTimestamp(4),
      fitLevel: 'Strong fit',
      matchedSkills: [
        skill(0, 'Customer Support'),
        skill(4, 'Team Training'),
        skill(5, 'Zendesk'),
      ],
      matchedExperience: latestRole,
      whyItFits:
        'Highlights your escalated ticket resolution, onboarding experience, and written communication for Colorado-based care teams.',
      qualificationGaps: [
        'Listing mentions Salesforce Service Cloud as a preferred tool (not currently listed in your Skills).',
      ],
      gapActionSection: 'skills',
      sourceNote:
        'Colorado employer careers portal via Lever (prototype stub).',
    },
    {
      id: 'job-3',
      title: 'Inventory & Fulfillment Supervisor',
      employer: 'Rocky Mountain Medical Supply',
      location:
        area === 'All of Colorado' || area === 'Denver Metro'
          ? 'Aurora, CO (On-site)'
          : `${localCity} (On-site)`,
      workMode: 'On-site',
      compensation: '$60,000 – $68,000 / yr',
      source: 'Company Careers',
      sourceUrl:
        'https://careers.example.com/jobs/co-inventory-fulfillment-supervisor',
      checkedAt: checkedTimestamp(7),
      fitLevel: 'Good fit',
      matchedSkills: [
        skill(1, 'Inventory Management'),
        skill(2, 'Scheduling'),
        skill(6, 'Order Fulfillment'),
      ],
      matchedExperience: latestRole,
      whyItFits:
        'Matches your stock tracking, scheduling, and new-hire QA checklist training in a higher-responsibility shift lead role.',
      qualificationGaps: [
        'Requires forklift certification or willingness to complete certification within 30 days.',
        'Prefers 2+ years of direct people-management experience (your resume shows peer training rather than formal supervision).',
      ],
      gapActionSection: 'experience',
      sourceNote:
        'Direct Colorado employer listing verified on careers page (prototype stub).',
    },
    {
      id: 'job-4',
      title: 'Service Desk Operations Analyst',
      employer: 'Colorado CivicGrid Utilities',
      location: 'Remote (Colorado — Mountain Time)',
      workMode: 'Remote',
      compensation: '$64,000 – $72,000 / yr',
      source: 'Colorado State & Public Board',
      sourceUrl: 'https://www.usajobs.gov/job/example-co-service-desk-analyst',
      checkedAt: checkedTimestamp(9),
      fitLevel: 'Stretch fit',
      matchedSkills: [
        skill(3, 'Microsoft Excel'),
        skill(0, 'Customer Support'),
      ],
      matchedExperience: latestRole,
      whyItFits:
        'Values your Excel tracking and ticket triage experience, with structured Colorado public-sector onboarding.',
      qualificationGaps: [
        'Asks for basic SQL or BI dashboard reporting experience.',
        'Prefers a Bachelor’s degree or 5+ years equivalent operations analysis.',
      ],
      gapActionSection: 'skills',
      sourceNote: 'Colorado public job board listing (prototype stub).',
    },
    {
      id: 'job-5',
      title: 'Branch Operations & Scheduling Associate',
      employer: 'Centennial Fleet Services',
      location:
        area === 'All of Colorado' || area === 'Denver Metro'
          ? 'Lakewood, CO (On-site)'
          : `${localCity} (On-site)`,
      workMode: 'On-site',
      compensation: '$25 – $28 / hr',
      source: 'Ashby',
      sourceUrl: 'https://jobs.ashbyhq.com/example/co-branch-ops-scheduling',
      checkedAt: checkedTimestamp(11),
      fitLevel: 'Good fit',
      matchedSkills: [
        skill(2, 'Scheduling'),
        skill(0, 'Customer Support'),
        skill(7, 'Bilingual (Spanish)'),
      ],
      matchedExperience: latestRole,
      whyItFits:
        'Strong overlap with front-line customer scheduling, vendor follow-ups, and fast daily turnaround.',
      qualificationGaps: [
        'Requires rotating Saturday morning coverage (8am – 12pm).',
      ],
      gapActionSection: 'summary',
      sourceNote: 'Colorado employer ATS listing via Ashby (prototype stub).',
    },
  ];

  const filteredByMode = allMatches.filter((job) => {
    if (preferences.workMode === 'any') return true;
    if (preferences.workMode === 'remote') return job.workMode === 'Remote';
    if (preferences.workMode === 'hybrid') return job.workMode === 'Hybrid';
    return job.workMode === 'On-site';
  });

  const roleNeedle = preferences.targetRole.trim().toLowerCase();
  if (!roleNeedle) return filteredByMode;

  return filteredByMode.filter(
    (job) =>
      job.title.toLowerCase().includes(roleNeedle) ||
      job.whyItFits.toLowerCase().includes(roleNeedle) ||
      job.matchedSkills.some((s) => s.toLowerCase().includes(roleNeedle)),
  );
}
