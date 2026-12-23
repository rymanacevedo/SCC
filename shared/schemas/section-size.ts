import { educationLevels } from './education.ts';
import { USER_LIMITS } from './limits.ts';

const { info, experience, education, skills, summary } = USER_LIMITS;

export const totalLength = (lengths: number[]) =>
  lengths.reduce((sum, length) => sum + length, 0);

export const longest = <T extends string>(values: readonly T[]) =>
  values.reduce((left, right) => (right.length > left.length ? right : left));

const longestEducationLevel = longest(educationLevels);

export const SECTION_STRING_LENGTH = {
  info: totalLength(Object.values(info)),
  experience:
    experience.entries *
    totalLength([
      experience.jobTitle,
      experience.employer,
      experience.city,
      experience.state,
      2 * experience.date,
      experience.details * experience.detail,
    ]),
  education:
    education.entries *
    totalLength([
      education.schoolName,
      longestEducationLevel.length,
      education.degree,
      education.location,
      education.graduationDate,
    ]),
  skills: skills.total * skills.skill,
  summary: summary.summary,
} as const;

export const LARGEST_SECTION_STRUCTURE = {
  experience: Array.from({ length: experience.entries }, () => ({
    jobTitle: '',
    employer: '',
    city: '',
    state: '',
    startDate: '',
    endDate: '',
    currentlyEmployed: false,
    details: Array.from({ length: experience.details }, () => ''),
  })),
  education: Array.from({ length: education.entries }, () => ({
    schoolName: '',
    educationLevel: longestEducationLevel,
    degree: '',
    location: '',
    graduationDate: '',
    currentlyEnrolled: false,
  })),
  skills: {
    expertRecommended: Array.from({ length: skills.total }, () => ''),
    other: [],
  },
  summary: { summary: '' },
};
