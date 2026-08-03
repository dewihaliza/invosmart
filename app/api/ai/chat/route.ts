import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { createClient, DEFAULT_MODEL } from "@/lib/ai";
import { z } from "zod";
import { db } from "@/lib/db";

import { enforceHttps } from "@/lib/security";
import { rateLimit } from "@/lib/rate-limit";
import { authOptions } from "@/server/auth";
import { withTiming } from "@/middleware/withTiming";
import { captureServerEvent } from "@/lib/server-telemetry";
import { withSpan } from "@/lib/tracing";

const requestSchema = z.object({
  query: z.string().min(1, "Query is required"),
});

const handleChat = async (request: NextRequest) => {
  const httpsCheck = enforceHttps(request);
  if (httpsCheck) return httpsCheck;

  const limited = rateLimit(request, "ai-chat");
  if (limited) return limited;

  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body invalid" }, { status: 400 });
  }

  const parsedPayload = requestSchema.safeParse(payload);
  if (!parsedPayload.success) {
    return NextResponse.json({ error: "Query invalid" }, { status: 400 });
  }

  const query = parsedPayload.data.query;

  try {
    // 1. Fetch relevant user data (invoices, payments, etc.) to provide context to the AI
    const invoices = await db.invoice.findMany({
      where: { userId: session.user.id },
      select: { id: true, number: true, client: true, total: true, status: true, issuedAt: true, dueAt: true, paidAt: true },
      orderBy: { issuedAt: "desc" },
      take: 50, // Limit context window
    });

    // 2. Prepare the system prompt with context
    const contextStr = JSON.stringify(invoices);
    const systemPrompt = `
      You are a helpful business assistant for an invoicing app called InvoSmart.
      You help the user understand their business data based on their invoices.

      Here is the user's recent invoice data in JSON format:
      ${contextStr}

      Answer the user's question accurately and concisely based ONLY on this data.
      If the data provided isn't sufficient to answer the question, politely say so.
      Format currency in Indonesian Rupiah (IDR) where applicable.
      Respond in Indonesian.
    `;

    // 3. Call AI
    const client = createClient();
    const aiRes = await client.chat.completions.create({
      model: DEFAULT_MODEL,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: query },
      ],
      temperature: 0.3,
    });

    const answer = aiRes.choices[0]?.message?.content ?? "Maaf, saya tidak dapat memproses pertanyaan tersebut saat ini.";

    void captureServerEvent("ai_chat_query_processed", {
      userId: session.user.id,
    });

    return NextResponse.json({ data: { answer } });

  } catch (error: unknown) {
    console.error("AI Chat Error:", error);
    return NextResponse.json(
      { error: "Failed to process chat query", detail: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
};

const POST_SPAN = withSpan("api.ai.chat", handleChat, {
  op: "http.server",
  attributes: { "api.operation": "ai_chat" },
});

export const POST = withTiming(POST_SPAN, { metricName: "api_ai_chat_latency" });
