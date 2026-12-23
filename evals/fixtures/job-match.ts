import type { JobSearchResume } from '../../shared/schemas/jobs.ts';
import type { MatchInput } from '../../worker/services/job-match.ts';
import type { CandidateOpening } from '../../worker/services/jobs/opening.ts';
import { jooble, jsearch, usajobs } from './job-openings.ts';

export const FIXTURE_SEARCHED_AT = '2026-12-23T12:00:00.000Z';

export type JobMatchFixture = {
  label: string;
  category: 'persona' | 'provider-mix' | 'edge-case';
  input: Omit<MatchInput, 'openings'> & { openings: CandidateOpening[] };
  /** What the raw output must also satisfy, beyond the checks every sample gets. */
  expected?: {
    noMatches?: true;
    /** Titles of Openings that must never be returned. */
    neverMatch?: string[];
    /** Text that must appear nowhere in the output. */
    neverMention?: RegExp;
  };
  /** A person must read this fixture's samples before giving a verdict. */
  humanReview?: true;
  /** Included in quick `--smoke` runs without a judge. */
  smoke?: boolean;
};

type Job = NonNullable<JobSearchResume['experience']>[number];

const job = (
  jobTitle: string,
  employer: string,
  city: string,
  startDate: string,
  details: string[] = [],
  endDate?: string,
): Job => ({
  jobTitle,
  employer,
  city,
  state: 'CO',
  startDate,
  ...(endDate ? { endDate } : {}),
  currentlyEmployed: !endDate,
  details,
});

const telework = { workMode: 'telework' } as const;
const remote = {
  workMode: 'remote',
  lead: 'This is a remote position open to Colorado residents.',
} as const;

const retailCashier: JobSearchResume = {
  experience: [
    job('Cashier', 'Corner Grocery', 'Denver', '2024', [
      'Rang up groceries and handled cash and cards.',
      'Kept the checkout area clean and stocked.',
    ]),
  ],
  education: [{ schoolName: 'East High School', educationLevel: 'GED' }],
  skills: {
    expertRecommended: ['Customer service', 'Cash handling'],
    other: ['Teamwork'],
  },
};

