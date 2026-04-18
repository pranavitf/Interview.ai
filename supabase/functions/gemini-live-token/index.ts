import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { GoogleGenAI } from "npm:@google/genai@1.50.1";
import { buildInterviewerSystemInstruction } from "../_shared/liveTools.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

export const LIVE_MODEL = "gemini-3.1-flash-live-preview";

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
    const jobTitle = clampStr(body.jobTitle, 200) || "General professional role";
    const company = clampStr(body.company, 200) || undefined;
    const jobDescription = clampStr(body.jobDescription, 12000) || undefined;
    const resumeSummary = clampStr(body.resumeSummary, 12000) || undefined;
    const targetDurationMinutes = Math.min(
      90,
      Math.max(5, Number(body.targetDurationMinutes) || 20),
    );
    const isPro = Boolean(body.isPro);

    const systemInstruction = buildInterviewerSystemInstruction({
      jobTitle,
      company,
      jobDescription,
      resumeSummary,
      targetDurationMinutes,
      isPro,
    });

    const genai = new GoogleGenAI({
      apiKey: GEMINI_API_KEY,
      httpOptions: { apiVersion: "v1alpha" },
    });

    const now = new Date();
    const expireTime = new Date(now.getTime() + 30 * 60 * 1000).toISOString();
    const newSessionExpireTime = new Date(now.getTime() + 3 * 60 * 1000).toISOString();

    const authToken = await genai.tokens.create({
      config: {
        uses: 1,
        expireTime,
        newSessionExpireTime,
        httpOptions: { apiVersion: "v1alpha" },
      },
    });

    const tokenName = (authToken as { name?: string }).name;
    if (!tokenName) throw new Error("No token returned from Gemini");

    return new Response(
      JSON.stringify({
        token: tokenName,
        model: LIVE_MODEL,
        expireTime,
        systemInstruction,
        meta: { jobTitle, targetDurationMinutes },
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (e) {
    console.error("gemini-live-token error", e);
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "unknown" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
