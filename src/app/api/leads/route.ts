import { jsonError, readJson } from "@/lib/api";
import {
  LEAD_AREAS,
  listLeads,
  setLeadStatus,
  syncCompanySignals,
  trackLead,
  type LeadArea,
  type LeadStatus,
  type SignalSource,
} from "@/lib/company-signals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES: LeadStatus[] = ["new", "tracked", "dismissed"];

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const status = (params.get("status") ?? "new") as LeadStatus;
    const area = (params.get("area") ?? "local_remote") as LeadArea;
    const source = (params.get("source") ?? "all") as SignalSource | "all";
    if (!STATUSES.includes(status)) throw new Error("Invalid status");
    if (!LEAD_AREAS.includes(area)) throw new Error("Invalid area");
    if (!["all", "hn", "form_d"].includes(source)) throw new Error("Invalid source");
    return Response.json({
      leads: listLeads({
        status,
        area,
        source,
        entryLevelOnly: params.get("entry") === "1",
        techOnly: params.get("tech") !== "0",
      }),
    });
  } catch (error) {
    return jsonError(error, 400);
  }
}

/** { action: "track", companyKey, link } | { action: "dismiss" | "restore", companyKey } | { action: "refresh" } */
export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const companyKey = typeof body.companyKey === "string" ? body.companyKey : "";
    if (body.action === "refresh") return Response.json({ report: await syncCompanySignals({ force: true }) });
    if (!companyKey) throw new Error("companyKey is required");
    if (body.action === "track") return Response.json({ company: trackLead(companyKey, String(body.link ?? "")) });
    if (body.action === "dismiss") setLeadStatus(companyKey, "dismissed");
    else if (body.action === "restore") setLeadStatus(companyKey, "new");
    else throw new Error("Unknown action");
    return Response.json({ ok: true });
  } catch (error) {
    return jsonError(error, 400);
  }
}
