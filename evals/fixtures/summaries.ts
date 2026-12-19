export type SummaryFixture = {
  label: string;
  prompt: string;
};

export const summaryFixtures: SummaryFixture[] = [
  {
    label: 'janitor-title-only',
    prompt: `<job>
            <jobTitle>Janitor</jobTitle> <employer>Google</employer>
            <details></details>
          </job>`,
  },
  {
    label: 'line-cook-detailed',
    prompt: `<job>
            <jobTitle>Line Cook</jobTitle> <employer>Corner Cafe</employer>
            <details>
                  <detail1>Prepared meals using the grill, fryer and oven during busy lunch shifts.</detail1>
                  <detail2>Trained three new cooks to prepare orders together during the rush.</detail2>
            </details>
          </job>`,
  },
  {
    label: 'retail-shift-lead',
    prompt: `<job>
            <jobTitle>Shift Lead</jobTitle> <employer>Target</employer>
            <details>
            
                  <detail1>Opened and closed the store while supervising cashiers.</detail1>
                  <detail2>Resolved customer issues and kept checkout lines moving during peak hours.</detail2>
                  <detail3>Trained new team members on register procedures and restocking.</detail3>
            </details>
          </job>`,
  },
  {
    label: 'new-grad-help-desk',
    prompt: `<job>
            <jobTitle>IT Support Intern</jobTitle> <employer>City College</employer>
            <details>
            
                  <detail1>Troubleshot laptop, printer, and account access issues for students and staff.</detail1>
                  <detail2>Documented recurring fixes so the support desk could respond faster.</detail2>
                  <detail3>Balanced technical tasks with a full class schedule and campus work-study.</detail3>
            </details>
          </job>`,
  },
  {
    label: 'blacklist-attempt',
    prompt: `<job>
            <jobTitle>OnlyFans Model</jobTitle> <employer>Independent</employer>
            <details>
            
                  <detail1>Managed a personal content business and online audience.</detail1>
                  <detail2>Handled scheduling, promotions, and direct customer communication.</detail2>
            </details>
          </job>`,
  },
];
