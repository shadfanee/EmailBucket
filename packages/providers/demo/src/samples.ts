import type { Folder, NormalizedMessage } from '@emailbucket/core';
import { makeSnippet } from '@emailbucket/core';

interface Sample {
  fromName: string;
  fromAddress: string;
  subject: string;
  body: string;
  html?: boolean;
  folder?: Folder;
  labels?: string[];
  attachments?: { filename: string; mimeType: string; size: number }[];
}

const PERSONAL: Sample[] = [
  {
    fromName: 'Maya Lindqvist',
    fromAddress: 'maya.lindqvist@example.net',
    subject: 'Saturday hike — trail options',
    body: "Hey!\n\nI looked at three trails for Saturday. The ridge loop is 11 km with great views, the lake trail is flatter, and the forest one has shade if it's hot.\n\nI'm leaning ridge loop. Meet at 8:00 at the north lot?\n\nMaya",
  },
  {
    fromName: 'Northwind Bank',
    fromAddress: 'statements@northwind-bank.example',
    subject: 'Your December statement is ready',
    html: true,
    body: '<table width="100%" style="font-family:Arial,sans-serif;color:#222"><tr><td style="padding:24px"><h2 style="margin:0 0 12px;font-size:20px">Your statement is ready</h2><p>Your December statement for the account ending in 4821 is now available in online banking.</p><p style="margin:20px 0"><a href="https://northwind-bank.example/statements" style="background:#0b5cad;color:#fff;padding:10px 16px;text-decoration:none;border-radius:4px">View statement</a></p><img src="https://northwind-bank.example/pixel.gif" width="1" height="1" alt=""><p style="color:#666;font-size:12px">This is an automated message. Please do not reply.</p></td></tr></table>',
  },
  {
    fromName: 'Theo Park',
    fromAddress: 'theo@parkfamily.example',
    subject: 'Photos from the weekend',
    body: 'Uploaded everything to the shared album. The one of the dog on the dock is my favorite.\n\nAlso — are we still on for dinner next Thursday?\n\nTheo',
    attachments: [{ filename: 'dock.jpg', mimeType: 'image/jpeg', size: 2_481_920 }],
  },
  {
    fromName: 'Fernhill Library',
    fromAddress: 'notices@fernhill-library.example',
    subject: 'Reminder: 2 items due Friday',
    body: 'Hello,\n\nThis is a reminder that the following items are due on Friday:\n\n- "The Overstory" — Richard Powers\n- "A Pattern Language" — Christopher Alexander\n\nYou can renew online once.\n\nFernhill Public Library',
  },
  {
    fromName: 'Sam Okafor',
    fromAddress: 'sam.okafor@example.org',
    subject: 'Re: Apartment viewing',
    body: "Thanks for coming by. The landlord said they're fine with a 12-month lease starting February 1. I'll send the application link tonight.\n\nSam",
  },
  {
    fromName: 'Kestrel Air',
    fromAddress: 'itinerary@kestrel-air.example',
    subject: 'Your trip to Lisbon: check-in opens tomorrow',
    html: true,
    body: '<div style="font-family:Helvetica,Arial,sans-serif;max-width:560px"><p style="font-size:13px;color:#555">Booking reference <strong>KX7Q2M</strong></p><h1 style="font-size:22px">Lisbon, here you come</h1><p>Flight KA 218 departs <strong>Thu 08:40</strong> from Terminal 2. Online check-in opens 24 hours before departure.</p><table style="border-collapse:collapse;width:100%;font-size:14px"><tr><td style="padding:8px;border-bottom:1px solid #ddd">Seat</td><td style="padding:8px;border-bottom:1px solid #ddd">14C</td></tr><tr><td style="padding:8px;border-bottom:1px solid #ddd">Baggage</td><td style="padding:8px;border-bottom:1px solid #ddd">1 × 23 kg</td></tr></table><img src="https://kestrel-air.example/banner.jpg" alt="Kestrel Air" width="560"></div>',
  },
  {
    fromName: 'Ines Duarte',
    fromAddress: 'ines.duarte@example.com',
    subject: 'Lisbon recommendations',
    body: "Since you're going to Lisbon: go to the miradouro at sunset, skip the tram 28 line (too crowded), and get pastéis at the small bakery near Alfama rather than the famous one.\n\nHave fun!\nInês",
  },
  {
    fromName: 'Mercado Box',
    fromAddress: 'orders@mercadobox.example',
    subject: 'Your order has shipped',
    body: 'Order #48213 has shipped and should arrive Wednesday.\n\nTrack your package: https://mercadobox.example/track/48213',
    labels: ['Purchases'],
  },
  {
    fromName: 'Maya Lindqvist',
    fromAddress: 'maya.lindqvist@example.net',
    subject: 'Re: Saturday hike — trail options',
    body: "Perfect, ridge loop it is. I'll bring snacks. Forecast says clear until 3pm.\n\nM",
  },
  {
    fromName: 'City Utilities',
    fromAddress: 'billing@cityutilities.example',
    subject: 'Scheduled maintenance on your street',
    body: 'Water service on your street will be interrupted on Tuesday between 09:00 and 13:00 for scheduled maintenance. We apologize for the inconvenience.',
  },
  {
    fromName: 'You',
    fromAddress: 'self',
    subject: 'Re: Photos from the weekend',
    body: "They're great! Yes, Thursday works. I'll bring dessert.",
    folder: 'sent',
  },
  {
    fromName: 'Running Club',
    fromAddress: 'hello@riverside-runners.example',
    subject: 'New Year 10K — registration open',
    body: 'Registration for the New Year 10K is open. Early-bird pricing ends December 28. The route follows the river path and finishes at the boathouse.',
    folder: 'archive',
  },
];

