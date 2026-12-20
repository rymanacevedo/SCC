/**
 * THROWAWAY PROTOTYPE — In-memory state store for Personal History UI variants.
 * Three variants of Save my progress (Builder & Preview) and Continue my resume
 * + Resume timeline, switchable via ?variant=A|B|C on existing app routes.
 * No persistence: everything lives in memory (sessionStorage holds only the active User).
 */
import {
  type Drafts,
  type Envelope,
  type Section,
  STORAGE_KEY,
  STORAGE_VERSION,
  type User,
  userStorage,
} from './user.ts';

export const ALL_SECTIONS: readonly Section[] = [
  'info',
  'experience',
  'education',
  'skills',
  'summary',
] as const;

export const SECTION_LABELS: Record<Section, string> = {
  info: 'Info',
  experience: 'Experience',
  education: 'Education',
  skills: 'Skills',
  summary: 'Summary',
};

export interface ResumeVersion {
  id: string;
  savedAt: string;
  description: string;
  addedSections: Section[];
  updatedSections: Section[];
  user: User;
}

export interface PrototypeAccount {
  email: string;
  timeline: ResumeVersion[];
}

export interface MagicLink {
  id: string;
  email: string;
  purpose: 'save-progress' | 'continue-resume';
  status: 'active' | 'used' | 'expired' | 'superseded';
  createdAt: string;
  snapshot: User | null;
  returnPath: string | null;
}

export interface PrototypeEvent {
  tone: 'info' | 'ok' | 'warn' | 'error';
  title: string;
  detail: string;
}

export interface PendingConflict {
  email: string;
  localUser: User;
}

export interface PersonalHistoryPrototypeState {
  signedInEmail: string | null;
  accounts: Record<string, PrototypeAccount>;
  inbox: MagicLink[];
  lastSavedSnapshotJson: string | null;
  pendingConflict: PendingConflict | null;
  selectedVersionId: string | null;
  lastEvent: PrototypeEvent;
}

const MAYA_V1_USER: User = {
  info: {
    firstName: 'Maya',
    lastName: 'Lin',
    city: 'Denver',
    state: 'CO',
    zipCode: '80202',
    phone: '303-555-0148',
    email: 'maya@example.com',
  },
  experience: [
    {
      jobId: 'maya-job-1',
      jobTitle: 'Customer Support Lead',
      employer: 'Northstar Logistics',
      city: 'Denver',
      state: 'CO',
      startDate: '2022-03',
      currentlyEmployed: true,
      details: [
        'Led a 6-person support desk handling 240+ weekly customer shipments and billing inquiries.',
        'Cut average ticket resolution time from 18 hours to 6 hours by introducing reusable troubleshooting guides.',
      ],
    },
  ],
};

const MAYA_V2_USER: User = {
  ...MAYA_V1_USER,
  education: [
    {
      educationId: 'maya-edu-1',
      educationLevel: 'Bachelors',
      schoolName: 'Colorado State University',
      degree: 'B.A. Communication Studies',
      location: 'Fort Collins, CO',
      graduationDate: '2020',
      currentlyEnrolled: false,
    },
  ],
  skills: {
    expertRecommended: [
      'Customer Escalation',
      'Team Coaching',
      'Process Documentation',
    ],
    other: ['Zendesk', 'Inventory Coordination', 'Bilingual (Mandarin)'],
  },
  summary: {
    summary:
      'Customer Support Lead with 5+ years guiding front-line service teams, streamlining support workflows, and turning difficult customer issues into lasting relationships.',
  },
};

export const SAMPLE_BUILDER_USER: User = {
  info: {
    firstName: 'Sam',
    lastName: 'Rivera',
    city: 'Aurora',
    state: 'CO',
    zipCode: '80012',
    phone: '720-555-0192',
    email: 'sam@example.com',
  },
  experience: [
    {
      jobId: 'sam-job-1',
      jobTitle: 'Operations Coordinator',
      employer: 'Harbor Supply Co.',
      city: 'Denver',
      state: 'CO',
      startDate: '2023-01',
      currentlyEmployed: true,
      details: [
        'Coordinated daily warehouse receiving schedules and vendor deliveries across 3 regional routes.',
        'Maintained 99.2% inventory accuracy across weekly cycle counts.',
      ],
    },
  ],
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  const email = normalizeEmail(raw);
  const at = email.indexOf('@');
  return at > 0 && email.indexOf('.', at + 2) > at + 1 && !email.includes(' ');
}

