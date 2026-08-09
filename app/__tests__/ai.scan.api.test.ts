import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/receipts/ai-scan/route";
import * as aiModule from "@/lib/ai";
import { getServerSession } from "next-auth";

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

describe("POST /api/receipts/ai-scan", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("mengembalikan data hasil ekstrak jika valid", async () => {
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
                  content: JSON.stringify({
                    client: "Toko Abadi",
                    items: [{ name: "Buku", qty: 2, price: 50000 }],
                    dueAt: null,
                    notes: "Struk 123",
                  }),
                },
              },
            ],
          }),
        },
      },
    };
    vi.mocked(aiModule.createClient).mockReturnValue(mockAiClient as unknown as ReturnType<typeof aiModule.createClient>);

    const req = new NextRequest("http://localhost/api/receipts/ai-scan", {
      method: "POST",
      headers: {
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({
        image: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      }),
    });

    const res = await POST(req) as unknown as Response;
    expect(res).toBeDefined();
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data.client).toBe("Toko Abadi");
    expect(body.data.items[0].name).toBe("Buku");
  });
});