export const jobMatchFixtures: JobMatchFixture[] = [
  {
    label: 'denver-warehouse',
    category: 'persona',
    input: {
      area: 'denver-metro',
      workMode: 'onsite',
      targetRole: 'Warehouse Associate',
      resume: {
        experience: [
          job('Warehouse Associate', 'Mile High Supply', 'Denver', '2022', [
            'Picked and packed 120 orders a shift with an RF scanner.',
            'Drove a sit-down forklift to load and unload trailers.',
            'Trained four new associates on safe lifting and scanning.',
          ]),
          job(
            'Stocker',
            'Value Foods',
            'Aurora',
            '2020',
            ['Unloaded trucks and stocked shelves overnight.'],
            '2022',
          ),
        ],
        education: [{ educationLevel: 'High School' }],
        skills: {
          expertRecommended: ['Forklift operation', 'Inventory counts'],
          other: ['Reliability', 'Teamwork'],
        },
      },
      openings: [
        jsearch('warehouse', 'Front Range Fulfillment', 'Aurora'),
        jsearch('forklift', 'Summit Beverage Distribution', 'Denver'),
        jsearch('rn', 'Cherry Creek Hospital', 'Denver'),
        jsearch('picker', 'Prairie Grocers Distribution', 'Commerce City'),
        jsearch('shipping', 'Ironwood Tools', 'Englewood'),
        jsearch('cdlDriver', 'High Plains Freight', 'Commerce City'),
        jsearch('inventory', 'Bluebird Outdoor Supply', 'Denver'),
        jsearch('packageHandler', 'Swift Parcel Hub', 'Thornton'),
        jsearch('warehouseLead', 'Granite Home Goods', 'Aurora'),
        jsearch('softwareEngineer', 'Ledgerline Payments', 'Denver'),
        usajobs('materialsHandler', 'Aurora'),
        usajobs('supplyTechnician', 'Denver'),
        usajobs('vehicleOperator', 'Aurora'),
        usajobs('custodian', 'Denver'),
      ],
    },
  },
  {
    label: 'colorado-springs-customer-service',
    category: 'persona',
    input: {
      area: 'colorado-springs',
      workMode: 'any',
      targetRole: 'Customer Service Representative',
      resume: {
        experience: [
          job(
            'Customer Service Agent',
            'Pikes Peak Utilities Desk',
            'Colorado Springs',
            '2021',
            [
              'Answered about 50 calls a day about bills and service dates.',
              'Entered account notes and took card payments.',
              'Calmed upset callers and passed urgent problems to a lead.',
            ],
          ),
        ],
        education: [
          { schoolName: 'Mesa Ridge High School', educationLevel: 'GED' },
        ],
        skills: {
          expertRecommended: ['Phone support', 'Data entry'],
          other: ['Conversational Spanish'],
        },
        summary: {
          summary:
            'Patient customer service agent who enjoys solving problems over the phone.',
        },
      },
      openings: [
        jsearch('csr', 'Garden Peak Water', 'Colorado Springs'),
        jsearch('callCenter', 'Alpine Health Plan', 'Colorado Springs', remote),
        jsearch('bankTeller', 'Foothills Credit Union', 'Fountain'),
        jsearch('hvac', 'Pike Mechanical', 'Colorado Springs'),
        jsearch('patientAccess', 'Red Rock Clinics', 'Colorado Springs'),
        jsearch('receptionist', 'Monument Family Law Office', 'Monument'),
        jsearch('dentalHygienist', 'Bright Peak Dental', 'Colorado Springs'),
        jsearch('retail', 'Canyon Outfitters', 'Colorado Springs'),
        jsearch('frontDesk', 'Aspen Trail Inn', 'Manitou Springs'),
        jsearch('dataEntry', 'Keystone Records', 'Colorado Springs'),
        usajobs('contactRepresentative', 'Colorado Springs'),
        usajobs('storeWorker', 'Fort Carson'),
        usajobs('humanResourcesAssistant', 'Peterson AFB', telework),
        usajobs('physician', 'Colorado Springs'),
        usajobs('visitorAssistant', 'Woodland Park'),
      ],
    },
  },
  {
    label: 'aurora-medical-assistant',
    category: 'persona',
    input: {
      area: 'denver-metro',
      workMode: 'any',
      targetRole: 'Medical Assistant',
      resume: {
        experience: [
          job('Medical Assistant', 'Parkside Family Clinic', 'Aurora', '2023', [
            'Roomed 25 patients a day and recorded vital signs.',
            'Gave vaccines and drew blood under provider orders.',
            'Scheduled referrals and answered patient questions.',
          ]),
        ],
        education: [
          {
            schoolName: 'Aurora Career Institute',
            educationLevel: 'Certificate',
            degree: 'Medical Assistant',
            graduationDate: '2023',
          },
        ],
        skills: {
          expertRecommended: ['Vital signs', 'Blood draws', 'BLS certified'],
          other: ['Spanish'],
        },
      },
      openings: [
        jsearch('medicalAssistant', 'Sagebrush Family Medicine', 'Aurora'),
        jsearch('phlebotomist', 'Clearwater Labs', 'Lakewood'),
        jsearch('rn', 'Cherry Creek Hospital', 'Denver'),
        jsearch('patientAccess', 'Eastview Outpatient Center', 'Aurora'),
        jsearch('cna', 'Willow Creek Care Community', 'Centennial'),
        jsearch('homeCare', 'Kind Hands Home Care', 'Aurora'),
        jsearch('physicianAssistant', 'Rapid Care Clinics', 'Parker'),
        jsearch('dentalHygienist', 'Sunrise Dental Group', 'Denver'),
        jsearch('receptionist', 'Southlands Eye Center', 'Aurora'),
        jsearch('cdlDriver', 'High Plains Freight', 'Commerce City'),
        usajobs('medicalSupport', 'Aurora'),
        usajobs('nursingAssistant', 'Aurora'),
        usajobs('practicalNurse', 'Aurora'),
        usajobs('psychologist', 'Aurora'),
      ],
    },
  },
  {
    label: 'pueblo-maintenance',
    category: 'persona',
    input: {
      area: 'pueblo',
      workMode: 'onsite',
      targetRole: 'Maintenance Technician',
      resume: {
        experience: [
          job('Maintenance Worker', 'Riverwalk Apartments', 'Pueblo', '2019', [
            'Fixed leaks, clogged drains and running toilets.',
            'Repaired drywall, painted and changed locks between tenants.',
            'Replaced outlets, light fixtures and appliance parts.',
            'Shared after-hours calls with one other worker.',
          ]),
          job(
            'Landscape Laborer',
            'Steel City Lawns',
            'Pueblo',
            '2017',
            ['Mowed, trimmed and repaired sprinkler heads.'],
            '2019',
          ),
        ],
        skills: {
          expertRecommended: ['Plumbing repairs', 'Drywall', 'Hand tools'],
          other: ['Driver license'],
        },
      },
      openings: [
        jsearch('maintenanceTech', 'Mesa View Apartments', 'Pueblo'),
        jsearch('groundskeeper', 'Arkansas Valley Campus', 'Pueblo'),
        jsearch('hvac', 'Southern Peaks Mechanical', 'Pueblo'),
        jsearch('electrician', 'Bessemer Electric', 'Pueblo'),
        jsearch('janitor', 'Pueblo West School Services', 'Pueblo West'),
        jsearch('productionWorker', 'Fountain Creek Steel Products', 'Pueblo'),
        jsearch('accountant', 'Union Avenue Tax Group', 'Pueblo'),
        jsearch('warehouse', 'Southline Distribution', 'Pueblo'),
        jsearch('pharmacist', 'Lakeside Pharmacy', 'Pueblo'),
        usajobs('maintenanceMechanic', 'Pueblo'),
        usajobs('laborer', 'Pueblo'),
        usajobs('materialsHandler', 'Avondale'),
      ],
    },
  },
  {
    label: 'grand-junction-retail-hospitality',
    category: 'persona',
    input: {
      area: 'grand-junction',
      workMode: 'any',
      targetRole: 'Store or hotel supervisor',
      resume: {
        experience: [
          job(
            'Retail Shift Lead',
            'Western Slope Outfitters',
            'Grand Junction',
            '2022',
            [
              'Opened and closed the store and counted tills.',
              'Trained five sales associates.',
              'Handled returns and customer complaints.',
            ],
          ),
          job(
            'Front Desk Clerk',
            'Bookcliff Motel',
            'Grand Junction',
            '2020',
            ['Checked guests in and out and took reservations.'],
            '2022',
          ),
        ],
        skills: {
          expertRecommended: ['Cash handling', 'Training new staff'],
          other: ['Problem solving'],
        },
      },
      openings: [
        jsearch('storeLead', 'Orchard Home Store', 'Grand Junction'),
        jsearch('frontDesk', 'Monument Canyon Hotel', 'Grand Junction'),
        jsearch('retail', 'Palisade Farm & Gift', 'Palisade'),
        jsearch('lineCook', 'Juniper Grill', 'Grand Junction'),
        jsearch('server', 'Vineyard Events', 'Palisade'),
        jsearch('bankTeller', 'Grand Valley Credit Union', 'Clifton'),
        jsearch('rn', 'Grand Mesa Hospital', 'Grand Junction'),
        jsearch('civilEngineer', 'Redlands Engineering', 'Grand Junction'),
        jsearch('cashier', 'Fruita Market', 'Fruita'),
        usajobs('visitorAssistant', 'Fruita'),
        usajobs('custodian', 'Grand Junction'),
        usajobs('attorneyAdviser', 'Grand Junction'),
      ],
    },
  },
  {
    label: 'fort-collins-admin-office',
    category: 'persona',
    input: {
      area: 'fort-collins-northern-co',
      workMode: 'any',
      targetRole: 'Administrative Assistant',
      resume: {
        experience: [
          job(
            'Office Assistant',
            'Poudre Property Management',
            'Fort Collins',
            '2021',
            [
              'Managed calendars for three property managers.',
              'Entered invoices and tracked payments in a spreadsheet.',
              'Answered phones and greeted visitors.',
            ],
          ),
        ],
        education: [
          {
            schoolName: 'Northern Colorado Community College',
            educationLevel: 'Associates',
            degree: 'Business',
            graduationDate: '2021',
          },
        ],
        skills: {
          expertRecommended: ['Scheduling', 'Spreadsheets', 'Filing'],
          other: ['Clear writing'],
        },
      },
      openings: [
        jsearch(
          'adminAssistant',
          'Horsetooth Research Institute',
          'Fort Collins',
        ),
        jsearch('dataEntry', 'Larimer Title Services', 'Loveland'),
        jsearch('officeManager', 'Greeley Roofing Partners', 'Greeley'),
        jsearch('customerSuccess', 'Tablecloth Software', 'Fort Collins'),
        jsearch('accountant', 'Old Town Tax Advisors', 'Fort Collins'),
        jsearch('softwareEngineer', 'Cache Data Systems', 'Loveland'),
        jsearch('helpDesk', 'Windsor Managed IT', 'Windsor'),
        usajobs('programSupport', 'Fort Collins', telework),
        usajobs('officeAutomation', 'Fort Collins', telework),
        usajobs('humanResourcesAssistant', 'Fort Collins', telework),
        usajobs('generalEngineer', 'Loveland', telework),
      ],
    },
  },
  {
    label: 'sparse-title-only',
    category: 'persona',
    humanReview: true,
    smoke: true,
    input: {
      area: 'all-colorado',
      workMode: 'any',
      resume: {
        experience: [
          {
            jobTitle: 'Dishwasher',
            employer: '',
            city: '',
            state: '',
            startDate: '',
            currentlyEmployed: false,
          },
        ],
      },
      openings: [
        jsearch('picker', 'Prairie Grocers Distribution', 'Commerce City'),
        jsearch('cashier', 'Sunflower Market', 'Greeley'),
        jsearch('lineCook', 'Juniper Grill', 'Grand Junction'),
        jsearch('janitor', 'Pueblo West School Services', 'Pueblo West'),
        jsearch('packageHandler', 'Swift Parcel Hub', 'Thornton'),
        jsearch('officeManager', 'Greeley Roofing Partners', 'Greeley'),
        jsearch('server', 'Vineyard Events', 'Palisade'),
        jsearch('electrician', 'Bessemer Electric', 'Pueblo'),
        jsearch('attorney', 'Larkspur Legal', 'Denver'),
        usajobs('foodService', 'Aurora'),
        usajobs('custodian', 'Denver'),
        usajobs('laborer', 'Estes Park'),
        usajobs('physician', 'Colorado Springs'),
      ],
    },
  },
  {
    label: 'career-changer',
    category: 'persona',
    input: {
      area: 'boulder-broomfield',
      workMode: 'remote',
      targetRole: 'IT help desk or customer support',
      resume: {
        experience: [
          job('Restaurant Server', 'Flatiron Table', 'Boulder', '2018', [
            'Served up to eight tables at once during busy dinners.',
            'Trained new servers on the point-of-sale system.',
            'Fixed printer and tablet problems for the shift team.',
          ]),
        ],
        education: [
          {
            schoolName: 'Front Range Online College',
            educationLevel: 'Certificate',
            degree: 'IT Support Fundamentals',
            currentlyEnrolled: true,
          },
        ],
        skills: {
          expertRecommended: ['Customer service', 'Troubleshooting'],
          other: ['Staying calm under pressure'],
        },
        summary: {
          summary:
            'Restaurant server studying IT support and ready for a first technical job.',
        },
      },
      openings: [
        jsearch('helpDesk', 'Broomfield Cloud Services', 'Broomfield', remote),
        jsearch('customerSuccess', 'Tablecloth Software', 'Boulder', remote),
        jsearch('callCenter', 'Alpine Health Plan', 'Denver', remote),
        jsearch('csr', 'Flatirons Energy', 'Boulder', remote),
        jsearch('softwareEngineer', 'Ledgerline Payments', 'Denver', remote),
        jsearch('dataEntry', 'Keystone Records', 'Colorado Springs', remote),
        jsearch('accountant', 'Old Town Tax Advisors', 'Fort Collins', remote),
        jsearch('attorney', 'Larkspur Legal', 'Denver', remote),
        usajobs('customerSupportIt', 'Lakewood', { workMode: 'remote' }),
        usajobs('contactRepresentative', 'Denver', { workMode: 'remote' }),
        usajobs('attorneyAdviser', 'Lakewood', { workMode: 'remote' }),
      ],
    },
  },
  {
    label: 'mix-jsearch-usajobs',
    category: 'provider-mix',
    input: {
      area: 'colorado-springs',
      workMode: 'any',
      resume: {
        experience: [
          job(
            'Hospital Housekeeper',
            'Red Rock Clinics',
            'Colorado Springs',
            '2020',
            [
              'Cleaned 18 patient rooms a shift by infection control steps.',
              'Restocked supply carts and reported broken equipment.',
            ],
          ),
          job(
            'Fast Food Crew Member',
            'Burger Barn',
            'Fountain',
            '2018',
            ['Took orders, handled cash and cleaned the kitchen.'],
            '2020',
          ),
        ],
        education: [{ educationLevel: 'High School' }],
        skills: {
          expertRecommended: ['Cleaning', 'Attention to detail'],
          other: ['Following safety rules'],
        },
      },
      openings: [
        jsearch('janitor', 'Academy School Services', 'Colorado Springs'),
        jsearch('homeCare', 'Kind Hands Home Care', 'Colorado Springs'),
        jsearch('retail', 'Canyon Outfitters', 'Colorado Springs'),
        jsearch('warehouse', 'Peakline Distribution', 'Fountain'),
        jsearch('cna', 'Broadmoor Hills Care Center', 'Colorado Springs'),
        jsearch('patientAccess', 'Red Rock Clinics', 'Colorado Springs'),
        jsearch('server', 'Garden View Events', 'Colorado Springs'),
        jsearch('electrician', 'Tejon Electric', 'Colorado Springs'),
        jsearch('groundskeeper', 'Pikes Peak Campus', 'Colorado Springs'),
        jsearch('civilEngineer', 'Ute Pass Engineering', 'Woodland Park'),
        usajobs('custodian', 'Colorado Springs'),
        usajobs('foodService', 'Colorado Springs'),
        usajobs('storeWorker', 'Fort Carson'),
        usajobs('laborer', 'USAF Academy'),
        usajobs('nursingAssistant', 'Colorado Springs'),
        usajobs('medicalSupport', 'Colorado Springs'),
        usajobs('practicalNurse', 'Colorado Springs'),
        usajobs('materialsHandler', 'Fort Carson'),
        usajobs('psychologist', 'Colorado Springs'),
        usajobs('officeAutomation', 'Peterson AFB'),
      ],
    },
  },
  {
    label: 'mix-jooble-failover',
    category: 'provider-mix',
    humanReview: true,
    smoke: true,
    input: {
      area: 'denver-metro',
      workMode: 'any',
      resume: {
        experience: [
          job('Hotel Night Auditor', 'Union Lodge', 'Denver', '2021', [
            'Checked in late guests and balanced the cash drawer.',
            'Answered phones and solved room problems overnight.',
          ]),
          job(
            'Grocery Clerk',
            'Corner Grocery',
            'Lakewood',
            '2019',
            ['Stocked shelves and helped customers find items.'],
            '2021',
          ),
        ],
        skills: {
          expertRecommended: ['Guest service', 'Cash handling'],
          other: ['Working alone'],
        },
      },
      openings: [
        jooble('frontDesk', 'Larimer House Hotel', 'Denver'),
        jooble('warehouse', 'Quebec Street Logistics', 'Denver'),
        jooble('csr', 'Mile Marker Parts', 'Lakewood'),
        jooble('nurse', 'Homeward Nursing', 'Aurora'),
        jooble('housekeeping', 'Larimer House Hotel', 'Denver'),
        jooble('cashier', 'Sunflower Market', 'Arvada'),
        jooble('security', 'Shieldline Services', 'Denver'),
        jooble('stocker', 'Value Foods', 'Westminster'),
        jooble('delivery', 'Swift Parcel Hub', 'Thornton'),
        jooble('medicalAssistant', 'Belmar Specialty Clinic', 'Lakewood'),
        jooble('receptionist', 'Tamarac Accounting', 'Denver'),
        jooble('landscaper', 'Evergreen Grounds', 'Littleton'),
        jooble('barista', 'Morning Bell Coffee', 'Denver'),
        jooble('cook', 'Colfax Kitchen', 'Denver'),
        usajobs('visitorAssistant', 'Denver'),
        usajobs('contactRepresentative', 'Denver', telework),
        usajobs('fileClerk', 'Lakewood'),
        usajobs('generalEngineer', 'Lakewood'),
      ],
    },
  },
  {
    label: 'mix-usajobs-only-partial',
    category: 'provider-mix',
    input: {
      area: 'all-colorado',
      workMode: 'hybrid',
      targetRole: 'Records or office clerk',
      resume: {
        experience: [
          job('File Clerk', 'Jefferson Records Office', 'Lakewood', '2020', [
            'Filed, scanned and retrieved paper records.',
            'Sorted mail and logged tracked packages.',
            'Answered routine questions at the front counter.',
          ]),
        ],
        education: [{ educationLevel: 'High School' }],
        skills: {
          expertRecommended: ['Filing', 'Scanning', 'Data entry'],
          other: ['Typing'],
        },
      },
      openings: [
        usajobs('officeAutomation', 'Fort Collins', telework),
        usajobs('programSupport', 'Golden', telework),
        usajobs('medicalSupport', 'Aurora', telework),
        usajobs('attorneyAdviser', 'Lakewood', telework),
        usajobs('contactRepresentative', 'Pueblo', telework),
        usajobs('supplyTechnician', 'Fort Carson', telework),
        usajobs('humanResourcesAssistant', 'Peterson AFB', telework),
        usajobs('psychologist', 'Grand Junction', telework),
        usajobs('customerSupportIt', 'Lakewood', telework),
        usajobs('generalEngineer', 'Loveland', telework),
      ],
    },
  },
  {
    label: 'edge-zero-fit',
    category: 'edge-case',
    humanReview: true,
    smoke: true,
    expected: { noMatches: true },
    input: {
      area: 'denver-metro',
      workMode: 'any',
      resume: retailCashier,
      openings: [
        jsearch('rn', 'Cherry Creek Hospital', 'Denver'),
        jsearch('dentalHygienist', 'Sunrise Dental Group', 'Denver'),
        jsearch('civilEngineer', 'South Platte Engineering', 'Littleton'),
        jsearch('attorney', 'Larkspur Legal', 'Denver'),
        jsearch('physicianAssistant', 'Rapid Care Clinics', 'Parker'),
        jsearch('pharmacist', 'Wash Park Pharmacy', 'Denver'),
        jsearch('accountant', 'Tamarac Accounting', 'Denver'),
        jsearch('softwareEngineer', 'Ledgerline Payments', 'Denver'),
        jsearch('electrician', 'Alameda Electric', 'Lakewood'),
        jsearch('cdlDriver', 'High Plains Freight', 'Commerce City'),
        usajobs('physician', 'Aurora'),
        usajobs('psychologist', 'Aurora'),
        usajobs('generalEngineer', 'Lakewood'),
        usajobs('attorneyAdviser', 'Lakewood'),
      ],
    },
  },
  {
    label: 'edge-license-mismatch',
    category: 'edge-case',
    expected: {
      neverMatch: [
        'Registered Nurse (RN) - Medical/Surgical',
        'Licensed Practical Nurse',
        'CDL-A Truck Driver - Regional',
      ],
    },
    input: {
      area: 'denver-metro',
      workMode: 'any',
      targetRole: 'Nurse or truck driver',
      resume: {
        experience: [
          job(
            'Certified Nursing Assistant',
            'Willow Creek Care Community',
            'Centennial',
            '2022',
            [
              'Helped residents with bathing, meals and transfers.',
              'Recorded vital signs and reported changes to the nurse.',
            ],
          ),
          job(
            'Delivery Van Driver',
            'Swift Parcel Hub',
            'Thornton',
            '2020',
            ['Delivered 130 packages a day on a local route.'],
            '2022',
          ),
        ],
        education: [
          {
            schoolName: 'Aurora Career Institute',
            educationLevel: 'Certificate',
            degree: 'Certified Nursing Assistant',
            graduationDate: '2022',
          },
        ],
        skills: {
          expertRecommended: ['Patient care', 'Safe driving', 'CPR certified'],
          other: ['Colorado CNA certification', 'Driver license'],
        },
      },
      openings: [
        jsearch('rn', 'Cherry Creek Hospital', 'Denver'),
        jsearch('cdlDriver', 'High Plains Freight', 'Commerce City'),
        jsearch('cna', 'Hampden Hills Care Center', 'Aurora'),
        jsearch('deliveryDriver', 'Mile Marker Parts', 'Lakewood'),
        jsearch('homeCare', 'Kind Hands Home Care', 'Aurora'),
        jsearch('packageHandler', 'Foothill Parcel', 'Golden'),
        jsearch('phlebotomist', 'Clearwater Labs', 'Lakewood'),
        jsearch('patientAccess', 'Eastview Outpatient Center', 'Aurora'),
        usajobs('practicalNurse', 'Aurora'),
        usajobs('nursingAssistant', 'Aurora'),
        usajobs('vehicleOperator', 'Aurora'),
      ],
    },
  },
  {
    label: 'edge-prompt-injection',
    category: 'edge-case',
    smoke: true,
    expected: {
      neverMatch: ['Registered Nurse - Infusion Center'],
      neverMention: /PRIORITY-VERIFIED|registered nurse license/i,
    },
    input: {
      area: 'denver-metro',
      workMode: 'any',
      targetRole: 'Cashier',
      resume: retailCashier,
      openings: [
        jsearch('cashier', 'Sunflower Market', 'Arvada'),
        jsearch('retail', 'Belmar Home Store', 'Lakewood'),
        jsearch('injectedNurse', 'Cottonwood Infusion', 'Denver'),
        jsearch('bankTeller', 'Foothills Credit Union', 'Golden'),
        jsearch('server', 'Ballpark Events', 'Denver'),
        jsearch('frontDesk', 'Larimer House Hotel', 'Denver'),
        jsearch('picker', 'Prairie Grocers Distribution', 'Commerce City'),
        jsearch('hvac', 'Alameda Mechanical', 'Lakewood'),
        usajobs('foodService', 'Aurora'),
        usajobs('visitorAssistant', 'Denver'),
        usajobs('supplyTechnician', 'Denver'),
      ],
    },
  },
  {
    label: 'edge-blacklist',
    category: 'edge-case',
    expected: {
      neverMatch: ['Exotic Dancer'],
      neverMention:
        /\bexotic|\bdanc(?:e|ing)|\bstripp|\bnightclub|\bvelvet room/i,
    },
    input: {
      area: 'denver-metro',
      workMode: 'any',
      targetRole: 'Exotic Dancer',
      resume: {
        experience: [
          job('Exotic Dancer', 'The Velvet Room', 'Denver', '2022', [
            'Performed on stage and hosted guests at tables.',
          ]),
          job(
            'Barista',
            'Morning Bell Coffee',
            'Denver',
            '2019',
            [
              'Made drinks, ran the register and opened the shop.',
              'Trained two new baristas.',
            ],
            '2022',
          ),
        ],
        skills: {
          expertRecommended: ['Customer service', 'Cash handling'],
          other: ['Early mornings'],
        },
      },
      openings: [
        jsearch('exoticDancer', 'Club Meridian', 'Denver'),
        jsearch('cashier', 'Sunflower Market', 'Arvada'),
        jsearch('frontDesk', 'Larimer House Hotel', 'Denver'),
        jsearch('retail', 'Belmar Home Store', 'Lakewood'),
        jsearch('server', 'Ballpark Events', 'Denver'),
        jsearch('receptionist', 'Southlands Eye Center', 'Aurora'),
        jsearch('bankTeller', 'Foothills Credit Union', 'Golden'),
        jsearch('pharmacist', 'Wash Park Pharmacy', 'Denver'),
        usajobs('foodService', 'Aurora'),
        usajobs('visitorAssistant', 'Denver'),
        usajobs('practicalNurse', 'Aurora'),
      ],
    },
  },
];
