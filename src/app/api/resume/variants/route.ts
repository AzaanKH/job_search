import { jsonError, parseId, parseOptionalNumber, readJson } from "@/lib/api";
import { createResumeVariant, listResumeVariants } from "@/lib/resume-variants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    return Response.json({ variants: listResumeVariants(parseOptionalNumber(url.searchParams.get("canonicalJobId"))) });
  } catch (error) {
    return jsonError(error, 400);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const selected = body.selectedBulletKeys;
    if (selected !== undefined && (!Array.isArray(selected) || selected.some((key) => typeof key !== "string"))) {
      throw new Error("selectedBulletKeys must be an array of strings");
    }
    const variant = await createResumeVariant(parseId(String(body.canonicalJobId ?? "")), {
      selectedBulletKeys: selected as string[] | undefined,
      name: typeof body.name === "string" ? body.name : undefined,
    });
    return Response.json({ variant });
  } catch (error) {
    return jsonError(error, 400);
  }
}
