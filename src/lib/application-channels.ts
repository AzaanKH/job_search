// How an application was submitted, so the funnel can compare routes. Kept
// apart from applications.ts so client components can import the labels
// without pulling in the database. Outreach is tracked separately (threads
// linked to the application), so it is not a channel.

export const APPLICATION_CHANNELS = ["employer_site", "simplify", "referral", "job_board", "recruiter"] as const;
export type ApplicationChannel = (typeof APPLICATION_CHANNELS)[number];

export const APPLICATION_CHANNEL_LABELS: Record<ApplicationChannel, string> = {
  employer_site: "Employer's site",
  simplify: "Simplify autofill",
  referral: "Referral",
  job_board: "LinkedIn, Handshake or a job board",
  recruiter: "A recruiter reached out",
};

export function isApplicationChannel(value: unknown): value is ApplicationChannel {
  return typeof value === "string" && (APPLICATION_CHANNELS as readonly string[]).includes(value);
}

/** Absent stays unrecorded; anything else must be a known channel. */
export function parseApplicationChannel(value: unknown): ApplicationChannel | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (!isApplicationChannel(value)) throw new Error(`applicationChannel must be one of ${APPLICATION_CHANNELS.join(", ")}`);
  return value;
}

export function applicationChannelLabel(value: string) {
  return isApplicationChannel(value) ? APPLICATION_CHANNEL_LABELS[value] : value.replace(/_/g, " ");
}
