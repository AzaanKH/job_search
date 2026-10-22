import {
  jsonError,
  parseCompanyInput,
  readJson,
} from "@/lib/api";
import { listCompanies, upsertCompany } from "@/lib/job-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ companies: listCompanies() });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request) {
  try {
    const input = parseCompanyInput(await readJson(request));
    const result = upsertCompany(input);
    return Response.json(result);
  } catch (error) {
    return jsonError(error, 400);
  }
}
