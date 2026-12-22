// The note sent with a LinkedIn connection request. LinkedIn cuts these off,
// so the note names the role and asks one question. It says nothing about the
// candidate's background: there is no room to cite a fact.

import type { ContactRelevance } from "@/lib/contacts";

/** LinkedIn's limit for a connection note on a free account. */
export const CONNECTION_NOTE_LIMIT = 200;

export function connectionNote(input: {
  name?: string;
  relevance: ContactRelevance;
  title: string;
  employer: string;
  applied: boolean;
}) {
  const greeting = `Hi ${input.name?.trim().split(/\s+/)[0] || "there"},`;
  const verb = input.applied ? "I applied for" : "I'm applying for";
  const ask =
    input.relevance === "recruiter" || input.relevance === "recruiting_inbox"
      ? "Are you the right person to ask about it?"
      : input.relevance === "hiring_manager"
        ? "Could I ask you a quick question about the team?"
        : "Could I ask you a quick question about working there?";
  const candidates = [
    `${greeting} ${verb} the ${input.title} role at ${input.employer}. ${ask}`,
    `${greeting} ${verb} a role at ${input.employer}. ${ask}`,
    `${greeting} ${verb} a role on your team. ${ask}`,
  ];
  return candidates.find((note) => note.length <= CONNECTION_NOTE_LIMIT) ?? candidates[2].slice(0, CONNECTION_NOTE_LIMIT);
}