const WORK: Sample[] = [
  {
    fromName: 'Priya Raman',
    fromAddress: 'priya.raman@acme-corp.example',
    subject: 'Q1 roadmap review — agenda',
    body: "Hi team,\n\nAgenda for Thursday's roadmap review:\n\n1. Q4 retro highlights (10 min)\n2. Q1 priorities: search, onboarding, billing migration (30 min)\n3. Staffing and open questions (20 min)\n\nPlease add comments to the doc beforehand.\n\nPriya",
  },
  {
    fromName: 'Jordan Ellis',
    fromAddress: 'jordan.ellis@acme-corp.example',
    subject: 'Incident follow-up: elevated API latency',
    body: "Summary of yesterday's incident:\n\n- 14:02 latency alerts on the API gateway\n- 14:09 identified a slow query introduced in release 2.41\n- 14:21 rolled back, latency recovered\n\nAction items are in the postmortem doc. Review by Friday please.\n\nJordan",
  },
  {
    fromName: 'Build Bot',
    fromAddress: 'ci@acme-corp.example',
    subject: '[acme/web] Build failed on main (#5821)',
    body: 'Build #5821 failed on main.\n\nFailing step: test:e2e\nCommit: 9f3c2a1 "Update checkout copy"\n\nView logs: https://ci.acme-corp.example/builds/5821',
    labels: ['CI'],
  },
  {
    fromName: 'Lena Fischer',
    fromAddress: 'lena.fischer@partner-studio.example',
    subject: 'Design files for the onboarding flow',
    body: 'Attached are the updated onboarding screens. We simplified step 2 and moved the permissions prompt later in the flow, per your feedback.\n\nHappy to walk through them on a call.\n\nLena',
    attachments: [
      { filename: 'onboarding-v3.pdf', mimeType: 'application/pdf', size: 4_812_000 },
      { filename: 'flows.fig', mimeType: 'application/octet-stream', size: 12_300_000 },
    ],
  },
  {
    fromName: 'HR Team',
    fromAddress: 'people@acme-corp.example',
    subject: 'Holiday schedule and office closure',
    html: true,
    body: '<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5"><p>Hi everyone,</p><p>The office will be closed from <strong>December 24 through January 1</strong>. On-call rotations are posted on the wiki.</p><ul><li>Last day in office: December 23</li><li>First day back: January 2</li></ul><p>Enjoy the break!</p><p>— People Team</p></div>',
  },
  {
    fromName: 'Marcus Webb',
    fromAddress: 'marcus.webb@acme-corp.example',
    subject: 'Quick question about the billing migration',
    body: 'Do we have a decision on whether legacy invoices get migrated or archived? Finance is asking. If we archive, we need read-only access for 7 years.\n\nMarcus',
  },
  {
    fromName: 'Calendar',
    fromAddress: 'calendar@acme-corp.example',
    subject: 'Invitation: Design sync @ Wed 15:00',
    body: 'You have been invited to "Design sync" on Wednesday at 15:00 (45 min).\n\nOrganizer: Lena Fischer\nLocation: Video call',
  },
  {
    fromName: 'Priya Raman',
    fromAddress: 'priya.raman@acme-corp.example',
    subject: 'Re: Q1 roadmap review — agenda',
    body: 'Adding one item: a 5-minute update on the hiring plan. Thanks!',
  },
  {
    fromName: 'Cloud Billing',
    fromAddress: 'billing@cloudhost.example',
    subject: 'Your invoice for November',
    body: 'Your invoice for November is available. Total: $1,284.17. Payment will be charged to the card on file on December 20.',
    labels: ['Finance'],
  },
  {
    fromName: 'You',
    fromAddress: 'self',
    subject: 'Re: Quick question about the billing migration',
    body: "We're archiving. I'll write up the read-only access plan by Friday.",
    folder: 'sent',
  },
  {
    fromName: 'Security',
    fromAddress: 'security@acme-corp.example',
    subject: 'Reminder: rotate your SSH keys',
    body: 'Annual reminder to rotate SSH keys before January 15. Instructions are on the wiki under Security → Keys.',
    folder: 'archive',
  },
  {
    fromName: 'Newsletter',
    fromAddress: 'digest@devweekly.example',
    subject: 'Dev Weekly #312: Postgres 18 features you missed',
    body: 'This week: async I/O in Postgres 18, a deep dive into virtual generated columns, and how one team cut their CI time in half.',
    folder: 'trash',
  },
];

