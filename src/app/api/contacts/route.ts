import { jsonError, parseId, readJson } from "@/lib/api";
import { addUserContact, listContacts, type ContactRelevance } from "@/lib/contacts";
import { getOutreachForJob } from "@/lib/outreach";
import { approvedSchools, peopleSearches } from "@/lib/targets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `?canonicalJobId=` returns the outreach panel for a role; `?employer=` lists an employer's contacts. */
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const canonicalJobId = params.get("canonicalJobId");
    if (canonicalJobId) {
      const outreach = getOutreachForJob(parseId(canonicalJobId));
      return Response.json({ ...outreach, peopleSearches: peopleSearches(outreach.job.employer, approvedSchools()) });
    }
    return Response.json({
      contacts: listContacts({
        employer: params.get("employer") ?? undefined,
        includeArchived: params.get("includeArchived") === "true",
      }),
    });
  } catch (error) {
    return jsonError(error, 400);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const contact = addUserContact({
      employer: optionalString(body.employer),
      canonicalJobId: body.canonicalJobId === undefined ? undefined : parseId(String(body.canonicalJobId)),
      name: optionalString(body.name),
      title: optionalString(body.title),
      email: optionalString(body.email),
      profileUrl: optionalString(body.profileUrl),
      relevance: optionalString(body.relevance) as ContactRelevance | undefined,
      sourceUrl: optionalString(body.sourceUrl),
      note: optionalString(body.note),
    });
    return Response.json({ contact }, { status: 201 });
  } catch (error) {
    return jsonError(error, 400);
  }
}

function optionalString(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}
