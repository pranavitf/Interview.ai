import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const GEMINI_MODEL = "gemini-2.5-flash";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const { question, transcript, metrics, category, isPro } = await req.json();
    const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY");
    if (!GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not configured");

    const system = `You are an elite interview coach specializing in ${category} interviews.
You receive: the question asked, the candidate's spoken answer (transcribed), and live body-language metrics
(0-100 scale: eye_contact, posture, smile, stability).

${isPro ? "PRO MODE: Give an extensive, deeply tailored coaching response with concrete rewrites and a sample STAR-format model answer." : "FREE MODE: Give 3-4 punchy, actionable bullet points. Keep under 150 words."}

Always:
- Comment on BOTH content (clarity, structure, STAR usage) AND delivery (eye contact, posture, energy).
- Be warm, direct, never generic. Quote the candidate when useful.
- End with a single overall score from 1-100.

You must call the submit_feedback function with your analysis.`;

    const userMsg = `Category: ${category}
Question: ${question}

Candidate's answer (transcript):
"""${transcript || "(no transcript captured)"}"""

Live body language metrics (0-100):
- Eye contact: ${metrics?.eyeContact ?? "n/a"}
- Posture: ${metrics?.posture ?? "n/a"}
- Smile/warmth: ${metrics?.smile ?? "n/a"}
- Stability (low fidgeting): ${metrics?.stability ?? "n/a"}`;

    const url =
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: userMsg }] }],
        tools: [
          {
            functionDeclarations: [
              {
                name: "submit_feedback",
                description: "Submit structured interview coaching feedback",
                parameters: {
                  type: "object",
                  properties: {
                    feedback_markdown: {
                      type: "string",
                      description: "The full coaching feedback in markdown",
                    },
                    overall_score: {
                      type: "number",
                      description: "Overall interview performance score 1-100",
                    },
                    strengths: { type: "array", items: { type: "string" } },
                    improvements: { type: "array", items: { type: "string" } },
                  },
                  required: ["feedback_markdown", "overall_score", "strengths", "improvements"],
                },
              },
            ],
          },
        ],
        toolConfig: {
          functionCallingConfig: {
            mode: "ANY",
            allowedFunctionNames: ["submit_feedback"],
          },
        },
      }),
    });

    if (!response.ok) {
      if (response.status === 429) {
        return new Response(JSON.stringify({ error: "Rate limit exceeded, please try again shortly." }), {
          status: 429,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const t = await response.text();
      console.error("Gemini error", response.status, t);
      return new Response(JSON.stringify({ error: "AI service error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const data = await response.json();
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const fc = parts.find((p: { functionCall?: unknown }) => p.functionCall)?.functionCall as
      | { name?: string; args?: Record<string, unknown> }
      | undefined;
    if (fc?.args && typeof fc.args === "object") {
      return new Response(JSON.stringify(fc.args), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ error: "no feedback" }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("coach-feedback error", e);
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "unknown" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
