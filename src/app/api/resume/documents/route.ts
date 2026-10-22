import { jsonError } from "@/lib/api";
import { ingestResumeFile, listResumeDocuments } from "@/lib/resume-documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ documents: listResumeDocuments() });
  } catch (error) {
    return jsonError(error);
  }
}

/** Multipart upload (`file`). Extraction failures are returned, not thrown. */
export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new Error("Attach a file in the `file` field");
    const document = await ingestResumeFile(Buffer.from(await file.arrayBuffer()), file.name);
    return Response.json({ document });
  } catch (error) {
    return jsonError(error, 400);
  }
}
