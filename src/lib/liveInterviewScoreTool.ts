import { Modality, Type } from "@google/genai";

export const GEMINI_LIVE_MODEL = "gemini-3.1-flash-live-preview";

/** Tool passed to `ai.live.connect` — must stay aligned with interviewer prompts in supabase `_shared/liveTools.ts`. */
export function getInterviewScoreTool() {
  return {
    functionDeclarations: [
      {
        name: "update_interview_scores",
        description:
          "Report current interview assessment scores on a 0-100 scale. Call after each substantive candidate answer and when delivery or body language shifts meaningfully.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            overall: {
              type: Type.NUMBER,
              description: "Overall interview performance 0-100",
            },
            communication: {
              type: Type.NUMBER,
              description: "Clarity, structure, listening 0-100",
            },
            body_language: {
              type: Type.NUMBER,
              description: "Presence, poise, eye contact, posture 0-100",
            },
            content_quality: {
              type: Type.NUMBER,
              description: "Depth, relevance, STAR/behavioral quality 0-100",
            },
            rationale: {
              type: Type.STRING,
              description: "1-3 sentences justifying the scores",
            },
          },
          required: [
            "overall",
            "communication",
            "body_language",
            "content_quality",
            "rationale",
          ],
        },
      },
    ],
  };
}

export function defaultLiveConnectModalities() {
  return [Modality.AUDIO, Modality.TEXT];
}