export function completedSections(user: User): Section[] {
  return ALL_SECTIONS.filter((section) => {
    const value = user[section];
    if (Array.isArray(value)) return value.length > 0;
    return value !== undefined;
  });
}

export function isResumeComplete(user: User): boolean {
  return completedSections(user).length === ALL_SECTIONS.length;
}

export function nextResumeLandingPath(user: User): string {
  if (!user.info) return '/info';
  if (!user.experience?.length) return '/experience';
  if (!user.education?.length) return '/education-level';
  if (!user.skills) return '/skills';
  if (!user.summary) return '/summary';
  return '/resume';
}

export function readCurrentEnvelope(): { user: User; drafts: Drafts } {
  const stored = userStorage.read();
  if (!stored.ok) return { user: {}, drafts: {} };
  return { user: stored.value.user, drafts: stored.value.drafts };
}

function replaceBrowserUser(user: User) {
  if (typeof window === 'undefined') return;
  const envelope: Envelope = {
    version: STORAGE_VERSION,
    timestamp: new Date().toISOString(),
    user: clone(user),
    drafts: {},
  };
  window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(envelope));
}

function nowLabel(): string {
  const now = new Date();
  return now.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function describeVersionDiff(
  previous: User | null,
  next: User,
): {
  description: string;
  addedSections: Section[];
  updatedSections: Section[];
} {
  const nextList = completedSections(next);
  const statusTag = isResumeComplete(next) ? 'complete' : 'incomplete';
  if (!previous) {
    return {
      description: `Saved ${nextList.map((s) => SECTION_LABELS[s]).join(', ')} (${statusTag})`,
      addedSections: nextList,
      updatedSections: [],
    };
  }
  const prevList = completedSections(previous);
  const added = nextList.filter((s) => !prevList.includes(s));
  const removed = prevList.filter((s) => !nextList.includes(s));
  const updated = nextList.filter(
    (s) =>
      prevList.includes(s) &&
      JSON.stringify(previous[s]) !== JSON.stringify(next[s]),
  );
  const parts: string[] = [];
  if (added.length)
    parts.push(`Added ${added.map((s) => SECTION_LABELS[s]).join(', ')}`);
  if (updated.length)
    parts.push(`Updated ${updated.map((s) => SECTION_LABELS[s]).join(', ')}`);
  if (removed.length)
    parts.push(`Missing ${removed.map((s) => SECTION_LABELS[s]).join(', ')}`);
  return {
    description: parts.length
      ? `${parts.join('; ')} (${statusTag})`
      : `Saved snapshot (${statusTag})`,
    addedSections: added,
    updatedSections: updated,
  };
}

function createSeededState(): PersonalHistoryPrototypeState {
  return {
    signedInEmail: null,
    accounts: {
      'maya@example.com': {
        email: 'maya@example.com',
        timeline: [
          {
            id: 'v1',
            savedAt: 'Dec 10, 9:15 AM',
            description: 'Saved Info, Experience (incomplete)',
            addedSections: ['info', 'experience'],
            updatedSections: [],
            user: clone(MAYA_V1_USER),
          },
          {
            id: 'v2',
            savedAt: 'Dec 14, 4:40 PM',
            description: 'Added Education, Skills, Summary (complete)',
            addedSections: ['education', 'skills', 'summary'],
            updatedSections: [],
            user: clone(MAYA_V2_USER),
          },
        ],
      },
    },
    inbox: [],
    lastSavedSnapshotJson: null,
    pendingConflict: null,
    selectedVersionId: null,
    lastEvent: {
      tone: 'info',
      title: 'Prototype ready',
      detail:
        'Try Save my progress in the Builder/Preview, or Continue my resume on the homepage with maya@example.com.',
    },
  };
}

let state: PersonalHistoryPrototypeState = createSeededState();
let linkCounter = 1;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function appendVersion(account: PrototypeAccount, user: User): ResumeVersion {
  const prev = account.timeline.at(-1)?.user ?? null;
  const diff = describeVersionDiff(prev, user);
  const version: ResumeVersion = {
    id: `v${account.timeline.length + 1}`,
    savedAt: nowLabel(),
    description: diff.description,
    addedSections: diff.addedSections,
    updatedSections: diff.updatedSections,
    user: clone(user),
  };
  account.timeline.push(version);
  return version;
}

function issueLink(
  params: Pick<MagicLink, 'email' | 'purpose' | 'snapshot' | 'returnPath'>,
): MagicLink {
  for (const existing of state.inbox) {
    if (existing.status === 'active' && existing.email === params.email) {
      existing.status = 'superseded';
    }
  }
  const link: MagicLink = {
    id: `ML-${linkCounter++}`,
    email: params.email,
    purpose: params.purpose,
    status: 'active',
    createdAt: nowLabel(),
    snapshot: params.snapshot ? clone(params.snapshot) : null,
    returnPath: params.returnPath,
  };
  state.inbox.unshift(link);
  return link;
}

export const personalHistoryStore = {
  getState(): PersonalHistoryPrototypeState {
    return state;
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  notifyExternalChange() {
    emit();
  },

  hasUnsavedChanges(user: User): boolean {
    if (completedSections(user).length === 0) return false;
    if (!state.lastSavedSnapshotJson) return true;
    return JSON.stringify(user) !== state.lastSavedSnapshotJson;
  },

  getSignedInAccount(): PrototypeAccount | null {
    if (!state.signedInEmail) return null;
    return state.accounts[state.signedInEmail] ?? null;
  },

  triggerSaveProgress(
    returnPath: string,
  ):
    | { ok: true; savedVersion?: ResumeVersion; alreadyUpToDate?: boolean }
    | { ok: false; reason: 'empty' | 'needs-email'; suggestedEmail?: string } {
    const { user, drafts } = readCurrentEnvelope();
    const sections = completedSections(user);
    const activeDraft = drafts.experience
      ? 'Experience'
      : drafts.education
        ? 'Education'
        : null;

    if (sections.length === 0) {
      state.lastEvent = {
        tone: 'error',
        title: 'Nothing to save yet',
        detail: activeDraft
          ? `Complete at least one Section before saving. Your unfinished ${activeDraft} Draft is not part of the User yet.`
          : 'Complete at least one Section before saving your progress.',
      };
      emit();
      return { ok: false, reason: 'empty' };
    }

    if (!state.signedInEmail) {
      const suggestedEmail = user.info?.email ?? '';
      state.lastEvent = {
        tone: activeDraft ? 'warn' : 'info',
        title: 'Email requested for Save my progress',
        detail: activeDraft
          ? `First time asking for an email. Note: your unfinished ${activeDraft} Draft won't be included unless finished.`
          : 'First time SCC asks for an email — only because Save my progress was selected.',
      };
      emit();
      return { ok: false, reason: 'needs-email', suggestedEmail };
    }

    if (!this.hasUnsavedChanges(user)) {
      state.lastEvent = {
        tone: 'info',
        title: 'Already up to date',
        detail: `No new changes since the last Resume version saved for ${state.signedInEmail}.`,
      };
      emit();
      return { ok: true, alreadyUpToDate: true };
    }

    const email = state.signedInEmail;
    if (!state.accounts[email]) {
      state.accounts[email] = { email, timeline: [] };
    }
    const version = appendVersion(state.accounts[email], user);
    state.lastSavedSnapshotJson = JSON.stringify(user);
    state.selectedVersionId = version.id;
    state.lastEvent = {
      tone: activeDraft ? 'warn' : 'ok',
      title: `Saved ${version.id} immediately (no email prompt)`,
      detail: activeDraft
        ? `Saved "${version.description}" to ${email}'s Resume timeline on ${returnPath}. Unfinished ${activeDraft} Draft was not included.`
        : `Saved "${version.description}" straight to ${email}'s Resume timeline.`,
    };
    emit();
    return { ok: true, savedVersion: version };
  },

  requestSaveMagicLink(
    rawEmail: string,
    returnPath: string,
  ):
    | { ok: true; link: MagicLink; existingVersions: number }
    | { ok: false; error: string } {
    if (!isValidEmail(rawEmail)) {
      return { ok: false, error: 'Enter a valid email address.' };
    }
    const { user } = readCurrentEnvelope();
    if (completedSections(user).length === 0) {
      return { ok: false, error: 'Finish a section first.' };
    }
    const email = normalizeEmail(rawEmail);
    const existingVersions = state.accounts[email]?.timeline.length ?? 0;
    const link = issueLink({
      email,
      purpose: 'save-progress',
      snapshot: user,
      returnPath,
    });
    state.lastEvent = {
      tone: existingVersions > 0 ? 'warn' : 'ok',
      title: `Sent magic link ${link.id} to ${email}`,
      detail:
        existingVersions > 0
          ? `${email} already has ${existingVersions} saved Resume version(s). Their timeline stays untouched until ${link.id} is opened.`
          : `Staged your current Resume snapshot on ${link.id}. Open it in the Prototype Inbox bar above to verify and save.`,
    };
    emit();
    return { ok: true, link, existingVersions };
  },

  requestSignInMagicLink(
    rawEmail: string,
  ):
    | { ok: true; neutralMessage: string; linkSent: boolean; link?: MagicLink }
    | { ok: false; error: string } {
    if (!isValidEmail(rawEmail)) {
      return { ok: false, error: 'Enter a valid email address.' };
    }
    const email = normalizeEmail(rawEmail);
    const neutralMessage = `If we have a saved resume for ${email}, we sent a sign-in link.`;
    const account = state.accounts[email];

    if (!account || account.timeline.length === 0) {
      state.lastEvent = {
        tone: 'warn',
        title: 'Neutral message shown (no saved Resume found)',
        detail: `No Resume timeline exists for ${email}. Showing a neutral message avoids revealing which emails have saved Resumes.`,
      };
      emit();
      return { ok: true, neutralMessage, linkSent: false };
    }

    const link = issueLink({
      email,
      purpose: 'continue-resume',
      snapshot: null,
      returnPath: null,
    });
    state.lastEvent = {
      tone: 'ok',
      title: `Sent sign-in magic link ${link.id} to ${email}`,
      detail: `Found ${account.timeline.length} saved Resume version(s). Click "Open ${link.id}" in the Prototype Inbox bar above.`,
    };
    emit();
    return { ok: true, neutralMessage, linkSent: true, link };
  },

  openMagicLink(linkId: string): { ok: boolean; navigateTo?: string } {
    const link = state.inbox.find((item) => item.id === linkId);
    if (!link) {
      state.lastEvent = {
        tone: 'error',
        title: 'Magic link not found',
        detail: 'Request a new magic link to continue.',
      };
      emit();
      return { ok: false };
    }
    if (link.status !== 'active') {
      state.lastEvent = {
        tone: 'error',
        title: `${link.id} is ${link.status}`,
        detail:
          link.status === 'expired'
            ? 'This magic link expired. Request a fresh link to continue.'
            : link.status === 'used'
              ? 'Magic links are single-use. Request a new link if needed.'
              : 'A newer magic link replaced this one. Open the newest link instead.',
      };
      emit();
      return { ok: false };
    }

    link.status = 'used';
    state.signedInEmail = link.email;

    if (link.purpose === 'save-progress' && link.snapshot) {
      const priorLatest = state.accounts[link.email]?.timeline.at(-1) ?? null;
      if (!state.accounts[link.email]) {
        state.accounts[link.email] = { email: link.email, timeline: [] };
      }
      const version = appendVersion(state.accounts[link.email], link.snapshot);
      replaceBrowserUser(link.snapshot);
      state.lastSavedSnapshotJson = JSON.stringify(link.snapshot);
      state.selectedVersionId = version.id;

      const overwroteCompleteWithPartial =
        priorLatest &&
        isResumeComplete(priorLatest.user) &&
        !isResumeComplete(link.snapshot);

      state.lastEvent = {
        tone: overwroteCompleteWithPartial ? 'warn' : 'ok',
        title: `Verified ${link.email} and saved ${version.id}`,
        detail: overwroteCompleteWithPartial
          ? `Watch out: ${link.email} already had a complete Resume (${priorLatest.id}), and this partial save just became the new latest version (${version.id}).`
          : `Signed in and saved "${version.description}". Returning to where you left off.`,
      };
      emit();
      return { ok: true, navigateTo: link.returnPath ?? '/resume' };
    }

    // continue-resume
    const { user: localUser } = readCurrentEnvelope();
    if (
      completedSections(localUser).length > 0 &&
      this.hasUnsavedChanges(localUser)
    ) {
      state.pendingConflict = {
        email: link.email,
        localUser: clone(localUser),
      };
      state.lastEvent = {
        tone: 'warn',
        title: 'Unsaved local work detected',
        detail: `Signed in as ${link.email}, but this browser already has unsaved local edits. Choose whether to save or discard them before opening your Resume timeline.`,
      };
      emit();
      return { ok: true };
    }

    const latest = state.accounts[link.email]?.timeline.at(-1);
    state.selectedVersionId = latest?.id ?? null;
    state.lastEvent = {
      tone: 'ok',
      title: `Signed in as ${link.email}`,
      detail:
        'Opened your Resume timeline with an option to continue editing the latest version.',
    };
    emit();
    return { ok: true, navigateTo: '/prototype/timeline' };
  },

  resolveConflict(choice: 'save-local' | 'discard-local'): string {
    const conflict = state.pendingConflict;
    if (!conflict) return '/prototype/timeline';
    const account = state.accounts[conflict.email] ?? {
      email: conflict.email,
      timeline: [],
    };
    state.accounts[conflict.email] = account;

    if (choice === 'save-local') {
      const version = appendVersion(account, conflict.localUser);
      state.lastSavedSnapshotJson = JSON.stringify(conflict.localUser);
      state.selectedVersionId = version.id;
      state.lastEvent = {
        tone: 'ok',
        title: `Saved local edits as ${version.id}`,
        detail: `Preserved your browser edits on ${conflict.email}'s Resume timeline.`,
      };
    } else {
      replaceBrowserUser({});
      state.lastSavedSnapshotJson = null;
      state.selectedVersionId = account.timeline.at(-1)?.id ?? null;
      state.lastEvent = {
        tone: 'info',
        title: 'Discarded local edits',
        detail: `Cleared unsaved browser edits and opened ${conflict.email}'s Resume timeline.`,
      };
    }
    state.pendingConflict = null;
    emit();
    return '/prototype/timeline';
  },

  selectVersion(versionId: string) {
    state.selectedVersionId = versionId;
    emit();
  },

  continueEditingLatest(): string | null {
    const account = this.getSignedInAccount();
    const latest = account?.timeline.at(-1);
    if (!latest) return null;
    replaceBrowserUser(latest.user);
    state.lastSavedSnapshotJson = JSON.stringify(latest.user);
    const landing = nextResumeLandingPath(latest.user);
    state.lastEvent = {
      tone: 'ok',
      title: `Loaded latest Resume version (${latest.id})`,
      detail:
        landing === '/resume'
          ? 'All 5 Sections are complete — opened Preview so you can revisit any Section or export.'
          : `Resumed at ${landing} (first incomplete Section).`,
    };
    emit();
    return landing;
  },

  expireActiveLinks() {
    let count = 0;
    for (const link of state.inbox) {
      if (link.status === 'active') {
        link.status = 'expired';
        count += 1;
      }
    }
    state.lastEvent = {
      tone: count ? 'warn' : 'info',
      title: count
        ? `Expired ${count} active magic link${count === 1 ? '' : 's'}`
        : 'No active magic links to expire',
      detail: count
        ? 'Try clicking the expired link to see how the flow recovers.'
        : 'Send a magic link first via Save my progress or Continue my resume.',
    };
    emit();
  },

  loadSampleIncompleteUser(): string {
    replaceBrowserUser(SAMPLE_BUILDER_USER);
    state.lastSavedSnapshotJson = null;
    state.lastEvent = {
      tone: 'info',
      title: 'Loaded sample Builder progress (Info + Experience)',
      detail:
        'You now have 2 of 5 Sections filled (unsaved) — test Save my progress here or click Continue my resume on Home to test the conflict flow.',
    };
    emit();
    return '/experience-summary';
  },

  signOut() {
    const prev = state.signedInEmail;
    state.signedInEmail = null;
    state.pendingConflict = null;
    state.lastSavedSnapshotJson = null;
    replaceBrowserUser({});
    state.lastEvent = {
      tone: 'info',
      title: prev ? `Signed out ${prev}` : 'Signed out',
      detail:
        'Cleared the browser session. Saved Resume versions remain in memory on the prototype server.',
    };
    emit();
  },

  resetPrototype() {
    state = createSeededState();
    linkCounter = 1;
    replaceBrowserUser({});
    emit();
  },
};
