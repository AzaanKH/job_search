import fs from "node:fs";
import { jsonError, parseId, readJson } from "@/lib/api";
import { exportResumeVariant, getResumeVariant } from "@/lib/resume-variants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** JSON by default; `?download=pdf` returns the exported PDF. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const variant = getResumeVariant(parseId((await context.params).id));
    if (!variant) return jsonError(new Error("Variant not found"), 404);
    if (new URL(request.url).searchParams.get("download") === "pdf") {
      if (!variant.exportPath || !fs.existsSync(variant.exportPath)) throw new Error("Export the variant first");
      return new Response(fs.readFileSync(variant.exportPath), {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="resume-variant-${variant.id}.pdf"`,
        },
      });
    }
    return Response.json({ variant });
  } catch (error) {
    return jsonError(error, 400);
  }
}

/** `{ action: "export" }`: render, re-extract, and check the PDF. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const id = parseId((await context.params).id);
    const body = await readJson(request);
    if (body.action !== "export") throw new Error("action must be export");
    return Response.json({ variant: await exportResumeVariant(id) });
  } catch (error) {
    return jsonError(error, 400);
  }
}