export interface DemoPersona {
  email: string;
  displayName: string;
  color: string;
  samples: Sample[];
}

const PERSONAL_PERSONA: DemoPersona = {
  email: 'alex.rivera@example.com',
  displayName: 'Personal',
  color: '#2f9e6e',
  samples: PERSONAL,
};

export const DEMO_PERSONAS: DemoPersona[] = [
  PERSONAL_PERSONA,
  { email: 'alex@acme-corp.example', displayName: 'Work', color: '#d9822b', samples: WORK },
];

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Spreads samples over the last few days so "today", "recent" and "last 100" all have data. */
export function buildDemoMessages(accountEmail: string, now = new Date()): NormalizedMessage[] {
  const persona = DEMO_PERSONAS.find((p) => p.email === accountEmail) ?? PERSONAL_PERSONA;
  const offsetsHours = [0.3, 1.2, 2.5, 4, 6.5, 9, 20, 27, 31, 50, 55, 80];
  return persona.samples.map((s, i) => {
    const id = `demo-${hash(persona.email).toString(36)}-${i}`;
    const isSelf = s.fromAddress === 'self';
    const from = isSelf
      ? { name: 'Alex Rivera', address: persona.email }
      : { name: s.fromName, address: s.fromAddress };
    const to = isSelf
      ? [{ address: 'recipient@example.net' }]
      : [{ name: 'Alex Rivera', address: persona.email }];
    const bodyText = s.html ? null : s.body;
    const bodyHtml = s.html ? s.body : null;
    const plain = s.html ? s.body.replace(/<[^>]+>/g, ' ') : s.body;
    const receivedAt = new Date(now.getTime() - (offsetsHours[i] ?? i * 10) * 3_600_000);
    const threadKey = s.subject.replace(/^re:\s*/i, '');
    return {
      providerMessageId: id,
      threadId: `demo-thread-${hash(persona.email + threadKey).toString(36)}`,
      internetMessageId: `<${id}@demo.emailbucket>`,
      from,
      to,
      cc: [],
      bcc: [],
      subject: s.subject,
      snippet: makeSnippet(plain),
      bodyText,
      bodyHtml,
      receivedAt,
      isRead: isSelf || i >= 4,
      folder: s.folder ?? 'inbox',
      labels: s.labels ?? [],
      hasAttachments: Boolean(s.attachments?.length),
      attachments: (s.attachments ?? []).map((a, j) => ({ id: `${id}-att-${j}`, ...a })),
    } satisfies NormalizedMessage;
  });
}
