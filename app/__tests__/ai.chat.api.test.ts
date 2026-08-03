import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/ai/chat/route";
import * as aiModule from "@/lib/ai";
import { getServerSession } from "next-auth";
import { captureServerEvent } from "@/lib/server-telemetry";

vi.mock("@/middleware/withTiming", () => ({
  withTiming: (fn: unknown) => fn
}));

vi.mock("@/lib/tracing", () => ({
  withSpan: (_name: string, fn: unknown) => fn
}));

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("@/lib/server-telemetry", () => ({
  captureServerEvent: vi.fn(),
  captureServerMetric: vi.fn()
}));

vi.mock("@/lib/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai")>();
  return {
    ...actual,
    createClient: vi.fn(),
  };
});

describe("POST /api/ai/chat", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("mengembalikan data jawaban chat jika valid", async () => {
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: "user-1", email: "test@example.com" },
    } as unknown as null);

    const mockAiClient = {
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue({
            choices: [
              {
                message: {
                  content: "Total pendapatan Anda bulan lalu adalah Rp 10.000.000.",
                },
              },
            ],
          }),
        },
      },
    };
    vi.mocked(aiModule.createClient).mockReturnValue(mockAiClient as unknown as ReturnType<typeof aiModule.createClient>);

    const req = new NextRequest("http://localhost/api/ai/chat", {
      method: "POST",
      headers: {
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({
        query: "Berapa total pendapatan saya bulan lalu?",
      }),
    });

    const res = await POST(req) as unknown as Response;
    expect(res).toBeDefined();

    if (res && res.status) {
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(body.data.answer).toBe("Total pendapatan Anda bulan lalu adalah Rp 10.000.000.");
        expect(captureServerEvent).toHaveBeenCalledWith("ai_chat_query_processed", {
            userId: "user-1"
        });
    }
  });
});
