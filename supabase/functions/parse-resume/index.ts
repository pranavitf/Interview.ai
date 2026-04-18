import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const GEMINI_MODEL = "gemini-2.5-flash";

function clampStr(s: unknown, max: number): string {
  if (s == null || typeof s !== "string") return "";
  return s.slice(0, max);
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY");
    if (!GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not configured");

    const body = await req.json().catch(() => ({}));
    const resumeText = clampStr(body.resumeText, 60000);
    const resumePdfBase64 = typeof body.resumePdfBase64 === "string" ? body.resumePdfBase64 : "";

    const parts: Record<string, unknown>[] = [
      {
        text: `You extract structured facts from a resume for interview preparation.
Return ONLY valid JSON with keys:
- summary: string (3-6 sentences)
- key_bullets: string[] (5-10 short bullets of roles, impact, education)
- inferred_skills: string[] (skills useful for hiring)

If information is missing, use empty arrays or a short note in summary.`,
      },
    ];

    if (resumeText.trim()) {
      parts.push({ text: `Resume text:\n"""${resumeText}"""` });
    } else if (resumePdfBase64.trim()) {
      parts.push({
        inlineData: {
          mimeType: "application/pdf",
          data: resumePdfBase64.replace(/^data:application\/pdf;base64,/, "").slice(0, 12_000_000),
        },
      });
    } else {
      return new Response(JSON.stringify({ error: "resumeText or resumePdfBase64 required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const url =
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: {
          temperature: 0.3,
          responseMimeType: "application/json",
          responseSchema: {
            type: "object",
            properties: {
              summary: { type: "string" },
              key_bullets: { type: "array", items: { type: "string" } },
              inferred_skills: { type: "array", items: { type: "string" } },
            },
            required: ["summary", "key_bullets", "inferred_skills"],
          },
        },
      }),
    });

    if (!response.ok) {
      const t = await response.text();
      console.error("parse-resume Gemini error", response.status, t);
      return new Response(JSON.stringify({ error: "Resume parse failed" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const data = await response.json();
    const text = data.candidates?.[0]?.content?.parts?.find((p: { text?: string }) => p.text)?.text;
    if (!text) {
      return new Response(JSON.stringify({ error: "No parse result" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const parsed = JSON.parse(text) as {
      summary: string;
      key_bullets: string[];
      inferred_skills: string[];
    };

    const resumeSummary = [
      parsed.summary,
      "",
      "Highlights:",
      ...parsed.key_bullets.map((b) => `• ${b}`),
      "",
      "Skills:",
      parsed.inferred_skills.join(", "),
    ].join("\n");

    return new Response(
      JSON.stringify({
        summary: parsed.summary,
        key_bullets: parsed.key_bullets,
        inferred_skills: parsed.inferred_skills,
        resumeSummary,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (e) {
    console.error("parse-resume error", e);
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "unknown" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
