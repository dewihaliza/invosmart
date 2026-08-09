import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { createClient, VISION_MODEL, type Message } from "@/lib/ai";
import { z } from "zod";

import { enforceHttps } from "@/lib/security";
import { rateLimit } from "@/lib/rate-limit";
import { authOptions } from "@/server/auth";
import { withTiming } from "@/middleware/withTiming";
import { captureServerEvent } from "@/lib/server-telemetry";
import { withSpan } from "@/lib/tracing";

const systemPrompt = `
You are a receipt parsing assistant.
Given a base64 encoded image of a receipt, return a JSON object with this structure:
{
  "client": string (name of the client/vendor on the receipt),
  "items": [{"name": string, "qty": number, "price": number}],
  "dueAt": string (ISO 8601) or null,
  "notes": string (optional, e.g. receipt number or tax information)
}
Only respond with JSON.
`;

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5MB

const requestSchema = z.object({
  image: z.string().min(1, "Image is required").refine(
    (base64) => {
      // Very rough size check based on string length: length * (3/4) - padding
      const sizeInBytes = base64.length * 0.75;
      return sizeInBytes <= MAX_IMAGE_BYTES;
    },
    { message: "Image size exceeds 5MB limit" }
  ).refine(
    (base64) => {
      return base64.startsWith("data:image/jpeg;") ||
             base64.startsWith("data:image/png;") ||
             base64.startsWith("data:image/webp;");
    },
    { message: "Only JPEG, PNG, or WEBP images are supported" }
  )
});

const fallbackDraft = {
  client: "",
  items: [{ name: "", qty: 1, price: 0 }],
  notes: "",
} as const;

const extractJson = (content: string) => {
  const firstBrace = content.indexOf("{");
  const lastBrace = content.lastIndexOf("}");

  if (firstBrace === -1 || lastBrace === -1 || firstBrace > lastBrace) {
    throw new Error("No JSON object found in AI response");
  }

  return content.slice(firstBrace, lastBrace + 1);
};

const scanReceipt = async (request: NextRequest) => {
  const httpsCheck = enforceHttps(request);
  if (httpsCheck) {
    return httpsCheck;
  }

  const limited = rateLimit(request, "receipts");
  if (limited) {
    return limited;
  }

  const isTesting = process.env.NEXT_PUBLIC_BYPASS_AUTH === "true";
  let session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    if (isTesting) {
      session = { user: { id: "test-user" } } as unknown as { user: { id: string } };
    } else {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  let payload: unknown;

  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Request body invalid", fallback: fallbackDraft },
      { status: 400 },
    );
  }

  const parsedPayload = requestSchema.safeParse(payload);

  if (!parsedPayload.success) {
    return NextResponse.json(
      { error: parsedPayload.error.errors[0]?.message || "Image tidak valid", fallback: fallbackDraft },
      { status: 400 },
    );
  }

  try {
    const client = createClient();

    const messages: Message[] = [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: [
           { type: "text", text: "Parse this receipt." },
           {
             type: "image_url",
             image_url: {
               url: parsedPayload.data.image,
             },
           }
        ]
      },
    ];

    const aiRes = await client.chat.completions.create({
      model: VISION_MODEL,
      messages,
      temperature: 0.1,
    });

    const rawContent = aiRes.choices[0]?.message?.content ?? "{}";
    const cleaned = rawContent.replace(/```json|```/g, "").trim();
    const jsonPayload = JSON.parse(extractJson(cleaned));

    const { AIInvoiceSchema } = await import("@/lib/schemas");
    const validated = AIInvoiceSchema.parse(jsonPayload);

    void captureServerEvent("ai_receipt_scanned", {
      userId: session?.user?.id ?? "unknown",
      itemCount: validated.items.length,
    });

    return NextResponse.json({ data: validated });
  } catch (error: unknown) {
    console.error("Receipt Scan Error:", error);
    return NextResponse.json(
      { error: "Failed to process receipt image", fallback: fallbackDraft },
      { status: 400 },
    );
  }
};

const POST_SPAN = withSpan("api.receipts.ai-scan", scanReceipt, {
  op: "http.server",
  attributes: { "api.operation": "ai_receipt_scan" },
});

export const POST = withTiming(POST_SPAN, { metricName: "api_receipts_ai_scan_latency" });
